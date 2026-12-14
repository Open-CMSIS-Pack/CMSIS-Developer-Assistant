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
 * One method per knowledge tool, each returning the text the agent sees and
 * the same content as data: `knowledge_search` (summaries, filtered by the
 * active project), `knowledge_get` (one unit, whole) and `knowledge_expand`
 * (one hop in the graph). Always on: the core index ships with the
 * extension (`resources/knowledge/core.db`, pinned by `core.lock.json`),
 * `knowledge.indexPath` replaces it, packs, the user (`~/.cmsis`) and the
 * workspace add their own;
 * see docs/architecture/knowledge.md and docs/proposals/knowledge-base.md.
 *
 * The shape of `BuildInfoHandler`: no `vscode` import, the host is
 * injected, every call runs under the fence and trace of `core/toolRun.ts`.
 */

import * as fs from 'fs';
import * as path from 'path';
import { describeFacts, ProjectFactsResult } from './core/knowledge/projectFacts';
import {
    contextEntities, DEFAULT_RESULTS, isIncomplete, knownMessages, ProjectFacts, searchKnowledge, SearchHit, tokensOf,
} from './core/knowledge/search';
import { discoverIndexes, PACK_INDEX, PackFolder, sameIndexFile, WORKSPACE_INDEX } from './core/knowledge/packIndexes';
import { KnowledgeNode, KnowledgeReader, KnowledgeSet, Neighbour, readRank } from './core/knowledge/store';
import type { PackDocsLog } from './core/packDocs/host';
import { JsonObject, JsonValue, Refusal, ToolError, ToolText } from './core/toolResult';
import { runTool } from './core/toolRun';

/** What the handler needs from its window. */
export interface KnowledgeHost {
    /** `knowledge.indexPath` as an absolute path; undefined when it is not set. */
    indexPath(): string | undefined;
    /** `knowledge.includeIncomplete`: also show units whose text is a placeholder. */
    includeIncomplete(): boolean;
    /** The pack root whose installed packs may carry an index; undefined when unknown. */
    packRoot(): Promise<string | undefined>;
    /** The open workspace folders, which may carry `.cmsis/knowledge.db`. */
    workspaceFolders(): string[];
    /**
     * The user's home folder, whose `.cmsis/knowledge.db` holds the user's
     * own units and is read whatever the workspace; a host without the
     * method, or without a home folder, has no such index.
     */
    userFolder?(): string | undefined;
    /**
     * The folders of the active target's packs, when the host knows them
     * outside the pack root (the CMSIS Solution extension's DFP and BSP
     * folders); their `.knowledge/knowledge.db` is read like an installed pack's.
     */
    packFolders?(): Promise<readonly PackFolder[]>;
    /**
     * The `*.csolution.yml` the CMSIS Solution extension has active; the
     * `.cmsis/knowledge.db` beside it is read like a workspace folder's,
     * since csolution keeps `.cmsis/` there, not at the folder's root.
     */
    solutionFiles?(): Promise<readonly string[]>;
    /** The facts of the window's active target. */
    projectFacts(): Promise<ProjectFactsResult>;
    log: PackDocsLog;
}

export interface KnowledgeHandlerOptions {
    /** Default per-call timeout. */
    timeoutMs: number;
    /** The deadline of `knownIndexFiles` on the host's pack root and pack folders; {@link KNOWN_INDEXES_MS} when absent. */
    knownIndexesMs?: number;
}

export interface KnowledgeSearchArgs {
    query?: string;
    /** The tools the question is about: `packchk`, `svdconv`, `csolution`. */
    tools?: string[];
    types?: string[];
    domain?: string;
    k?: number;
}

export interface KnowledgeGetArgs {
    id?: string;
}

export interface KnowledgeExpandArgs {
    id?: string;
    relation?: string;
}

const TIMEOUT_NOTE = 'Call again.';
/** How long `knownIndexFiles` waits for the pack root and the pack folders, which ask VS Code's file search and CMSIS Solution. */
const KNOWN_INDEXES_MS = 10_000;
/** Neighbours one `knowledge_expand` lists; a pack entity has thousands. */
const MAX_NEIGHBOURS = 40;
/** Characters of a read link's quote that a line shows; the longest quote of the core index has 297. */
const QUOTE_CHARS = 300;
/** Hits a search of the knowledge browser returns at most. */
const BROWSE_RESULTS = 80;
/** Frontmatter fields `knowledge_get` shows above the body, in this order. */
const SHOWN_META = ['tool', 'code', 'severity', 'applies_to', 'requires', 'refines', 'constrains', 'produces', 'consumes',
    'references', 'triggers', 'preconditions', 'verification', 'stop_conditions', 'source', 'doc_source', 'license'];

function asJson(value: unknown): JsonValue {
    return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}

function metaLine(key: string, value: unknown): string {
    if (Array.isArray(value)) {
        return `${key}: ${value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('; ')}`;
    }
    return `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`;
}

function hitLines(hit: SearchHit, position: number): string[] {
    const marks = [hit.type, hit.status, ...(hit.exactSymptom ? ['exact symptom'] : []), ...(hit.applies ? ['applies: unverified'] : []),
        ...(hit.incomplete ? ['no cause recorded'] : []), ...(hit.source ? [`from ${hit.source}`] : []), `full text about ${hit.fullTokens} tokens`];
    return [`${position}. ${hit.id} · ${marks.join(' · ')}`, `   ${hit.title}`, ...(hit.summary && hit.summary !== hit.title ? [`   ${hit.summary}`] : [])];
}

/**
 * A quote over {@link QUOTE_CHARS} UTF-16 units cut to that many and "…"; a
 * character of two units that the cut would split goes whole.
 */
function cutQuote(text: string): string {
    if (text.length <= QUOTE_CHARS) {
        return text;
    }
    const last = text.charCodeAt(QUOTE_CHARS - 1);
    return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? QUOTE_CHARS - 1 : QUOTE_CHARS)}…`;
}

/** A quote on one line and of a bounded length: a place in a text can run over several lines. */
function quoteLine(where: string, quote: string): string {
    return `\n      ${where}: "${cutQuote(quote.replace(/\s+/g, ' ').trim())}"`;
}

/**
 * A neighbour for the structured reply: a quote over {@link QUOTE_CHARS}
 * characters is cut as in the text; a neighbour without one is returned as it is.
 */
function neighbourData(neighbour: Neighbour): Neighbour {
    const quote = neighbour.quote;
    if (!quote || !Object.values(quote).some((text) => typeof text === 'string' && text.length > QUOTE_CHARS)) {
        return neighbour;
    }
    const clipped = Object.fromEntries(Object.entries(quote).map(([where, text]) =>
        [where, typeof text === 'string' ? cutQuote(text) : text]));
    return { ...neighbour, quote: clipped };
}

/** One relation as a line; under it the neighbour's summary and, when the neighbour carries them, the quotes of a read link. */
function neighbourLine(neighbour: Neighbour): string {
    const arrow = neighbour.direction === 'out' ? `${neighbour.relation} →` : `← ${neighbour.relation}`;
    const what = [neighbour.type, neighbour.title].filter((part) => part && part !== neighbour.id).join(' · ');
    return `  ${arrow} ${neighbour.id}${what ? ` · ${what}` : ''}${neighbour.summary ? `\n      ${neighbour.summary}` : ''}`
        + (neighbour.quote?.here ? quoteLine('this text', neighbour.quote.here) : '')
        + (neighbour.quote?.there ? quoteLine('its text', neighbour.quote.there) : '');
}

/** `applies_to 20, about 89`: the relations of a node with their counts. */
function countsText(counts: readonly { relation: string; count: number }[]): string {
    return counts.map((entry) => `${entry.relation} ${entry.count}`).join(', ');
}

export class KnowledgeHandler {
    private callCounter = 0;
    private open?: { key: string; index: KnowledgeReader };

    constructor(private readonly host: KnowledgeHost, private readonly options: KnowledgeHandlerOptions) { }

    // ------------------------------------------------------------------ tools

    public handleKnowledgeSearch(args: KnowledgeSearchArgs): Promise<ToolText> {
        return this.run('knowledge_search', args, async () => {
            const query = args.query?.trim();
            if (!query) {
                throw new Refusal('INVALID_ARGUMENT', 'knowledge_search needs a query', 'Pass the exact error text, or the question in a few words.');
            }
            // The project first: a set closed while this call waits would leave it a closed reader.
            const project = await this.host.projectFacts();
            const index = await this.index();
            const tools = (args.tools ?? []).map((tool) => tool.trim()).filter((tool) => tool.length > 0);
            const facts: ProjectFacts | undefined = project.facts || tools.length > 0 ? { ...project.facts, tools } : undefined;
            const context = facts ? contextEntities(index, facts) : undefined;
            const result = searchKnowledge(index, query, {
                domain: args.domain?.trim() || undefined, types: args.types, context, k: args.k ?? DEFAULT_RESULTS,
                includeIncomplete: this.host.includeIncomplete(),
            });

            const projectText = project.facts ? `${describeFacts(project.facts)} (active target)` : '';
            const contextText = [projectText, tools.length > 0 ? `tools ${tools.join(', ')}` : ''].filter((part) => part.length > 0).join('; ');
            const lines = [`Knowledge search: ${result.results.length} of ${result.matched} matching units, about ${result.budgetUsed} tokens.`];
            lines.push(contextText ? `Context: ${contextText}.` : `No project context: ${project.note ?? 'none'}.`);
            const extra = index.sources().slice(1);
            if (extra.length > 0) {
                // A pack's index outside the project is open but not searched: say so, or its units seem lost.
                const active = new Set(index.forContext(context).sources().map((source) => source.label));
                lines.push(`Indexes: base and ${extra.map((source) =>
                    `${source.label} (${source.units} units${active.has(source.label) ? '' : '; its pack is not in the project'})`).join(', ')}.`);
            }
            for (const id of result.incompleteExact) {
                lines.push(`The index knows this message as ${id}, but no cause or fix is recorded for it yet; the units below are related at best.`);
            }
            if (project.facts && project.note) {
                lines.push(`Note: ${project.note}; units for one core are marked unverified.`);
            }
            result.results.forEach((hit, i) => lines.push(...hitLines(hit, i + 1)));
            if (result.incompleteHidden > 0) {
                lines.push(`${result.incompleteHidden} matching unit${result.incompleteHidden === 1 ? ' has' : 's have'} no cause or text yet and ${result.incompleteHidden === 1 ? 'is' : 'are'} left out.`);
            }
            lines.push(result.results.length > 0
                ? 'Next: knowledge_get { id } for the full unit before acting on it; knowledge_expand { id } for what it requires.'
                : 'Nothing matched. Try the exact error text, fewer words, or tools: ["csolution"] for a message of one tool.');
            return {
                text: lines.join('\n'), status: 'ok',
                data: {
                    results: asJson(result.results), budgetUsed: result.budgetUsed, matched: result.matched,
                    incompleteHidden: result.incompleteHidden, incompleteExact: result.incompleteExact, contextFilter: result.contextFilter,
                    indexes: index.sources().map((source) => ({ label: source.label, units: source.units })),
                    // The count, not the ids: the list cost about 1.7 KB in every reply and nothing reads it.
                    ...(context ? { contextEntities: context.size } : {}),
                    ...(project.note ? { contextNote: project.note } : {}),
                },
            };
        });
    }

    public handleKnowledgeGet(args: KnowledgeGetArgs): Promise<ToolText> {
        return this.run('knowledge_get', args, async () => {
            const node = await this.nodeOf('knowledge_get', args.id);
            const status = typeof node.meta.status === 'string' ? node.meta.status : undefined;
            const source = (await this.index()).sourceOf(node.id);
            const head = [node.id, node.type, status, node.domain, ...(source ? [`from ${source}`] : [])].filter((part) => part).join(' · ');
            const lines = [head, node.title];
            if (node.kind === 'knowledge' && isIncomplete(node)) {
                lines.push('This unit has no cause or text yet: it names the message, not what to do about it.');
            }
            if (node.summary) {
                lines.push(`summary: ${node.summary}`);
            }
            const shown = node.kind === 'knowledge' ? SHOWN_META : Object.keys(node.meta);
            for (const key of shown) {
                const value = node.meta[key];
                if (value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)) {
                    lines.push(metaLine(key, value));
                }
            }
            // The files the unit names by path, such as a template to copy: each is a node of its own.
            const files = node.kind === 'knowledge' ? (await this.index()).assetsOf(node.id) : [];
            if (files.length > 0) {
                lines.push('files (the text names them by path; knowledge_get with the id returns the file):',
                    ...files.map((file) => `  ${file.path} → ${file.id}`));
            }
            // A section of a manual states no relation, so nothing above points on from it: its read links do.
            const readLinks = node.kind === 'knowledge'
                ? (await this.index()).relationCountsOf(node.id).filter((entry) => readRank(entry.relation) > 0) : [];
            if (readLinks.length > 0) {
                lines.push(`links read from the texts (knowledge_expand with the id lists them): ${countsText(readLinks)}`);
            }
            // The body follows whole: a procedure is never clipped.
            const text = node.body ? `${lines.join('\n')}\n\n${node.body}` : lines.join('\n');
            const data: JsonObject = {
                id: node.id, kind: node.kind, type: node.type, title: node.title, summary: node.summary,
                ...(node.domain ? { domain: node.domain } : {}), meta: asJson(node.meta), tokens: tokensOf(node.body),
                ...(files.length > 0 ? { files: asJson(files) } : {}),
                ...(readLinks.length > 0 ? { readLinks: asJson(Object.fromEntries(readLinks.map((entry) => [entry.relation, entry.count]))) } : {}),
            };
            return { text, status: 'ok', data };
        });
    }

    public handleKnowledgeExpand(args: KnowledgeExpandArgs): Promise<ToolText> {
        return this.run('knowledge_expand', args, async () => {
            const node = await this.nodeOf('knowledge_expand', args.id);
            const relation = args.relation?.trim() || undefined;
            const index = await this.index();
            // The quotes of read links only for one relation: under every line of a mixed list they would double it.
            const { neighbours, total } = index.neighbours(node.id, relation, MAX_NEIGHBOURS, relation !== undefined);
            const cut = total > neighbours.length;
            // What a cut list leaves out is only told by the counts: they name the relations to pass as `relation`.
            const counts = cut && !relation ? index.relationCountsOf(node.id) : [];
            const lines = [`${node.id} · ${node.type} · ${node.title}`];
            if (total === 0) {
                lines.push(relation ? `No ${relation} relation.` : 'No relations.');
            } else {
                // A read link among the lines means that every stated relation is shown: they come first.
                const order = !relation && neighbours.some((neighbour) => readRank(neighbour.relation) > 0)
                    ? 'stated relations (knowledge units first) before links read from the texts' : 'knowledge units first';
                lines.push(`${total} relation${total === 1 ? '' : 's'}${relation ? ` of kind ${relation}` : ''}`
                    + `${counts.length > 0 ? ` (${countsText(counts)})` : ''}${cut ? `, the first ${neighbours.length} shown, ${order}` : ''}:`);
                lines.push(...neighbours.map(neighbourLine));
                if (cut) {
                    lines.push(`${total - neighbours.length} more are not shown; pass relation to narrow.`);
                }
            }
            const data: JsonObject = {
                id: node.id, total, neighbours: asJson(neighbours.map(neighbourData)),
                ...(counts.length > 0 ? { byRelation: asJson(Object.fromEntries(counts.map((entry) => [entry.relation, entry.count]))) } : {}),
            };
            return { text: lines.join('\n'), status: 'ok', data };
        });
    }

    // -------------------------------------------------------- for the window

    /**
     * The complete units behind the error messages of a failed build, as
     * lines for its result. Never throws: without an index, or with one that
     * cannot be read, there are no lines.
     */
    // ------------------------------------------------------------- the browser

    /** The open index, for the knowledge browser; throws the typed failure of a missing or unreadable one. */
    public browseIndex(): Promise<KnowledgeReader> {
        return this.index();
    }

    /** `knowledge.indexPath` as the host resolves it. */
    public indexFile(): string | undefined {
        return this.host.indexPath();
    }

    /**
     * A search for the knowledge browser: every match in rank order, without
     * a token budget and with the incomplete units, optionally filtered by
     * the active project like `knowledge_search`.
     */
    public async browseSearch(query: string, useContext: boolean): Promise<{
        ids: string[]; exact: string[]; unverified: string[]; matched: number; context?: string; note?: string;
    }> {
        const project = useContext ? await this.host.projectFacts() : undefined;
        const index = await this.index();
        const context = project?.facts ? contextEntities(index, project.facts) : undefined;
        const result = searchKnowledge(index, query, { context, k: BROWSE_RESULTS, budgetTokens: Number.MAX_SAFE_INTEGER, includeIncomplete: true });
        return {
            ids: result.results.map((hit) => hit.id),
            exact: result.results.filter((hit) => hit.exactSymptom).map((hit) => hit.id),
            unverified: result.results.filter((hit) => hit.applies === 'unverified').map((hit) => hit.id),
            matched: result.matched,
            ...(project?.facts ? { context: describeFacts(project.facts) } : {}),
            ...(useContext && !project?.facts ? { note: project?.note ?? 'no active project' } : {}),
        };
    }

    /**
     * The `Known message:` lines of a failed build's error messages, in the
     * order of `knownMessages`; a summary unit's line promises no cause.
     * None without an index or on any failure.
     */
    public async knownMessageLines(messages: readonly string[]): Promise<string[]> {
        try {
            if (this.host.indexPath() === undefined) {
                return [];
            }
            // The context of the build that failed: the active target now, not the project of the last search.
            const project = await this.host.projectFacts();
            const index = await this.index();
            const context = project.facts ? contextEntities(index, project.facts) : undefined;
            return knownMessages(index, messages, context).map(({ id, summary }) => (summary
                ? `Known message: knowledge_get { id: "${id}" } — the error line it matches only sums up the errors before it; fix the first of those.`
                : `Known message: knowledge_get { id: "${id}" } has its cause and fix.`));
        } catch (caught) {
            this.host.log.debug(`knowledge: no known-message lines: ${caught instanceof Error ? caught.message : String(caught)}`);
            return [];
        }
    }

    /**
     * The index files a folder's index is built against (relation targets,
     * confirmed `applies_to` names): the base index, every pack's and, for
     * a workspace folder, the user's own, which a reader asks before the
     * workspace's. The user's own index is built without it (`withUser`
     * false). Never throws.
     */
    public async knownIndexFiles(withUser: boolean = true): Promise<string[]> {
        const ms = this.options.knownIndexesMs ?? KNOWN_INDEXES_MS;
        let timer: NodeJS.Timeout | undefined;
        try {
            const base = this.host.indexPath();
            // A file search that never answers would hold the build for good: after the deadline it knows no pack's index.
            const where = await Promise.race([
                (async (): Promise<[string | undefined, readonly PackFolder[]]> => [await this.host.packRoot(), await this.packFolders()])(),
                new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); }),
            ]);
            if (where === undefined) {
                this.host.log.debug(`knowledge: the packs gave no answer within ${ms} ms; the build knows no pack's index`);
            }
            const [packRoot, packFolders] = where ?? [undefined, []];
            const others = discoverIndexes(packRoot, [], packFolders, withUser ? this.userFolder() : undefined)
                .map((found) => found.file);
            return [...(base === undefined ? [] : [base]), ...others.filter((file) => base === undefined || !sameIndexFile(file, base))];
        } catch (caught) {
            this.host.log.debug(`knowledge: no known indexes: ${caught instanceof Error ? caught.message : String(caught)}`);
            return [];
        } finally {
            clearTimeout(timer);
        }
    }

    /** The `*.csolution.yml` the host has active (the builder offers the units beside it); none without an answer. Never throws. */
    public activeSolutionFiles(): Promise<readonly string[]> {
        return this.solutionFiles();
    }

    /** Close the index file; the next call opens it again. */
    public dispose(): void {
        this.open?.index.close();
        this.open = undefined;
    }

    // ---------------------------------------------------------------- helpers

    /**
     * The index of the setting with every index the installed packs, the
     * user's home folder, the workspace and the active solution carry,
     * reopened when any file was rebuilt, added or removed.
     */
    private async index(): Promise<KnowledgeReader> {
        return this.openSet(await this.host.packRoot(), await this.packFolders(), await this.solutionFiles());
    }

    /** The host's active solution files; none when it has no answer. Never throws. */
    private async solutionFiles(): Promise<readonly string[]> {
        try {
            return (await this.host.solutionFiles?.()) ?? [];
        } catch (caught) {
            this.host.log.debug(`knowledge: no solution files: ${caught instanceof Error ? caught.message : String(caught)}`);
            return [];
        }
    }

    /** The host's pack folders; none when it has no answer. Never throws. */
    private async packFolders(): Promise<readonly PackFolder[]> {
        try {
            return (await this.host.packFolders?.()) ?? [];
        } catch (caught) {
            this.host.log.debug(`knowledge: no pack folders: ${caught instanceof Error ? caught.message : String(caught)}`);
            return [];
        }
    }

    /** The host's home folder; none when it has no answer. Never throws. */
    private userFolder(): string | undefined {
        try {
            return this.host.userFolder?.() || undefined;
        } catch (caught) {
            this.host.log.debug(`knowledge: no home folder: ${caught instanceof Error ? caught.message : String(caught)}`);
            return undefined;
        }
    }

    /** The set for a pack root, the active target's pack folders and solution, reused while no file changed. */
    private openSet(packRoot: string | undefined, packFolders: readonly PackFolder[], solutionFiles: readonly string[]): KnowledgeReader {
        const file = this.host.indexPath();
        if (file === undefined) {
            throw new ToolError('TOOL_DISABLED', 'No knowledge index is set',
                'Ask the user to set cmsis-developer-assistant.knowledge.indexPath to a knowledge.db.');
        }
        const files = [{ label: 'base', file }, ...discoverIndexes(packRoot, this.host.workspaceFolders(), packFolders, this.userFolder(), solutionFiles)
            .filter((found) => !sameIndexFile(found.file, file))];
        const key = files.map(({ label, file: each }) => {
            try {
                const stat = fs.statSync(each);
                return `${label}|${each}|${stat.size}|${stat.mtimeMs}`;
            } catch {
                return `${label}|${each}|missing`; // opening it below says so
            }
        }).join('\n');
        if (this.open?.key !== key) {
            this.dispose();
            const index = new KnowledgeSet(files);
            this.host.log.info(`knowledge: opened ${index.sources().map((source) => `${source.label} ${source.file} (${source.units} units)`).join(', ')}`
                + `${index.skippedSymptoms > 0 ? `; ${index.skippedSymptoms} symptom patterns not usable` : ''}`);
            this.open = { key, index };
        }
        return this.open.index;
    }

    private async nodeOf(tool: string, id: string | undefined): Promise<KnowledgeNode> {
        const wanted = id?.trim();
        if (!wanted) {
            throw new Refusal('INVALID_ARGUMENT', `${tool} needs an id`, 'Take the id from a knowledge_search result.');
        }
        const packRoot = await this.host.packRoot();
        const packFolders = await this.packFolders();
        const node = this.openSet(packRoot, packFolders, await this.solutionFiles()).node(wanted);
        if (node === undefined) {
            // A Refusal only for a confirmed miss: when an index place could not be looked at, the unit may be there.
            const unread = this.unreadIndexPlace(packRoot, packFolders);
            const Miss = unread === undefined ? Refusal : ToolError;
            if (unread !== undefined) {
                this.host.log.debug(`knowledge: ${tool} "${wanted}" missed while ${unread}`);
            }
            throw new Miss('INVALID_ARGUMENT', `The knowledge index has no "${wanted}"`, 'Take the id from a knowledge_search result.');
        }
        return node;
    }

    /**
     * The first place an index may lie that could not be looked at for
     * another reason than its absence (a folder without permission, say),
     * as `<place>: <code>`; undefined when every place answered. The places
     * are the ones the handler names: each workspace folder's and the home
     * folder's `.cmsis/knowledge.db`, each pack folder's index, the pack root
     * and its local repository index.
     */
    private unreadIndexPlace(packRoot: string | undefined, packFolders: readonly PackFolder[]): string | undefined {
        const home = this.userFolder();
        const files = [
            ...this.host.workspaceFolders().map((folder) => path.join(folder, WORKSPACE_INDEX)),
            ...(home ? [path.join(home, WORKSPACE_INDEX)] : []),
            ...packFolders.map(({ dir }) => path.join(dir, PACK_INDEX)),
            ...(packRoot ? [path.join(packRoot, '.Local', 'local_repository.pidx')] : []),
        ];
        const absent = (caught: unknown): boolean => {
            const code = (caught as NodeJS.ErrnoException | undefined)?.code;
            return code === 'ENOENT' || code === 'ENOTDIR';
        };
        for (const file of files) {
            try {
                fs.statSync(file);
            } catch (caught) {
                if (!absent(caught)) {
                    return `${file}: ${(caught as NodeJS.ErrnoException).code ?? String(caught)}`;
                }
            }
        }
        if (packRoot) {
            try {
                fs.readdirSync(packRoot);
            } catch (caught) {
                if (!absent(caught)) {
                    return `${packRoot}: ${(caught as NodeJS.ErrnoException).code ?? String(caught)}`;
                }
            }
        }
        return undefined;
    }

    private run(tool: string, args: object, body: () => Promise<ToolText>): Promise<ToolText> {
        return runTool(tool, ++this.callCounter, args, this.host.log,
            { defaultTimeoutMs: this.options.timeoutMs, timeoutNote: TIMEOUT_NOTE }, () => body());
    }
}
