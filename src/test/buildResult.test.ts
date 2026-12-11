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
import * as path from 'path';
import { parseBuildLog } from '../core/buildInfo/buildLog';
import { capturedResultOf, cleanBuildOutput, isResultLogOf, RESULT_OUTPUT_CUT, RESULT_OUTPUT_MAX_CHARS, resultLogHeader, resultLogPath } from '../core/buildResult';

/**
 * The result CMSIS Solution captures for a build task (#140), over output
 * captured from CMSIS Solution 1.72.1-115 on 2026-11-18 (a micro:bit Blinky
 * built with AC6 6.24.0, paths shortened): its shape, the terminal text as
 * the lines of a log, and what the log parser finds in it.
 */

const FIXTURES = path.resolve(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'buildresult');
const captured = (name: string): string => fs.readFileSync(path.join(FIXTURES, `${name}.txt`), 'utf8');

suite('captured build result (#140)', () => {
    test('a result is an object with the output as text and an exit code that is a number or absent', () => {
        assert.deepStrictEqual(capturedResultOf({ exitCode: 0, output: 'x' }), { exitCode: 0, output: 'x' });
        assert.deepStrictEqual(capturedResultOf({ exitCode: -3, output: '' }), { exitCode: -3, output: '' });
        assert.deepStrictEqual(capturedResultOf({ output: '^C' }), { output: '^C' }, 'a stopped or skipped build has no exit code');
        assert.deepStrictEqual(capturedResultOf({ exitCode: undefined, output: '^C' }), { output: '^C' });
        for (const none of [undefined, null, 'text', 7, {}, { exitCode: 0 }, { exitCode: '0', output: '' }, { exitCode: 0, output: 1 }]) {
            assert.strictEqual(capturedResultOf(none), undefined, JSON.stringify(none));
        }
    });

    test('the fixtures are terminal output: CR CR LF, bare CR and escape sequences', () => {
        const raw = captured('build-warning');
        assert.ok(raw.includes('\r\r\n') && raw.includes('\x1b[K\r[1/2]') && raw.includes('\x1b[0;1;35mwarning: '), 'kept byte for byte in the repository');
    });

    test('the cleaned output has plain lines: no control sequence, no CR, each state of ninja\'s progress line once', () => {
        const text = cleanBuildOutput(captured('build-warning'));
        assert.ok(!/[\x1b\r]/.test(text), 'neither ESC nor CR is left');
        assert.ok(text.endsWith('+============================================================\n'));
        const lines = text.split('\n');
        assert.ok(lines.includes('/work/Blinky/Blinky.c:43:2: warning: probe-warning-720 [-W#warnings]'), text);
        assert.ok(lines.includes('(1/1) Building context: "Blinky.Debug+microbit-v2"'));
        assert.strictEqual(lines.filter((line) => line.startsWith('[0/2] Building C object')).length, 1);
        assert.strictEqual(lines.filter((line) => line.startsWith('[1/2] Building C object')).length, 1);
        assert.strictEqual(lines.filter((line) => line.startsWith('[2/2] Linking C executable')).length, 1, 'the line ninja drew twice is there once');
        assert.ok(!text.includes('\n\n\n'), 'the blank a CR-first line leaves is not kept');
    });

    test('a line the build printed twice stays twice; only a state a bare CR redrew unchanged is dropped', () => {
        const warning = 'Warning: L6314W: No section matches pattern *(.bss.noinit).';
        for (const eol of ['\n', '\r\n', '\r\r\n']) {
            const text = cleanBuildOutput(`${warning}${eol}${warning}${eol}`);
            assert.strictEqual(text, `${warning}\n${warning}\n`, JSON.stringify(eol));
            assert.deepStrictEqual(parseBuildLog(text, 'b.log').diagnostics.map((d) => d.count), [2], JSON.stringify(eol));
        }
        assert.strictEqual(cleanBuildOutput('\r[1/2] x\x1b[K\r[1/2] x\x1b[K\r[2/2] y\x1b[K\r\r\ndone\r\n'), '[1/2] x\n[2/2] y\ndone\n');
    });

    test('a blank line stays one, and an empty output stays empty', () => {
        assert.strictEqual(cleanBuildOutput('a\r\n\r\nb\r\r\n'), 'a\n\nb\n');
        assert.strictEqual(cleanBuildOutput('\r[1/2] x\x1b[K\r[2/2] y\x1b[K\r\r\ndone'), '[1/2] x\n[2/2] y\ndone\n');
        assert.strictEqual(cleanBuildOutput(''), '');
        assert.strictEqual(cleanBuildOutput('\r\n\r\n'), '');
    });

    test('sequences a Windows pseudoconsole adds are removed like colours: cursor, clear, window title (synthetic, not captured)', () => {
        const conpty = '\x1b[?25l\x1b[2J\x1b[H\x1b]0;cbuild\x07(1/1) Building context: "App.Debug+T"\r\n\x1b[?25hC:\\w\\main.c:3:5: \x1b[31merror: \x1b[0mboom\r\n';
        assert.strictEqual(cleanBuildOutput(conpty), '(1/1) Building context: "App.Debug+T"\nC:\\w\\main.c:3:5: error: boom\n');
    });

    test('of an output longer than 16 MB the end is kept, from the start of a line, and the first line says so', () => {
        const line = `${'x'.repeat(1023)}\n`;
        const long = `first line\n${line.repeat(RESULT_OUTPUT_MAX_CHARS / line.length + 8)}error csolution: the last line\n`;
        const text = cleanBuildOutput(long);
        assert.ok(text.startsWith(`${RESULT_OUTPUT_CUT}\nx`), text.slice(0, 120));
        assert.ok(text.endsWith('\nerror csolution: the last line\n'));
        assert.ok(text.length <= RESULT_OUTPUT_MAX_CHARS + RESULT_OUTPUT_CUT.length + 1 && !text.includes('first line'));
    });

    test('a stopped build ends in ^C, with Stop Build\'s line when CMSIS Solution stopped it', () => {
        assert.ok(cleanBuildOutput(captured('rebuild-stopped-terminate')).endsWith('\n^C\n'));
        assert.ok(cleanBuildOutput(captured('rebuild-stopped-command')).endsWith('\n^C\n🟥 Build cancelled by user\n'));
    });

    test('the log parser reads the cleaned output of each kind of build', () => {
        const parsed = (name: string) => parseBuildLog(cleanBuildOutput(captured(name)), `${name}.log`);
        const shown = (name: string) => parsed(name).diagnostics.map((d) => `${d.severity} ${d.tool} ${d.code ?? '-'} ${d.message.slice(0, 44)} x${d.count}`);

        const warning = parsed('build-warning');
        assert.deepStrictEqual([warning.errors, warning.warnings, warning.ok, warning.status],
            [0, 2, true, 'Build summary: 1 succeeded, 0 failed - Time Elapsed: 00:00:00']);
        assert.deepStrictEqual(warning.diagnostics.map((d) => [d.severity, d.tool, d.file, d.line, d.code, d.message]).slice(1), [
            ['warning', 'compiler', '/work/Blinky/Blinky.c', 43, '-W#warnings', 'probe-warning-720'],
        ]);

        const rebuilt = parsed('rebuild-ok');
        assert.deepStrictEqual([rebuilt.errors, rebuilt.warnings, rebuilt.ok], [0, 5, true]);
        assert.deepStrictEqual(shown('rebuild-ok').slice(1), [
            'warning compiler -Wunused-command-line-argument argument unused during compilation: \'-MD\' x1',
            'warning compiler -Wunused-command-line-argument argument unused during compilation: \'-MT …\' x1',
            'warning compiler -Wunused-command-line-argument argument unused during compilation: \'-MF …\' x1',
            'warning compiler A1950W The legacy armasm assembler is deprecated. C x1',
        ], 'the dependency-file options without their file, and armasm\'s own warning');

        const failed = parsed('build-error');
        assert.deepStrictEqual([failed.errors, failed.ok, failed.failedSteps.length], [3, false, 2]);
        assert.strictEqual(failed.diagnostics.find((d) => d.severity === 'error')?.message, 'expected parameter declarator');

        const link = parsed('build-link-error');
        assert.deepStrictEqual(link.diagnostics.filter((d) => d.severity === 'error').map((d) => [d.tool, d.code, d.message]),
            [['linker', 'L6218E', 'Undefined symbol probe_missing (referred from Blinky.o).']]);

        assert.deepStrictEqual([parsed('build-noop').errors, parsed('build-noop').warnings, parsed('build-noop').ok], [0, 1, true]);
        assert.deepStrictEqual([parsed('clean').errors, parsed('clean').warnings, parsed('clean').status], [0, 0, undefined]);
    });

    test('a tool older than CMSIS-Toolbox recommends is a warning with the code tool-version', () => {
        const line = 'CMake 4.2.1 or newer is recommended for CMSIS-Toolbox. You are using CMake 3.31.12.';
        const summary = parseBuildLog(`${line}\n(1/1) Building context: "App.Debug+T"\n${line}\nBuild summary: 1 succeeded, 0 failed - Time Elapsed: 00:02:05\n`, 'b.log');
        assert.deepStrictEqual(summary.diagnostics.map((d) => [d.severity, d.tool, d.code, d.message, d.count]), [['warning', 'cbuild', 'tool-version', line, 2]]);
        assert.deepStrictEqual([summary.warnings, summary.errors, summary.ok], [2, 0, true]);
        assert.strictEqual(parseBuildLog('Ninja 1.12 or newer is recommended for CMSIS-Toolbox. You are using CMake 3.31.12.\n', 'b.log').diagnostics.length, 0,
            'the tool that is recommended is the tool in use');
    });

    test('an armasm line with a location stays the old-style compiler line it was', () => {
        const summary = parseBuildLog('"startup.s", line 12: Warning: A1581W: Added 2 bytes of padding at address 0x6\nError: A1163E: Unknown opcode\n', 'b.log');
        assert.deepStrictEqual(summary.diagnostics.map((d) => [d.severity, d.file, d.line, d.code, d.message]), [
            ['warning', 'startup.s', 12, undefined, 'A1581W: Added 2 bytes of padding at address 0x6'],
            ['error', undefined, undefined, 'A1163E', 'Unknown opcode'],
        ]);
    });

    test('the log is one file per target set under out/cmsis-developer-assistant, never the diagnostic re-run\'s', () => {
        assert.strictEqual(resultLogPath('CYT4BF8CDS@file-io'), 'out/cmsis-developer-assistant/build-CYT4BF8CDS@file-io.log');
        assert.strictEqual(resultLogPath('microbit-v2'), 'out/cmsis-developer-assistant/build-microbit-v2.log');
        assert.strictEqual(resultLogPath('../x y'), 'out/cmsis-developer-assistant/build-_x_y.log');
        assert.strictEqual(resultLogPath(undefined), 'out/cmsis-developer-assistant/build.log');
        assert.strictEqual(resultLogPath('diagnostic'), 'out/cmsis-developer-assistant/build-diagnostic_.log');
        assert.strictEqual(resultLogHeader('cbuild --active "" --schema', 0),
            '[cmsis-developer-assistant] Output of \'cbuild --active "" --schema\' as CMSIS Solution captured it; cbuild exit code 0.\n');
    });

    test('whose log it is: the target type\'s and its target sets\', never another type\'s; any other file is anybody\'s', () => {
        const at = (target: string | undefined): string => `/w/Blinky/${resultLogPath(target)}`;
        assert.strictEqual(isResultLogOf(at('microbit-v2'), 'microbit-v2'), true);
        assert.strictEqual(isResultLogOf(at('CYT4BF8CDS@file-io'), 'CYT4BF8CDS'), true, 'a target set of the type');
        assert.strictEqual(isResultLogOf(resultLogPath('CYT4BF8CDS@file-io'), 'cyt4bf8cds'), true, 'a relative path, and the case a file system may fold');
        assert.strictEqual(isResultLogOf(at('CYT4BF8CDS@file-io').replace(/\//g, '\\'), 'CYT4BF8CDS'), true, 'a Windows path');
        assert.strictEqual(isResultLogOf(at('microbit-v2'), 'microbit'), false, 'a type whose name only starts the same');
        assert.strictEqual(isResultLogOf(at('FVP@Debug'), 'NUCLEO-F756ZG'), false);
        assert.strictEqual(isResultLogOf(at('diagnostic'), 'diagnostic'), true);
        assert.strictEqual(isResultLogOf(at(undefined), 'FVP'), undefined, 'the log of a build whose target was unknown');
        assert.strictEqual(isResultLogOf('/w/Blinky/out/cmsis-developer-assistant/build-diagnostic.log', 'FVP'), undefined, 'the diagnostic re-run\'s');
        assert.strictEqual(isResultLogOf('/w/Blinky/out/build-FVP.log', 'NUCLEO-F756ZG'), undefined, 'a log elsewhere');
    });
});

/**
 * `cleanBuildOutput` as it was before the restoration of a pseudoconsole's
 * stream (0a0cbb28), kept here so that a test can show by comparison that
 * an output not said to be a Windows host's takes exactly that path.
 */
function baseCleanBuildOutput(output: string): string {
    const lines: string[] = [];
    let text = output;
    if (text.length > RESULT_OUTPUT_MAX_CHARS) {
        const tail = text.slice(text.length - RESULT_OUTPUT_MAX_CHARS);
        const lineStart = tail.indexOf('\n');
        text = tail.slice(lineStart + 1);
        lines.push(RESULT_OUTPUT_CUT);
    }
    for (const raw of text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').split(/\r*\n/)) {
        const states = raw.split('\r').map((state) => state.trimEnd()).filter((state) => state.length > 0);
        if (states.length === 0) {
            if (raw.length === 0) {
                lines.push('');
            }
            continue;
        }
        let previous: string | undefined;
        for (const state of states) {
            if (state !== previous) {
                lines.push(state);
            }
            previous = state;
        }
    }
    while (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/**
 * The output of a build in a Windows pseudoconsole (ConPTY), captured on
 * Windows 11 with CMSIS Solution 1.74.0 on 2026-12-07 through the
 * pseudo-terminal of its node-pty copy; the account name in every path is
 * replaced by `username`, of the same length, so that every break stays in
 * its column. The stand-in streams are a file of known lines typed at
 * 80 x 24, 81 x 24 and 120 x 30, and written in pieces at 80 x 24; the build
 * streams are a failing Blinky at 80 x 24, and a copy whose path is as long
 * as the one that returned `n.c:34:24` at 80 x 24 and 80 x 30, each with the
 * output of the same build through pipes. Captured on 2026-12-08 at
 * 41 x 30: a stand-in of 65 known lines written line by line, its CR LF
 * 30 ms after each line, and a build of such a copy with its pipe output.
 */
suite('captured build result on a Windows pseudoconsole', () => {
    /** The output as the captured result of a build on a Windows host. */
    const windows = (output: string): string => cleanBuildOutput(output, true);
    const known = (text: string): string[] => {
        const lines = text.split('\n').map((line) => line.trimEnd());
        while (lines.length > 0 && lines[lines.length - 1] === '') {
            lines.pop();
        }
        return lines;
    };
    // ninja writes its status lines differently to a terminal and to a pipe: they are compared apart.
    const NINJA_STATUS = /^\[\d+\/\d+\] /;
    const withoutStatus = (lines: string[]): string[] => lines.filter((line) => !NINJA_STATUS.test(line));
    const cleaned = (name: string): string[] => known(windows(captured(name)));
    const pipeCleaned = (name: string): string[] => known(cleanBuildOutput(captured(name)));

    test('the fixtures are the pseudoconsole stream: terminal breaks, cursor-forward spaces, a clear screen', () => {
        const raw = captured('conpty-build-longpath-80x30');
        assert.ok(raw.includes('main\x1b[30;1H\x1b[22m\n\x1b[1m\x1b[29;80Hn.c:34:24:'), 'the break inside main.c, byte for byte');
        assert.ok(raw.includes('Blinky.csolution.yml -\x1b[1C\x1b]0;') && raw.includes('\x1b[24C^'), 'spaces as cursor-forward');
        assert.ok(raw.includes('\x1b[2J\x1b[H\x1b[K\r\n'), 'a clear screen and its repaint');
    });

    test('the stand-in streams come back as the lines that were typed, at every size and when written in pieces', () => {
        const typed = known(captured('conpty-standin-lines'));
        assert.strictEqual(typed.length, 53);
        for (const name of ['conpty-standin-80x24', 'conpty-standin-81x24', 'conpty-standin-120x30', 'conpty-standin-slow-80x24']) {
            assert.deepStrictEqual(cleaned(name), typed, name);
        }
    });

    test('the build streams come back as the lines the build wrote through pipes, and each status of ninja on a line of its own', () => {
        for (const [name, pipe] of [
            ['conpty-build-80x24', 'conpty-build-pipe'],
            ['conpty-build-longpath-80x24', 'conpty-build-longpath-pipe'],
            ['conpty-build-longpath-80x30', 'conpty-build-longpath-pipe'],
        ]) {
            const lines = cleaned(name);
            assert.deepStrictEqual(withoutStatus(lines), withoutStatus(pipeCleaned(pipe)), name);
            const status = lines.filter((line) => /\[\d+\/\d+\] /.test(line));
            assert.ok(status.length >= 10, `${name}: ${status.length} status lines`);
            for (const line of status) {
                assert.match(line, /^\[\d+\/\d+\] (?:Creating|No |Performing|Building)/, `${name}: a status alone on its line`);
                assert.strictEqual(line.match(/\[\d+\/\d+\] /g)?.length, 1, `${name}: no status glued to another: ${line}`);
            }
        }
    });

    test('the log parser finds the error with its whole file name and the csolution warning of the long path', () => {
        const summary = parseBuildLog(windows(captured('conpty-build-longpath-80x30')), 'b.log');
        const errors = summary.diagnostics.filter((d) => d.severity === 'error');
        assert.strictEqual(errors.length, 1);
        assert.ok(errors[0].file?.endsWith('/Blinky/main.c'), errors[0].file);
        assert.deepStrictEqual([errors[0].line, errors[0].col, errors[0].message], [34, 24, 'expected expression before \';\' token']);
        assert.ok(summary.diagnostics.some((d) => d.severity === 'warning' && d.file?.endsWith('/Blinky.csolution.yml')
            && d.message === 'solution created for unknown tool: ARM::V2M_MPS3_SSE_300_BSP@1.5.0'), 'the warning after ` - `');
    });

    test('an output without the marks of a pseudoconsole takes the path it always took (the fixtures of #140 hold none)', () => {
        for (const name of ['build-error', 'build-link-error', 'build-noop', 'build-warning', 'clean', 'rebuild-ok', 'rebuild-stopped-command', 'rebuild-stopped-terminate']) {
            assert.ok(!/\x1b\[(?:\d*(?:;\d*)?[HC]|2J)/.test(captured(name)), name);
        }
    });

    test('a mark that does not check out is a line end: rows of another width, or no repeat (constructed)', () => {
        const row = 'x'.repeat(79);
        assert.strictEqual(windows(`\x1b[2J\x1b[H${row}\r\n\x1b[23;80Hxmore\r\n`), `${row}\nxmore\n`, '79 characters are no whole row of 80');
        assert.strictEqual(windows(`\x1b[2J\x1b[H${row}x\r\n\x1b[23;80Hymore\r\n`), `${row}x\nymore\n`, 'the next character does not repeat the last');
        assert.strictEqual(windows(`\x1b[2J\x1b[H${row}x\x1b[24;1H\nxmore\r\n`), `${row}x\nxmore\n`, 'a line of exactly 80 and one that begins with its last character');
        assert.strictEqual(windows(`\x1b[2J\x1b[H${row}x\r\n\x1b[23;80H\x1b[31mxmore\r\n`), `${row}xmore\n`, 'colour between the move and the repeat');
    });

    test('a terminal resized during a build: each break is judged by its own width (constructed; no resize was captured)', () => {
        const a = 'a'.repeat(80);
        const b = 'b'.repeat(100);
        const stream = `\x1b[2J\x1b[H${a}\r\n\x1b[23;80Ha${a}\r\n`
            + `${a}\r\n\x1b[29;100Hacut\r\n`
            + `${b}\r\n\x1b[29;100Hbjoined\r\n`;
        assert.strictEqual(windows(stream), `${a}${a}\n${a}\nacut\n${b}joined\n`, 'a line that spans the resize stays cut; one after it is joined');
    });

    test('a cursor-forward is spaces on a fresh part of a row, and keeps what a CR left there (constructed)', () => {
        assert.strictEqual(windows('\x1b[2J\x1b[Ha\x1b[3Cb\r\n'), 'a   b\n');
        assert.strictEqual(windows('\x1b[2J\x1b[Hprogress 10%\r\x1b[9C20%\r\n'), 'progress 10%\nprogress 20%\n', 'no character removed or doubled');
        assert.strictEqual(windows('\x1b[2J\x1b[Hab\r\x1b[5Cc\r\n'), 'ab\nab   c\n', 'past the old text: spaces');
        assert.strictEqual(windows('\x1b[2J\x1b[Habc\x1b[4;1H\x1b[2Cx\r\n'), 'abc\n  x\n', 'after a move to column 1 the row is not known: spaces');
    });

    test('an output of a pseudoconsole cut at 16 MB right after a break starts with the rest of that row, as before', () => {
        const long = `\x1b[2J\x1b[H${'z'.repeat(RESULT_OUTPUT_MAX_CHARS + 10)}\x1b[30;1H\n\x1b[29;80Hn.c:34:24: error: x\r\nBuild summary: 0 succeeded, 1 failed\r\n`;
        assert.strictEqual(windows(long), `${RESULT_OUTPUT_CUT}\nn.c:34:24: error: x\nBuild summary: 0 succeeded, 1 failed\n`);
    });

    test('a long run of CRs and colours in a pseudoconsole stream is read once (constructed)', () => {
        const run = `\x1b[2J\x1b[Hx${'\r\x1b[m'.repeat(1_000_000)}y\r\n`;
        assert.strictEqual(windows(run), 'x\ny\n');
    });

    test('a stopped build in a pseudoconsole still ends in ^C', () => {
        const stopped = '\x1b[2J\x1b[H[1/2] Building C object a.c.obj\x1b[4;1H[2/2] Building C object b.c.obj\x1b[4;1H^C\r\n';
        assert.strictEqual(windows(stopped), '[1/2] Building C object a.c.obj\n[2/2] Building C object b.c.obj\n^C\n');
    });

    test('at 41 columns, written line by line: right wherever the stream holds a line end; joined where the pseudoconsole sent none', () => {
        const typed = known(captured('conpty-standin-41-lines'));
        assert.strictEqual(typed.length, 65);
        // In the first screen a line of exactly 41 characters whose CR LF came 30 ms after it arrives without any
        // byte for its line end: no reader of the stream can split these, so the joined text is pinned, not a goal.
        const lost = [typed[1] + typed[2], typed[3] + typed[4], typed[5] + typed[6] + typed[7], typed[8] + typed[9]];
        assert.deepStrictEqual(cleaned('conpty-standin-41x30-line-by-line'), [typed[0], ...lost, ...typed.slice(10)]);
        assert.ok(lost.every((line) => line.startsWith('s1')), lost.join('\n'));
        // After the screen is full the same late line end comes as a break marker and then a real line end.
        for (const name of ['s2A-exact-other', 's2B-exact-same', 's2C-two-exact-1', 's2C-two-exact-2', 's2D-twice']) {
            assert.ok(typed.some((line) => line.startsWith(name)), name);
        }
    });

    test('a real build at 41 columns: every line but the one pair the pseudoconsole joined, and the error with its whole file name', () => {
        const pipe = withoutStatus(pipeCleaned('conpty-build-41-pipe'));
        const at = pipe.indexOf('Building CMake target \'Blinky.Debug+MPS3\'');
        assert.ok(at > 0 && pipe[at + 1] === 'Using compiler: GCC V13.3.1');
        const expected = [...pipe.slice(0, at), pipe[at] + pipe[at + 1], ...pipe.slice(at + 2)];
        assert.deepStrictEqual(withoutStatus(cleaned('conpty-build-41x30')), expected);
        assert.strictEqual(pipe.length - 2, 22, 'the other 22 of 24 lines are equal');
        const errors = parseBuildLog(windows(captured('conpty-build-41x30')), 'b.log').diagnostics.filter((d) => d.severity === 'error');
        assert.strictEqual(errors.length, 1);
        assert.ok(errors[0].file?.endsWith('/Blinky/main.c'), errors[0].file);
        assert.deepStrictEqual([errors[0].line, errors[0].col], [34, 24]);
    });

    test('a stream with these marks that is not the result of a Windows host is cleaned as before, character for character', () => {
        const inputs = [
            'wait\r\x1b[K\x1b[2Cerror cbuild: bad\r\n',
            '\x1b[2J\x1b[H\nok\n',
            '\x1b[2J\x1b[Hmake\r\n\x1b[2;4Herror cbuild: bad\r\n',
            `${'\x1b[1024C'.repeat(1000)}\rOK\r\n`,
            'building\r\x1b[2Kok\x1b[3C\r\n',
            '界  x\rAB\x1b[2C\x1b[K\r\n',
            '100%\r\x1b[2;1HOK\x1b[2C\x1b[K\r\n',
            'abcdef\rX\r\x1b[4C!\x1b[K\r\n',
            `${'a'.repeat(79)}n\r\n\x1b[38:2::255:0:0m\x1b[23;80Hn.c:1: error: x\r\n`,
            'Downloading\x1b[5C50%\r\nDone\r\n',
            'step 1\x1b[Hstep 2\nDone\n',
            'a\n\x1b[2J\x1b[H\n\nb\n',
            `${'q'.repeat(40)}\n\x1b[5;40Hqrest\n`,
            '\x1b[2J\x1b[H[1/2] a\x1b[4;1H^C\r\n',
        ];
        const fixtures = ['conpty-standin-80x24', 'conpty-standin-81x24', 'conpty-standin-120x30', 'conpty-standin-slow-80x24',
            'conpty-build-80x24', 'conpty-build-longpath-80x24', 'conpty-build-longpath-80x30', 'conpty-standin-41x30-line-by-line', 'conpty-build-41x30'].map(captured);
        for (const input of [...inputs, ...fixtures]) {
            assert.strictEqual(cleanBuildOutput(input), baseCleanBuildOutput(input), JSON.stringify(input.slice(0, 80)));
            assert.strictEqual(cleanBuildOutput(input, false), baseCleanBuildOutput(input));
        }
        assert.strictEqual(cleanBuildOutput('wait\r\x1b[K\x1b[2Cerror cbuild: bad\r\n'), 'wait\nerror cbuild: bad\n');
        assert.strictEqual(parseBuildLog(cleanBuildOutput('wait\r\x1b[K\x1b[2Cerror cbuild: bad\r\n'), 'b.log').errors, 1);
    });

    test('an erase of the row, or an absolute move, forgets the text a CR left there (constructed)', () => {
        assert.strictEqual(windows('\x1b[2J\x1b[Hbuilding\r\x1b[2Kok\x1b[3C\r\n'), 'building\nok\n');
        assert.strictEqual(windows('\x1b[2J\x1b[H100%\r\x1b[2;1HOK\x1b[2C\x1b[K\r\n'), '100%\nOK\n');
        assert.strictEqual(windows('\x1b[2J\x1b[Habcd\r\x1b[1Kxy\x1b[2Cz\r\n'), 'abcd\nxy  z\n');
        assert.strictEqual(windows('\x1b[2J\x1b[Habcd\r\x1b[3;7Hxy\x1b[2Cz\r\n'), 'abcd\nxy  z\n');
    });

    test('cursor-forwards never take a row beyond the widest screen, and a million of them end quickly (constructed)', () => {
        const started = Date.now();
        assert.strictEqual(windows(`${'\x1b[1024C'.repeat(1_000_000)}\rOK\r\n`), 'OK\n');
        assert.ok(Date.now() - started < 5_000, `${Date.now() - started} ms`);
        assert.strictEqual(windows(`\x1b[2J\x1b[Hx${'\x1b[1024C'.repeat(3)}y\r\n`), `x${' '.repeat(1023)}y\n`, 'the row ends at column 1024');
    });

    test('a colour with colon sub-parameters between a break and its repeat is no text (constructed)', () => {
        const row = `${'a'.repeat(79)}n`;
        assert.strictEqual(windows(`\x1b[2J\x1b[H${row}\r\n\x1b[38:2::255:0:0m\x1b[23;80Hn.c:1: error: x\r\n`), `${row}.c:1: error: x\n`);
    });

    test('a character of two UTF-16 units before a break leaves the line cut, never joined (constructed)', () => {
        const row = `${'a'.repeat(78)}😀`;
        assert.strictEqual(windows(`\x1b[2J\x1b[H${row}\r\n\x1b[23;80H😀rest\r\n`), `${row}\n😀rest\n`);
    });
});
