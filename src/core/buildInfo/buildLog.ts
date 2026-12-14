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
 * Build log reader: diagnostics from GCC/Clang/armclang (`file:line:col:
 * severity: message`), the older armcc/armclang style (`"file", line N:
 * Error: #NNN: message`), armlink (`Error: L6218E: ...`), GNU ld
 * (`undefined reference to`), CMake, ninja (`FAILED:`) and cbuild/csolution
 * lines, plus the build's final status line. ANSI colour codes are stripped
 * first; identical diagnostics from several translation units are folded.
 * Paths may be Windows paths (`D:\…`, `D:/…`) and may contain spaces.
 */

import * as fs from 'fs';

export type Severity = 'error' | 'warning' | 'note';

export interface Diagnostic {
    severity: Severity;
    file?: string;
    line?: number;
    col?: number;
    /** Compiler/linker code: `L6218E`, `#20`, `-Wunused-variable`. */
    code?: string;
    message: string;
    tool: 'compiler' | 'linker' | 'cmake' | 'ninja' | 'cbuild';
    /** 1-based line in the log. */
    logLine: number;
    /** Occurrences folded into this entry. */
    count: number;
}

export interface BuildLogSummary {
    file: string;
    sizeBytes: number;
    mtimeMs: number;
    lines: number;
    errors: number;
    warnings: number;
    notes: number;
    diagnostics: Diagnostic[];
    /** ninja `FAILED:` targets, shortened. */
    failedSteps: string[];
    /** `(1/2) Building context: "..."` names. */
    contexts: string[];
    /** `Using compiler: AC6 V6.24.0` or similar. */
    compilerLine?: string;
    /** The last status line: cbuild summary, ninja stop, "build finished successfully". */
    status?: string;
    ok?: boolean;
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** The code of a tool-version recommendation (`CMake 4.2.1 or newer is recommended …`): no error of the project, a note on the environment. */
export const TOOL_VERSION_CODE = 'tool-version';

function sev(word: string): Severity {
    const w = word.toLowerCase();
    if (w.includes('error')) { return 'error'; }
    if (w.includes('warning')) { return 'warning'; }
    return 'note';
}

/** A message's trailing warning flag (`[-Wunused-variable]`) as its code, and the message without it. */
function splitWarningFlag(text: string): { code?: string; message: string } {
    const flag = text.match(/\s\[(-W[\w#=+.-]+|-Werror(?:=[\w#-]+)?)\]$/);
    return flag ? { code: flag[1], message: text.slice(0, -flag[0].length) } : { message: text };
}

function keyOf(d: Omit<Diagnostic, 'logLine' | 'count'>): string {
    return `${d.severity}|${d.file ?? ''}|${d.line ?? ''}|${d.col ?? ''}|${d.code ?? ''}|${d.message}`;
}

/** `/very/long/path/src/main.c` → `src/main.c`-ish: keep the last three path elements. */
export function shortPath(p: string): string {
    const parts = p.replace(/\\/g, '/').split('/');
    return parts.length <= 3 ? p : `…/${parts.slice(-3).join('/')}`;
}

export function parseBuildLog(text: string, file: string, stat?: { size: number; mtimeMs: number }, header?: string): BuildLogSummary {
    const lines = text.replace(ANSI, '').split(/\r?\n/);
    const summary: BuildLogSummary = {
        file, sizeBytes: stat?.size ?? Buffer.byteLength(text), mtimeMs: stat?.mtimeMs ?? 0, lines: lines.length,
        errors: 0, warnings: 0, notes: 0, diagnostics: [], failedSteps: [], contexts: [],
    };
    const seen = new Map<string, Diagnostic>();
    const push = (d: Omit<Diagnostic, 'logLine' | 'count'>, logLine: number) => {
        const key = keyOf(d);
        const prev = seen.get(key);
        if (prev) { prev.count++; return; }
        const entry: Diagnostic = { ...d, logLine, count: 1 };
        seen.set(key, entry);
        summary.diagnostics.push(entry);
    };

    // GCC / Clang / armclang (new style), also GNU as (`file.S:12: Error: ...`). A line that starts with an
    // absolute path, POSIX or Windows (`D:\…`, `D:/…`), keeps all of it, spaces included; otherwise the file is
    // the last word before `:line`, which may itself carry a drive letter.
    const gccAbsRe = /^((?:[A-Za-z]:[\\/]|\/)[^:"]*?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|note|Error|Warning|Note):\s*(.*?)\s*$/;
    const gccRe = /^(?:.*?\s)?((?:[A-Za-z]:[\\/])?[^\s:"][^:"]*?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|note|Error|Warning|Note):\s*(.*?)\s*$/;
    // armcc / armclang legacy: "file", line N: Error: #NNN: msg  |  "file", line N (column M): Warning: #NNN-D: msg
    const armOldRe = /^"([^"]+)", line (\d+)(?: \(column (\d+)\))?:\s*(Error|Warning|Fatal error|Remark|Info):\s*(#[\w-]+:)?\s*(.*?)\s*$/;
    // armlink: Error: L6218E: Undefined symbol ...  /  Warning: L6329W: ... / Fatal error: L6002U:
    const armlinkRe = /^(?:.*?:\s*)?(Error|Warning|Fatal error):\s*(L\d{4}[A-Z]):\s*(.*?)\s*$/;
    // armasm without a location: Warning: A1950W: The legacy armasm assembler is deprecated. …  (with one it is armOldRe's)
    const armasmRe = /^(Error|Warning|Fatal error):\s*(A\d{4}[A-Z]):\s*(.*?)\s*$/;
    // GNU ld: file.o: in function `x': path:12: undefined reference to `y'   /   ld: region `FLASH' overflowed by 123 bytes
    const ldUndefRe = /^(?:\S*(?:ld|ld\.lld|ld\.bfd|collect2): )?(?:((?:[A-Za-z]:[\\/]|\/)[^:]*?|\S+?):(\d+):|(\S+?):\(\S+?\+0x[0-9a-fA-F]+\):)?\s*(undefined reference to .*|multiple definition of .*|cannot find .*|.*will not fit in region .*|region [`'].*?' overflowed by .*|.* exceeds available memory .*)$/;
    // A tool's own line: `armclang: warning: argument unused …` and `arm-none-eabi-gcc.exe: error: …` come from the
    // compiler driver, `ld: …`, `collect2: …` and `armlink: …` from the linker.
    const ldGenericRe = /^(?:.*?)(arm-none-eabi-ld|ld\.lld|ld|collect2|clang(?:\+\+)?|armlink|gcc|g\+\+|armclang)(?:\.exe)?:\s*(fatal error|error|warning):\s*(.*?)\s*$/;
    const driverRe = /^(?:clang(?:\+\+)?|gcc|g\+\+|armclang)$/;
    // CMake: CMake Error at CMakeLists.txt:12 (message):  /  CMake Error at D:/x/CMakeLists.txt:12  /  CMake Error: ...
    const cmakeRe = /^CMake (Error|Warning|Deprecation Warning)(?: at ((?:[A-Za-z]:[\\/])?[^:]+):(\d+)(?: \([^)]*\))?)?:\s*(.*?)\s*$/;
    // cbuild / csolution: `error csolution: ...`, `warning cbuild: ...`, `error cbuild: ...`. An error about a YAML file
    // comes after its location and ` - `: `C:/x/Demo.csolution.yml:43:7 - error csolution: ...`, also without line and
    // column (`/.cbuild-pack.yml - error csolution: ...`). The file is absolute, POSIX or Windows, spaces included.
    const cbuildRe = /^(?:((?:[A-Za-z]:[\\/]|\/)[^:"]*?)(?::(\d+)(?::(\d+))?)?\s+-\s+)?(error|warning|info)\s+(csolution|cbuild|cpackget|cbuild2cmake|cbuildgen):\s*(.*?)\s*$/;
    // A tool older than CMSIS-Toolbox recommends, printed by a build that succeeds (#140):
    // `CMake 4.2.1 or newer is recommended for CMSIS-Toolbox. You are using CMake 3.31.12.`
    const toolVersionRe = /^(\S(?:.*?\S)?) \d[\w.+-]* or newer is recommended for .+?\. You are using \1 \d[\w.+-]*\.?$/;
    // The dependency-file options armclang ignores when it assembles differ only in their file: one warning per option.
    // Only those: another option's operand (-include board.h) says which one it is, and stays.
    const unusedArgumentRe = /^(argument unused during compilation: '-(?:MT|MF|MQ|o)) [^']+'$/;
    const ninjaFailedRe = /^FAILED:\s*(?:\[code=\d+\]\s*)?(.*?)\s*$/;
    // ninja's own: `ninja: error: 'x.sds', needed by 'y.h', missing and no known rule to make it`, `ninja: error: loading 'build.ninja': …`.
    const ninjaErrorRe = /^ninja: (error|warning): (.*?)\s*$/;
    const ninjaMissingRe = /^'([^']+)', needed by '([^']+)', (missing and no known rule to make it)$/;
    const contextRe = /^\(\d+\/\d+\) Building context:\s*"?([^"]+)"?\s*$/;
    const compilerRe = /^(?:Using compiler:\s*(.+)|Using (\S+ V[\d.]+) compiler,.*)$/;
    const statusRe = /^(Build summary: .*|.*build (?:finished successfully|failed)!?|ninja: build stopped: .*|ninja: no work to do\.|.*Build completed successfully.*|.*Build failed.*|Finished: \d+ information, \d+ warning, \d+ error and \d+ fatal error messages\.)\s*$/i;

    // A CMake message continues on indented lines, also after a blank line: `Cannot find source file:`, a blank
    // line, then the path (#144). It ends at the first line that is not indented. The list of extensions CMake
    // tried after the path is not kept.
    let pendingCMake: { d: Omit<Diagnostic, 'logLine' | 'count'>; logLine: number; closed?: boolean } | undefined;

    lines.forEach((raw, i) => {
        const line = raw.trimEnd();
        const n = i + 1;
        if (!line.trim()) {
            return;
        }
        if (pendingCMake) {
            // Message text follows on the indented lines after `CMake Error at ...:`.
            if (line.startsWith('  ')) {
                if (/^\s*Tried extensions\b/.test(line)) { pendingCMake.closed = true; }
                if (!pendingCMake.closed) { pendingCMake.d.message = `${pendingCMake.d.message} ${line.trim()}`.trim(); }
                return;
            }
            push(pendingCMake.d, pendingCMake.logLine); pendingCMake = undefined;
        }
        let m: RegExpMatchArray | null;
        if ((m = line.match(contextRe))) { summary.contexts.push(m[1]); return; }
        if ((m = line.match(compilerRe))) { summary.compilerLine = (m[1] ?? m[2]).trim(); return; }
        if ((m = line.match(ninjaFailedRe))) { summary.failedSteps.push(shortPath(m[1].split(/\s+/)[0] ?? m[1])); return; }
        if ((m = line.match(statusRe))) { summary.status = m[1].trim(); return; }
        if ((m = line.match(ninjaErrorRe))) {
            const missing = m[2].match(ninjaMissingRe);
            // The missing file is the location; the message keeps what needs it, short, so a clipped line still says why.
            push(missing
                ? { severity: sev(m[1]), file: missing[1], message: `${missing[3]} (needed by ${shortPath(missing[2])})`, tool: 'ninja' }
                : { severity: sev(m[1]), message: m[2], tool: 'ninja' }, n);
            return;
        }
        if ((m = line.match(cmakeRe))) {
            pendingCMake = { d: { severity: sev(m[1]), file: m[2], line: m[3] ? Number(m[3]) : undefined, message: m[4], tool: 'cmake' }, logLine: n };
            return;
        }
        if ((m = line.match(cbuildRe))) {
            if (m[4] === 'info') { return; }
            push({ severity: sev(m[4]), file: m[1], line: m[2] ? Number(m[2]) : undefined, col: m[3] ? Number(m[3]) : undefined, message: m[6], tool: 'cbuild', code: m[5] }, n);
            return;
        }
        if ((m = line.match(armlinkRe))) {
            push({ severity: sev(m[1]), code: m[2], message: m[3], tool: 'linker' }, n);
            return;
        }
        if ((m = line.match(armasmRe))) {
            push({ severity: sev(m[1]), code: m[2], message: m[3], tool: 'compiler' }, n);
            return;
        }
        if (toolVersionRe.test(line)) {
            push({ severity: 'warning', code: TOOL_VERSION_CODE, message: line.trim(), tool: 'cbuild' }, n);
            return;
        }
        if ((m = line.match(armOldRe))) {
            if (m[4] === 'Remark' || m[4] === 'Info') { return; }
            push({ severity: sev(m[4]), file: m[1], line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined, code: m[5]?.replace(/:$/, ''), message: m[6], tool: 'compiler' }, n);
            return;
        }
        if ((m = line.match(gccAbsRe) ?? line.match(gccRe))) {
            // `In file included from x.h:3:` has no severity and is not matched; `note:` lines that only say "in expansion of macro" are noise.
            const { code, message } = splitWarningFlag(m[5]);
            if (m[4].toLowerCase() === 'note' && /^in expansion of macro|^in definition of macro|^expanded from macro/.test(message)) { return; }
            push({ severity: sev(m[4]), file: m[1], line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined, code, message, tool: 'compiler' }, n);
            return;
        }
        if ((m = line.match(ldUndefRe))) {
            push({ severity: 'error', file: m[1] ?? m[3], line: m[2] ? Number(m[2]) : undefined, message: m[4], tool: 'linker' }, n);
            return;
        }
        if ((m = line.match(ldGenericRe))) {
            if (/ld returned \d+ exit status/.test(m[3])) { return; }
            const { code, message } = splitWarningFlag(m[3]);
            push({ severity: sev(m[2]), code, message: message.replace(unusedArgumentRe, '$1 …\''), tool: driverRe.test(m[1]) ? 'compiler' : 'linker' }, n);
            return;
        }
    });
    if (pendingCMake) { push(pendingCMake.d, pendingCMake.logLine); }

    for (const d of summary.diagnostics) {
        if (d.severity === 'error') { summary.errors += d.count; } else if (d.severity === 'warning') { summary.warnings += d.count; } else { summary.notes += d.count; }
    }
    if (summary.status) {
        const s = summary.status.toLowerCase();
        summary.ok = /successfully|no work to do|completed successfully/.test(s) ? true
            : /failed|stopped/.test(s) ? !(/\b[1-9]\d* failed\b/.test(s) || /stopped|build failed/.test(s))
            : /(\d+) error and (\d+) fatal/.test(s) ? (s.match(/(\d+) error and (\d+) fatal/)![1] === '0' && s.match(/(\d+) error and (\d+) fatal/)![2] === '0') : undefined;
    } else if (summary.errors || summary.failedSteps.length) {
        summary.ok = false;
    }
    // A log the extension captured names cbuild's exit code in its first line (resultLogHeader in buildResult.ts).
    // A non-zero one wins over what one context printed: "no work to do" there and a crash in the next is a failure.
    const exit = /^\[cmsis-developer-assistant\] Output of .* cbuild exit code (-?\d+)\.$/.exec((header ?? lines[0])?.trim() ?? '');
    if (exit && Number(exit[1]) !== 0) {
        summary.ok = false;
    }
    return summary;
}

/** How much of the start of a large log is read for its first line. */
const HEADER_BYTES = 4_096;

export function readBuildLog(file: string, maxBytes = 16 * 1024 * 1024): BuildLogSummary {
    const stat = fs.statSync(file);
    let text: string;
    let header: string | undefined;
    if (stat.size > maxBytes) {
        // Keep the tail: the failure and the summary are at the end. The first line, the captured log's header, is read apart.
        const fd = fs.openSync(file, 'r');
        try {
            const buf = Buffer.alloc(maxBytes);
            fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
            text = buf.toString('utf-8');
            const head = Buffer.alloc(Math.min(HEADER_BYTES, maxBytes));
            const read = fs.readSync(fd, head, 0, head.length, 0);
            header = head.toString('utf-8', 0, read).split(/\r?\n/)[0];
        } finally { fs.closeSync(fd); }
    } else {
        text = fs.readFileSync(file, 'utf-8');
    }
    return parseBuildLog(text, file, { size: stat.size, mtimeMs: stat.mtimeMs }, header);
}

/** Cheap check that a `.log` is a build log and not, say, a serial capture. */
export function looksLikeBuildLog(file: string, probeBytes = 64 * 1024): boolean {
    try {
        const fd = fs.openSync(file, 'r');
        try {
            const buf = Buffer.alloc(probeBytes);
            const n = fs.readSync(fd, buf, 0, probeBytes, 0);
            const head = buf.toString('utf-8', 0, n);
            return /Building context|cbuild|csolution|cmake|ninja|armclang|armlink|arm-none-eabi|clang|gcc|\berror\b|\bwarning\b|Build summary/i.test(head);
        } finally { fs.closeSync(fd); }
    } catch {
        return false;
    }
}
