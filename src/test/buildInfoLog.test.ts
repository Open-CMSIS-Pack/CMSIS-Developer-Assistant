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
 * Build log reader over `build-failed.log` (two cbuild contexts: armclang
 * new and legacy diagnostics, GNU as, GCC, GNU ld, armlink, CMake, cbuild
 * and ninja lines, modelled on a real `cbuild` run) and `build-ok.log`.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { looksLikeBuildLog, parseBuildLog, readBuildLog, shortPath } from '../core/buildInfo/buildLog';
import { resultLogHeader } from '../core/buildResult';
import { BUILDINFO_FIXTURES } from './buildInfoElf.test';

suite('buildInfo/buildLog', () => {
    test('ninja\'s own error line is an error with the missing file (FRDM-MCXA156 run, 2026-11-17)', () => {
        const summary = parseBuildLog([
            'CMake 4.2.1 or newer is recommended for CMSIS-Toolbox. You are using CMake 3.31.5.',
            "ninja: error: '/ws/sds_recordings/p3t1755_avg.5.sds', needed by '/ws/HelloExecutorch/model/src/model_pte.h', missing and no known rule to make it",
        ].join('\n'), 'build.log');
        assert.strictEqual(summary.errors, 1);
        assert.strictEqual(summary.ok, false);
        // The recommendation above it is a warning of its own (#140), no error.
        const [recommended, d] = summary.diagnostics;
        assert.deepStrictEqual([recommended.severity, recommended.code, summary.warnings], ['warning', 'tool-version', 1]);
        assert.strictEqual(d.tool, 'ninja');
        assert.strictEqual(d.file, '/ws/sds_recordings/p3t1755_avg.5.sds');
        assert.match(d.message, /^missing and no known rule to make it \(needed by .*model_pte\.h\)$/);
    });

    test('a failed cbuild run: contexts, status, folded diagnostics of every tool', () => {
        const s = readBuildLog(path.join(BUILDINFO_FIXTURES, 'build-failed.log'));
        assert.deepStrictEqual(s.contexts, ['Blinky.Debug+NUCLEO-F756ZG', 'Blinky.Debug+FVP']);
        assert.strictEqual(s.compilerLine, 'GCC V13.3.1');
        assert.strictEqual(s.status, 'Build summary: 0 succeeded, 2 failed - Time Elapsed: 00:00:04');
        assert.strictEqual(s.ok, false);
        assert.deepStrictEqual(s.failedSteps, ['…/dev/Blinky/main.o', 'Blinky.elf']);
        const d = (pred: (x: typeof s.diagnostics[number]) => boolean) => s.diagnostics.find(pred);
        // armclang, new style; the repeated warning is folded.
        assert.deepStrictEqual(pick(d(x => x.line === 12)!), ['error', '/Users/dev/Blinky/main.c', 12, 10, undefined, 'expected "FILENAME" or <FILENAME>', 'compiler', 7, 1]);
        assert.deepStrictEqual(pick(d(x => x.message === "unused variable 'tmp'")!), ['warning', '/Users/dev/Blinky/main.c', 30, 5, '-Wunused-variable', "unused variable 'tmp'", 'compiler', 10, 2]);
        assert.deepStrictEqual(pick(d(x => !!x.file?.endsWith('RTE_Device.h'))!), ['warning', '/Users/dev/Blinky/RTE/Device/STM32F756ZGTx/RTE_Device.h', 44, 2, '-W#warnings', '"RTE_USART3 not configured"', 'compiler', 14, 1]);
        // armclang legacy style with #codes, GNU as, GCC with note.
        assert.deepStrictEqual(pick(d(x => x.code === '#223-D')!), ['warning', '/Users/dev/Blinky/legacy.c', 17, undefined, '#223-D', 'function "old_api" declared implicitly', 'compiler', 22, 1]);
        assert.deepStrictEqual(pick(d(x => x.code === '#20')!), ['error', '/Users/dev/Blinky/legacy.c', 25, 9, '#20', 'identifier "undefined_thing" is undefined', 'compiler', 25, 1]);
        assert.deepStrictEqual(pick(d(x => x.file === 'startup_stm32f756xx.S')!), ['error', 'startup_stm32f756xx.S', 88, undefined, undefined, "bad instruction `movs r0,#0'", 'compiler', 27, 1]);
        assert.deepStrictEqual(pick(d(x => x.code === '-Wimplicit-function-declaration')!), ['warning', '/Users/dev/Blinky/main.c', 41, 12, '-Wimplicit-function-declaration', "implicit declaration of function 'vioSetSignal'", 'compiler', 36, 1]);
        assert.deepStrictEqual(pick(d(x => x.message.startsWith("'vioLED0' undeclared"))!), ['error', '/Users/dev/Blinky/main.c', 41, 25, undefined, "'vioLED0' undeclared (first use in this function)", 'compiler', 39, 1]);
        assert.strictEqual(d(x => x.severity === 'note')!.message, 'each undeclared identifier is reported only once for each function it appears in');
        // GNU ld, armlink, CMake, cbuild.
        assert.deepStrictEqual(pick(d(x => x.message.startsWith('undefined reference'))!), ['error', '/Users/dev/Blinky/main.c', 41, undefined, undefined, "undefined reference to `vioSetSignal'", 'linker', 43, 1]);
        assert.deepStrictEqual(pick(d(x => x.message.startsWith('region'))!), ['error', undefined, undefined, undefined, undefined, "region `FLASH' overflowed by 1234 bytes", 'linker', 44, 1]);
        assert.ok(!s.diagnostics.some(x => x.message.includes('ld returned')));
        assert.deepStrictEqual(pick(d(x => x.code === 'L6218E')!), ['error', undefined, undefined, undefined, 'L6218E', 'Undefined symbol osKernelStart (referred from main.o).', 'linker', 47, 1]);
        assert.strictEqual(d(x => x.code === 'L6329W')!.severity, 'warning');
        assert.strictEqual(d(x => x.code === 'L6002U')!.severity, 'error');
        assert.deepStrictEqual(pick(d(x => x.tool === 'cmake')!), ['error', 'CMakeLists.txt', 12, undefined, undefined, 'Missing pack component ARM::CMSIS:CORE', 'cmake', 50, 1]);
        assert.deepStrictEqual(pick(d(x => x.code === 'csolution')!), ['error', undefined, undefined, undefined, 'csolution', 'undefined variables in Blinky.cproject.yml: $Board-Layer$', 'cbuild', 53, 1]);
        assert.deepStrictEqual(pick(d(x => x.code === 'cbuild')!), ['warning', undefined, undefined, undefined, 'cbuild', 'build of context "Blinky.Debug+FVP" skipped', 'cbuild', 54, 1]);
        assert.deepStrictEqual([s.errors, s.warnings, s.notes, s.diagnostics.length], [10, 7, 1, 17]);
    });

    test('a clean build', () => {
        const s = readBuildLog(path.join(BUILDINFO_FIXTURES, 'build-ok.log'));
        assert.strictEqual(s.ok, true);
        assert.strictEqual(s.status, 'Build summary: 1 succeeded, 0 failed - Time Elapsed: 00:00:03');
        assert.deepStrictEqual([s.errors, s.warnings, s.failedSteps.length, s.contexts.length, s.compilerLine], [0, 1, 0, 1, 'AC6 V6.24.0']);
    });

    test('status heuristics, ANSI colours, ld object-offset style, armlink final line', () => {
        const a = parseBuildLog('\x1b[1m/p/main.c:3:5: \x1b[31merror:\x1b[0m boom\n\ninfo cbuild: build finished successfully!\n', 'a.log');
        assert.deepStrictEqual([a.errors, a.diagnostics[0].file, a.diagnostics[0].message, a.status, a.ok], [1, '/p/main.c', 'boom', 'info cbuild: build finished successfully!', true]);
        const b = parseBuildLog('main.o: In function `main\':\nmain.c:(.text+0x10): undefined reference to `foo\'\n/opt/ld: app.elf section `.text\' will not fit in region `FLASH\'\n', 'b.log');
        assert.deepStrictEqual(b.diagnostics.map(d => [d.file, d.message]), [['main.c', "undefined reference to `foo'"], [undefined, "app.elf section `.text' will not fit in region `FLASH'"]]);
        assert.strictEqual(b.ok, false);
        const c = parseBuildLog('Finished: 0 information, 2 warning, 0 error and 0 fatal error messages.\n', 'c.log');
        assert.strictEqual(c.ok, true);
        const d = parseBuildLog('Finished: 0 information, 0 warning, 1 error and 0 fatal error messages.\n', 'd.log');
        assert.strictEqual(d.ok, false);
        const e = parseBuildLog('ninja: no work to do.\n', 'e.log');
        assert.strictEqual(e.ok, true);
        const f = parseBuildLog('hello world\n', 'f.log');
        assert.strictEqual(f.ok, undefined);
        const g = parseBuildLog('x.c:1:1: note: in expansion of macro FOO\nx.c:1:1: warning: w\n', 'g.log');
        assert.deepStrictEqual([g.notes, g.warnings], [0, 1]);
    });

    test('Windows paths: drive letters with either slash, spaces, CRLF; the compiler driver\'s own lines', () => {
        // A tester's assembler failure (armclang on Windows), and the forms around it.
        const s = parseBuildLog([
            '[1/3] Building ASM object CMakeFiles/Group_CubeMX.dir/D_/Test/DUT/startup_stm32f746xx.o',
            'FAILED: CMakeFiles/Group_CubeMX.dir/D_/Test/DUT/startup_stm32f746xx.o',
            'armclang: warning: argument unused during compilation: \'-MD\' [-Wunused-command-line-argument]',
            'D:\\Test\\DUT\\Board\\MDK-ARM\\startup_stm32f746xx.s:39:1: error: unknown directive',
            'D:/Test/DUT/main.c:12:5: error: use of undeclared identifier \'x\'',
            'C:\\Users\\dev one\\My Project\\main.c:10:5: warning: unused variable \'y\' [-Wunused-variable]',
            '/Users/dev/My Project/main.c:3:5: error: boom',
            '1> C:\\x\\y.c:2: note: behind a prefix',
            'D:\\x\\main.c:12: undefined reference to `foo\'',
            'C:\\My Project\\main.c:13: undefined reference to `bar\'',
            'arm-none-eabi-gcc.exe: error: unrecognized command-line option \'-mfoo\'',
            'CMake Error at D:/Test/DUT/CMakeLists.txt:12 (message):',
            '  Missing pack component',
            '',
            'ninja: build stopped: subcommand failed.',
        ].join('\r\n'), 'w.log');
        const shown = s.diagnostics.map((d) => [d.severity, d.tool, d.file, d.line, d.code, d.message]);
        assert.deepStrictEqual(shown, [
            ['warning', 'compiler', undefined, undefined, '-Wunused-command-line-argument', 'argument unused during compilation: \'-MD\''],
            ['error', 'compiler', 'D:\\Test\\DUT\\Board\\MDK-ARM\\startup_stm32f746xx.s', 39, undefined, 'unknown directive'],
            ['error', 'compiler', 'D:/Test/DUT/main.c', 12, undefined, 'use of undeclared identifier \'x\''],
            ['warning', 'compiler', 'C:\\Users\\dev one\\My Project\\main.c', 10, '-Wunused-variable', 'unused variable \'y\''],
            ['error', 'compiler', '/Users/dev/My Project/main.c', 3, undefined, 'boom'],
            ['note', 'compiler', 'C:\\x\\y.c', 2, undefined, 'behind a prefix'],
            ['error', 'linker', 'D:\\x\\main.c', 12, undefined, 'undefined reference to `foo\''],
            ['error', 'linker', 'C:\\My Project\\main.c', 13, undefined, 'undefined reference to `bar\''],
            ['error', 'compiler', undefined, undefined, undefined, 'unrecognized command-line option \'-mfoo\''],
            ['error', 'cmake', 'D:/Test/DUT/CMakeLists.txt', 12, undefined, 'Missing pack component'],
        ]);
        assert.deepStrictEqual([s.errors, s.warnings, s.notes, s.ok], [7, 2, 1, false]);
        assert.deepStrictEqual(s.failedSteps, ['…/Test/DUT/startup_stm32f746xx.o']);
    });

    test('a CMake message that continues after a blank line keeps its text: the path of a missing source file (#144)', () => {
        const s = parseBuildLog([
            'CMake Error at C:/w/SEGGER-RTT/tmp/CMakeLists.txt:91 (add_library):',
            '  Cannot find source file:',
            '',
            '    C:/Users/dev/AppData/Local/Arm/Packs/Vendor/DFP/1.0.0/Source/system.c',
            '',
            '  Tried extensions .c .C .c++ .cc .cpp .cxx .cu .mpp .m .M .mm .ixx .cppm',
            '  .ccm .cxxm .c++m .h .hh .h++ .hm .hpp .hxx .in .txx .f .F .for .f77 .f90',
            '',
            '',
            'CMake Error at C:/w/SEGGER-RTT/tmp/CMakeLists.txt:91 (add_library):',
            '  No SOURCES given to target: Group_Device',
            '',
            'CMake Warning (dev) at CMakeLists.txt:3 (project):',
            '  Policy CMP0048 is not set',
            'Call Stack (most recent call first):',
        ].join('\r\n'), 'cmake.log');
        assert.deepStrictEqual(s.diagnostics.map((d) => [d.severity, d.file, d.line, d.message]), [
            ['error', 'C:/w/SEGGER-RTT/tmp/CMakeLists.txt', 91,
                'Cannot find source file: C:/Users/dev/AppData/Local/Arm/Packs/Vendor/DFP/1.0.0/Source/system.c'],
            ['error', 'C:/w/SEGGER-RTT/tmp/CMakeLists.txt', 91, 'No SOURCES given to target: Group_Device'],
        ]);
    });

    test('csolution lines with the YAML file\'s location before " - ": Windows and POSIX paths, spaces, no line, CRLF', () => {
        // A tester's schema error (Windows), the forms the knowledge index cites, and the plain form without a location.
        const s = parseBuildLog([
            'C:/Temp/XMC4700-Blinky/snmp_agent_demo.cproject.yml:18:11 - error csolution: schema check failed, verify syntax',
            'C:/Temp/XMC4700-Blinky/snmp_agent_demo.cproject.yml:1:1 - error csolution: cproject not parsed, adding context failed',
            'C:/Temp/XMC4700-Blinky/snmp_agent_demo.cproject.yml:18:11 - error csolution: String does not match the pattern of "^([^=:]+)$".',
            '/Users/dev/AWS MQTT Demo/Demo.csolution.yml:43:7 - error csolution: unexpected instance type',
            '/.cbuild-pack.yml - error csolution: file cannot be written',
            'C:\\Users\\dev one\\Blinky\\Blinky.csolution.yml:9:3 - warning csolution: unknown key \'packs-dir\'',
            'error csolution: undefined variables in Blinky.cproject.yml: $Board-Layer$',
        ].join('\r\n'), 'csolution.log');
        const shown = s.diagnostics.map((d) => [d.severity, d.tool, d.code, d.file, d.line, d.col, d.message]);
        assert.deepStrictEqual(shown, [
            ['error', 'cbuild', 'csolution', 'C:/Temp/XMC4700-Blinky/snmp_agent_demo.cproject.yml', 18, 11, 'schema check failed, verify syntax'],
            ['error', 'cbuild', 'csolution', 'C:/Temp/XMC4700-Blinky/snmp_agent_demo.cproject.yml', 1, 1, 'cproject not parsed, adding context failed'],
            ['error', 'cbuild', 'csolution', 'C:/Temp/XMC4700-Blinky/snmp_agent_demo.cproject.yml', 18, 11, 'String does not match the pattern of "^([^=:]+)$".'],
            ['error', 'cbuild', 'csolution', '/Users/dev/AWS MQTT Demo/Demo.csolution.yml', 43, 7, 'unexpected instance type'],
            ['error', 'cbuild', 'csolution', '/.cbuild-pack.yml', undefined, undefined, 'file cannot be written'],
            ['warning', 'cbuild', 'csolution', 'C:\\Users\\dev one\\Blinky\\Blinky.csolution.yml', 9, 3, 'unknown key \'packs-dir\''],
            ['error', 'cbuild', 'csolution', undefined, undefined, undefined, 'undefined variables in Blinky.cproject.yml: $Board-Layer$'],
        ]);
        assert.deepStrictEqual([s.errors, s.warnings, s.notes, s.ok], [6, 1, 0, false]);
    });

    test('unused-argument warnings fold over a per-file operand only: two headers given by -include stay two', () => {
        const line = (option: string): string => `armclang: warning: argument unused during compilation: '${option}' [-Wunused-command-line-argument]`;
        const s = parseBuildLog([line('-include board.h'), line('-include config.h'), line('-MF a.d'), line('-MF b.d')].join('\n'), 'b.log');
        assert.deepStrictEqual(s.diagnostics.map((d) => [d.message, d.count]), [
            ['argument unused during compilation: \'-include board.h\'', 1],
            ['argument unused during compilation: \'-include config.h\'', 1],
            ['argument unused during compilation: \'-MF …\'', 2],
        ]);
    });

    test('a captured log whose cbuild exit code is not 0 is a failed build, also without a line the parser knows', () => {
        const failed = parseBuildLog(resultLogHeader('CMSIS Build', 1) + 'segmentation fault\n', 'build-Debug.log');
        assert.strictEqual(failed.ok, false);
        const plain = parseBuildLog(resultLogHeader('CMSIS Build', 0) + 'nothing to say\n', 'build-Debug.log');
        assert.strictEqual(plain.ok, undefined, 'exit 0 without a summary line says no more than before');
    });

    test('a non-zero exit code of the captured header wins over one context\'s success, also when only the tail of a large log is read', () => {
        const mixed = resultLogHeader('CMSIS Build', 1) + 'Building context: Blinky.Debug+A\nninja: no work to do.\nBuilding context: Blinky.Debug+B\nsegmentation fault\n';
        assert.strictEqual(parseBuildLog(mixed, 'build-Debug.log').ok, false, 'cbuild crashed in the second context');
        const ok = resultLogHeader('CMSIS Build', 0) + 'ninja: no work to do.\n';
        assert.strictEqual(parseBuildLog(ok, 'build-Debug.log').ok, true, 'exit 0 and a success line stay ok');

        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-buildlog-'));
        try {
            const large = path.join(dir, 'build-Debug.log');
            fs.writeFileSync(large, resultLogHeader('CMSIS Build', 1) + 'compiling a file\n'.repeat(2_000) + 'segmentation fault\n');
            assert.strictEqual(readBuildLog(large, 4_096).ok, false, 'the header is read although only the tail is parsed');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('looksLikeBuildLog and shortPath', () => {
        assert.ok(looksLikeBuildLog(path.join(BUILDINFO_FIXTURES, 'build-ok.log')));
        // One file per process: Stryker's workers run this suite side by side in one sandbox.
        const tmp = path.join(BUILDINFO_FIXTURES, '..', '..', '..', '..', 'out', `not-a-build.${process.pid}.log.tmp`);
        fs.mkdirSync(path.dirname(tmp), { recursive: true });
        fs.writeFileSync(tmp, 'serial capture 12:00:01 temperature 21.5\n');
        try { assert.ok(!looksLikeBuildLog(tmp)); } finally { fs.unlinkSync(tmp); }
        assert.strictEqual(shortPath('/Users/dev/proj/src/main.c'), '…/proj/src/main.c');
        assert.strictEqual(shortPath('main.c'), 'main.c');
    });
});

function pick(d: { severity: string; file?: string; line?: number; col?: number; code?: string; message: string; tool: string; logLine: number; count: number }) {
    return [d.severity, d.file, d.line, d.col, d.code, d.message, d.tool, d.logLine, d.count];
}
