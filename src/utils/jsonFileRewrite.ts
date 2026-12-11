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

import * as fs from 'fs';
import { isDeepStrictEqual } from 'util';
import { applyEdits, createScanner, findNodeAtLocation, modify, parse, parseTree, SyntaxKind } from 'jsonc-parser';
import type { ParseError } from 'jsonc-parser';
import { writeFileAtomic } from './atomicFile';

export type JsonRewriteOutcome = 'written' | 'unchanged' | 'unparseable';

/** A JSON object, not an array or null. */
function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The object in `text`: strict JSON, or, when `allowComments` (the default),
 * JSON with comments and trailing commas (`kilo.jsonc`, a commented Gemini
 * CLI `settings.json`), which `commented` marks. Without `allowComments`, a
 * text whose only departure from JSON is trailing commas is taken as strict
 * (not `commented`), so it is written back whole as strict JSON; one with a
 * comment is undefined. Undefined for anything else.
 */
export function parseJsonObject(text: string, allowComments = true): { config: Record<string, unknown>; commented: boolean } | undefined {
    try {
        const strict: unknown = JSON.parse(text);
        return isObject(strict) ? { config: strict, commented: false } : undefined;
    } catch {
        const errors: ParseError[] = [];
        const loose: unknown = parse(text, errors, { allowTrailingComma: true, disallowComments: !allowComments });
        return errors.length === 0 && isObject(loose) ? { config: loose, commented: allowComments } : undefined;
    }
}

/** The JSONC edit options for `before`: two spaces, and its own line ends. */
function formatOf(before: string): { formattingOptions: { insertSpaces: boolean; tabSize: number; eol: string } } {
    return { formattingOptions: { insertSpaces: true, tabSize: 2, eol: before.includes('\r\n') ? '\r\n' : '\n' } };
}

/**
 * `before` with the top-level keys whose value differs between `old` and
 * `config` replaced, added or removed in place. Comments and layout outside
 * those keys stay; inside a changed key they go.
 */
function editTopLevel(before: string, old: Record<string, unknown>, config: Record<string, unknown>): string {
    let text = before;
    const format = formatOf(before);
    for (const key of new Set([...Object.keys(old), ...Object.keys(config)])) {
        if (JSON.stringify(ownValue(old, key)) !== JSON.stringify(ownValue(config, key))) {
            const own = Object.prototype.hasOwnProperty.call(config, key);
            text = applyEdits(text, modify(text, [key], own ? config[key] : undefined, format));
        }
    }
    return text;
}

/** The own value of `key` in `object`; undefined for an absent or inherited one (`constructor`). */
function ownValue(object: Record<string, unknown>, key: string): unknown {
    return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}

/**
 * `text` without the property at `at` and the comma that separates it, and
 * nothing else: unlike `modify()`, which removes from the previous token to
 * the next property, comments around the property stay. Undefined when the
 * property is not found.
 */
function removeProperty(text: string, at: string[]): string | undefined {
    const root = parseTree(text);
    const property = root ? findNodeAtLocation(root, at)?.parent : undefined;
    const siblings = property?.parent?.children;
    if (!property || property.type !== 'property' || !siblings) {
        return undefined;
    }
    const scanner = createScanner(text, false);
    const commaAfter = (from: number): number | undefined => {
        scanner.setPosition(from);
        for (let kind = scanner.scan(); kind !== SyntaxKind.EOF; kind = scanner.scan()) {
            if (kind === SyntaxKind.CommaToken) {
                return scanner.getTokenOffset();
            }
            if (kind !== SyntaxKind.Trivia && kind !== SyntaxKind.LineBreakTrivia
                && kind !== SyntaxKind.LineCommentTrivia && kind !== SyntaxKind.BlockCommentTrivia) {
                return undefined;
            }
        }
        return undefined;
    };
    const index = siblings.indexOf(property);
    let start = property.offset;
    let end = property.offset + property.length;
    const after = commaAfter(end);
    if (after !== undefined) {
        end = after + 1;
    } else if (index > 0) {
        const previous = siblings[index - 1];
        start = commaAfter(previous.offset + previous.length) ?? start;
    }
    // A property on lines of its own takes its indent and line break along.
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const restOfLine = /^[ \t]*\r?\n/.exec(text.slice(end));
    if (restOfLine && /^[ \t]*$/.test(text.slice(lineStart, start))) {
        start = lineStart;
        end += restOfLine[0].length;
    }
    return text.slice(0, start) + text.slice(end);
}

/**
 * `before` edited at the deepest keys that differ: while a key holds an
 * object both in `old` and in `config`, the edit goes into it, so comments
 * inside a server table stay; any other value that differs is replaced or
 * added whole at its own path, or removed with `removeProperty()`. Throws
 * when an edit cannot be placed.
 */
function editAtPaths(before: string, old: Record<string, unknown>, config: Record<string, unknown>): string {
    const format = formatOf(before);
    let text = before;
    const walk = (from: Record<string, unknown>, to: Record<string, unknown>, at: string[]): void => {
        for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
            const was = ownValue(from, key);
            const now = ownValue(to, key);
            if (JSON.stringify(was) === JSON.stringify(now)) {
                continue;
            }
            if (isObject(was) && isObject(now)) {
                walk(was, now, [...at, key]);
            } else if (!Object.prototype.hasOwnProperty.call(to, key)) {
                const removed = removeProperty(text, [...at, key]);
                if (removed === undefined) {
                    throw new Error(`no property ${[...at, key].join('.')} to remove`);
                }
                text = removed;
            } else {
                text = applyEdits(text, modify(text, [...at, key], now, format));
            }
        }
    };
    walk(old, config, []);
    return text;
}

/**
 * The text a commented file is written with: the edit at the deepest keys
 * when its parse gives `config`, else the edit of the whole top-level values
 * when that does; undefined when neither does (a key written twice, which
 * an edit cannot place), so that nothing is written.
 */
function editCommented(before: string, old: Record<string, unknown>, config: Record<string, unknown>): string | undefined {
    for (const edit of [editAtPaths, editTopLevel]) {
        let text: string;
        try {
            text = edit(before, old, config);
        } catch {
            continue; // an edit jsonc-parser cannot place: the next edit, then nothing
        }
        if (isDeepStrictEqual(parseJsonObject(text)?.config, config)) {
            return text;
        }
    }
    return undefined;
}

/**
 * Read-modify-write of a JSON file that another process may be writing too
 * (`~/.claude.json` is rewritten by Claude Code all the time). `mutate` gets a
 * fresh parse and returns whether it changed anything; the file is re-read
 * immediately before the write and, if it changed underneath, the whole
 * step is retried on the new content — up to `attempts` times. Unrelated
 * keys are preserved because the parsed object is written back whole; a file
 * with comments is edited at the keys that changed (`editCommented()`), so
 * its comments stay, and is written only when the edited text parses to the
 * intended object. An unparseable file is never overwritten; with
 * `allowComments` false, a file with comments counts as unparseable (for an
 * agent that reads its file as strict JSON).
 */
export async function rewriteJsonFile(
    file: string,
    mutate: (config: Record<string, unknown>) => boolean | Promise<boolean>,
    options: { attempts?: number; allowComments?: boolean } = {},
): Promise<JsonRewriteOutcome> {
    const attempts = options.attempts ?? 3;
    for (let attempt = 0; attempt < attempts; attempt++) {
        const before = await fs.promises.readFile(file, 'utf8');
        const parsed = parseJsonObject(before, options.allowComments ?? true);
        if (!parsed) { return 'unparseable'; }
        const { config, commented } = parsed;
        const old = commented ? structuredClone(config) : config;
        if (!(await mutate(config))) { return 'unchanged'; }
        const text = commented ? editCommented(before, old, config) : JSON.stringify(config, null, 2);
        const now = await fs.promises.readFile(file, 'utf8').catch(() => before);
        if (now !== before) { continue; } // someone wrote in between — redo on their content
        if (text === undefined) { return 'unparseable'; }
        await writeFileAtomic(file, text);
        return 'written';
    }
    throw new Error(`${file} changed underneath the write ${attempts} times; not written`);
}
