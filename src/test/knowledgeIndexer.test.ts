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
 * was built by cmsis-knowledge 0.2.0), an index the reader opens unscoped,
 * the state that decides whether to ask for a build, and the failures that
 * leave the old index in place.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';

import { buildWorkspaceIndex, diagnosticLine, indexState, titleAliases, unitFiles, workspaceIndexFile, workspaceUnitsDir } from '../core/knowledge/indexer';
import { workspaceIndexes } from '../core/knowledge/packIndexes';
import { searchKnowledge } from '../core/knowledge/search';
import { KnowledgeIndex, KnowledgeSet } from '../core/knowledge/store';

const FIXTURE = path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'knowledge', 'workspace');
const PYTHON_BUILT = path.join(FIXTURE, '.cmsis', 'knowledge.db');

function copyFixture(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-knowledge-'));
    fs.cpSync(path.join(FIXTURE, '.cmsis', 'units'), path.join(dir, '.cmsis', 'units'), { recursive: true });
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
            [".cmsis/units/debug/ts-blinky-hardfault.md:2: warning: no 'license': name the licence of the unit's text (an SPDX identifier)"]);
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
        assert.ok(errors.some((line) => line.startsWith(".cmsis/units/proc-bad.md:8: error: runs 'csolution'")), errors.join('\n'));
        assert.ok(errors.some((line) => line.startsWith('.cmsis/units/ts-bad.md:8: error: symptom_regex is outside')), errors.join('\n'));
        assert.ok(errors.some((line) => line.includes("id 'concept-blinky-wiring' is also the id of")), errors.join('\n'));
        assert.deepStrictEqual(fs.readFileSync(first.out), before);
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.cmsis')).sort(), ['knowledge.db', 'units']);
    });

    test('frontmatter faults name their line', () => {
        writeUnit(dir, 'concept-yaml.md', '---\nid: concept-yaml\ntitle: Board: pins\n---\n\nText.\n');
        writeUnit(dir, 'concept-none.md', 'No frontmatter.\n');
        const lines = buildWorkspaceIndex(dir, { builderVersion: '0', write: false }).diagnostics.map((item) => diagnosticLine(dir, item));
        assert.ok(lines.some((line) => line.startsWith('.cmsis/units/concept-yaml.md:3: error: frontmatter is not valid YAML')), lines.join('\n'));
        assert.ok(lines.includes(".cmsis/units/concept-none.md:1: error: no frontmatter: a unit starts with a line '---', its YAML fields, and another '---'"), lines.join('\n'));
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

    test('no units folder: nothing to build', () => {
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-empty-'));
        try {
            assert.throws(() => buildWorkspaceIndex(empty, { builderVersion: '0' }), /no units folder/);
        } finally {
            fs.rmSync(empty, { recursive: true, force: true });
        }
    });
});
