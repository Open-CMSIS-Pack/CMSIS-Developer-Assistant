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
 * One file, several spellings of its path.
 *
 * clangd names a file by its real path, and so do the roots a path is shown
 * relative to. The editor names a document by the path it was opened with:
 * through a symbolic link when the workspace folder is one, and on Windows
 * with the drive letter in lower case. The tools therefore compare files by
 * their canonical paths, and look for the editor's document of a file under
 * every spelling: its text is the one the user sees, unsaved changes
 * included, and it is the document the language server already knows.
 *
 * No `vscode`; reads the file system.
 */

import * as fs from 'fs';
import { StringDecoder } from 'string_decoder';
import { samePath } from '../bootstrapState';

/** Canonical paths remembered at most, before the memory starts again. */
const KNOWN_PATHS = 2_000;
/** Bytes read at a time by `readTextWithin`. */
const CHUNK_BYTES = 1024 * 1024;
/** Characters of the line that reaches the bound read at most after the bound. */
const LINE_TAIL_CHARS = 16 * 1024 * 1024;

/**
 * The text of `file` as far as a search that counts each line's characters
 * and one for its end (the lines split at `\n` or `\r\n`) reads it before
 * it reaches `maxChars`: every line up to the one that reaches the bound,
 * that one whole. A file whose size in bytes is within the bound is read
 * whole, as it is. A line that goes on for more than `tailChars` after the
 * bound is cut there, the part of a name at the cut blanked. So one huge
 * generated file costs memory in proportion to the bound, not to its size.
 */
export async function readTextWithin(file: string, maxChars: number, chunkBytes = CHUNK_BYTES, tailChars = LINE_TAIL_CHARS): Promise<string> {
    const handle = await fs.promises.open(file, 'r');
    try {
        // A UTF-8 file has at least as many bytes as the search counts characters.
        if ((await handle.stat()).size <= maxChars) {
            return await handle.readFile('utf8');
        }
        const decoder = new StringDecoder('utf8');
        const buffer = Buffer.alloc(chunkBytes);
        const lines: string[] = [];
        let pending = '';
        let characters = 0;
        for (;;) {
            const { bytesRead } = await handle.read(buffer, 0, chunkBytes, null);
            const text = bytesRead === 0 ? decoder.end() : decoder.write(buffer.subarray(0, bytesRead));
            // Only the new text is looked at for line ends: a long line is not split again with every chunk.
            const parts = text.split('\n');
            parts[0] = pending + parts[0];
            pending = parts.pop() ?? '';
            for (const part of parts) {
                const line = part.endsWith('\r') ? part.slice(0, -1) : part;
                lines.push(line);
                characters += line.length + 1;
                if (characters >= maxChars) {
                    return lines.join('\n');
                }
            }
            if (bytesRead === 0) {
                return [...lines, pending].join('\n');
            }
            if (characters + pending.length > maxChars + tailChars) {
                return [...lines, blankTrailingName(pending)].join('\n');
            }
        }
    } finally {
        await handle.close();
    }
}

/**
 * `text` with the name it ends in, if it ends in one, turned into spaces: the
 * part of a name at a cut is no name, and the length stays, so the search
 * counts the cut line as long as it is. A walk back from the end, not a
 * pattern, so that a long run costs one pass.
 */
function blankTrailingName(text: string): string {
    let start = text.length;
    while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1])) {
        start--;
    }
    return start === text.length ? text : text.slice(0, start) + ' '.repeat(text.length - start);
}

/**
 * A path with its symbolic links resolved; the path itself when it does not exist.
 * Not `realpathSync.native`: on Windows that also turns a short name (`RUNNER~1`)
 * into the long one, so a file clangd names in the spelling of the compile database
 * would no longer lie inside the folder, and a URI built from it would name a
 * document clangd does not know.
 */
export function canonicalPath(file: string): string {
    try {
        return fs.realpathSync(file);
    } catch {
        return file;
    }
}

/**
 * Which of the documents the editor has open is the one of `file`: the index
 * in `open` (their paths) of the document with that path, else of the first
 * whose canonical path is the file's, compared without regard to case where
 * the platform's file names have none; on macOS, where a volume can be
 * case-sensitive, a match in case only counts when it is the same file. -1
 * when the editor has none.
 *
 * `known` keeps canonical paths between calls: one tool call asks for
 * hundreds of files, and each open document would be resolved every time.
 */
export function openDocumentIndex(file: string, open: readonly string[], known: Map<string, string>, platform: NodeJS.Platform = process.platform): number {
    const exact = open.indexOf(file);
    if (exact >= 0) {
        return exact;
    }
    const canonicalOf = (given: string): string => {
        let resolved = known.get(given);
        if (resolved === undefined) {
            resolved = canonicalPath(given);
            if (known.size >= KNOWN_PATHS) {
                known.clear();
            }
            known.set(given, resolved);
        }
        return resolved;
    };
    const wanted = canonicalOf(file);
    if (platform !== 'darwin') {
        return open.findIndex((candidate) => samePath(canonicalOf(candidate), wanted, platform));
    }
    // macOS volumes can be case-sensitive: there Foo.c and foo.c are two files. A document whose path is the
    // file's in another case only is taken when it is the same file; the editor's order decides as before.
    return open.findIndex((candidate) => {
        const canonical = canonicalOf(candidate);
        return canonical === wanted || (samePath(canonical, wanted, platform) && mayBeSameFile(candidate, file));
    });
}

/** False only when both paths name files and these are two different ones (device and inode). */
function mayBeSameFile(a: string, b: string): boolean {
    try {
        const first = fs.statSync(a, { bigint: true });
        const second = fs.statSync(b, { bigint: true });
        return first.dev === second.dev && first.ino === second.ino;
    } catch {
        return true;
    }
}

/**
 * The network share a Windows path lies on, `\\server\share` in lower case
 * (`\\server` when it names no share): a UNC path with either slash, also in
 * the `\\?\UNC\` form; another path of the device namespace
 * (`\\?\GLOBALROOT\…`, `\\.\pipe\…`) is taken for a share of its own.
 * Undefined for a local path (a drive, `\\?\C:\`, a relative one), and
 * for every path on another platform, where
 * `\\server\share` is a relative name and `//server` a local folder. Only
 * the text is read: deciding must not contact the server.
 */
export function networkShareOf(file: string, platform: NodeJS.Platform = process.platform): string | undefined {
    if (platform !== 'win32') {
        return undefined;
    }
    const long = /^[\\/]{2}[?.][\\/]UNC[\\/]+([^\\/]+)(?:[\\/]+([^\\/]+))?/i.exec(file);
    const device = long ? null : /^[\\/]{2}([?.])(?=[\\/]|$)(?:[\\/]+([^\\/]*))?/.exec(file);
    if (device) {
        // Of the device namespace only a drive is known to be local; anything else (GLOBALROOT, a volume, a pipe)
        // may reach a server, so it counts as a share of its own, which no project place has.
        return /^[A-Za-z]:$/.test(device[2] ?? '') ? undefined : `\\\\${device[1]}\\${device[2] ?? ''}`.toLowerCase();
    }
    const unc = long ?? /^[\\/]{2}([^\\/]+)(?:[\\/]+([^\\/]+))?/.exec(file);
    if (!unc) {
        return undefined;
    }
    return (unc[2] === undefined ? `\\\\${unc[1]}` : `\\\\${unc[1]}\\${unc[2]}`).toLowerCase();
}

/**
 * Whether `file` may be looked at on disk: a local path always; a path on a
 * network share only when one of `places` (the solution folder, the pack
 * root, the units of the compile database) lies on the same share, so that
 * a path an agent passes never makes Windows contact a server the project
 * does not use already.
 */
export function mayProbe(file: string, places: Iterable<string | undefined>, platform: NodeJS.Platform = process.platform): boolean {
    const share = networkShareOf(file, platform);
    if (share === undefined) {
        return true;
    }
    if (/^\\\\[?.]\\/.test(share)) {
        // A path of the device namespace other than a drive: what it reaches is not known from its text.
        return false;
    }
    for (const place of places) {
        if (place !== undefined && networkShareOf(place, platform) === share) {
            return true;
        }
    }
    return false;
}
