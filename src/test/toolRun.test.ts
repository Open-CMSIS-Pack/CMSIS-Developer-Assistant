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
import { PackDocsLog } from '../core/packDocs/host';
import { Refusal, ToolError } from '../core/toolResult';
import { runTool, toolTimeoutMs } from '../core/toolRun';

suite('toolRun', () => {
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    let lines: string[];
    const log: PackDocsLog = {
        debug: (m) => lines.push(`D ${m}`), info: (m) => lines.push(`I ${m}`), warn: (m) => lines.push(`W ${m}`),
        error: (m, e) => lines.push(`E ${m} ${e instanceof Error ? e.message : e ?? ''}`),
    };
    const options = { defaultTimeoutMs: 20, timeoutNote: 'NOTE' };
    let unhandled: unknown[];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    setup(() => { lines = []; unhandled = []; process.on('unhandledRejection', onUnhandled); });
    teardown(() => { process.off('unhandledRejection', onUnhandled); });

    test('the timer answers with a timeout reply; a body that rejects after it is logged, not left unhandled', async () => {
        const result = await runTool('x', 1, {}, log, options, () => new Promise((_r, reject) => setTimeout(() => reject(new Error('late')), 40)));
        assert.deepStrictEqual(result, { text: 'x timed out after 20 ms. NOTE', status: 'timeout' });
        await sleep(80);
        assert.deepStrictEqual(unhandled, []);
        assert.ok(lines.some(l => /^D \[x #1\] finished after the timeout: late$/.test(l)), lines.join('\n'));
    });

    test('a rejection before the timer rejects with a ToolError, classified when the body threw a plain Error', async () => {
        await assert.rejects(runTool('x', 2, {}, log, options, async () => { throw new Error('boom'); }),
            (failure: unknown) => failure instanceof ToolError && failure.code === 'INTERNAL' && failure.message === 'boom');
        assert.ok(lines.some(l => /^E \[x #2\] failed after \d+ ms boom$/.test(l)), lines.join('\n'));
        assert.ok(!lines.some(l => l.includes('finished after the timeout')), lines.join('\n'));
        const typed = new ToolError('INVALID_ARGUMENT', 'no such page', 'Pass a page the document has.');
        await assert.rejects(runTool('x', 4, {}, log, options, async () => { throw typed; }), (failure: unknown) => failure === typed);
    });

    test('a Refusal is traced at info, out of the error log; any other ToolError stays an error', async () => {
        const refusal = new Refusal('INVALID_ARGUMENT', 'The knowledge index has no "x"', 'Take the id from a knowledge_search result.');
        await assert.rejects(runTool('x', 5, {}, log, options, async () => { throw refusal; }), (failure: unknown) => failure === refusal);
        assert.ok(lines.some(l => /^I \[x #5\] failed after \d+ ms: \[INVALID_ARGUMENT\] The knowledge index has no "x"$/.test(l)), lines.join('\n'));
        assert.ok(!lines.some(l => l.startsWith('E [x #5]')), lines.join('\n'));
        assert.ok(!lines.some(l => l.includes('finished after the timeout')), lines.join('\n'));
        const broken = new ToolError('INVALID_ARGUMENT', 'The knowledge index /x.db does not exist', 'Set cmsis-developer-assistant.knowledge.indexPath to a knowledge.db.');
        await assert.rejects(runTool('x', 6, {}, log, options, async () => { throw broken; }), (failure: unknown) => failure === broken);
        assert.ok(lines.some(l => /^E \[x #6\] failed after \d+ ms The knowledge index \/x\.db does not exist$/.test(l)), lines.join('\n'));
        const disabled = new ToolError('TOOL_DISABLED', 'No knowledge index is set');
        await assert.rejects(runTool('x', 7, {}, log, options, async () => { throw disabled; }), (failure: unknown) => failure === disabled);
        assert.ok(lines.some(l => /^E \[x #7\] failed after \d+ ms No knowledge index is set$/.test(l)), lines.join('\n'));
    });

    test('a result is traced with its size, and the deadline is passed to the body', async () => {
        let deadline = 0;
        const t0 = Date.now();
        const result = await runTool('x', 3, { a: 1 }, log, { ...options, defaultTimeoutMs: 5000 }, async (_log, d) => { deadline = d; return 'ok'; });
        assert.strictEqual(result, 'ok');
        assert.ok(deadline >= t0 + 5000 && deadline <= Date.now() + 5000);
        assert.ok(lines.some(l => l === 'I [x #3] → {"a":1}'), lines.join('\n'));
        assert.ok(lines.some(l => /^I \[x #3\] ← \d+ ms, 2 bytes$/.test(l)), lines.join('\n'));
    });

    test('a per-call timeout is clamped to 100 ms … 10 min', () => {
        assert.strictEqual(toolTimeoutMs({ timeoutMs: 5 }, 999), 100);
        assert.strictEqual(toolTimeoutMs({ timeoutMs: 10_000_000 }, 999), 600_000);
        assert.strictEqual(toolTimeoutMs({ timeoutMs: 250 }, 999), 250);
        assert.strictEqual(toolTimeoutMs({}, 999), 999);
    });
});
