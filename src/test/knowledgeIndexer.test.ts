/**
 * Copyright 2026 Arm Limited
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * The extension's builder of a workspace's knowledge index: the same rows as
 * `cmsis-knowledge build --workspace` writes (the fixture's `.cmsis/knowledge.db`
 * was built by cmsis-knowledge 0.2.1), an index the reader opens unscoped,
 * the state that decides whether to ask for a build, and the failures that
 * leave the old index in place.
 */

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';

import {
    buildWorkspaceIndex, diagnosticLine, indexState, titleAliases, unitFiles, unitsFolderBefore, workspaceIndexFile, workspaceUnitsDir,
} from '../core/knowledge/indexer';
import { workspaceIndexes } from '../core/knowledge/packIndexes';
import { searchKnowledge } from '../core/knowledge/search';
import { KnowledgeIndex, KnowledgeSet } from '../core/knowledge/store';

const FIXTURE = path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'knowledge', 'workspace');
const PYTHON_BUILT = path.join(FIXTURE, '.cmsis', 'knowledge.db');

function copyFixture(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-knowledge-'));
    fs.cpSync(path.join(FIXTURE, '.cmsis', 'kb'), path.join(dir, '.cmsis', 'kb'), { recursive: true });
    return dir;
}

function rows(file: string, sql: string): Array<Record<string, unknown>> {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        return db.prepare(sql).all().map((row) => ({ ...row }));
    } finally {
        db.close();
    }
}

/** The rows a reader sees, `meta` parsed, the builder's own name left out. */
function contents(file: string): Record<string, unknown> {
    return {
        nodes: rows(file, 'SELECT * FROM nodes ORDER BY id').map((row) => ({ ...row, meta: JSON.parse(String(row.meta)) })),
        edges: rows(file, 'SELECT * FROM edges ORDER BY src, rel, dst'),
        fts: rows(file, 'SELECT id, title, summary, body, symptoms, triggers FROM nodes_fts ORDER BY id'),
        unresolved: rows(file, 'SELECT * FROM unresolved ORDER BY src, key, value'),
        info: rows(file, "SELECT * FROM info WHERE key NOT IN ('builder', 'builder_version') ORDER BY key"),
        tables: rows(file, "SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'nodes_fts_%' ORDER BY name"),
    };
}

function writeUnit(dir: string, name: string, text: string): string {
    const file = path.join(workspaceUnitsDir(dir), name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
}

function unit(id: string, extra: string = '', body: string = '## Text\n\nSome text.'): string {
    return `---\nid: ${id}\ntype: concept\ntitle: "Extra unit"\nsummary: A short summary.\nstatus: draft\nlicense: Apache-2.0\n${extra}---\n\n${body}\n`;
}

/** Set a file's times, so that a test does not depend on the clock's resolution. */
function touch(file: string, seconds: number): void {
    fs.utimesSync(file, seconds, seconds);
}

suite('Workspace knowledge indexer', () => {
    let dir: string;

    setup(() => {
        dir = copyFixture();
    });

    teardown(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('the same rows as cmsis-knowledge build --workspace', () => {
        const result = buildWorkspaceIndex(dir, { builderVersion: '9.9.9' });
        assert.strictEqual(result.written, true, result.diagnostics.map((item) => diagnosticLine(dir, item)).join('\n'));
        assert.deepStrictEqual(contents(result.out), contents(PYTHON_BUILT));
        const info = Object.fromEntries(rows(result.out, 'SELECT key, value FROM info').map((row) => [row.key, row.value]));
        assert.deepStrictEqual([info.builder, info.builder_version, info.scope, info.format_version], ['cmsis-developer-assistant', '9.9.9', 'workspace', '2']);
        assert.strictEqual(info.pack, undefined);
    });

    test('the same findings as cmsis-knowledge: one warning, for the unit without a licence', () => {
        const result = buildWorkspaceIndex(dir, { builderVersion: '0', write: false });
        assert.deepStrictEqual(result.diagnostics.map((item) => diagnosticLine(dir, item)),
            [".cmsis/kb/debug/ts-blinky-hardfault.md:2: warning: no 'license': name the licence of the unit's text (an SPDX identifier)"]);
        assert.deepStrictEqual(result.counts, { units: 3, entities: 2, edges: 10, unresolved: 4, types: { concept: 1, procedure: 1, troubleshooting: 1 } });
        assert.strictEqual(fs.existsSync(workspaceIndexFile(dir)), false);
    });

    test('the reader finds the units of a workspace index without a project: nothing is scoped', () => {
        buildWorkspaceIndex(dir, { builderVersion: '0' });
        const found = workspaceIndexes([dir]);
        assert.deepStrictEqual(found.map((entry) => entry.label), ['workspace']);
        const own = new KnowledgeIndex(found[0].file);
        assert.strictEqual(own.info.scope, 'workspace');
        own.close();
        const set = new KnowledgeSet(found);
        try {
            const hits = searchKnowledge(set, 'HardFault SystemClock_Config').results.map((hit) => hit.id);
            assert.ok(hits.includes('ts-blinky-hardfault'), hits.join(', '));
            assert.ok(set.node('proc-blinky-release') !== undefined);
        } finally {
            set.close();
        }
    });

    test('a unit without text, which the build says is left out of search, is found only when asked for', () => {
        writeUnit(dir, 'concept-quokka.md', unit('concept-quokka', '', ''));
        const result = buildWorkspaceIndex(dir, { builderVersion: '0' });
        assert.ok(result.diagnostics.some((item) => item.message === 'the unit has no text yet and is left out of search'));
        const set = new KnowledgeSet(workspaceIndexes([dir]));
        try {
            const query = 'Extra unit A short summary';
            assert.ok(!searchKnowledge(set, query).results.some((hit) => hit.id === 'concept-quokka'));
            assert.ok(searchKnowledge(set, query, { includeIncomplete: true }).results.some((hit) => hit.id === 'concept-quokka'));
        } finally {
            set.close();
        }
    });

    test('an index the extension reads confirms names and relation targets', () => {
        const base = path.join(dir, 'base.db');
        const db = new DatabaseSync(base);
        db.exec('CREATE TABLE nodes(id TEXT PRIMARY KEY)');
        db.exec("INSERT INTO nodes VALUES ('device:STM32F429ZITx'), ('pack:Keil::STM32F4xx_DFP'), ('proc-core-thing')");
        db.close();
        writeUnit(dir, 'concept-extra.md', unit('concept-extra', 'requires: [proc-core-thing, proc-nowhere]\n'));
        const result = buildWorkspaceIndex(dir, { builderVersion: '0', known: [base] });
        assert.deepStrictEqual(rows(result.out, 'SELECT key FROM unresolved ORDER BY key').map((row) => row.key), ['board', 'component']);
        const warnings = result.diagnostics.filter((item) => item.severity === 'warning').map((item) => item.message);
        assert.ok(warnings.some((message) => message.startsWith("requires 'proc-nowhere'")), warnings.join('\n'));
        assert.ok(!warnings.some((message) => message.includes('proc-core-thing')), warnings.join('\n'));
        // An id one of those indexes has: the reader asks them first, so the unit would never be read.
        writeUnit(dir, 'proc-core-thing.md', unit('proc-core-thing'));
        const clash = buildWorkspaceIndex(dir, { builderVersion: '0', known: [base] });
        assert.deepStrictEqual(clash.diagnostics.filter((item) => item.message.startsWith("id 'proc-core-thing'")).map((item) => diagnosticLine(dir, item)),
            [".cmsis/kb/proc-core-thing.md:2: warning: id 'proc-core-thing' is also in an index a reader asks before this one (the core index, a pack's or the user's own); rename the unit"]);
    });

    test('the index being built is no index a reader asks before it, also when the setting names it', () => {
        writeUnit(dir, 'concept-a.md', unit('concept-a'));
        writeUnit(dir, 'concept-b.md', unit('concept-b'));
        const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
        fs.rmSync(path.join(workspaceUnitsDir(dir), 'concept-b.md'));
        writeUnit(dir, 'concept-c.md', unit('concept-c', 'requires: [concept-b]\n'));
        const spelled = path.join(dir, '.cmsis', '..', '.cmsis', 'knowledge.db');
        for (const own of [first.out, spelled]) {
            const warnings = buildWorkspaceIndex(dir, { builderVersion: '0', known: [own], write: false }).diagnostics
                .filter((item) => item.severity === 'warning').map((item) => item.message);
            assert.deepStrictEqual([warnings.some((message) => message.includes('is also in an index')), warnings.some((message) => message.startsWith("requires 'concept-b'"))],
                [false, true], `${own}: ${warnings.join('\n')}`);
        }
    });

    test('errors leave the old index in place', () => {
        const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
        const before = fs.readFileSync(first.out);
        writeUnit(dir, 'proc-bad.md', unit('proc-bad', 'runs: [csolution]\n'));
        writeUnit(dir, 'ts-bad.md', unit('ts-bad', 'symptom_regex: "(?<=x)y"\n'));
        writeUnit(dir, 'concept-dup.md', unit('concept-blinky-wiring'));
        const second = buildWorkspaceIndex(dir, { builderVersion: '0' });
        assert.strictEqual(second.written, false);
        const errors = second.diagnostics.filter((item) => item.severity === 'error').map((item) => diagnosticLine(dir, item));
        assert.ok(errors.some((line) => line.startsWith(".cmsis/kb/proc-bad.md:8: error: runs 'csolution'")), errors.join('\n'));
        assert.ok(errors.some((line) => line.startsWith('.cmsis/kb/ts-bad.md:8: error: symptom_regex is outside')), errors.join('\n'));
        assert.ok(errors.some((line) => line.includes("id 'concept-blinky-wiring' is also the id of")), errors.join('\n'));
        assert.deepStrictEqual(fs.readFileSync(first.out), before);
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')).sort(), ['kb', 'knowledge.db']);
    });

    test('a units folder that cannot be read is an error, and the old index stays', function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) {
            this.skip(); // a folder mode keeps out neither Windows nor root
        }
        const own = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-unreadable-'));
        const sub = path.join(workspaceUnitsDir(own), 'sub');
        try {
            writeUnit(own, 'concept-a.md', unit('concept-a'));
            writeUnit(own, 'sub/concept-b.md', unit('concept-b'));
            const first = buildWorkspaceIndex(own, { builderVersion: '0' });
            assert.strictEqual(first.counts.units, 2);
            fs.chmodSync(sub, 0o000);
            let second;
            try {
                second = buildWorkspaceIndex(own, { builderVersion: '0' });
            } finally {
                fs.chmodSync(sub, 0o755);
            }
            assert.strictEqual(second.written, false);
            const errors = second.diagnostics.filter((item) => item.severity === 'error');
            assert.strictEqual(errors.length, 1, errors.map((item) => diagnosticLine(own, item)).join('\n'));
            assert.strictEqual(errors[0].file, sub);
            assert.strictEqual(rows(first.out, 'SELECT id FROM nodes WHERE kind = \'knowledge\'').length, 2);
            // A hidden folder holds no units, so one that cannot be read changes nothing.
            const hidden = path.join(workspaceUnitsDir(own), '.hidden');
            fs.mkdirSync(hidden);
            fs.chmodSync(hidden, 0o000);
            let third;
            try {
                third = buildWorkspaceIndex(own, { builderVersion: '0' });
            } finally {
                fs.chmodSync(hidden, 0o755);
            }
            assert.strictEqual(third.written, true, third.diagnostics.map((item) => diagnosticLine(own, item)).join('\n'));
        } finally {
            fs.rmSync(own, { recursive: true, force: true });
        }
    });

    test('a named pipe called like a unit is no unit: the build ends, and a link to a unit file is still read', function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) {
            this.skip(); // no named pipe in the file system on Windows
        }
        execFileSync('mkfifo', [path.join(workspaceUnitsDir(dir), 'concept-pipe.md')]);
        const elsewhere = path.join(dir, 'concept-linked.md');
        fs.writeFileSync(elsewhere, unit('concept-linked'));
        fs.symlinkSync(elsewhere, path.join(workspaceUnitsDir(dir), 'concept-linked.md'));
        const result = buildWorkspaceIndex(dir, { builderVersion: '0', write: false });
        assert.strictEqual(result.counts.units, 4, result.diagnostics.map((item) => diagnosticLine(dir, item)).join('\n'));
        assert.ok(!result.diagnostics.some((item) => item.severity === 'error'), result.diagnostics.map((item) => diagnosticLine(dir, item)).join('\n'));
    });

    test('an index another window has open, where Windows refuses the rename: the rows go into the file as it stands', () => {
        const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
        // The reader of a second window: open before the build and through it.
        const reader = new KnowledgeIndex(first.out);
        try {
            assert.strictEqual(reader.has('concept-extra'), false);
            writeUnit(dir, 'concept-extra.md', unit('concept-extra', '', '## Text\n\nThe quokka clock is the one to start first.'));
            const renames: string[] = [];
            const second = buildWorkspaceIndex(dir, {
                builderVersion: '0',
                replace: (from, to) => {
                    renames.push(`${path.basename(from).replace(/\d+$/, 'N')} -> ${path.basename(to)}`);
                    throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' });
                },
            });
            assert.deepStrictEqual(renames, ['.knowledge.db.tmp-N -> knowledge.db']);
            assert.deepStrictEqual([second.written, second.rewritten], [true, true]);
            assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')).sort(), ['kb', 'knowledge.db']);

            // The same index as one written to a new file.
            const other = copyFixture();
            try {
                writeUnit(other, 'concept-extra.md', unit('concept-extra', '', '## Text\n\nThe quokka clock is the one to start first.'));
                const fresh = buildWorkspaceIndex(other, { builderVersion: '0' });
                assert.strictEqual(fresh.rewritten, undefined);
                assert.deepStrictEqual(contents(second.out), contents(fresh.out));
            } finally {
                fs.rmSync(other, { recursive: true, force: true });
            }

            // The reader that stayed open answers from the new rows, full text included.
            assert.strictEqual(reader.has('concept-extra'), true);
            assert.strictEqual(reader.unitCount(), 4);
            const set = new KnowledgeSet(workspaceIndexes([dir]));
            try {
                assert.strictEqual(searchKnowledge(set, 'quokka clock').results[0]?.id, 'concept-extra');
            } finally {
                set.close();
            }

            // A second rewrite, with a unit gone: nothing of the index before it is left.
            fs.rmSync(path.join(workspaceUnitsDir(dir), 'concept-extra.md'));
            const third = buildWorkspaceIndex(dir, {
                builderVersion: '0',
                replace: () => {
                    throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
                },
            });
            assert.strictEqual(third.rewritten, true);
            assert.strictEqual(reader.has('concept-extra'), false);
            assert.deepStrictEqual(contents(third.out), contents(PYTHON_BUILT));
        } finally {
            reader.close();
        }
    });

    test('a rename that fails for another reason, or with no index to write into, is reported and leaves no file behind', () => {
        const full = (): never => {
            throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
        };
        const held = (): never => {
            throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        };
        // No index yet: nothing another program could hold, so the failure is the rename's.
        assert.throws(() => buildWorkspaceIndex(dir, { builderVersion: '0', replace: held }), /EPERM/);
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')), ['kb']);

        const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
        const before = fs.readFileSync(first.out);
        writeUnit(dir, 'concept-extra.md', unit('concept-extra'));
        assert.throws(() => buildWorkspaceIndex(dir, { builderVersion: '0', replace: full }), /ENOSPC/);
        assert.deepStrictEqual(fs.readFileSync(first.out), before);
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')).sort(), ['kb', 'knowledge.db']);
    });

    test('a rebuild keeps a narrower mode of the index and never makes it wider than a new index', function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) {
            this.skip();
        }
        const mode = (file: string): number => fs.statSync(file).mode & 0o777;
        const umask = process.umask(0o022);
        try {
            const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
            const fresh = mode(first.out);
            assert.strictEqual(fresh.toString(8), '644');

            fs.chmodSync(first.out, 0o600);
            writeUnit(dir, 'concept-extra.md', unit('concept-extra'));
            assert.strictEqual(buildWorkspaceIndex(dir, { builderVersion: '0' }).written, true);
            assert.strictEqual(mode(first.out).toString(8), '600');

            // A stale temporary file of the same name, left by a crashed build, is no obstacle.
            const stale = path.join(dir, '.cmsis', `.knowledge.db.tmp-${process.pid}`);
            fs.writeFileSync(stale, 'not a database', { mode: 0o666 });
            writeUnit(dir, 'concept-other.md', unit('concept-other'));
            assert.strictEqual(buildWorkspaceIndex(dir, { builderVersion: '0' }).written, true);
            assert.strictEqual(mode(first.out).toString(8), '600');
            assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')).sort(), ['kb', 'knowledge.db']);

            // A read-only index still rebuilds, and gets no bit a new index would not have.
            fs.chmodSync(first.out, 0o444);
            fs.rmSync(path.join(workspaceUnitsDir(dir), 'concept-other.md'));
            assert.strictEqual(buildWorkspaceIndex(dir, { builderVersion: '0' }).written, true);
            assert.strictEqual(mode(first.out) & ~fresh, 0, `${mode(first.out).toString(8)} is wider than ${fresh.toString(8)}`);
            assert.strictEqual(rows(first.out, "SELECT id FROM nodes WHERE id = 'concept-other'").length, 0);
        } finally {
            process.umask(umask);
        }
    });

    test('a rebuild under a umask that takes the owner\'s write bit writes the index, with the mode a new index gets', function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) {
            this.skip();
        }
        const mode = (file: string): string => (fs.statSync(file).mode & 0o777).toString(8);
        const umask = process.umask(0o022);
        try {
            const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
            writeUnit(dir, 'concept-extra.md', unit('concept-extra'));
            process.umask(0o222);
            assert.strictEqual(buildWorkspaceIndex(dir, { builderVersion: '0' }).written, true);
            process.umask(0o022);
            assert.strictEqual(mode(first.out), '444');
            assert.strictEqual(rows(first.out, "SELECT id FROM nodes WHERE id = 'concept-extra'").length, 1);
            assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')).sort(), ['kb', 'knowledge.db']);
        } finally {
            process.umask(umask);
        }
    });

    test('a rebuild keeps the group of the index along with its mode', function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) {
            this.skip();
        }
        const umask = process.umask(0o022);
        try {
            const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
            const folderGid = fs.statSync(path.dirname(first.out)).gid;
            const other = (process.getgroups?.() ?? []).find((gid) => gid !== folderGid);
            if (other === undefined) {
                this.skip();
            }
            try {
                fs.chownSync(first.out, -1, other);
            } catch {
                this.skip();
            }
            fs.chmodSync(first.out, 0o640);
            writeUnit(dir, 'concept-extra.md', unit('concept-extra'));
            assert.strictEqual(buildWorkspaceIndex(dir, { builderVersion: '0' }).written, true);
            const after = fs.statSync(first.out);
            assert.deepStrictEqual([after.gid, (after.mode & 0o777).toString(8)], [other, '640']);
            assert.strictEqual(rows(first.out, "SELECT id FROM nodes WHERE id = 'concept-extra'").length, 1);
        } finally {
            process.umask(umask);
        }
    });

    test('a rebuild whose temporary file another build replaced before the rename fails and keeps the old index', function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) {
            this.skip();
        }
        // Two builds with one process id (two containers on one folder): the other one removes this
        // build's temporary file as a stale one and creates its own, empty, under the same name.
        const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
        const before = fs.readFileSync(first.out);
        writeUnit(dir, 'concept-extra.md', unit('concept-extra'));
        const temp = path.join(dir, '.cmsis', `.knowledge.db.tmp-${process.pid}`);
        assert.throws(() => buildWorkspaceIndex(dir, {
            builderVersion: '0',
            beforeReplace: () => {
                fs.rmSync(temp, { force: true });
                fs.writeFileSync(temp, '', { flag: 'wx', mode: 0o644 });
            },
        }), /replaced/);
        assert.deepStrictEqual(fs.readFileSync(first.out), before);
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')).sort(), ['kb', 'knowledge.db']);
    });

    test('a .cmsis that is a link out of the folder: the index is built where it leads, and the result names that place', function () {
        if (process.platform === 'win32') {
            this.skip();
        }
        const project = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-linked-'));
        try {
            const root = path.join(project, 'proj');
            const elsewhere = path.join(project, 'shared', '.cmsis');
            fs.mkdirSync(root, { recursive: true });
            fs.mkdirSync(path.dirname(elsewhere), { recursive: true });
            fs.cpSync(path.join(dir, '.cmsis'), elsewhere, { recursive: true });
            fs.symlinkSync(elsewhere, path.join(root, '.cmsis'));
            const result = buildWorkspaceIndex(root, { builderVersion: '0' });
            assert.strictEqual(result.written, true);
            const real = path.join(fs.realpathSync.native(elsewhere), 'knowledge.db');
            assert.ok(fs.lstatSync(real).isFile());
            assert.strictEqual(result.linkedTo, real);

            // Written in place through a second link at knowledge.db (the rename refused): the file it leads to.
            const data = path.join(project, 'data.db');
            fs.renameSync(real, data);
            fs.symlinkSync(data, real);
            const held = buildWorkspaceIndex(root, {
                builderVersion: '0',
                replace: () => {
                    throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
                },
            });
            assert.strictEqual(held.rewritten, true);
            assert.strictEqual(held.linkedTo, fs.realpathSync.native(data));
        } finally {
            fs.rmSync(project, { recursive: true, force: true });
        }
    });

    test('a real .cmsis, one stored in another case, and a .cmsis link that stays in the folder: no other place to name', function () {
        if (process.platform === 'win32') {
            this.skip();
        }
        assert.strictEqual(buildWorkspaceIndex(dir, { builderVersion: '0' }).linkedTo, undefined);

        const project = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-inside-'));
        try {
            const root = path.join(project, 'proj');
            fs.mkdirSync(root, { recursive: true });
            fs.cpSync(path.join(dir, '.cmsis', 'kb'), path.join(root, 'cache', 'kb'), { recursive: true });
            fs.symlinkSync(path.join(root, 'cache'), path.join(root, '.cmsis'));
            const inside = buildWorkspaceIndex(root, { builderVersion: '0' });
            assert.strictEqual(inside.written, true);
            assert.strictEqual(inside.linkedTo, undefined);

            // A volume that ignores case: the folder stored as .CMSIS is the .cmsis the build names.
            const upper = path.join(project, 'upper');
            fs.mkdirSync(upper);
            fs.cpSync(path.join(dir, '.cmsis', 'kb'), path.join(upper, '.CMSIS', 'kb'), { recursive: true });
            if (fs.existsSync(path.join(upper, '.cmsis'))) {
                const folded = buildWorkspaceIndex(upper, { builderVersion: '0' });
                assert.strictEqual(folded.written, true);
                assert.strictEqual(folded.linkedTo, undefined);
            }
        } finally {
            fs.rmSync(project, { recursive: true, force: true });
        }
    });

    test('frontmatter faults name their line', () => {
        writeUnit(dir, 'concept-yaml.md', '---\nid: concept-yaml\ntitle: Board: pins\n---\n\nText.\n');
        writeUnit(dir, 'concept-none.md', 'No frontmatter.\n');
        const lines = buildWorkspaceIndex(dir, { builderVersion: '0', write: false }).diagnostics.map((item) => diagnosticLine(dir, item));
        assert.ok(lines.some((line) => line.startsWith('.cmsis/kb/concept-yaml.md:3: error: frontmatter is not valid YAML')), lines.join('\n'));
        assert.ok(lines.includes(".cmsis/kb/concept-none.md:1: error: no frontmatter: a unit starts with a line '---', its YAML fields, and another '---'"), lines.join('\n'));
    });

    test('status: draft, reviewed and user are units; any other value is an error that names the three', () => {
        writeUnit(dir, 'concept-mine.md', unit('concept-mine').replace('status: draft', 'status: user'));
        writeUnit(dir, 'concept-odd.md', unit('concept-odd').replace('status: draft', 'status: final'));
        const lines = buildWorkspaceIndex(dir, { builderVersion: '0', write: false }).diagnostics.map((item) => diagnosticLine(dir, item));
        assert.ok(!lines.some((line) => line.startsWith('.cmsis/kb/concept-mine.md')), lines.join('\n'));
        assert.ok(lines.includes(".cmsis/kb/concept-odd.md:6: error: status 'final' is none of draft, reviewed, user"), lines.join('\n'));
        fs.rmSync(path.join(workspaceUnitsDir(dir), 'concept-odd.md'));
        const result = buildWorkspaceIndex(dir, { builderVersion: '0' });
        assert.strictEqual(result.written, true);
        const set = new KnowledgeSet(workspaceIndexes([dir]));
        try {
            assert.strictEqual(set.node('concept-mine')?.meta.status, 'user');
        } finally {
            set.close();
        }
    });

    test('frontmatter that refers to itself, or whose aliases grow it beyond any unit, is an error, and no index is written', () => {
        const first = buildWorkspaceIndex(dir, { builderVersion: '0' });
        const before = fs.readFileSync(first.out);
        writeUnit(dir, 'concept-cycle.md', unit('concept-cycle', 'extra: &a [*a]\n'));
        // 18 levels of two aliases each: half a million copies of the text at the bottom in l18 alone, about 7 MB of JSON.
        const levels = ['l0: &l0 [quokka-text, quokka-text]', ...Array.from({ length: 18 }, (_, i) => `l${i + 1}: &l${i + 1} [*l${i}, *l${i}]`)];
        writeUnit(dir, 'concept-grown.md', unit('concept-grown', `extra:\n${levels.map((line) => `  ${line}\n`).join('')}`));
        const result = buildWorkspaceIndex(dir, { builderVersion: '0' });
        const errors = result.diagnostics.filter((item) => item.severity === 'error').map((item) => diagnosticLine(dir, item));
        assert.deepStrictEqual(errors, [
            '.cmsis/kb/concept-cycle.md:2: error: frontmatter refers to itself through an alias',
            '.cmsis/kb/concept-grown.md:2: error: frontmatter is too large once its aliases are expanded',
        ]);
        assert.strictEqual(result.written, false);
        assert.deepStrictEqual(fs.readFileSync(first.out), before);
    });

    test('CRLF line ends give the same rows as LF, as Python reads the file, and the same lines in a finding', () => {
        const text = unit('concept-ends', '', '## Text\n\nFirst line.\nSecond line.\n\n## More\n\nThird line.');
        const crlf = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-crlf-'));
        try {
            writeUnit(dir, 'concept-ends.md', text);
            writeUnit(crlf, 'concept-ends.md', text.replace(/\n/g, '\r\n'));
            const lf = buildWorkspaceIndex(dir, { builderVersion: '0' });
            const other = buildWorkspaceIndex(crlf, { builderVersion: '0' });
            const body = (file: string): Array<Record<string, unknown>> => [
                ...rows(file, "SELECT body FROM nodes WHERE id = 'concept-ends'"),
                ...rows(file, "SELECT title, summary, body FROM nodes_fts WHERE id = 'concept-ends'"),
            ];
            assert.deepStrictEqual(body(other.out), body(lf.out));
            assert.ok(!body(other.out).some((row) => Object.values(row).some((value) => String(value).includes('\r'))));

            writeUnit(crlf, 'proc-bad.md', unit('proc-bad', 'runs: [csolution]\n').replace(/\n/g, '\r\n'));
            const lines = buildWorkspaceIndex(crlf, { builderVersion: '0', write: false }).diagnostics.map((item) => diagnosticLine(crlf, item));
            assert.ok(lines.some((line) => line.startsWith(".cmsis/kb/proc-bad.md:8: error: runs 'csolution'")), lines.join('\n'));
        } finally {
            fs.rmSync(crlf, { recursive: true, force: true });
        }
    });

    test('an Agent Skill among the units: one error for the file, not one for each field it lacks (#163)', () => {
        writeUnit(dir, 'sds/SKILL.md', '---\nname: sds\ndescription: Record sensor data with SDS.\n---\n\n# SDS\n\nText.\n');
        // A unit may carry the two fields of a skill beside its own.
        writeUnit(dir, 'concept-named.md', unit('concept-named', 'name: named\ndescription: A unit with the fields of a skill.\n'));
        const result = buildWorkspaceIndex(dir, { builderVersion: '0', write: false });
        const errors = result.diagnostics.filter((item) => item.severity === 'error').map((item) => diagnosticLine(dir, item));
        assert.strictEqual(errors.length, 1, errors.join('\n'));
        assert.ok(errors[0].startsWith(".cmsis/kb/sds/SKILL.md:2: error: this is an Agent Skill ('name' and 'description'), not a knowledge unit"), errors[0]);
        assert.strictEqual(result.counts.units, 4);
    });

    test('the state: none without units, missing, current, stale after a change or a deletion', () => {
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-empty-'));
        try {
            assert.strictEqual(indexState(empty).kind, 'none');
        } finally {
            fs.rmSync(empty, { recursive: true, force: true });
        }
        const units = workspaceUnitsDir(dir);
        const all = [units, path.join(units, 'debug'), ...fs.readdirSync(units, { recursive: true }).map((name) => path.join(units, String(name)))];
        all.forEach((entry) => touch(entry, 1_000_000));
        assert.strictEqual(indexState(dir).kind, 'missing');
        const out = buildWorkspaceIndex(dir, { builderVersion: '0' }).out;
        touch(out, 2_000_000);
        assert.strictEqual(indexState(dir).kind, 'current');
        touch(path.join(units, 'proc-blinky-release.md'), 3_000_000);
        assert.strictEqual(indexState(dir).kind, 'stale');
        touch(path.join(units, 'proc-blinky-release.md'), 1_000_000);
        assert.strictEqual(indexState(dir).kind, 'current');
        fs.rmSync(path.join(units, 'debug', 'ts-blinky-hardfault.md'));
        touch(path.join(units, 'debug'), 3_000_000); // what the deletion does to the folder's time, made explicit
        assert.strictEqual(indexState(dir).kind, 'stale');
    });

    test('unit files: sorted by their relative path, README files and hidden folders left out', () => {
        writeUnit(dir, '.hidden/concept-x.md', unit('concept-x'));
        writeUnit(dir, 'Readme.md', 'not a unit');
        assert.deepStrictEqual(unitFiles(workspaceUnitsDir(dir)).map((file) => path.relative(workspaceUnitsDir(dir), file).split(path.sep).join('/')),
            ['concept-blinky-wiring.md', 'debug/ts-blinky-hardfault.md', 'proc-blinky-release.md']);
    });

    test('title aliases spell identifiers as words, as cmsis-knowledge does', () => {
        assert.deepStrictEqual(titleAliases('EventRecorderInitialize setup'), ['Event Recorder Initialize', 'set up']);
        assert.deepStrictEqual(titleAliases('ARM_USART_Send'), ['ARM USART Send']);
        assert.deepStrictEqual(titleAliases('Board set up'), ['setup']);
    });

    test('the folder name of the previews, .cmsis/units: found only without .cmsis/kb, and never read (#164)', () => {
        const old = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-before-'));
        try {
            assert.strictEqual(unitsFolderBefore(old), undefined);
            fs.cpSync(workspaceUnitsDir(dir), path.join(old, '.cmsis', 'units'), { recursive: true });
            assert.strictEqual(unitsFolderBefore(old), path.join(old, '.cmsis', 'units'));
            assert.strictEqual(indexState(old).kind, 'none');
            assert.throws(() => buildWorkspaceIndex(old, { builderVersion: '0' }),
                /no units folder; a workspace keeps its units in \.cmsis\/kb\/; this one has \.cmsis\/units\/, the name of the folder in the previews: rename it$/);
            assert.strictEqual(fs.existsSync(workspaceIndexFile(old)), false);
            fs.renameSync(path.join(old, '.cmsis', 'units'), workspaceUnitsDir(old));
            assert.strictEqual(unitsFolderBefore(old), undefined);
            assert.strictEqual(buildWorkspaceIndex(old, { builderVersion: '0' }).written, true);
        } finally {
            fs.rmSync(old, { recursive: true, force: true });
        }
        // Both folders: the current one counts, the old one is nobody's business.
        fs.mkdirSync(path.join(dir, '.cmsis', 'units'));
        assert.strictEqual(unitsFolderBefore(dir), undefined);
    });

    test('no units folder: nothing to build', () => {
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-empty-'));
        try {
            assert.throws(() => buildWorkspaceIndex(empty, { builderVersion: '0' }), /no units folder/);
        } finally {
            fs.rmSync(empty, { recursive: true, force: true });
        }
    });
});
