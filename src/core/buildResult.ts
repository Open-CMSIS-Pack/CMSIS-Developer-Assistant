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
 * The result CMSIS Solution captures for a build task (#140): cbuild's exit
 * code and everything the task wrote to its terminal, which API version 3
 * hands out as `getBuildResult(execution)`. With it a build needs no check
 * of its images and no second run of cbuild: the exit code is cbuild's own,
 * and the output is the original one, warnings of a successful build
 * included.
 *
 * This module holds what needs no editor: the shape of the result, the
 * terminal text turned into the lines of a log, and where that log goes.
 * `src/cmsisBuildDiagnosis.ts` asks for the result and makes the job's
 * diagnosis from it.
 *
 * Measured on CMSIS Solution 1.72.1-115 (2026-11-18): the result settles
 * with the task's end event; cbuild's own lines end in CR LF, those of the
 * tools under it in CR CR LF; ninja redraws its progress line with a bare CR
 * and `ESC[K`; compilers colour their diagnostics. A stopped build has no
 * exit code and ends in `^C`.
 *
 * Measured on Windows 11 with CMSIS Solution 1.74.0 (2026-12-07), through
 * the pseudo-terminal of its node-pty copy at 80 x 24, 81 x 24, 80 x 30 and
 * 120 x 30: the pseudoconsole (ConPTY) does not pass the tools' bytes on,
 * it sends what its screen shows. A line longer than the screen is wide
 * runs on without a break byte while the screen fills; once the cursor is on
 * the bottom row, each break the terminal made is a line feed, a move to
 * the last column of the row above (`ESC[{rows-1};{cols}H`) and that row's
 * last character drawn again. A line end a tool wrote has no such move
 * after it. Some spaces arrive as a cursor-forward (`ESC[1C`, `ESC[24C`).
 * A clear screen (`ESC[2J`) is followed by a repaint of blank rows; ninja
 * redraws its status row with a move to column 1 (`ESC[H`, `ESC[4;1H`).
 * Trailing spaces cannot be recovered: ConPTY drops them, and pads a line
 * one short of the width with a space. Nor can one line end (measured at
 * 41 columns on 2026-12-08): a line exactly as wide as the terminal whose
 * line end arrives after ConPTY has drawn the line, while the screen is not
 * yet full, comes without any byte for that line end, and stays joined to
 * the next line (cbuild's `cmake -E cmake_echo_color` and the next
 * `cmake -E echo` are two processes, 30 ms apart). No reader of the stream
 * can tell the two lines apart; the cleaning of before joined them too. `restoreConptyLines` turns such a
 * stream back into the tools' lines, only when the caller says the output is
 * the captured result of a build on a Windows host and the stream holds one
 * of these marks. The content alone cannot say it: a progress display on
 * Linux or macOS moves the cursor as well. The extension and CMSIS Solution
 * run in the same extension host, so the host's platform is the
 * pseudo-terminal's.
 *
 * Pure: no vscode.
 */

/** What `getBuildResult` answers, as far as this extension reads it. */
export interface CapturedBuildResult {
    /** The runner's exit code: cbuild's, or a negative toolbox error. Absent for a build that was skipped or stopped. */
    exitCode?: number;
    /** The task's terminal output, in order, formatting included. */
    output: string;
}

/** How long a captured result may take to settle after its task ended, before the build is checked the old way. */
export const RESULT_FENCE_MS = 10_000;

/** What is read of a captured output, the end of it, as `readBuildLog` reads a log: the failure and the summary are there. */
export const RESULT_OUTPUT_MAX_CHARS = 16 * 1024 * 1024;

/** The first line of an output whose beginning was left out. */
export const RESULT_OUTPUT_CUT = '[cmsis-developer-assistant] The output was longer than 16 MB: its beginning is left out.';

/** The folder of the logs this extension writes, under the solution's folder; with forward slashes on every platform. */
export const RESULT_LOG_FOLDER = 'out/cmsis-developer-assistant';

/** CSI sequences (colours, `ESC[K`) and OSC sequences (titles, shell integration). */
const CONTROL_SEQUENCES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** The marks of a Windows pseudoconsole in a build's output, which no captured build of another terminal holds: a cursor position, a cursor forward, a clear screen. */
const CONPTY_MARK = /\x1b\[(?:\d*(?:;\d*)?[HC]|2J)/;

/** One item of a pseudoconsole stream: a CSI sequence with its parameters and final byte, an OSC sequence, a CR, a LF. */
const CONPTY_ITEM = /\x1b\[([0-?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\r|\n/g;

/** A sequence that neither moves the cursor nor draws: colour (sub-parameters after colons included), a private mode (cursor shown or hidden), a title. */
const NO_TEXT = String.raw`(?:\x1b\[[0-9;:]*m|\x1b\[\?[0-9;]*[hl]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))`;

/** One sequence without text, from where it is tried; runs are read one at a time, never by a repeated pattern, whose backtracking a long run would overflow. */
const NO_TEXT_AT = new RegExp(NO_TEXT, 'y');

/** The same, or a CR: in a run of these, a LF after it makes the run the rest of a line end. */
const NO_TEXT_OR_CR_AT = new RegExp(String.raw`${NO_TEXT}|\r`, 'y');

/** The move of a terminal break, from where it is tried: to a row and a column. */
const BREAK_MOVE_AT = /\x1b\[\d+;(\d+)H/y;

/** No screen is wider: a cursor-forward never takes a row beyond this column. */
const MAX_COLUMNS = 1024;

/**
 * The lines a pseudoconsole stream (see the module comment) holds, in the
 * form `cleanBuildOutput` reads from any terminal: a LF ends a line, a CR
 * separates the states of a redrawn line. A line feed followed by a move to
 * column c > 1 and a repeat of the last character joins two rows only when
 * the line so far is a whole number of c-wide rows and the repeat matches;
 * any other line feed ends the line, which is then cut as without this
 * function. Each marker is judged by its own column
 * count, so that a terminal resized during a build is read by the same
 * rule: a line that spans the resize fails the check and stays cut.
 * Every CSI and OSC sequence is read here; only text, CRs and LFs come out.
 */
function restoreConptyLines(stream: string): string {
    const out: string[] = [];
    let pieces: string[] = [];
    let length = 0;
    let last = '';
    let visible = false;
    // The text a bare CR left on its row, which a cursor-forward then moves over rather than blanks.
    let under = '';
    // After a clear screen, until text shows: the blank rows of a repaint, no lines of a tool.
    let repaint = false;
    // The column count of the last terminal break, to know where the line's last row starts.
    let columns = 0;
    // What cursor-forwards may still write in all: no more than the stream is long plus one row, so that
    // work and memory stay within a small multiple of the input however the moves are repeated.
    let forwardBudget = stream.length + MAX_COLUMNS;

    // Length and last character are kept apart, so that no work per character grows with the line.
    const write = (text: string): void => {
        if (text.length === 0) {
            return;
        }
        pieces.push(text);
        length += text.length;
        last = text[text.length - 1];
        if (!visible && /\S/.test(text)) {
            visible = true;
            repaint = false;
        }
    };
    const take = (): string => {
        const text = pieces.join('');
        pieces = [];
        length = 0;
        last = '';
        visible = false;
        return text;
    };
    // A redraw from column 1: the line so far is one state, the next one starts on the same row.
    const redraw = (fromCarriageReturn: boolean): void => {
        if (length === 0) {
            // An absolute move leaves the row a CR saw: its text is no longer under the cursor.
            if (!fromCarriageReturn) {
                under = '';
            }
            return;
        }
        const rowStart = columns > 0 ? Math.floor((length - 1) / columns) * columns : 0;
        const text = take();
        under = fromCarriageReturn ? text.slice(rowStart) : '';
        out.push(text, '\r');
    };
    // Where the run of what `item` matches, from `at`, ends.
    const endOfRun = (item: RegExp, at: number): number => {
        let end = at;
        item.lastIndex = end;
        while (item.test(stream)) {
            end = item.lastIndex;
        }
        return end;
    };
    // A line feed at `at`: a terminal break, after which reading goes on past the repeat, or a line end.
    const lineFeed = (at: number): number => {
        BREAK_MOVE_AT.lastIndex = endOfRun(NO_TEXT_AT, at);
        const move = BREAK_MOVE_AT.exec(stream);
        if (move) {
            const count = Number(move[1]);
            const repeat = endOfRun(NO_TEXT_AT, BREAK_MOVE_AT.lastIndex);
            const next = stream[repeat];
            if (count > 1 && length > 0 && length % count === 0 && next === last && next !== '\x1b') {
                columns = count;
                under = '';
                return repeat + 1;
            }
        }
        const shown = visible;
        const text = take();
        under = '';
        if (shown || !repaint) {
            out.push(text, '\n');
        }
        return at;
    };

    let from = 0;
    CONPTY_ITEM.lastIndex = 0;
    for (let item = CONPTY_ITEM.exec(stream); item !== null; item = CONPTY_ITEM.exec(stream)) {
        write(stream.slice(from, item.index));
        from = CONPTY_ITEM.lastIndex;
        const [sequence, parameters, final] = item;
        if (sequence === '\n') {
            from = lineFeed(from);
            CONPTY_ITEM.lastIndex = from;
        } else if (sequence === '\r') {
            // A CR before a LF ends the line with it; any other starts a redraw of its row. Reading goes on after
            // the run without text, so that no run is read twice: it draws nothing, and its CRs redraw an empty line.
            const end = endOfRun(NO_TEXT_OR_CR_AT, from);
            if (stream[end] === '\n') {
                from = lineFeed(end + 1);
            } else {
                redraw(true);
                from = end;
            }
            CONPTY_ITEM.lastIndex = from;
        } else if (final === 'H' && parameters !== undefined && /^\d*(?:;\d*)?$/.test(parameters)) {
            // Column 1 before a line feed is the bottom row the feed scrolls; elsewhere it starts a redraw.
            // A move to another column (seen once, before a line end) is left out, as without this function.
            const column = Number(parameters.split(';')[1] ?? '1') || 1;
            if (column !== 1) {
                under = '';
            } else {
                const end = endOfRun(NO_TEXT_OR_CR_AT, from);
                if (stream[end] !== '\n') {
                    redraw(false);
                }
                from = end;
                CONPTY_ITEM.lastIndex = from;
            }
        } else if (final === 'C' && parameters !== undefined && /^\d*$/.test(parameters)) {
            // Spaces on a fresh part of the row; over text a CR left there, that text, each character once.
            const rowStart = columns > 0 ? Math.floor(length / columns) * columns : 0;
            const count = Math.min(Number(parameters) || 1, Math.max(0, MAX_COLUMNS - (length - rowStart)), forwardBudget);
            forwardBudget -= count;
            const over = under.slice(length, length + count);
            write(over + ' '.repeat(count - over.length));
        } else if (final === 'K' && (parameters === '' || parameters === '0')) {
            under = under.slice(0, length);
        } else if (final === 'K' && (parameters === '1' || parameters === '2')) {
            // An erase of the row's start or of the whole row: what a CR left there is gone.
            under = '';
        } else if (final === 'J' && parameters === '2') {
            const shown = visible;
            const text = take();
            if (shown) {
                out.push(text, '\n');
            }
            under = '';
            repaint = true;
        }
    }
    write(stream.slice(from));
    out.push(take());
    return out.join('');
}

/** `value` as a captured result; undefined when it is none: no text, or an exit code that is no number. */
export function capturedResultOf(value: unknown): CapturedBuildResult | undefined {
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }
    const { exitCode, output } = value as { exitCode?: unknown; output?: unknown };
    if (typeof output !== 'string' || (exitCode !== undefined && typeof exitCode !== 'number')) {
        return undefined;
    }
    return exitCode === undefined ? { output } : { exitCode, output };
}

/**
 * The terminal output of a build as the lines of a log: control sequences
 * removed, every line ending a plain LF, and each state of a line that a
 * bare CR redrew (ninja's progress) on a line of its own, without the states
 * it redrew unchanged. A line the build printed twice, each ended by a line
 * feed, stays twice: the count of a diagnostic is read from the log. When
 * `windowsPseudoconsole` says the output is a Windows pseudoconsole's (the
 * captured result of a build on a Windows host), its terminal breaks are
 * joined first and its cursor moves turned back into text
 * (`restoreConptyLines`); without it, any output is cleaned as it always
 * was. Ends
 * with a line feed unless it is empty. Of an output longer
 * than `RESULT_OUTPUT_MAX_CHARS` only the end is kept, from a line's start,
 * under a line that says so.
 */
export function cleanBuildOutput(output: string, windowsPseudoconsole = false): string {
    const lines: string[] = [];
    let text = output;
    if (text.length > RESULT_OUTPUT_MAX_CHARS) {
        const tail = text.slice(text.length - RESULT_OUTPUT_MAX_CHARS);
        const lineStart = tail.indexOf('\n');
        text = tail.slice(lineStart + 1);
        lines.push(RESULT_OUTPUT_CUT);
    }
    // Only the stream of a Windows pseudoconsole, as its caller knows from the producer, is restored first, and
    // only when it holds its marks; any other output takes the path it always took, whatever it holds.
    const source = windowsPseudoconsole && CONPTY_MARK.test(text) ? restoreConptyLines(text) : text;
    for (const raw of source.replace(CONTROL_SEQUENCES, '').split(/\r*\n/)) {
        const states = raw.split('\r').map((state) => state.trimEnd()).filter((state) => state.length > 0);
        if (states.length === 0) {
            // A blank line stays one; the blank a CR-first line leaves does not.
            if (raw.length === 0) {
                lines.push('');
            }
            continue;
        }
        // A repeat is a state a bare CR redrew unchanged; an equal line after a line feed was printed twice and stays.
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
 * The log of a build's captured output, relative to the solution's folder:
 * one file per target set, which the next build of that target set
 * overwrites. A target name keeps its letters, digits and `@ + . _ -`.
 */
export function resultLogPath(target: string | undefined): string {
    const safe = (target ?? '').replace(/[^A-Za-z0-9@+._-]/g, '_').replace(/^\.+/, '');
    // `build-diagnostic.log` is the diagnostic re-run's.
    const name = safe === 'diagnostic' ? 'diagnostic_' : safe;
    return `${RESULT_LOG_FOLDER}/${name.length > 0 ? `build-${name}` : 'build'}.log`;
}

/**
 * Whether `file` is the captured log of `targetType`: of the target type
 * itself (`build-<type>.log`) or of one of its target sets
 * (`build-<type>@<set>.log`), in the folder of these logs. Undefined for a
 * file that is no captured log of a named target, which may be anybody's: a
 * log elsewhere, `build.log` of a build whose target was unknown, the
 * diagnostic re-run's.
 */
export function isResultLogOf(file: string, targetType: string): boolean | undefined {
    const normal = `/${file.replace(/\\/g, '/')}`;
    const folder = `/${RESULT_LOG_FOLDER}/`;
    const at = normal.lastIndexOf(folder);
    const name = at < 0 ? '' : normal.slice(at + folder.length).toLowerCase();
    if (!/^build-[^/]+\.log$/.test(name) || name === 'build-diagnostic.log') {
        return undefined;
    }
    const nameOf = (target: string): string => resultLogPath(target).slice(RESULT_LOG_FOLDER.length + 1).toLowerCase();
    return name === nameOf(targetType) || name.startsWith(nameOf(`${targetType}@`).slice(0, -'.log'.length));
}

/** The first line of that log: which task's output it is, and how cbuild ended. */
export function resultLogHeader(taskName: string, exitCode: number): string {
    return `[cmsis-developer-assistant] Output of '${taskName}' as CMSIS Solution captured it; cbuild exit code ${exitCode}.\n`;
}
