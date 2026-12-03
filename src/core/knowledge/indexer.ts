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
 * The knowledge index of a workspace folder, built by the extension: the
 * units in `.cmsis/units/**.md` in, `.cmsis/knowledge.db` out, the file the
 * knowledge tools already read for a workspace (`WORKSPACE_INDEX`).
 *
 * It writes the format of `cmsis-knowledge build --workspace`
 * (cmsis-developer-assistant-tools, format 2, schema 1): the same tables and
 * rows for the units both builders accept;
 * `src/test/knowledgeIndexer.test.ts` compares the rows with an index the
 * Python tool built. The checks follow the tool's, with two differences: a
 * `symptom_regex` must fit the reader's grammar, which is stricter than
 * Python's, and the messages about known ids name the extension's indexes. A workspace has no PDSC: its units are
 * scoped to nothing (no `scoped_to` edge, no `info.pack`), and its
 * `applies_to` names are written in the form a project yields, confirmed
 * only when an index the extension reads (the core index, a pack's) has the
 * entity. A `symptom_regex` is checked with the reader's own grammar.
 *
 * The new index is written to a temporary file next to the old one and moved
 * over it, so a reader never sees half an index; an index with errors is not
 * written. `indexState` says whether the index is older than its units. No
 * `vscode` import.
 */

import * as fs from 'fs';
import * as path from 'path';
import { CORE_SCHEMA, load } from 'js-yaml';
import type { DatabaseSync } from 'node:sqlite';

import { WORKSPACE_INDEX } from './packIndexes';
import { compileSymptomPattern } from './symptomPattern';

/** Major version of the index layout (`info.schema_version`); the reader refuses another. */
export const INDEX_SCHEMA_VERSION = 1;
/** Version of the unit format and the folder layout (`info.format_version`), as in cmsis-knowledge 0.2.0. */
export const INDEX_FORMAT_VERSION = 2;
/** The units of a workspace folder, relative to it. */
export const WORKSPACE_UNITS = path.join('.cmsis', 'units');

const KNOWLEDGE_TYPES = ['concept', 'procedure', 'rule', 'pattern', 'troubleshooting'];
const STATUSES = ['draft', 'reviewed'];
const RELATIONS = ['requires', 'refines', 'conflicts_with', 'supersedes', 'constrains', 'produces', 'consumes', 'references', 'runs'];
const RUNS_RELATION = 'runs';
const APPLIES_KEYS = ['device', 'family', 'board', 'part', 'core', 'component', 'api', 'pack', 'toolchain', 'compiler', 'tool'];
const TOOLCHAINS = ['AC6', 'GCC', 'CLANG', 'IAR'];
const KNOWN_TOOLS = [
    'csolution', 'cbuild', 'cpackget', 'cbridge', 'cbuild2cmake', 'packchk', 'svdconv', 'packgen', 'vcpkg',
    'gen-pack', 'cmsis-solution', 'cmsis-debugger', 'pyocd', 'jlink', 'openocd', 'gdb', 'daplink', 'fvp', 'west', 'vela',
    'uv2csolution',
];
const SUMMARY_MAX_WORDS = 40;
/** Frontmatter fields that are columns of `nodes`; the others go into `nodes.meta`. */
const COLUMN_FIELDS = ['id', 'type', 'domain', 'title', 'summary'];

const DDL = `
CREATE TABLE nodes(id TEXT PRIMARY KEY, kind TEXT, type TEXT, domain TEXT, title TEXT,
                   summary TEXT, body TEXT, meta JSON);
CREATE TABLE edges(src TEXT, rel TEXT, dst TEXT, qual JSON, PRIMARY KEY(src, rel, dst));
CREATE TABLE unresolved(src TEXT, key TEXT, value TEXT);
CREATE TABLE info(key TEXT PRIMARY KEY, value TEXT);
CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, title, summary, body, symptoms, triggers,
                                          tokenize='porter unicode61');
CREATE INDEX edges_dst ON edges(dst, rel);
`;

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
const KEY_LINE = /^([A-Za-z_][\w-]*)[ \t]*:/;
const ID = /^[a-z0-9][a-z0-9._-]*$/;
const TOOL_ID = /^tool:[a-z0-9][a-z0-9._-]*$/;
const PLACEHOLDER = /^_[^_\n]+_$/;
const WILDCARD = /[*?[]/;
const CORE = /^(Cortex-[AMR]\d+[A-Z+]*|SC000|SC300|Star-MC\d+|ARMV\d+[A-Z]*|ARMV\d+\.?\d*[A-Z]*)$/;

/** One finding of a build, with the unit file and line it is about. */
export interface IndexDiagnostic {
    severity: 'error' | 'warning' | 'note';
    message: string;
    /** Absolute path of the unit. */
    file?: string;
    line?: number;
}

/** Whether a workspace folder's index is there and newer than its units. */
export type IndexState =
    | { kind: 'none' }
    | { kind: 'missing'; newest: number }
    | { kind: 'stale'; newest: number; built: number }
    | { kind: 'current'; newest: number; built: number };

export interface BuildIndexOptions {
    /** Other indexes whose ids are valid relation targets and confirm `applies_to` names (the core index, packs' indexes). */
    known?: readonly string[];
    /** `info.builder_version`. */
    builderVersion: string;
    /** Check only; write nothing. */
    write?: boolean;
    /** Called before the new file replaces the old one: close every handle on it (Windows refuses the rename otherwise). */
    beforeReplace?: () => void;
}

export interface BuildIndexResult {
    /** The index file, whether written or not. */
    out: string;
    written: boolean;
    diagnostics: IndexDiagnostic[];
    counts: { units: number; entities: number; edges: number; unresolved: number; types: Record<string, number> };
}

interface Unit {
    file: string;
    /** Relative to the workspace folder, with `/`: what `meta.path` records. */
    relPath: string;
    meta: Record<string, unknown>;
    body: string;
    lines: Map<string, number>;
}

interface Target {
    ids: string[];
    verified: boolean;
    problem?: { severity: 'error' | 'warning'; message: string };
}

class Report {
    readonly items: IndexDiagnostic[] = [];
    error(message: string, file?: string, line?: number): void {
        this.items.push({ severity: 'error', message, file, line });
    }
    warning(message: string, file?: string, line?: number): void {
        this.items.push({ severity: 'warning', message, file, line });
    }
    get failed(): boolean {
        return this.items.some((item) => item.severity === 'error');
    }
}

type SqliteModule = typeof import('node:sqlite');

function sqlite(): SqliteModule {
    const loaded = process.getBuiltinModule?.('node:sqlite') as SqliteModule | undefined;
    if (loaded === undefined) {
        throw new Error(`Building a knowledge index needs the node:sqlite module, which Node ${process.versions.node} does not have`);
    }
    return loaded;
}

/** The units folder of a workspace folder. */
export function workspaceUnitsDir(folder: string): string {
    return path.join(folder, WORKSPACE_UNITS);
}

/** The index file of a workspace folder. */
export function workspaceIndexFile(folder: string): string {
    return path.join(folder, WORKSPACE_INDEX);
}

/** Every folder and file below `dir`, `dir` included; hidden folders are left out, as the build leaves them out. */
function entriesBelow(dir: string): string[] {
    const found: string[] = [dir];
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return found;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!entry.name.startsWith('.')) {
                found.push(...entriesBelow(full));
            }
        } else {
            found.push(full);
        }
    }
    return found;
}

function mtime(file: string): number | undefined {
    try {
        return fs.statSync(file).mtimeMs;
    } catch {
        return undefined;
    }
}

/**
 * Whether the index of a workspace folder is older than its units: `none`
 * without a `.cmsis/units` folder. Folders count too, so a deleted or renamed
 * unit makes the index stale; `.cmsis` itself does not, since writing the
 * index touches it.
 */
export function indexState(folder: string): IndexState {
    const units = workspaceUnitsDir(folder);
    if (!fs.existsSync(units) || !fs.statSync(units).isDirectory()) {
        return { kind: 'none' };
    }
    const newest = Math.max(...entriesBelow(units).map((entry) => mtime(entry) ?? 0));
    const built = mtime(workspaceIndexFile(folder));
    if (built === undefined) {
        return { kind: 'missing', newest };
    }
    return newest > built ? { kind: 'stale', newest, built } : { kind: 'current', newest, built };
}

/** The unit files below `dir`, sorted by their path relative to it; README.md files and hidden folders are not units. */
export function unitFiles(dir: string): string[] {
    const found: string[] = [];
    const walk = (current: string, hidden: boolean): void => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                walk(full, hidden || entry.name.startsWith('.'));
            } else if (!hidden && entry.name.endsWith('.md') && entry.name.toLowerCase() !== 'readme.md') {
                found.push(full);
            }
        }
    };
    walk(dir, false);
    const rel = (file: string): string => path.relative(dir, file).split(path.sep).join('/');
    return found.sort((a, b) => compare(rel(a), rel(b)));
}

/** Code-point order, as Python sorts strings. */
function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function asList(value: unknown): unknown[] {
    if (value === undefined || value === null) {
        return [];
    }
    return Array.isArray(value) ? value : [value];
}

function isScalar(value: unknown): value is string | number | boolean {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function isTextList(value: unknown): boolean {
    return asList(value).every((item) => typeof item === 'string' && item.trim().length > 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON as Python's `json.dumps(…, ensure_ascii=False, sort_keys=True)` writes it. */
function pyJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(pyJson).join(', ')}]`;
    }
    if (isRecord(value)) {
        return `{${Object.keys(value).sort(compare).map((key) => `${JSON.stringify(key)}: ${pyJson(value[key])}`).join(', ')}}`;
    }
    if (value === undefined) {
        return 'null';
    }
    return JSON.stringify(value);
}

function readUnit(file: string, folder: string, report: Report): Unit | undefined {
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)).replace(/^﻿/, '');
    } catch (caught) {
        report.error(`not UTF-8 text: ${caught instanceof Error ? caught.message : String(caught)}`, file);
        return undefined;
    }
    const match = FRONTMATTER.exec(text);
    if (match === null) {
        report.error("no frontmatter: a unit starts with a line '---', its YAML fields, and another '---'", file, 1);
        return undefined;
    }
    const head = match[1];
    let meta: unknown;
    try {
        // Core schema: a date stays the text it was written as, as Python's str() of it gives.
        meta = load(head, { schema: CORE_SCHEMA, maxDepth: 32, maxAliases: 50 });
    } catch (caught) {
        const failure = caught as { reason?: string; mark?: { line: number }; message?: string };
        const line = failure.mark !== undefined ? failure.mark.line + 2 : 1;
        const problem = failure.reason ?? String(failure.message ?? caught).split('\n')[0];
        const hint = /bad indentation of a mapping entry|incomplete explicit mapping pair/.test(problem)
            ? "; a ': ' inside an unquoted value starts a new field, so put the value in double quotes" : '';
        report.error(`frontmatter is not valid YAML: ${problem}${hint}`, file, line);
        return undefined;
    }
    if (!isRecord(meta)) {
        report.error("frontmatter is not a set of 'key: value' fields", file, 2);
        return undefined;
    }
    const lines = new Map<string, number>();
    head.split(/\r?\n/).forEach((raw, index) => {
        const key = KEY_LINE.exec(raw);
        if (key !== null && !lines.has(key[1])) {
            lines.set(key[1], index + 2);
        }
    });
    const relPath = path.relative(folder, file).split(path.sep).join('/');
    return { file, relPath, meta, body: match[2].trim(), lines };
}

function lineOf(unit: Unit, key: string): number {
    return unit.lines.get(key) ?? 1;
}

/** The text of a `## heading` section, or undefined without one. */
function section(body: string, heading: string): string | undefined {
    const lines = body.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim().toLowerCase() === `## ${heading.toLowerCase()}`);
    if (start < 0) {
        return undefined;
    }
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^##? /.test(line));
    return rest.slice(0, end < 0 ? rest.length : end).join('\n').trim();
}

/** Check one unit; false when it cannot go into an index at all. */
function lint(unit: Unit, report: Report): boolean {
    const { meta, file } = unit;
    let usable = true;
    for (const key of ['id', 'type', 'title', 'summary', 'status']) {
        const value = meta[key];
        if (typeof value !== 'string' || value.trim().length === 0) {
            report.error(`'${key}' is missing or not a text`, file, unit.lines.has(key) ? lineOf(unit, key) : 2);
            usable = false;
        }
    }
    if (!usable) {
        return false;
    }
    const id = meta.id as string;
    const type = meta.type as string;
    if (!ID.test(id)) {
        report.error(`id '${id}': use lower-case letters, digits, '-', '_' and '.'`, file, lineOf(unit, 'id'));
        usable = false;
    }
    if (!KNOWLEDGE_TYPES.includes(type)) {
        report.error(`type '${type}' is none of ${KNOWLEDGE_TYPES.join(', ')}`, file, lineOf(unit, 'type'));
        usable = false;
    }
    if (!STATUSES.includes(meta.status as string)) {
        report.error(`status '${String(meta.status)}' is none of ${STATUSES.join(', ')}`, file, lineOf(unit, 'status'));
    }
    const words = (meta.summary as string).split(/\s+/).filter((word) => word.length > 0).length;
    if (words > SUMMARY_MAX_WORDS) {
        report.warning(`summary has ${words} words; at most ${SUMMARY_MAX_WORDS} keep search results within the `
            + "agent's token budget, the details belong in the text", file, lineOf(unit, 'summary'));
    }
    if ('domain' in meta && typeof meta.domain !== 'string') {
        report.error("'domain' is not a text", file, lineOf(unit, 'domain'));
    }

    const applies = meta.applies_to;
    if (applies !== undefined && applies !== null && !isRecord(applies)) {
        report.error("'applies_to' is not a set of 'key: [values]' fields", file, lineOf(unit, 'applies_to'));
    }
    if (isRecord(applies)) {
        for (const [key, values] of Object.entries(applies)) {
            if (!APPLIES_KEYS.includes(key)) {
                report.error(`applies_to key '${key}' is none of ${APPLIES_KEYS.join(', ')}`, file, lineOf(unit, 'applies_to'));
            } else if (!asList(values).every(isScalar)) {
                report.error(`applies_to ${key}: each value is a name`, file, lineOf(unit, 'applies_to'));
            }
        }
    }

    for (const relation of RELATIONS) {
        if (relation in meta && !isTextList(meta[relation])) {
            report.error(`'${relation}' is not a list of ${relation === RUNS_RELATION ? 'tool ids' : 'unit ids'}`, file, lineOf(unit, relation));
        }
    }
    for (const tool of asList(meta[RUNS_RELATION])) {
        if (typeof tool === 'string' && tool.trim().length > 0 && !TOOL_ID.test(tool)) {
            report.error(`runs '${tool}': name a tool as 'tool:<name>', such as tool:csolution or tool:cmsis_action`,
                file, lineOf(unit, RUNS_RELATION));
        }
    }
    for (const key of ['symptoms', 'triggers']) {
        if (key in meta && !isTextList(meta[key])) {
            report.error(`'${key}' is not a list of texts`, file, lineOf(unit, key));
        }
    }

    const pattern = meta.symptom_regex;
    if (pattern !== undefined && pattern !== null) {
        if (typeof pattern !== 'string') {
            report.error("'symptom_regex' is not a text", file, lineOf(unit, 'symptom_regex'));
        } else if (compileSymptomPattern(pattern) === undefined) {
            report.error('symptom_regex is outside what the reader matches (plain characters, classes, groups, '
                + 'alternatives, ? * + and bounded {n,m}, ^ $ \\b; no back-references, look-arounds or inline flags)',
                file, lineOf(unit, 'symptom_regex'));
        }
    }
    if (type === 'troubleshooting' && asList(meta.symptoms).length === 0 && !pattern) {
        report.warning("a troubleshooting unit without 'symptoms' or 'symptom_regex' is never found by its message",
            file, lineOf(unit, 'type'));
    }
    if (!meta.license) {
        report.warning("no 'license': name the licence of the unit's text (an SPDX identifier)", file, 2);
    }
    if (unit.body.length === 0 || PLACEHOLDER.test(unit.body)) {
        report.warning('the unit has no text yet and is left out of search', file);
    } else if (type === 'troubleshooting') {
        const cause = section(unit.body, 'Cause');
        if (cause !== undefined && (cause.length === 0 || PLACEHOLDER.test(cause))) {
            report.warning("the '## Cause' section is empty, so the unit is left out of search", file);
        }
    }
    return usable;
}

const UNCHECKED = 'a workspace has no pack description to check it against';

/** An `applies_to` name as the entity id a project yields; a workspace confirms nothing by itself. */
function resolve(key: string, raw: string | number | boolean): Target & { qual?: Record<string, string> } {
    let value = String(raw).trim();
    if (value.length === 0) {
        return { ids: [], verified: false, problem: { severity: 'error', message: `applies_to ${key}: an empty value` } };
    }
    if (WILDCARD.test(value)) {
        return { ids: [], verified: false, problem: { severity: 'error', message: `applies_to ${key} '${value}': wildcards are not supported, list the names` } };
    }
    let qual: Record<string, string> | undefined;
    const at = value.indexOf('@');
    if (at >= 0) {
        qual = { range: value.slice(at + 1) };
        value = value.slice(0, at);
    }
    const unconfirmed = (ids: string[]): Target => ({ ids, verified: false });
    const target = ((): Target => {
        switch (key === 'compiler' ? 'toolchain' : key) {
            case 'board': {
                const split = value.lastIndexOf('::');
                const vendor = split >= 0 ? value.slice(0, split) : '';
                const name = (split >= 0 ? value.slice(split + 2) : value).split(':')[0];
                return unconfirmed([vendor ? `board:${vendor}::${name}` : `board:${name}`]);
            }
            case 'device':
                return unconfirmed([`device:${value.split('::').pop()!.split(':')[0]}`]);
            case 'family': {
                const split = value.lastIndexOf('::');
                if (split < 0) {
                    return { ids: [], verified: false, problem: { severity: 'error', message: `applies_to family '${value}': give the vendor, 'Vendor::${value}', since ${UNCHECKED}` } };
                }
                return unconfirmed([`family:${value}`]);
            }
            case 'part':
                return unconfirmed([`part:${value.split('::').pop()!}`]);
            case 'core':
                return CORE.test(value) ? { ids: [`core:${value}`], verified: true }
                    : { ids: [`core:${value}`], verified: false, problem: { severity: 'warning', message: `applies_to core '${value}' is not a Dcore name such as Cortex-M33` } };
            case 'toolchain': {
                const name = value.toUpperCase();
                return TOOLCHAINS.includes(name) ? { ids: [`toolchain:${name}`], verified: true }
                    : { ids: [`toolchain:${name}`], verified: false, problem: { severity: 'warning', message: `applies_to toolchain '${value}' is none of ${TOOLCHAINS.join(', ')}` } };
            }
            case 'tool': {
                const name = value.toLowerCase();
                return KNOWN_TOOLS.includes(name) ? { ids: [`tool:${name}`], verified: true }
                    : {
                        ids: [`tool:${name}`], verified: false, problem: {
                            severity: 'warning', message: `applies_to tool '${value}' is not a known tool (a program `
                                + 'such as pyocd or csolution); a search names tools by those names',
                        },
                    };
            }
            case 'pack':
                return unconfirmed([`pack:${!value.includes('::') && value.includes('.') ? value.replace('.', '::') : value}`]);
            case 'component':
                if (!value.includes('::')) {
                    return { ids: [], verified: false, problem: { severity: 'error', message: `applies_to component '${value}': give the vendor, 'Cvendor::${value}', since ${UNCHECKED}` } };
                }
                return unconfirmed([`component:${value}`]);
            default:
                return unconfirmed([`api:${value}`]);
        }
    })();
    return qual === undefined ? target : { ...target, qual };
}

/** The ids of other indexes: valid relation targets, and the entities that confirm a name. */
function knownIds(files: readonly string[], report: Report): Set<string> {
    const ids = new Set<string>();
    const { DatabaseSync: Database } = sqlite();
    for (const file of files) {
        let db: DatabaseSync | undefined;
        try {
            db = new Database(file, { readOnly: true });
            for (const row of db.prepare('SELECT id FROM nodes').iterate()) {
                ids.add(String(row.id));
            }
        } catch (caught) {
            report.warning(`${file}: not read as a knowledge index (${caught instanceof Error ? caught.message : String(caught)})`);
        } finally {
            db?.close();
        }
    }
    return ids;
}

/** Words of the title as a person writes them: `EventRecorderInitialize` → `Event Recorder Initialize`; `setup` ↔ `set up`. */
export function titleAliases(title: string): string[] {
    const out: string[] = [];
    for (const word of title.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? []) {
        const parts = word.split(/_|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter((part) => part.length > 0);
        if (parts.length > 1) {
            out.push(parts.join(' '));
        }
    }
    for (const [one, two] of [['setup', 'set up'], ['timestamp', 'time stamp'], ['bootloader', 'boot loader'],
        ['startup', 'start up'], ['pinout', 'pin out'], ['workspace', 'work space']]) {
        if (new RegExp(`\\b${one}`, 'i').test(title)) {
            out.push(two);
        } else if (new RegExp(`\\b${two}\\b`, 'i').test(title)) {
            out.push(one);
        }
    }
    return out;
}

/** Rename, retried briefly: on Windows a reader that has just let go of the file may still hold it for a moment. */
function replaceFile(from: string, to: string): void {
    for (let attempt = 0; ; attempt++) {
        try {
            fs.renameSync(from, to);
            return;
        } catch (caught) {
            const code = (caught as NodeJS.ErrnoException).code;
            if (attempt >= 6 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
                throw caught;
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * 2 ** attempt);
        }
    }
}

/**
 * Check the units of a workspace folder and, without errors, write its
 * index. Throws only when there is nothing to build: no units folder, or no
 * `node:sqlite`.
 */
export function buildWorkspaceIndex(folder: string, options: BuildIndexOptions): BuildIndexResult {
    const unitsDir = workspaceUnitsDir(folder);
    if (!fs.existsSync(unitsDir) || !fs.statSync(unitsDir).isDirectory()) {
        throw new Error(`${unitsDir}: no units folder; a workspace keeps its units in .cmsis/units/`);
    }
    const out = workspaceIndexFile(folder);
    const report = new Report();

    const units: Unit[] = [];
    const seen = new Map<string, string>();
    for (const file of unitFiles(unitsDir)) {
        const unit = readUnit(file, folder, report);
        if (unit === undefined || !lint(unit, report)) {
            continue;
        }
        const id = unit.meta.id as string;
        if (seen.has(id)) {
            report.error(`id '${id}' is also the id of ${path.basename(seen.get(id)!)}`, file, lineOf(unit, 'id'));
            continue;
        }
        seen.set(id, file);
        units.push(unit);
    }
    if (units.length === 0 && !report.failed) {
        report.warning(`${unitsDir}: no units`);
    }

    const known = knownIds(options.known ?? [], report);
    for (const unit of units) {
        const id = unit.meta.id as string;
        if (known.has(id)) {
            report.warning(`id '${id}' is also in the core index or a pack's index, which a reader asks first; rename the unit`,
                unit.file, lineOf(unit, 'id'));
        }
    }

    const edges = new Map<string, { src: string; rel: string; dst: string; qual: string | null }>();
    const addEdge = (src: string, rel: string, dst: string, qual: string | null): void => {
        edges.set(JSON.stringify([src, rel, dst]), { src, rel, dst, qual });
    };
    const unresolved: Array<[string, string, string]> = [];
    const tools = new Set<string>();
    for (const unit of units) {
        const id = unit.meta.id as string;
        const applies = unit.meta.applies_to;
        for (const [key, values] of isRecord(applies) ? Object.entries(applies) : []) {
            if (!APPLIES_KEYS.includes(key)) {
                continue; // reported by lint
            }
            for (const value of asList(values)) {
                if (!isScalar(value)) {
                    continue; // reported by lint
                }
                const target = resolve(key, value);
                if (target.problem !== undefined) {
                    report[target.problem.severity](target.problem.message, unit.file, lineOf(unit, 'applies_to'));
                }
                if (target.ids.length > 0 && !target.verified && !target.ids.every((nid) => known.has(nid))) {
                    unresolved.push([id, key, String(value)]);
                }
                for (const nid of target.ids) {
                    addEdge(id, 'applies_to', nid, target.qual ? pyJson(target.qual) : null);
                    if (nid.startsWith('tool:')) {
                        tools.add(nid);
                    }
                }
            }
        }
        for (const relation of RELATIONS) {
            for (const dst of asList(unit.meta[relation])) {
                if (typeof dst !== 'string') {
                    continue; // reported by lint
                }
                if (dst === id) {
                    report.error(`'${relation}' names the unit itself`, unit.file, lineOf(unit, relation));
                    continue;
                }
                if (relation === RUNS_RELATION) {
                    if (dst.startsWith('tool:')) { // anything else is reported by lint
                        addEdge(id, relation, dst, null);
                        tools.add(dst);
                    }
                    continue;
                }
                if (!seen.has(dst) && !known.has(dst)) {
                    report.warning(`${relation} '${dst}': not a unit of this workspace or of an index the extension reads`,
                        unit.file, lineOf(unit, relation));
                }
                addEdge(id, relation, dst, null);
            }
        }
    }

    const types: Record<string, number> = {};
    for (const unit of units) {
        types[unit.meta.type as string] = (types[unit.meta.type as string] ?? 0) + 1;
    }
    const sortedTypes = Object.fromEntries(Object.entries(types).sort(([a], [b]) => compare(a, b)));
    const result: BuildIndexResult = {
        out,
        written: false,
        diagnostics: report.items,
        counts: { units: units.length, entities: tools.size, edges: edges.size, unresolved: unresolved.length, types: sortedTypes },
    };
    if (options.write === false || report.failed) {
        return result;
    }

    const rows = {
        entities: [...tools].sort(compare),
        units: [...units].sort((a, b) => compare(a.meta.id as string, b.meta.id as string)),
        edges: [...edges.values()].sort((a, b) => compare(a.src, b.src) || compare(a.rel, b.rel) || compare(a.dst, b.dst)),
        unresolved: unresolved.sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]) || compare(a[2], b[2])),
    };
    const info: Record<string, string> = {
        schema_version: String(INDEX_SCHEMA_VERSION),
        format_version: String(INDEX_FORMAT_VERSION),
        builder: 'cmsis-developer-assistant',
        builder_version: options.builderVersion,
        scope: 'workspace',
        units: String(units.length),
        nodes: String(tools.size + units.length),
        edges: String(edges.size),
    };
    for (const unit of units) {
        const key = `license_${unit.meta.license ? String(unit.meta.license) : 'unknown'}`;
        info[key] = String(Number(info[key] ?? '0') + 1);
    }

    const temp = path.join(path.dirname(out), `.knowledge.db.tmp-${process.pid}`);
    try {
        writeIndex(temp, rows, info);
        options.beforeReplace?.();
        replaceFile(temp, out);
    } finally {
        fs.rmSync(temp, { force: true });
    }
    result.written = true;
    return result;
}

function writeIndex(
    file: string,
    rows: { entities: string[]; units: Unit[]; edges: Array<{ src: string; rel: string; dst: string; qual: string | null }>; unresolved: Array<[string, string, string]> },
    info: Record<string, string>,
): void {
    const { DatabaseSync: Database } = sqlite();
    const db = new Database(file);
    try {
        db.exec(DDL);
        db.exec('BEGIN');
        const node = db.prepare('INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?)');
        for (const tool of rows.entities) {
            node.run(tool, 'entity', 'tool', null, tool.slice('tool:'.length), null, null, '{}');
        }
        const fts = db.prepare('INSERT INTO nodes_fts VALUES(?,?,?,?,?,?)');
        for (const unit of rows.units) {
            const meta: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(unit.meta)) {
                if (!COLUMN_FIELDS.includes(key)) {
                    meta[key] = value;
                }
            }
            meta.path = unit.relPath;
            const title = String(unit.meta.title);
            const summary = typeof unit.meta.summary === 'string' ? unit.meta.summary : '';
            const domain = unit.meta.domain === undefined || unit.meta.domain === null ? null : String(unit.meta.domain);
            node.run(String(unit.meta.id), 'knowledge', String(unit.meta.type), domain, title, summary, unit.body, pyJson(meta));
            const triggers = asList(unit.meta.triggers).map(String);
            if (unit.meta.description) {
                triggers.push(String(unit.meta.description));
            }
            fts.run(String(unit.meta.id), title, summary, unit.body, asList(unit.meta.symptoms).map(String).join(' '),
                [...triggers, ...titleAliases(title)].join(' '));
        }
        const edge = db.prepare('INSERT INTO edges VALUES(?,?,?,?)');
        for (const { src, rel, dst, qual } of rows.edges) {
            edge.run(src, rel, dst, qual);
        }
        const unresolved = db.prepare('INSERT INTO unresolved VALUES(?,?,?)');
        for (const [src, key, value] of rows.unresolved) {
            unresolved.run(src, key, value);
        }
        const infoRow = db.prepare('INSERT INTO info VALUES(?,?)');
        for (const key of Object.keys(info).sort(compare)) {
            infoRow.run(key, info[key]);
        }
        db.exec('COMMIT');
        db.exec('VACUUM');
    } finally {
        db.close();
    }
}

/** A diagnostic as `path:line: severity: message`, the path relative to `folder`. */
export function diagnosticLine(folder: string, item: IndexDiagnostic): string {
    if (item.file === undefined) {
        return `${item.severity}: ${item.message}`;
    }
    const where = path.relative(folder, item.file).split(path.sep).join('/');
    return `${where}${item.line ? `:${item.line}` : ''}: ${item.severity}: ${item.message}`;
}
