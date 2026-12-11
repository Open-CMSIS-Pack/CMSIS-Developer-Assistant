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

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseJsonObject, rewriteJsonFile } from '../utils/jsonFileRewrite';
import { writeFileAtomic, writeFileAtomicSync } from '../utils/atomicFile';

suite('jsonFileRewrite', () => {
    let dir: string;
    let file: string;
    setup(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-rewrite-'));
        file = path.join(dir, 'config.json');
        fs.writeFileSync(file, JSON.stringify({ history: [1, 2, 3], mcpServers: { other: { url: 'x' } } }, null, 2));
    });
    teardown(() => { fs.rmSync(dir, { recursive: true, force: true }); });

    test('a rewrite preserves unrelated keys and leaves no temp file', async () => {
        const outcome = await rewriteJsonFile(file, (config) => {
            (config.mcpServers as Record<string, unknown>).mine = { url: 'y' };
            return true;
        });
        assert.strictEqual(outcome, 'written');
        const back = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepStrictEqual(back, { history: [1, 2, 3], mcpServers: { other: { url: 'x' }, mine: { url: 'y' } } });
        assert.deepStrictEqual(fs.readdirSync(dir), ['config.json']);
    });

    test('a file with comments keeps them outside the key that changes, and the other keys as they were', async () => {
        const text = '// Kilo settings\n{\n  // the model\n  "model": "x", // pinned\n  "mcp": {\n    "other": { "type": "remote", "url": "u" },\n  },\n}\n';
        fs.writeFileSync(file, text);
        const outcome = await rewriteJsonFile(file, (config) => {
            (config.mcp as Record<string, unknown>).mine = { type: 'remote', url: 'y' };
            return true;
        });
        assert.strictEqual(outcome, 'written');
        const back = fs.readFileSync(file, 'utf8');
        assert.ok(back.startsWith('// Kilo settings\n{\n  // the model\n  "model": "x", // pinned\n'), back);
        assert.deepStrictEqual(parseJsonObject(back)?.config, { model: 'x', mcp: { other: { type: 'remote', url: 'u' }, mine: { type: 'remote', url: 'y' } } });
    });

    test('a commented file keeps the comments inside the server table it changes (p08-4)', async () => {
        const text = '{\n  // top comment\n  "mcp": {\n    // keep for later\n    // "disabled-one": { "type": "remote", "url": "z" },\n'
            + '    "other": { "type": "remote", "url": "u" } // note on other\n  }\n}\n';
        fs.writeFileSync(file, text);
        const outcome = await rewriteJsonFile(file, (config) => {
            (config.mcp as Record<string, unknown>).mine = { type: 'remote', url: 'y' };
            return true;
        });
        assert.strictEqual(outcome, 'written');
        const back = fs.readFileSync(file, 'utf8');
        for (const comment of ['// top comment', '// keep for later', '// "disabled-one"', '// note on other']) {
            assert.ok(back.includes(comment), `${comment} kept in:\n${back}`);
        }
        assert.deepStrictEqual(parseJsonObject(back)?.config, { mcp: { other: { type: 'remote', url: 'u' }, mine: { type: 'remote', url: 'y' } } });
    });

    test('a commented file: an entry renamed and one removed inside the table, the rest and its comments kept', async () => {
        const text = '{\r\n  "mcp": {\r\n    // a note\r\n    "other": { "url": "c" },\r\n    "old-name": { "url": "a" },\r\n    "dup": { "url": "b" },\r\n  },\r\n  "model": "m", // pinned\r\n}\r\n';
        fs.writeFileSync(file, text);
        const outcome = await rewriteJsonFile(file, (config) => {
            const mcp = config.mcp as Record<string, unknown>;
            mcp.mine = mcp['old-name'];
            delete mcp['old-name'];
            delete mcp.dup;
            return true;
        });
        assert.strictEqual(outcome, 'written');
        const back = fs.readFileSync(file, 'utf8');
        assert.ok(back.includes('// a note') && back.includes('// pinned'), back);
        assert.ok(!/[^\r]\n/.test(back), 'CRLF kept');
        assert.deepStrictEqual(parseJsonObject(back)?.config, { mcp: { other: { url: 'c' }, mine: { url: 'a' } }, model: 'm' });
    });

    test('a commented file with the server table twice is refused and left as it is (m08-8)', async () => {
        const text = '{\n // c\n "mcp": {"old":{}},\n "mcp": {"other":{}}\n}';
        fs.writeFileSync(file, text);
        const outcome = await rewriteJsonFile(file, (config) => {
            (config.mcp as Record<string, unknown>).mine = { url: 'y' };
            return true;
        });
        assert.strictEqual(outcome, 'unparseable');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), text);
    });

    test('a commented file holding our entry twice in one table is still written, with one entry, as before', async () => {
        const text = '{\n  // c\n  "mcp": {\n    "mine": { "url": "old1" },\n    "other": { "url": "o" },\n    "mine": { "url": "old2" }\n  }\n}\n';
        fs.writeFileSync(file, text);
        const outcome = await rewriteJsonFile(file, (config) => {
            (config.mcp as Record<string, unknown>).mine = { url: 'new' };
            return true;
        });
        assert.strictEqual(outcome, 'written');
        const back = fs.readFileSync(file, 'utf8');
        assert.ok(back.includes('// c'), back);
        assert.strictEqual((back.match(/"mine"/g) ?? []).length, 1, back);
        assert.deepStrictEqual(parseJsonObject(back)?.config, { mcp: { mine: { url: 'new' }, other: { url: 'o' } } });
    });

    test('a commented file with a key twice outside the table, or a number JSON cannot hold, is still written', async () => {
        for (const text of [
            '{\n  // c\n  "model": "a",\n  "model": "b",\n  "mcp": { "other": { "url": "o" } }\n}\n',
            '{\n  // c\n  "limit": 1e400,\n  "mcp": { "other": { "url": "o", "n": 1e400 } }\n}\n',
        ]) {
            fs.writeFileSync(file, text);
            let intended: unknown;
            const outcome = await rewriteJsonFile(file, (config) => {
                (config.mcp as Record<string, unknown>).mine = { url: 'y' };
                intended = config;
                return true;
            });
            assert.strictEqual(outcome, 'written', text);
            assert.deepStrictEqual(parseJsonObject(fs.readFileSync(file, 'utf8'))?.config, intended, text);
        }
    });

    test('a commented-out server before a removed first entry stays', async () => {
        for (const eol of ['\n', '\r\n']) {
            const text = ['{', '  "mcp": {', '    // "saved": { "type": "remote", "url": "http://x" },', '',
                '    "alias": { "type": "remote", "url": "http://localhost:3001/mcp" },',
                '    "mine": { "type": "remote", "url": "http://localhost:3001/mcp" } // last', '  }', '}', ''].join(eol);
            fs.writeFileSync(file, text);
            assert.strictEqual(await rewriteJsonFile(file, (config) => {
                Reflect.deleteProperty(config.mcp as Record<string, unknown>, 'alias');
                return true;
            }), 'written');
            const back = fs.readFileSync(file, 'utf8');
            assert.ok(back.includes('// "saved"') && back.includes('// last'), back);
            assert.ok(!back.includes('alias'), back);
            assert.deepStrictEqual(parseJsonObject(back)?.config, { mcp: { mine: { type: 'remote', url: 'http://localhost:3001/mcp' } } });
        }
    });

    test('a commented file the path edit cannot place is written by the edit of the whole table, as before', async () => {
        const cases: Array<[string, (config: Record<string, unknown>) => void, unknown]> = [
            // Our key twice, the first null: the path edit throws on the first; the effective entry moves.
            ['/*c*/{"mcp":{"mine":null,"mine":{"type":"remote","url":"http://localhost:3001/mcp"}}}',
                (config) => { ((config.mcp as Record<string, unknown>).mine as Record<string, unknown>).url = 'http://localhost:4555/mcp'; },
                { mcp: { mine: { type: 'remote', url: 'http://localhost:4555/mcp' } } }],
            // A server named like an inherited property, removed.
            ['/*c*/{"mcp":{"constructor":{"type":"remote","url":"http://localhost:3001/mcp"}}}',
                (config) => { const mcp = config.mcp as Record<string, unknown>; Reflect.deleteProperty(mcp, 'constructor'); mcp.mine = { url: 'y' }; },
                { mcp: { mine: { url: 'y' } } }],
        ];
        for (const [text, change, intended] of cases) {
            fs.writeFileSync(file, text);
            const outcome = await rewriteJsonFile(file, (config) => { change(config); return true; });
            assert.strictEqual(outcome, 'written', text);
            assert.deepStrictEqual(parseJsonObject(fs.readFileSync(file, 'utf8'))?.config, intended, text);
        }
    });

    test('a strict JSON file is written whole as before', async () => {
        fs.writeFileSync(file, '{"mcp":{"a":{"url":"x"}},"z":1}');
        assert.strictEqual(await rewriteJsonFile(file, (config) => {
            (config.mcp as Record<string, unknown>).b = { url: 'y' };
            return true;
        }), 'written');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({ mcp: { a: { url: 'x' }, b: { url: 'y' } }, z: 1 }, null, 2));
    });

    test('without comments allowed, a commented file is not touched and a strict one is written as before (m08-7)', async () => {
        const commented = '// note\n{ "mcpServers": {} }\n';
        fs.writeFileSync(file, commented);
        const mutate = (config: Record<string, unknown>): boolean => {
            (config.mcpServers as Record<string, unknown>).mine = { url: 'y' };
            return true;
        };
        assert.strictEqual(parseJsonObject(commented, false), undefined);
        assert.strictEqual(await rewriteJsonFile(file, mutate, { allowComments: false }), 'unparseable');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), commented);
        fs.writeFileSync(file, '{ "mcpServers": {} }');
        assert.strictEqual(await rewriteJsonFile(file, mutate, { allowComments: false }), 'written');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({ mcpServers: { mine: { url: 'y' } } }, null, 2));
        fs.writeFileSync(file, commented);
        assert.strictEqual(await rewriteJsonFile(file, mutate), 'written', 'allowed when not said otherwise, as before');
        // Trailing commas only: written back whole as strict JSON, which a strict reader takes.
        fs.writeFileSync(file, '{"mcpServers":{"other":{"command":"node"},}}');
        assert.strictEqual(await rewriteJsonFile(file, mutate, { allowComments: false }), 'written');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({ mcpServers: { other: { command: 'node' }, mine: { url: 'y' } } }, null, 2));
        assert.strictEqual(parseJsonObject('{"a":1,}', false)?.commented, false);
        assert.strictEqual(parseJsonObject('{"a":1 /* c */}', false), undefined);
    });

    test('a file that is neither JSON nor JSON with comments is not touched', async () => {
        fs.writeFileSync(file, '{ "a": ');
        assert.strictEqual(await rewriteJsonFile(file, () => true), 'unparseable');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ "a": ');
    });

    test('an unchanged file is not rewritten at all', async () => {
        const before = fs.statSync(file).mtimeMs;
        await new Promise(r => setTimeout(r, 20));
        assert.strictEqual(await rewriteJsonFile(file, () => false), 'unchanged');
        assert.strictEqual(fs.statSync(file).mtimeMs, before);
    });

    test('a concurrent writer between read and write is noticed, and the update lands on their content', async () => {
        let calls = 0;
        const outcome = await rewriteJsonFile(file, async (config) => {
            calls++;
            if (calls === 1) {
                // Someone else (Claude Code) rewrites the file while we are mutating our copy.
                const theirs = JSON.parse(fs.readFileSync(file, 'utf8'));
                theirs.history.push(4);
                writeFileAtomicSync(file, JSON.stringify(theirs));
            }
            (config.mcpServers as Record<string, unknown>).mine = { url: 'y' };
            return true;
        });
        assert.strictEqual(outcome, 'written');
        assert.strictEqual(calls, 2, 'retried on the new content');
        const back = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepStrictEqual(back.history, [1, 2, 3, 4], 'their change survives');
        assert.deepStrictEqual(back.mcpServers.mine, { url: 'y' }, 'and so does ours');
    });

    test('an unparseable or non-object file is never overwritten', async () => {
        fs.writeFileSync(file, '{"history": [1,');
        assert.strictEqual(await rewriteJsonFile(file, () => true), 'unparseable');
        assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"history": [1,');
        fs.writeFileSync(file, '[1, 2]');
        assert.strictEqual(await rewriteJsonFile(file, () => true), 'unparseable');
    });

    test('a file that keeps changing underneath is given up on', async () => {
        await assert.rejects(rewriteJsonFile(file, async () => {
            await writeFileAtomic(file, JSON.stringify({ history: [Math.random()] }));
            return true;
        }, { attempts: 3 }), /changed underneath the write 3 times/);
    });
});
