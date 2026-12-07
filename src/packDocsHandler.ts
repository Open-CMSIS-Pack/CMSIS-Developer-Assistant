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
 * One method per tool, each returning the text the agent sees — the shape
 * of the CMSIS Developer Assistant's `DebuggingHandler`, so this file can
 * sit beside it after the merge. No `vscode` import: the host is injected.
 */

import * as fs from 'fs';
import * as path from 'path';
import { load } from 'js-yaml';
import { expandQuery } from './core/packDocs/queryExpansion';
import {
    ALL_ASPECTS, Aspect, CbuildRunInfo, Chapter, DocRef, FetchOutcome, LoadedDoc, PackDocsHost, PageStore, PdfExtractor, ResolveContext,
    SvdPeripheral, SvdRegister, TargetArgs, TargetDocs, TargetResolution, armDocId, armDocUrl, buildChapterIndex, buildDossier,
    catalogueVersion, collectTargetDocs, describeProcessors, describeResolution, findPeripheral, formatPackId, groupOf, htmlOnlyOutcome,
    isReadable, loadSvd, lookupArmDoc, parseArmDocId, parseArmDocUrl, parseCbuildRun, parsePageRange, prefixedLog, registersOf,
    renderDocList, renderDossier, renderDossierMiss, renderDownloadRunning, renderFetch, renderFetchFailure, renderPages, renderSearch, resolveSvd,
    resolveDocument, resolveTarget, searchLoaded, selectExtractor, shortHash, slug, sortDocs, loadCoreHeader, resolveCoreHeader, SvdSummary,
    loadCoreSvd, resolveCoreSvd,
    loadNpuHeader, npuBaseFromSvd, resolveNpuHeader,
    SvdRef, coreFromSvdCpu,
    ArmDocKind, Dossier, DossierMiss,
} from './core/packDocs';
import type { ToolText } from './core/toolResult';
import { documentFailureText, serviceParentOf } from './core/packDocs/documentApi';
import { serviceDocRef, targetParents } from './core/packDocs/serviceDocs';
import { projectSolution, targetCores } from './core/packDocs/targetDocs';
import { migrateLegacyDocuments } from './core/packDocs/legacyMigration';
import { DocParent, DocumentError, DocumentFailure, DocumentInfo, DocumentService } from './docService/contract';
import type { FetchRecord } from './core/packDocs/pageStore';
import { inventoryErrorOf, REQUEST_PREFIX, requestErrorText, setInventoryError } from './core/packDocs/inventoryWriter';
import { runTool } from './core/toolRun';

/** The SVD a target is served with. */
export type DeviceSvd =
    | { kind: 'vendor'; rel: string; path: string; pname?: string; summary: SvdSummary }
    | { kind: 'core'; rel: string; path: string; source: string; why: string; summary: SvdSummary }
    | { kind: 'missing'; rel: string; path: string; why: string };

/** What `inspectTarget` reports for the debug panel. */
export interface TargetInspection {
    error?: string;
    resolution?: string;
    processors?: string;
    device?: string;
    devicePack?: string;
    board?: string;
    boardPack?: string;
    cores: string[];
    npus: string[];
    docs: DocRef[];
    workspaceDirs: string[];
    svd?: PeripheralSetInfo;
    /** The Arm core peripherals, from the shipped core SVD or the CMSIS-Core header. */
    core?: PeripheralSetInfo;
    /** How the core was chosen and looked up — shown when there is no core section. */
    coreDiag?: string;
    /** The Ethos-U NPU register map(s) from the driver pack's interface header. */
    npu?: PeripheralSetInfo;
}

/** An SVD or a CMSIS-Core header as the debug panel lists it. */
export interface PeripheralSetInfo {
    /** The pdsc `svd` path, or `core_cm33.h`. */
    rel: string;
    path: string;
    exists: boolean;
    pname?: string;
    /** `ARM::CMSIS@6.3.0` for a core header. */
    pack?: string;
    coreName?: string;
    device?: string;
    error?: string;
    diag?: string;
    peripherals: { name: string; group?: string; baseAddress: number; derivedFrom?: string; registers: number; interrupts: number }[];
}

export interface PackDocsHandlerOptions {
    /** Default per-call timeout. */
    timeoutMs: number;
    /** For workspace-relative paths in the resolution line. */
    workspaceRoot?: () => string | undefined;
    /** Tests inject an extractor; otherwise the settings pick one. */
    extractor?: PdfExtractor;
}

export interface ListArgs extends TargetArgs {
    includeUnlisted?: boolean;
    timeoutMs?: number;
}

export interface SearchArgs extends TargetArgs {
    query: string;
    doc?: string;
    limit?: number;
    /** Also search PDFs the pdsc does not attribute to the device/board (off: they are listed, not searched). */
    includeUnlisted?: boolean;
    timeoutMs?: number;
}

export interface ReadArgs extends TargetArgs {
    doc: string;
    pages: string;
    maxChars?: number;
    timeoutMs?: number;
}

export interface PeripheralArgs extends TargetArgs {
    /** Instance name from the SVD: USART1, TIM2, GPIOA. */
    peripheral: string;
    /** Subset of chapters | registers | clock | irq | errata (default all). */
    aspects?: string[];
    /** Restrict to one document (id or title substring). */
    doc?: string;
    /** Processor name on multi-core devices (picks the SVD). */
    pname?: string;
    maxRegisters?: number;
    maxChars?: number;
    timeoutMs?: number;
}

export interface FetchArgs extends TargetArgs {
    /** A document id from list_target_docs, or an Arm document id (`ddi0553`, `arm/ddi0553-latest`). */
    doc?: string;
    /** Alternatively a developer.arm.com/documentation URL or a direct PDF URL. */
    url?: string;
    /** Download again even when cached. */
    refresh?: boolean;
    timeoutMs?: number;
}

const TIMEOUT_NOTE = 'The work continues in the background; call again in a few seconds to pick up the result from the cache.';
/** A download of fetch_doc runs this long at most, whatever the call that started it waits: it is not tied to any call. */
const DOWNLOAD_BUDGET_MS = 600_000;
/** Kept back from a call's deadline, so that it answers "still downloading" itself before the tool's timeout does. */
const DOWNLOAD_REPLY_MARGIN_MS = 1_500;

/** One download of fetch_doc, shared by every call for the document while it runs. */
interface DownloadJob {
    readonly startedAt: number;
    readonly controller: AbortController;
    readonly outcome: Promise<FetchOutcome>;
    bytes: number;
    total: number | undefined;
}

/** The last failed download of a document: what failed, how often, and whether a reply has said so. */
interface DownloadFailure {
    outcome: Extract<FetchOutcome, { ok: false }>;
    attempts: number;
    reported: boolean;
}

/**
 * The failure a document service rejected with: its `DocumentFailure`, or
 * one of another bundle (CMSIS Solution's service) read by its shape, as
 * `documentFailureText()` reads it. Undefined for any other rejection.
 */
function failureOf(caught: unknown): DocumentError | undefined {
    if (caught instanceof DocumentFailure) {
        return caught.error;
    }
    const error = (caught as { error?: { kind?: unknown } | null } | undefined)?.error;
    return error !== undefined && error !== null && typeof error.kind === 'string' ? error as DocumentError : undefined;
}

export class PackDocsHandler {
    private readonly store: PageStore;
    private extractor: PdfExtractor;
    /** Documents seen by the last list/search, so read_doc_pages can take an id alone. */
    private readonly knownDocs = new Map<string, DocRef>();
    private readonly chapterCache = new Map<string, Chapter[]>();
    /** fetch_doc downloads in flight, by document id. */
    private readonly downloads = new Map<string, DownloadJob>();
    /** The last failed download of each document, until one succeeds. */
    private readonly downloadFailures = new Map<string, DownloadFailure>();
    /** The `error` texts this extension wrote into the inventory (stage 2), by inventory file, parent and name. */
    private readonly inventoryWrites = new Map<string, string>();
    /** The device and board of the last resolved target, as inventory keys. */
    private lastTarget: { device?: string; board?: string; solution?: string; filedDevice?: string } = {};
    /** The csolution each resolution counted as the project's (`projectSolution`), so that one call asks CMSIS Solution once. */
    private readonly projectSolutions = new WeakMap<TargetResolution, string | undefined>();
    /** Per resolution, the device keys `filingParent` files by: the API's and, where it lacks the vendor, the vendored one. */
    private readonly filings = new WeakMap<TargetResolution, { device?: string; filedDevice?: string }>();
    /** This window's move of what the retired document path left into the service; shared by concurrent calls. */
    private migration: Promise<unknown> | undefined;
    private callCounter = 0;

    constructor(private readonly host: PackDocsHost, private readonly options: PackDocsHandlerOptions) {
        this.store = new PageStore(host.storageDir, host.log, host.indexDir);
        this.extractor = options.extractor ?? selectExtractor(host.settings());
    }

    /** Re-read extractor settings (path may have changed). */
    public refreshSettings(): void {
        if (!this.options.extractor) { this.extractor = selectExtractor(this.host.settings()); }
    }

    public getStore(): PageStore { return this.store; }

    /** Stop the downloads in flight; their part files are removed. */
    public dispose(): void {
        for (const job of this.downloads.values()) { job.controller.abort(); }
        this.downloads.clear();
    }

    /** Forget what was derived from the store — after the panel cleared it. */
    public dropCaches(): void { this.chapterCache.clear(); }
    public getExtractor(): PdfExtractor { return this.extractor; }

    // ------------------------------------------------------------------ tools

    public handleListTargetDocs(args: ListArgs): Promise<ToolText> {
        return this.run('list_target_docs', args, async (log) => {
            const target = await this.resolve(args, log);
            if ('error' in target) { return target.error; }
            const { docs, notes, workspaceDirs, processors, npus } = this.collect(this.hostWith(args), target);
            return renderDocList(this.describe(target), docs, notes, { workspaceDirs, processors: describeProcessors(processors, npus) || undefined });
        });
    }

    public handleSearchTargetDocs(args: SearchArgs): Promise<ToolText> {
        return this.run('search_target_docs', args, async (log, deadline) => {
            if (!args.query?.trim()) { return 'query is required.'; }
            const target = await this.resolve(args, log);
            if ('error' in target) { return target.error; }
            const { docs } = this.collect(this.hostWith(args), target);

            const local = docs.filter(isReadable);
            // Unlisted PDFs (in the pack, but not attributed to this device or board by
            // the pdsc) are searched only on request: a family pack like XMC4000_DFP
            // ships every sibling device's manual, and those would swamp the results.
            // Workspace and fetched PDFs were obtained on purpose and are always searched.
            const unlistedPack = (d: DocRef) => d.scope === 'unlisted' && d.source === 'pack';
            let candidates = args.includeUnlisted ? local : local.filter(d => !unlistedPack(d));
            const unlistedSkipped = args.includeUnlisted ? [] : local.filter(unlistedPack);
            if (args.doc) {
                const wanted = args.doc.toLowerCase();
                const matches = (d: DocRef) => d.id.toLowerCase() === wanted || d.id.toLowerCase().startsWith(wanted) ||
                    d.id.toLowerCase().includes(wanted) || d.title.toLowerCase().includes(wanted);
                // A doc filter reaches unlisted documents too.
                const narrowed = local.filter(matches);
                if (!narrowed.length) {
                    return `No document matches doc '${args.doc}'. Documents: ${local.map(d => d.id).join(', ') || 'none'}.`;
                }
                candidates = narrowed;
                unlistedSkipped.length = 0;
            }

            const { loaded, indexedNow, skipped } = await this.ensureAll(candidates, log, deadline);

            // Identifiers in the query (USART1, RCC_APB2ENR, GPIOAEN) are
            // expanded with their SVD descriptions at a lower weight, so the
            // manual's wording is found even when it never spells the name.
            let expansion = { expansions: {}, notes: [] as string[] };
            try {
                const dev = this.deviceSvd(target, log);
                expansion = expandQuery(args.query, dev && 'summary' in dev ? dev.summary : undefined);
                if (expansion.notes.length) { log.debug(`query expansion: ${expansion.notes.join('; ')}`); }
            } catch (e) {
                log.debug(`query expansion skipped: ${e instanceof Error ? e.message : e}`);
            }

            const limit = Math.min(Math.max(args.limit ?? 8, 1), 25);
            const outcome = searchLoaded(loaded, args.query, limit, log, { expansions: expansion.expansions });
            return renderSearch(args.query, outcome.hits, {
                resolution: this.describe(target),
                indexedNow,
                skipped,
                searched: loaded.map(l => l.doc),
                web: docs.filter(d => d.source === 'web' && !isReadable(d)),
                unlistedSkipped,
                expandedWith: expansion.notes,
                ms: outcome.ms,
            });
        });
    }

    public handleReadDocPages(args: ReadArgs): Promise<ToolText> {
        return this.run('read_doc_pages', args, async (log, deadline) => {
            if (!args.doc) { return 'doc is required (an id from list_target_docs or search_target_docs).'; }
            if (!args.pages) { return "pages is required, e.g. '519' or '519-521'."; }
            let found = this.lookupKnown(args.doc);
            if (!found.doc && !found.ambiguous) {
                const target = await this.resolve(args, log);
                if ('error' in target) { return `Document '${args.doc}' is not known and the target could not be resolved: ${target.error}`; }
                this.collect(this.hostWith(args), target);
                found = this.lookupKnown(args.doc);
            }
            if (found.ambiguous) { return this.ambiguityMessage(args.doc, found.ambiguous); }
            const doc = found.doc;
            if (!doc) { return `No document with id '${args.doc}'. Call list_target_docs for the ids.`; }
            if (doc.source === 'web') {
                this.store.annotate(doc);
                if (!isReadable(doc)) {
                    return doc.format === 'html'
                        ? `${doc.id} is published as HTML on arm.com and cannot be read in this version (${doc.url}).`
                        : `${doc.id} is not fetched yet — call fetch_doc { doc: '${doc.id}' } first (${doc.url}).`;
                }
            }
            if (doc.missing || doc.unsupported || !doc.path) { return `${doc.id} cannot be read: ${doc.missing ? 'missing on disk' : 'not a PDF'} (${doc.path}).`; }

            let loaded = this.store.load(doc);
            if (!loaded) {
                const available = await this.extractor.available();
                if (!available.ok) { return `${doc.id} is not indexed and cannot be extracted: ${available.detail}`; }
                const why = this.oversize(doc);
                if (why) { return `${doc.id} is not indexed and will not be extracted: ${why}.`; }
                loaded = await this.store.ensure(doc, this.extractor, { timeoutMs: deadline - Date.now(), log });
            }
            const range = parsePageRange(args.pages, loaded.meta.pageCount);
            if ('error' in range) { return range.error; }
            const all = loaded.pages();
            const records = range.pages.map(p => all[p - 1]).filter(Boolean);
            const maxChars = Math.min(Math.max(args.maxChars ?? 12_000, 500), 60_000);
            return renderPages(doc, records, maxChars);
        });
    }

    public handleFetchDoc(args: FetchArgs): Promise<ToolText> {
        return this.run('fetch_doc', args, async (log, deadline) => {
            if (!args.doc && !args.url) {
                return 'Pass doc (an id from list_target_docs, or an Arm document id such as ddi0553) or url (developer.arm.com/documentation/… or a direct PDF link).';
            }
            let doc: DocRef | undefined;
            if (args.url) {
                const url = args.url.trim();
                const arm = parseArmDocUrl(url);
                if (arm) {
                    doc = this.findKnown(armDocId(arm)) ?? {
                        id: armDocId(arm), title: `Arm document ${arm.docId}`, scope: 'arm', source: 'web', url: armDocUrl(arm), arm, cached: false, indexed: false,
                    };
                } else if (/^https?:\/\//i.test(url)) {
                    const host = new URL(url).hostname;
                    doc = [...this.knownDocs.values()].find(d => d.url === url) ?? {
                        id: `web/${slug(host)}/${shortHash(url)}`, title: path.basename(new URL(url).pathname) || host, scope: 'unlisted', source: 'web', url, cached: false, indexed: false,
                    };
                } else {
                    return `url '${args.url}' is not an http(s) URL.`;
                }
            } else {
                let found = this.lookupKnown(args.doc!);
                if (!found.doc && !found.ambiguous) {
                    const target = await this.resolve(args, log);
                    if (!('error' in target)) {
                        this.collect(this.hostWith(args), target);
                        found = this.lookupKnown(args.doc!);
                    }
                }
                if (found.ambiguous) { return this.ambiguityMessage(args.doc!, found.ambiguous); }
                doc = found.doc;
                if (!doc) {
                    const arm = parseArmDocId(args.doc!);
                    if (arm) {
                        // A bare id takes the catalogue's version (ddi0439 → b, not the errata "latest").
                        if (!/-/.test(args.doc!.trim())) { arm.version = catalogueVersion(arm.docId); }
                        const entry = lookupArmDoc(arm.docId);
                        doc = {
                            id: armDocId(arm), title: entry?.title ?? `Arm document ${arm.docId}`, scope: 'arm', source: 'web', url: armDocUrl(arm), arm,
                            ...(entry ? { kind: entry.kind } : {}), cached: false, indexed: false,
                        };
                    }
                }
                if (!doc) { return `No document with id '${args.doc}'. Call list_target_docs for the ids, or pass an Arm document id (ddi0553) or a url.`; }
            }
            if (doc.source !== 'web') { return `${doc.id} is a local document (${doc.path ?? '?'}); it is searchable without fetching.`; }
            this.knownDocs.set(doc.id, doc);
            this.store.annotate(doc);

            const t0 = Date.now();
            let outcome: FetchOutcome | undefined;
            let running = this.downloads.get(doc.id);
            if (!running && !doc.cached && !args.refresh && doc.format !== 'html') {
                await this.adoptServiceCopy(doc);
                // Another call for the same document may have started its download while this one waited.
                running = this.downloads.get(doc.id);
            }
            if (running || !doc.cached || args.refresh || doc.format === 'html') {
                const dropFolder = this.host.settings().workspaceDocDirs[0];
                const failed = this.downloadFailures.get(doc.id);
                if (!running && failed && !failed.reported) {
                    // A download that failed after its call stopped waiting: say so before trying again.
                    failed.reported = true;
                    return renderFetchFailure(doc, failed.outcome, dropFolder, failed.attempts);
                }
                const job = running ?? this.startDownload(doc);
                outcome = await this.awaitDownload(job, deadline);
                if (outcome === undefined) {
                    return { text: renderDownloadRunning(doc, job.bytes, job.total, Date.now() - job.startedAt), status: 'running' };
                }
                if (!outcome.ok) {
                    const failure = this.downloadFailures.get(doc.id);
                    if (failure) { failure.reported = true; }
                    return renderFetchFailure(doc, outcome, dropFolder, failure?.attempts ?? 1);
                }
            }
            const available = await this.extractor.available();
            if (!available.ok) { return `Fetched ${doc.id} to ${doc.path}, but it cannot be indexed: ${available.detail}`; }
            const loaded = await this.store.ensure(doc, this.extractor, { timeoutMs: deadline - Date.now(), log });
            return renderFetch(doc, outcome, loaded, Date.now() - t0);
        });
    }

    public handleGetPeripheralDocs(args: PeripheralArgs): Promise<ToolText> {
        return this.run('get_peripheral_docs', args, async (log, deadline) => {
            if (!args.peripheral?.trim()) { return 'peripheral is required: an instance name from the SVD, e.g. USART1, TIM2, GPIOA, or a core peripheral such as SCB, SysTick, DWT.'; }
            const target = await this.resolve(args, log);
            if ('error' in target) { return target.error; }
            const notes: string[] = [];
            const dev = this.deviceSvd(target, log, args.pname);
            const svdRef = dev && dev.kind !== 'core' ? { rel: dev.rel } : undefined;
            let svd: SvdSummary | undefined;
            let deviceIsCore = false;
            if (dev?.kind === 'vendor') { svd = dev.summary; }
            else if (dev?.kind === 'core') { svd = dev.summary; deviceIsCore = true; notes.push(`${dev.why} — the core SVD ${dev.rel} is the device SVD`); }
            else if (dev?.kind === 'missing') { notes.push(dev.why); }
            else { notes.push(`the pdsc of ${target.devicePack ? formatPackId(target.devicePack) : 'the device pack'} names no <debug svd> for ${target.device?.name ?? 'the device'}, and no core SVD applies`); }

            const { docs } = this.collect(this.hostWith(args), target);
            let candidates = docs.filter(isReadable).filter(d => !(d.scope === 'unlisted' && d.source === 'pack'));
            if (args.doc) {
                const wanted = args.doc.toLowerCase();
                candidates = docs.filter(isReadable).filter(d => d.id.toLowerCase().includes(wanted) || d.title.toLowerCase().includes(wanted));
                if (!candidates.length) { return `No document matches doc '${args.doc}'.`; }
            }
            const { loaded, skipped } = await this.ensureAll(candidates, log, deadline);
            const dossierDocs = loaded.map(l => ({ loaded: l, chapters: this.chaptersOf(l, log) }));
            const aspects = (args.aspects ?? []).filter((a): a is Aspect => (ALL_ASPECTS as readonly string[]).includes(a));
            const opts = { aspects, maxRegisters: args.maxRegisters };

            // Vendor SVD first, then the Arm core peripherals, then the NPU register map.
            let result: Dossier | DossierMiss | undefined = svd ? buildDossier(args.peripheral, svd, dossierDocs, opts) : undefined;
            let source = deviceIsCore ? `${dev!.rel} (core SVD)` : svdRef?.rel ?? 'no vendor SVD';
            let armKinds: ArmDocKind[] | undefined = deviceIsCore && result && !('candidates' in result) ? ['arch', 'gug', 'trm'] : undefined;
            if (!result || 'candidates' in result) {
                const core = this.coreSummary(target, log);
                const npus = this.npuSummaries(target, log);
                if (core && findPeripheral(core, args.peripheral)) {
                    result = buildDossier(args.peripheral, core, dossierDocs, opts);
                    source = `${path.basename(core.file)} (Arm core peripherals${svdRef ? `; not in ${svdRef.rel}` : ''})`;
                    armKinds = ['arch', 'gug', 'trm'];
                } else {
                    const npu = npus.find(n => findPeripheral(n, args.peripheral));
                    if (npu) {
                        result = buildDossier(args.peripheral, npu, dossierDocs, opts);
                        source = `${path.basename(npu.file)} (Ethos-U driver header${svdRef ? `; not in ${svdRef.rel}` : ''})`;
                        armKinds = ['npu'];
                    } else {
                        const miss: DossierMiss = result ?? { candidates: [], groups: new Map() };
                        if (core) { miss.groups.set('Arm core peripherals', core.peripherals.filter(p => !p.derivedFrom)); }
                        if (npus.length) { miss.groups.set('NPU (Ethos-U driver)', npus.map(n => n.peripherals[0])); }
                        result = miss;
                    }
                }
            }
            const armDocs = armKinds ? docs.filter(d => d.arm && d.kind && armKinds!.includes(d.kind)) : undefined;
            const ctx = { target: this.describe(target), svdRel: source, maxChars: args.maxChars, skipped, notes, ...(armDocs?.length ? { armDocs } : {}) };
            if ('candidates' in result) { return renderDossierMiss(args.peripheral, result, ctx); }
            log.info(`${result.instance.name} (${source}): ${result.chapters.length} chapters, ${result.registerPages.filter(r => r.page).length}/${result.registerPages.length} register pages, ` +
                `${result.clock.length} clock bits, ${result.irqs.length} irqs, ${result.errata.length} errata hits in ${loaded.length} docs`);
            return renderDossier(result, ctx);
        });
    }

    // ------------------------------------------------------- inspection (debug panel)
    /**
     * The device's SVD: the vendor's from the pdsc when it is on disk; else the
     * shipped core SVD of the device's core (Arm's Cortex_DFP names none) — for
     * a bare core the core SVD simply is the device SVD.
     */
    private deviceSvd(target: TargetResolution, log: PackDocsHost['log'], pname?: string): DeviceSvd | undefined {
        const vendor = resolveSvd(this.host, target, pname);
        if (vendor?.exists) { return { kind: 'vendor', rel: vendor.rel, path: vendor.path, ...(vendor.pname ? { pname: vendor.pname } : {}), summary: loadSvd(vendor.path, log) }; }
        const t = collectTargetDocs({ ...this.host, log }, target);
        const coreName = this.chooseCore(t.processors, vendor, undefined).core;
        const why = vendor ? `device SVD ${vendor.rel} is not on disk` : `the pdsc of ${target.devicePack ? formatPackId(target.devicePack) : 'the device pack'} names no <debug svd> for ${target.device?.name ?? 'the device'}`;
        if (!coreName) { return vendor ? { kind: 'missing', rel: vendor.rel, path: vendor.path, why } : undefined; }
        const core = resolveCoreSvd(this.host.assetsDir, coreName);
        if (core?.exists) { return { kind: 'core', rel: core.file, path: core.path, source: core.source, why, summary: loadCoreSvd(core, log) }; }
        const header = resolveCoreHeader(target.packRoot, coreName);
        if (header?.exists) { return { kind: 'core', rel: header.file, path: header.path, source: header.pack, why, summary: loadCoreHeader(header, coreName, log) }; }
        return vendor ? { kind: 'missing', rel: vendor.rel, path: vendor.path, why } : undefined;
    }


    /** The cbuild-run contexts the host can see. */
    public async listContexts(): Promise<CbuildRunInfo[]> {
        const files = await this.host.findCbuildRunFiles();
        const out: CbuildRunInfo[] = [];
        for (const f of files) {
            try {
                out.push(parseCbuildRun(fs.readFileSync(f, 'utf-8'), f));
            } catch (e) {
                this.host.log.warn(`cannot read ${f}: ${e}`);
            }
        }
        return out;
    }

    /** Everything the tools would see for a target, without extracting: resolution, core, documents with cache state, the SVD, the core peripherals, the NPU. */
    public async inspectTarget(args: TargetArgs): Promise<TargetInspection> {
        const log = prefixedLog(this.host.log, '[inspect]');
        const target = await this.resolve(args, log);
        if ('error' in target) { return { error: target.error, cores: [], npus: [], docs: [], workspaceDirs: [] }; }
        const t = this.collect(this.host, target);
        const svdRef = resolveSvd(this.host, target);
        const dev = this.deviceSvd(target, log);
        let svd: PeripheralSetInfo | undefined;
        if (dev) {
            svd = { rel: dev.rel, path: dev.path, exists: dev.kind !== 'missing', ...(dev.kind === 'vendor' && dev.pname ? { pname: dev.pname } : {}), peripherals: [] };
            if (dev.kind === 'core') { svd.pack = dev.source; svd.diag = `core SVD — ${dev.why}`; }
            if (dev.kind === 'missing') { svd.error = dev.why; }
            if (dev.kind !== 'missing') {
                const summary = dev.summary;
                svd.device = summary.device;
                svd.peripherals = summary.peripherals.map(p => ({
                    name: p.name, group: groupOf(summary, p), baseAddress: p.baseAddress, derivedFrom: p.derivedFrom,
                    registers: registersOf(summary, p).length, interrupts: p.interrupts.length,
                }));
            }
        }
        let core: PeripheralSetInfo | undefined;
        const chosen = this.chooseCore(t.processors, svdRef, dev?.kind === 'vendor' ? dev.summary : undefined);
        const coreName = chosen.core;
        // The shipped core SVD (with the Arm ARM / TRM descriptions) first; the CMSIS-Core header of the installed pack otherwise.
        const coreSvd = coreName ? resolveCoreSvd(this.host.assetsDir, coreName) : undefined;
        const coreDiag = [
            `pdsc processors: ${t.processors.length ? describeProcessors(t.processors) : 'none (no <processor Dcore>)'}`,
            chosen.note,
            coreName ? `core ${coreName} → shipped SVD ${coreSvd ? `${coreSvd.file}${coreSvd.exists ? '' : ' (missing)'}` : 'none in index.json'}${this.host.assetsDir ? '' : ' (no assets directory)'}` : undefined,
        ].filter(Boolean).join('; ');
        const coreRef = coreName && !coreSvd?.exists ? resolveCoreHeader(target.packRoot, coreName) : undefined;
        if (dev?.kind === 'core') {
            core = undefined; // the SVD above is the core SVD
        } else if (coreSvd?.exists) {
            core = { rel: coreSvd.file, path: coreSvd.path, exists: true, pack: coreSvd.source, coreName, peripherals: [], diag: coreDiag };
        } else if (coreRef) {
            core = { rel: coreRef.file, path: coreRef.path, exists: coreRef.exists, pack: coreRef.pack, coreName, peripherals: [], diag: coreDiag };
        }
        if (core && core.exists) {
            try {
                const summary = coreSvd?.exists ? loadCoreSvd(coreSvd, log) : loadCoreHeader(coreRef!, coreName!, log);
                core.device = summary.device;
                core.peripherals = summary.peripherals.map(p => ({
                    name: p.name, group: p.groupName, baseAddress: p.baseAddress, derivedFrom: p.derivedFrom,
                    registers: registersOf(summary, p).length, interrupts: 0,
                }));
            } catch (e) {
                core.error = e instanceof Error ? e.message : String(e);
            }
        }
        let npu: PeripheralSetInfo | undefined;
        if (t.npus.length) {
            const refs = t.npus.map(n => resolveNpuHeader(target.packRoot, n)).filter((r): r is NonNullable<typeof r> => !!r);
            if (refs.length) {
                const first = refs[0];
                npu = { rel: refs.map(r => r.file).filter((f, i, a) => a.indexOf(f) === i).join(', '), path: first.path, exists: refs.every(r => r.exists), pack: first.pack, coreName: t.npus.join(', '), peripherals: [] };
                const svdSummary = svdRef?.exists ? loadSvd(svdRef.path, log) : undefined;
                for (const ref of refs) {
                    if (!ref.exists) { continue; }
                    try {
                        const summary = loadNpuHeader(ref, npuBaseFromSvd(svdSummary, ref.npu) ?? 0, log);
                        npu.device = (npu.device ? `${npu.device}, ` : '') + summary.device;
                        npu.peripherals.push(...summary.peripherals.map(p => ({ name: p.name, group: p.groupName, baseAddress: p.baseAddress, registers: p.registers.length, interrupts: 0 })));
                    } catch (e) {
                        npu.error = e instanceof Error ? e.message : String(e);
                    }
                }
            }
        }
        return {
            resolution: this.describe(target),
            processors: describeProcessors(t.processors, t.npus),
            device: target.device?.name,
            devicePack: target.devicePack ? formatPackId(target.devicePack) : undefined,
            board: target.board?.name,
            boardPack: target.boardPack ? formatPackId(target.boardPack) : undefined,
            cores: t.processors.map(p => p.core),
            npus: t.npus,
            docs: t.docs,
            workspaceDirs: t.workspaceDirs,
            svd,
            core,
            coreDiag: dev?.kind === 'core' ? `the SVD above is the core SVD (${dev.rel}); ${coreDiag}` : coreDiag,
            npu,
        };
    }

    /**
     * Which core the core-peripheral view is for: the pdsc processor that owns
     * the SVD (`Pname`) on multi-core devices, else the first processor, else
     * the vendor SVD's own `<cpu><name>`.
     */
    private chooseCore(processors: { pname?: string; core: string }[], svdRef: SvdRef | undefined, svd: SvdSummary | undefined): { core?: string; note?: string } {
        if (svdRef?.pname) {
            const match = processors.find(p => (p.pname ?? '').toLowerCase() === svdRef.pname!.toLowerCase());
            if (match) { return { core: match.core, note: `processor ${svdRef.pname} of the SVD` }; }
        }
        if (processors[0]) { return { core: processors[0].core, note: processors.length > 1 ? `first of ${processors.length} processors` : undefined }; }
        const fromCpu = coreFromSvdCpu(svd?.cpu?.name);
        if (fromCpu) { return { core: fromCpu, note: `core from the SVD's <cpu> ${svd!.cpu!.name}` }; }
        return { note: svd?.cpu ? `SVD <cpu> ${svd.cpu.name} not recognised` : 'no <cpu> in the SVD either' };
    }

    /** The core-peripheral summary of the target's core: the shipped core SVD, else the CMSIS-Core header of the installed pack. */
    private coreSummary(target: TargetResolution, log: PackDocsHost['log']): SvdSummary | undefined {
        const t = collectTargetDocs({ ...this.host, log }, target);
        const svdRef = resolveSvd(this.host, target);
        const coreName = this.chooseCore(t.processors, svdRef, svdRef?.exists ? loadSvd(svdRef.path, log) : undefined).core;
        if (!coreName) { return undefined; }
        const svd = resolveCoreSvd(this.host.assetsDir, coreName);
        if (svd?.exists) { return loadCoreSvd(svd, log); }
        const ref = resolveCoreHeader(target.packRoot, coreName);
        return ref?.exists ? loadCoreHeader(ref, coreName, log) : undefined;
    }

    /** One Arm core peripheral (SCB, NVIC, DWT …) of the target's core: registers with fields. */
    public async inspectCorePeripheral(args: TargetArgs, name: string): Promise<{ error: string } | { peripheral: SvdPeripheral; group?: string; registers: SvdRegister[] }> {
        const target = await this.resolve(args, this.host.log);
        if ('error' in target) { return { error: target.error }; }
        const summary = this.coreSummary(target, this.host.log);
        if (!summary) { return { error: 'no core peripherals for this target (unknown core, and the ARM::CMSIS pack is not installed)' }; }
        const peripheral = findPeripheral(summary, name);
        if (!peripheral) { return { error: `no core peripheral ${name}` }; }
        return { peripheral, group: groupOf(summary, peripheral), registers: registersOf(summary, peripheral) };
    }

    /** The NPU register maps of the target (one summary per NPU with a driver header). */
    private npuSummaries(target: TargetResolution, log: PackDocsHost['log']): SvdSummary[] {
        const t = collectTargetDocs({ ...this.host, log }, target);
        const svdRef = resolveSvd(this.host, target);
        const svdSummary = svdRef?.exists ? loadSvd(svdRef.path, log) : undefined;
        const out: SvdSummary[] = [];
        for (const n of t.npus) {
            const ref = resolveNpuHeader(target.packRoot, n);
            if (ref?.exists) { out.push(loadNpuHeader(ref, npuBaseFromSvd(svdSummary, ref.npu) ?? 0, log)); }
        }
        return out;
    }

    /** One NPU (`Ethos-U55`) of the target: the driver's register map with bitfields. */
    public async inspectNpuPeripheral(args: TargetArgs, name: string): Promise<{ error: string } | { peripheral: SvdPeripheral; group?: string; registers: SvdRegister[] }> {
        const target = await this.resolve(args, this.host.log);
        if ('error' in target) { return { error: target.error }; }
        const summaries = this.npuSummaries(target, this.host.log);
        if (!summaries.length) { return { error: 'no NPU driver header for this target (no NPU declared, or the ARM::ethos-u-core-driver pack is not installed)' }; }
        for (const summary of summaries) {
            const peripheral = findPeripheral(summary, name);
            if (peripheral) { return { peripheral, group: groupOf(summary, peripheral), registers: registersOf(summary, peripheral) }; }
        }
        return { error: `no NPU ${name}; the target has ${summaries.map(s => s.peripherals[0].name).join(', ')}` };
    }

    /** Extract + index one document that is already on disk (after an import). */
    public async indexDocument(doc: DocRef): Promise<LoadedDoc> {
        // The file is what gets extracted: an import hands in the entry it files under, which may know no size.
        let sizeBytes = doc.sizeBytes;
        if (doc.path) {
            try {
                sizeBytes = (await fs.promises.stat(doc.path)).size;
            } catch {
                // No file to measure: the store's own read says so.
            }
        }
        const why = this.oversize({ ...doc, sizeBytes });
        if (why) { throw new Error(why); }
        return this.store.ensure(doc, this.extractor, { timeoutMs: this.options.timeoutMs, log: prefixedLog(this.host.log, '[import]') });
    }

    /** One peripheral of the target's SVD: registers (through derivedFrom), fields, interrupts. */
    public async inspectPeripheral(args: TargetArgs, name: string): Promise<{ error: string } | { peripheral: SvdPeripheral; group?: string; registers: SvdRegister[] }> {
        const target = await this.resolve(args, this.host.log);
        if ('error' in target) { return { error: target.error }; }
        const dev = this.deviceSvd(target, this.host.log);
        if (!dev || dev.kind === 'missing') { return { error: dev ? dev.why : 'no SVD for this target' }; }
        const summary = dev.summary;
        const peripheral = findPeripheral(summary, name);
        if (!peripheral) { return { error: `no peripheral ${name}` }; }
        return { peripheral, group: groupOf(summary, peripheral), registers: registersOf(summary, peripheral) };
    }

    // --------------------------------------------------------------- helpers

    /** Why `doc` must not be extracted under the maxPdfMb setting, or undefined. */
    private oversize(doc: DocRef): string | undefined {
        const maxMb = this.host.settings().maxPdfMb;
        if ((doc.sizeBytes ?? 0) <= maxMb * 1024 * 1024) { return undefined; }
        return `${(doc.sizeBytes! / 1024 / 1024).toFixed(0)} MB exceeds maxPdfMb ${maxMb} (cmsis-developer-assistant.packDocs.maxPdfMb)`;
    }

    /** Extract + index the candidates that are not cached yet, within the deadline. */
    private async ensureAll(candidates: DocRef[], log: PackDocsHost['log'], deadline: number): Promise<{ loaded: LoadedDoc[]; indexedNow: { doc: DocRef; ms: number }[]; skipped: { doc: DocRef; reason: string }[] }> {
        const available = await this.extractor.available();
        if (!available.ok && candidates.some(d => !this.store.isCurrent(d))) {
            log.warn(`extractor unavailable: ${available.detail}`);
        }
        const loaded: LoadedDoc[] = [];
        const indexedNow: { doc: DocRef; ms: number }[] = [];
        const skipped: { doc: DocRef; reason: string }[] = [];
        for (const d of candidates) {
            if (this.store.isCurrent(d)) {
                const l = this.store.load(d);
                if (l) { loaded.push(l); continue; }
            }
            if (!available.ok) { skipped.push({ doc: d, reason: `cannot extract — ${available.detail}` }); continue; }
            const why = this.oversize(d);
            if (why) { skipped.push({ doc: d, reason: why }); continue; }
            const remaining = deadline - Date.now();
            if (remaining < 2000) { skipped.push({ doc: d, reason: 'not enough time left in this call; call again' }); continue; }
            const t0 = Date.now();
            try {
                const l = await this.store.ensure(d, this.extractor, { timeoutMs: remaining, log });
                loaded.push(l);
                indexedNow.push({ doc: d, ms: Date.now() - t0 });
            } catch (e) {
                log.error(`indexing ${d.id} failed`, e);
                skipped.push({ doc: d, reason: e instanceof Error ? e.message : String(e) });
            }
        }
        return { loaded, indexedNow, skipped };
    }

    /** The chapter index of a loaded document, built once per extraction. */
    private chaptersOf(l: LoadedDoc, log: PackDocsHost['log']): Chapter[] {
        const key = `${l.doc.id}#${l.meta.sha256}`;
        const hit = this.chapterCache.get(key);
        if (hit) { return hit; }
        const t0 = Date.now();
        const chapters = buildChapterIndex(l.pages());
        log.debug(`${l.doc.id}: ${chapters.length} chapters, ${chapters.reduce((n, c) => n + c.sections.length, 0)} sections in ${Date.now() - t0} ms`);
        this.chapterCache.set(key, chapters);
        while (this.chapterCache.size > 12) {
            const oldest = this.chapterCache.keys().next().value;
            if (oldest === undefined) { break; }
            this.chapterCache.delete(oldest);
        }
        return chapters;
    }

    /**
     * The target's documents plus every document fetched earlier (from the
     * store's fetch records), annotated with their cache state and remembered
     * for id lookups.
     */
    private collect(host: PackDocsHost, target: TargetResolution): TargetDocs {
        const t = collectTargetDocs(host, target);
        const ids = new Set(t.docs.map(d => d.id));
        const extra = this.store.listFetched().filter(d => !ids.has(d.id));
        if (extra.length) {
            host.log.debug(`fetched documents not in the target's set: ${extra.map(d => d.id).join(', ')}`);
            t.docs = sortDocs([...t.docs, ...extra]);
        }
        for (const d of t.docs) {
            if (d.source === 'web' || isReadable(d)) { this.store.annotate(d); }
            // This window's last failed download of it, for the state the listing shows (2.9.2, goal 3).
            const failed = this.downloadFailures.get(d.id);
            if (failed && !d.cached) { d.fetchFailure = failed.outcome.error; }
            this.knownDocs.set(d.id, d);
        }
        return t;
    }

    /**
     * Start the download of a web document as a job of its own: up to
     * `DOWNLOAD_BUDGET_MS`, whatever the call that started it waits, so that
     * a client that gives up after 60 s no longer ends it, and a later call
     * joins it instead of starting over (#103). A failure is kept for the
     * next call; a success clears it.
     */
    private startDownload(doc: DocRef): DownloadJob {
        const controller = new AbortController();
        const startedAt = Date.now();
        const progress = { bytes: 0, total: undefined as number | undefined };
        const ctx: ResolveContext = {
            ...this.fetchContext(this.host.log, startedAt + DOWNLOAD_BUDGET_MS),
            signal: controller.signal,
            onProgress: (bytes, total) => {
                job.bytes = bytes;
                job.total = total;
            },
        };
        const outcome = this.fetchVia(doc, ctx)
            .catch((e: unknown): FetchOutcome => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
            .then((settled) => {
                this.downloads.delete(doc.id);
                if (settled.ok) {
                    this.downloadFailures.delete(doc.id);
                    this.clearInventoryRequest(doc);
                } else {
                    const attempts = (this.downloadFailures.get(doc.id)?.attempts ?? 0) + 1;
                    this.downloadFailures.set(doc.id, { outcome: settled, attempts, reported: false });
                    this.host.log.info(`fetch_doc: download of ${doc.id} failed (attempt ${attempts}): ${settled.error}`);
                    // At the job's end, not the reply's: a failure after the call stopped waiting is recorded too.
                    this.recordInventoryRequest(doc, settled.error);
                }
                return settled;
            });
        const job: DownloadJob = { startedAt, controller, outcome, ...progress };
        this.downloads.set(doc.id, job);
        return job;
    }

    /** The download's outcome, or undefined when the call's deadline comes first; the download goes on. */
    private async awaitDownload(job: DownloadJob, deadline: number): Promise<FetchOutcome | undefined> {
        const leftMs = deadline - Date.now() - DOWNLOAD_REPLY_MARGIN_MS;
        if (leftMs <= 0) { return undefined; }
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), leftMs); });
        try {
            return await Promise.race([job.outcome, late]);
        } finally {
            clearTimeout(timer);
        }
    }

    private fetchContext(log: PackDocsHost['log'], deadline: number): ResolveContext {
        return {
            fetchFn: this.host.fetchFn ?? ((url, init) => fetch(url, init)),
            ...(this.host.allowPrivateHosts ? { allowPrivateHosts: true } : {}),
            userAgent: this.host.userAgent,
            log,
            timeoutMs: Math.max(1000, deadline - Date.now()),
            maxBytes: this.host.settings().maxPdfMb * 1024 * 1024,
        };
    }

    /** Extract + index every local document of the target (the human command). */
    public async indexTarget(args: TargetArgs, progress?: (message: string) => void): Promise<string> {
        const log = this.host.log;
        const target = await this.resolve(args, log);
        if ('error' in target) { return target.error; }
        const { docs } = this.collect(this.host, target);
        const local = docs.filter(isReadable);
        const available = await this.extractor.available();
        if (!available.ok) { return `Cannot extract: ${available.detail}`; }
        let done = 0, cached = 0, failed = 0;
        for (const d of local) {
            if (this.oversize(d)) { continue; }
            progress?.(`${d.id} (${done + cached + 1}/${local.length})`);
            try {
                const before = this.store.isCurrent(d);
                await this.store.ensure(d, this.extractor, { timeoutMs: this.options.timeoutMs, log });
                if (before) { cached++; } else { done++; }
            } catch (e) {
                failed++;
                log.error(`indexing ${d.id} failed`, e);
            }
        }
        return `${this.describe(target)}\nIndexed ${done}, already cached ${cached}, failed ${failed} of ${local.length} documents.`;
    }

    private findKnown(id: string): DocRef | undefined {
        return this.lookupKnown(id).doc;
    }

    /**
     * A document by id: exact, case-insensitive, then by trailing path
     * segment, then by substring — the last two only when one document
     * matches; several are reported so the agent picks, instead of reading
     * pages of whichever the map yields first.
     */
    private lookupKnown(id: string): { doc?: DocRef; ambiguous?: DocRef[] } {
        const exact = this.knownDocs.get(id);
        if (exact) { return { doc: exact }; }
        const lower = id.toLowerCase();
        for (const [k, v] of this.knownDocs) {
            if (k.toLowerCase() === lower) { return { doc: v }; }
        }
        const bySuffix = [...this.knownDocs].filter(([k]) => k.toLowerCase().endsWith(`/${lower}`)).map(([, v]) => v);
        if (bySuffix.length === 1) { return { doc: bySuffix[0] }; }
        if (bySuffix.length > 1) { return { ambiguous: bySuffix }; }
        const bySubstring = [...this.knownDocs].filter(([k]) => k.toLowerCase().includes(lower)).map(([, v]) => v);
        if (bySubstring.length === 1) { return { doc: bySubstring[0] }; }
        if (bySubstring.length > 1) { return { ambiguous: bySubstring }; }
        return {};
    }

    private ambiguityMessage(id: string, candidates: DocRef[]): string {
        return `Document id '${id}' is ambiguous — it matches ${candidates.map(d => d.id).join(', ')}. Pass one of these ids.`;
    }

    private async resolve(args: TargetArgs, log: PackDocsHost['log']): Promise<TargetResolution | { error: string }> {
        const resolved = await resolveTarget({ ...this.host, log }, args);
        if (!('error' in resolved)) {
            const key = (q: { vendor?: string; name: string; revision?: string } | undefined): string | undefined =>
                q ? `${q.vendor ? `${q.vendor}::` : ''}${q.name}${q.revision ? `:${q.revision}` : ''}` : undefined;
            const names = { device: resolved.solutionNames?.device ?? resolved.device, board: resolved.solutionNames?.board ?? resolved.board };
            // CMSIS Solution is asked at most once per resolution, within a quarter of the call's time limit; the answer is kept for it.
            const budget = (args as { timeoutMs?: number }).timeoutMs ?? this.options.timeoutMs;
            const solution = await projectSolution(this.host, resolved, Math.max(0, Math.min(3_000, Math.floor(budget / 4))));
            this.projectSolutions.set(resolved, solution);
            // CMSIS Solution files a device's documents under `Vendor::Name` (a board's under the API's name as it comes), and its
            // API may name the device without the vendor of the cbuild-run: a new document takes that vendor (`fileParent`).
            const run = resolved.device?.vendor || !resolved.cbuildRunFile ? resolved.device : this.runDevice(resolved.cbuildRunFile);
            const api = names.device;
            const filedDevice = api && !api.vendor && run?.vendor && api.name.toLowerCase() === run.name.toLowerCase() && !api.revision && !run.revision
                ? key({ ...api, vendor: run.vendor }) : undefined;
            this.lastTarget = { device: key(names.device), board: key(names.board), ...(solution ? { solution } : {}), ...(filedDevice ? { filedDevice } : {}) };
            this.filings.set(resolved, { device: this.lastTarget.device, ...(filedDevice ? { filedDevice } : {}) });
            await this.attachServiceDocs(resolved, names, solution, log);
        }
        return resolved;
    }

    /**
     * The document service of this window with the current target's parents
     * and csolution, for the Target Documents view and the commands; undefined
     * when the service is off or no target resolves.
     */
    public async serviceContext(): Promise<{ service: DocumentService; view: string; parents: DocParent[]; solution?: string; filing: { device?: string; filedDevice?: string } } | undefined> {
        const chosen = this.host.documentService?.();
        if (!chosen) { return undefined; }
        const target = await this.resolve({}, this.host.log);
        if ('error' in target) { return undefined; }
        const names = { device: target.solutionNames?.device ?? target.device, board: target.solutionNames?.board ?? target.board };
        const parents = targetParents({ ...names, devicePack: target.devicePack, boardPack: target.boardPack, cores: targetCores(this.host, target) });
        // This call's target: a listing of another one may have replaced the remembered target while resolve() waited.
        const solution = this.projectSolutions.has(target) ? this.projectSolutions.get(target) : await projectSolution(this.host, target);
        // The filing keys of this call's target too, so a listing while the picker is open does not change where it files.
        return { ...chosen, parents, ...(solution ? { solution } : {}), filing: this.filings.get(target) ?? {} };
    }

    /**
     * The parent and name under which the service keeps `doc`, adding it as a
     * reference first when the service does not list it yet (a pack's web
     * book). Undefined for a document the service cannot hold.
     */
    public async serviceEntry(doc: DocRef): Promise<{ parent: DocParent; name: string; solution?: string } | undefined> {
        const chosen = this.host.documentService?.();
        if (!chosen) { return undefined; }
        if (doc.service) {
            // Without its solution the service takes a project row for the user's entry of that name: no entry then.
            if (doc.service.scope === 'project') {
                const solution = this.lastTarget.solution;
                return solution ? { parent: doc.service.parent, name: doc.service.name, solution } : undefined;
            }
            return { parent: doc.service.parent, name: doc.service.name };
        }
        const parent = serviceParentOf(doc.inventory?.parent) ?? (doc.arm ? { all: true } as DocParent : this.fileParent(doc));
        if (!parent || !doc.url) { return undefined; }
        await chosen.service.addDocument(parent, doc.url, { title: doc.title, ...(doc.category ? { category: doc.category } : {}) });
        return { parent, name: doc.url };
    }

    /** The device and board of the last resolved target, as the inventory names them (`Vendor::Name[:Revision]`). */
    public targetKeys(): { device?: string; board?: string } {
        const { device, board, solution } = this.lastTarget;
        return { device, board, ...(solution !== undefined ? { solution } : {}) };
    }

    /** The key of an inventory request this extension wrote. */
    private inventoryKey(doc: DocRef): string | undefined {
        const known = doc.inventory;
        // Device and board documents only: the Arm commons are CMSIS Solution's catalogue, not the target's list.
        return this.host.inventoryFile && known?.parent && known.parent.tag !== 'common' && known.name
            ? `${this.host.inventoryFile}|${known.parent.tag}|${known.parent.key}|${known.name}` : undefined;
    }

    /**
     * Stage 2: the reason a document the CMSIS view lists could not be
     * fetched, written into its inventory `error`, when the setting allows
     * it and the proposed API does not take the request itself.
     */
    private recordInventoryRequest(doc: DocRef, failure: string): void {
        const key = this.inventoryKey(doc);
        if (key === undefined || this.host.settings().inventoryRequests !== true) { return; }
        const text = requestErrorText(failure, doc.url);
        const edit = setInventoryError(this.host.inventoryFile!, doc.inventory!.parent!, doc.inventory!.name!, text);
        if (edit.written) {
            this.inventoryWrites.set(key, text);
            this.host.log.info(`fetch_doc: recorded the request for ${doc.id} in ${this.host.inventoryFile}`);
        } else {
            this.host.log.debug(`fetch_doc: request for ${doc.id} not recorded in the inventory (${edit.reason})`);
        }
    }

    /** Stage 2: clear what `recordInventoryRequest` wrote, once this extension's own download succeeded. */
    private clearInventoryRequest(doc: DocRef): void {
        const key = this.inventoryKey(doc);
        if (key === undefined || this.host.settings().inventoryRequests !== true) { return; }
        // What this window wrote, else (after a reload) any error that carries this extension's mark.
        const current = inventoryErrorOf(this.host.inventoryFile!, doc.inventory!.parent!, doc.inventory!.name!);
        const written = this.inventoryWrites.get(key) ?? (current?.startsWith(REQUEST_PREFIX) ? current : undefined);
        if (written === undefined) { return; }
        const edit = setInventoryError(this.host.inventoryFile!, doc.inventory!.parent!, doc.inventory!.name!, undefined, written);
        this.inventoryWrites.delete(key);
        this.host.log.debug(`fetch_doc: inventory request for ${doc.id} ${edit.written ? 'cleared' : `left (${edit.reason})`}`);
    }

    /** The parent a new document of the target goes to: its device, else its board; a board's document goes to the board. */
    private targetParent(doc?: DocRef): DocParent | undefined {
        if (doc?.scope === 'board' && this.lastTarget.board) {
            return { board: this.lastTarget.board };
        }
        return this.lastTarget.device ? { device: this.lastTarget.device } : this.lastTarget.board ? { board: this.lastTarget.board } : undefined;
    }

    /** The parent a new document of the target is filed under: `targetParent`, as `filingParent` files it. */
    private fileParent(doc: DocRef): DocParent | undefined {
        const parent = this.targetParent(doc);
        return parent && doc.url ? this.filingParent(parent, doc.url) : parent;
    }

    /**
     * The parent under which a new user document `name` (a URL or a file) of a resolved target is filed, for `parent` as
     * the listing names it: the device's key takes the cbuild-run's vendor where the API named the device without it, as
     * CMSIS Solution's view looks it up, when `vendoredSafely` allows it; otherwise `parent`, as before. `target` holds the
     * keys of the resolution the parent came from (`serviceContext().filing`), by default the last one.
     */
    public filingParent(parent: DocParent, name: string, target: { device?: string; filedDevice?: string } = this.lastTarget): DocParent {
        const filed = target.filedDevice;
        if (!filed || !('device' in parent) || parent.device !== target.device) { return parent; }
        return this.vendoredSafely(filed, name) ? { device: filed } : parent;
    }

    /**
     * Whether a user document `name` (a URL or a file) can be filed under the vendored device key `filed` without meeting
     * anything the API's key would not. Not: a service other than the emulator; a name whose copy folder the store would
     * spell otherwise; an inventory or state file with a node shared through an alias; a row or state of that name under
     * any other parent (its row is used, as before); a row of a device of that name, or a folder under either copy folder
     * of the device, whose name differs from this document's folder only in case; a copy folder of the vendor or device
     * that is a link, is not a folder or cannot be written; anything that cannot be read. A row of that name under the
     * vendored item itself (another window's fetch that is still running) is filed there.
     */
    private vendoredSafely(filed: string, name: string): boolean {
        const service = this.host.documentService?.()?.service as { inventoryFile?: unknown; stateFile?: unknown; copiesDir?: unknown } | undefined;
        if (typeof service?.inventoryFile !== 'string' || typeof service.stateFile !== 'string' || typeof service.copiesDir !== 'string') { return false; }
        const copies: string = service.copiesDir;
        const odd = (text: string): boolean => !text || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(text) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(text);
        const isUrl = (text: string): boolean => /^https?:\/\//i.test(text);
        const baseOf = (text: string): string => (isUrl(text) ? path.posix.parse(new URL(text).pathname).name : path.parse(text).name);
        try {
            const base = baseOf(name);
            const [vendor, item] = filed.split('::');
            if (odd(base) || odd(vendor) || odd(item)) { return false; }
            const names = new Set(isUrl(name) ? [name] : [name, path.resolve(name)]);
            const nameOf = (key: unknown): string => (typeof key === 'string' ? key.slice(key.indexOf('::') + (key.includes('::') ? 2 : 0)).toLowerCase() : '');
            let ownRow = false;
            const shared = (root: unknown): boolean => {
                const seen = new Set<object>();
                const walk = (node: unknown): boolean => {
                    if (typeof node !== 'object' || node === null) { return false; }
                    if (seen.has(node)) { return true; }
                    seen.add(node);
                    return Object.values(node).some(walk);
                };
                return walk(root);
            };
            for (const file of new Set([service.inventoryFile, this.host.inventoryFile].filter((f): f is string => !!f))) {
                if (!fs.existsSync(file)) { continue; }
                const main = load(fs.readFileSync(file, 'utf-8')) as { docs?: Record<string, unknown> } | undefined;
                if (shared(main)) { return false; }
                for (const [list, owners] of Object.entries(main?.docs ?? {})) {
                    for (const owner of Array.isArray(owners) ? owners as Record<string, unknown>[] : []) {
                        for (const row of Array.isArray(owner?.docs) ? owner.docs as Record<string, unknown>[] : []) {
                            const rowName = typeof row?.name === 'string' ? row.name : String(row?.name ?? '');
                            if (names.has(rowName)) {
                                if (list === 'devices' && typeof owner.device === 'string' && owner.device.toLowerCase() === filed.toLowerCase()) { ownRow = true; continue; }
                                return false;
                            }
                            if (list === 'devices' && nameOf(owner.device) === item.toLowerCase() && rowName && baseOf(rowName).toLowerCase() === base.toLowerCase()) { return false; }
                        }
                    }
                }
            }
            if (fs.existsSync(service.stateFile)) {
                const state = load(fs.readFileSync(service.stateFile, 'utf-8')) as { docs?: unknown; projectState?: unknown } | undefined;
                if (shared(state)) { return false; }
                for (const row of [state?.docs, state?.projectState].flatMap((rows) => (Array.isArray(rows) ? rows as Record<string, unknown>[] : []))) {
                    if (typeof row?.name === 'string' && names.has(row.name) && !(typeof row.parent === 'string' && row.parent.toLowerCase() === `device:${filed}`.toLowerCase())) { return false; }
                }
            }
            for (const dir of [path.join(copies, vendor), path.join(copies, vendor, item), path.join(copies, item)]) {
                if (!fs.existsSync(dir)) { continue; }
                const st = fs.lstatSync(dir);
                if (st.isSymbolicLink() || !st.isDirectory()) { return false; }
                fs.accessSync(dir, fs.constants.W_OK);
                // Another window's running fetch of this row has made the folder of this very name: that one is this document's.
                if (dir !== path.join(copies, vendor) && fs.readdirSync(dir).some((entry) => (entry.toLowerCase() === base.toLowerCase()
                    || entry.toLowerCase().startsWith(`${base.toLowerCase()}-`)) && !(ownRow && dir === path.join(copies, vendor, item) && entry === base))) {
                    return false;
                }
            }
            // The folder the copy is made in, or the nearest one above it that is there, can be written.
            let above = copies;
            while (!fs.existsSync(above) && path.dirname(above) !== above) { above = path.dirname(above); }
            fs.accessSync(above, fs.constants.W_OK);
        } catch {
            return false;
        }
        return true;
    }

    /** The device the cbuild-run names, read again where an argument replaced it in the resolution; undefined when it cannot be read. */
    private runDevice(file: string): TargetResolution['device'] {
        try {
            return parseCbuildRun(fs.readFileSync(file, 'utf-8'), file).device;
        } catch {
            return undefined;
        }
    }

    /**
     * The document service's documents for the target's parents, attached to
     * the resolution for `collectTargetDocs` to merge (2.9.2). A service that
     * fails costs only its documents.
     */
    private async attachServiceDocs(res: TargetResolution, names: { device?: TargetResolution['device']; board?: TargetResolution['board'] },
        solution: string | undefined, log: PackDocsHost['log']): Promise<void> {
        const chosen = this.host.documentService?.();
        if (!chosen) { return; }
        await this.migrateOnce(chosen.service, log);
        const parents = targetParents({ ...names, devicePack: res.devicePack, boardPack: res.boardPack, cores: targetCores(this.host, res) });
        try {
            const lists = await Promise.all(parents.map((parent) => chosen.service.getDocuments(parent, solution)));
            res.serviceDocs = { infos: lists.flat(), view: chosen.view };
            this.registerServiceRoots(res.serviceDocs.infos);
        } catch (caught) {
            log.warn(`the document service did not answer: ${documentFailureText(caught)}`);
        }
    }

    /**
     * Where this window's documents are kept, for the Pack Docs panel: the
     * view that manages them and, for the emulated service, its inventory
     * file and folder. Undefined when the service is off.
     */
    public documentStore(): { view: string; inventory?: string; dir?: string } | undefined {
        const chosen = this.host.documentService?.();
        if (!chosen) { return undefined; }
        const { inventoryFile: inventory, copiesDir } = chosen.service as { inventoryFile?: unknown; copiesDir?: unknown };
        if (typeof inventory !== 'string') {
            return { view: chosen.view };
        }
        // The emulator keeps its copies, and their extracted text, in the folder beside its inventory (~/.cmsis/docs).
        const dir = typeof copiesDir === 'string' ? copiesDir : path.dirname(inventory);
        this.store.addRoot(dir);
        return { view: chosen.view, inventory, dir };
    }

    /** The folders of the service's copies, where their extracted text sits (`PageStore` extracts them in place). */
    private registerServiceRoots(infos: readonly DocumentInfo[]): void {
        for (const info of infos) {
            if (info.path && info.scope !== 'project') { this.store.addRoot(path.dirname(info.path)); }
        }
    }

    /** Move the retired document path's documents into the service, once per window. Never throws. */
    private migrateOnce(service: DocumentService, log: PackDocsHost['log']): Promise<unknown> {
        this.migration ??= migrateLegacyDocuments(service, this.store, log)
            .catch((caught: unknown) => log.warn(`moving the documents to the document service failed: ${documentFailureText(caught)}`));
        return this.migration;
    }

    /**
     * A copy the document service holds by now for `doc`, which this window
     * listed without one: the user imported it in another window or in
     * CMSIS Solution's view. Taken over as a listing would, so that a retry
     * does not download again. Never throws; nothing changes without a copy.
     */
    private async adoptServiceCopy(doc: DocRef): Promise<void> {
        const chosen = this.host.documentService?.();
        if (!chosen || !doc.url) { return; }
        const parent: DocParent = doc.service?.parent ?? serviceParentOf(doc.inventory?.parent) ?? (doc.arm ? { all: true } : this.targetParent(doc)) ?? { all: true };
        const name = doc.service?.name ?? doc.url;
        const solution = doc.service?.scope === 'project' ? this.lastTarget.solution : undefined;
        let infos: DocumentInfo[];
        try {
            infos = await chosen.service.getDocuments(parent, solution);
        } catch (caught) {
            this.host.log.debug(`fetch_doc: the document service did not list ${doc.id} (${documentFailureText(caught)})`);
            return;
        }
        const info = infos.find((entry) => entry.name === name && entry.path !== undefined && entry.error?.kind !== 'missing-file');
        if (!info) { return; }
        doc.service = serviceDocRef(info, chosen.view).service;
        this.registerServiceRoots([info]);
        this.store.annotate(doc);
    }

    /**
     * One download of `fetch_doc`: through the document service when there
     * is one (it keeps the copy and records a failure as the agent's
     * request), else into this extension's store as before. Either way the
     * outcome has the same shape, so the job, its progress, the failure count
     * and the texts stay as they are.
     */
    private async fetchVia(doc: DocRef, ctx: ResolveContext): Promise<FetchOutcome> {
        const chosen = this.host.documentService?.();
        if (!chosen) {
            return { ok: false, error: 'no document service in this window' };
        }
        if (!doc.url) {
            return { ok: false, error: `${doc.id} has no URL` };
        }
        const { service, view } = chosen;
        let targetParent = this.fileParent(doc);
        if (!doc.service && !doc.inventory && !doc.arm && (doc.scope === 'unlisted' || !targetParent)) {
            // fetch_doc { url }: the current target decides where the document belongs, not the one a listing saw
            // before a target switch.
            const target = await this.resolve({}, this.host.log);
            targetParent = 'error' in target ? undefined : this.fileParent(doc);
        }
        // Without a target, a document belongs to every target, as fetched documents did before.
        const parent: DocParent = doc.service?.parent ?? serviceParentOf(doc.inventory?.parent) ?? (doc.arm ? { all: true } : targetParent) ?? { all: true };
        const name = doc.service?.name ?? doc.url;
        const solution = doc.service?.scope === 'project' ? this.lastTarget.solution : undefined;
        try {
            if (!doc.service) {
                await service.addDocument(parent, doc.url, { title: doc.title, ...(doc.category ? { category: doc.category } : {}) });
            }
            const info = await service.downloadDocument(parent, name, {
                timeoutMs: ctx.timeoutMs, maxBytes: ctx.maxBytes,
                ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.onProgress ? { onProgress: ctx.onProgress } : {}),
            }, solution);
            if (!info.path) {
                return { ok: false, error: 'the document service answered without a copy' };
            }
            doc.service = { parent, name, scope: info.scope, copy: info.path, view };
            doc.path = info.path;
            doc.cached = true;
            doc.indexed = false;
            doc.format = 'pdf';
            if (info.bytes !== undefined) { doc.sizeBytes = info.bytes; }
            if (info.versionLabel) { doc.revision = info.versionLabel; }
            const sourceTitle = info.sourceTitle ?? info.title;
            if (sourceTitle && (doc.title === doc.url || doc.title === doc.id || doc.arm)) { doc.title = sourceTitle; }
            if (doc.arm && info.version) { doc.arm = { ...doc.arm, resolvedVersion: info.version, ...(info.versionLabel ? { versionLabel: info.versionLabel } : {}) }; }
            const record: FetchRecord = {
                version: 1, docId: doc.id, sourceUrl: doc.url, resolver: info.resolver ?? 'document service', kind: 'pdf', title: doc.title,
                ...(info.version ? { resolvedVersion: info.version } : {}), ...(info.versionLabel ? { versionLabel: info.versionLabel } : {}),
                ...(info.filename ? { filename: info.filename } : {}),
                downloadUrl: '', bytes: info.bytes ?? 0, sha256: info.sha256 ?? '', fetchedAt: info.downloadedAt ?? new Date().toISOString(),
                userAgent: this.host.userAgent,
            };
            return {
                ok: true, record, resolver: info.resolver ?? 'document service',
                resolved: {
                    kind: 'pdf', ...(info.version ? { version: info.version } : {}), ...(info.versionLabel ? { versionLabel: info.versionLabel } : {}),
                    ...(sourceTitle ? { title: sourceTitle } : {}), ...(info.filename ? { filename: info.filename } : {}),
                    ...(info.alternatives?.length ? { alternatives: info.alternatives } : {}),
                },
            };
        } catch (caught) {
            const known = failureOf(caught);
            const kind = known?.kind ?? 'unknown';
            // The source's own words, as before; the kind leads only where it tells the user what to do.
            const failure = known?.detail && kind !== 'login-required' && kind !== 'not-pdf'
                ? known.detail : documentFailureText(caught);
            if (kind === 'html') {
                // The service has recorded that the document is HTML only (the failure on its entry): the listing reads it from
                // there. The reply names the document and its edition, which the entry takes too.
                const found = await resolveDocument(doc, ctx);
                if (!found.ok || found.resolved.kind !== 'html') {
                    return { ok: false, error: failure };
                }
                if (doc.service?.scope !== 'project') {
                    try {
                        await service.addDocument(parent, name, { title: doc.title, ...(found.resolved.versionLabel ? { versionLabel: found.resolved.versionLabel } : {}) });
                    } catch (noted) {
                        this.host.log.debug(`fetch_doc: the edition of ${doc.id} was not recorded (${documentFailureText(noted)})`);
                    }
                }
                return htmlOnlyOutcome(doc, found.resolved, found.resolver);
            }
            // Only what the user can resolve becomes a request: not an HTML-only document, a cancel, a limit or a blocked host.
            if (!['login-required', 'not-pdf', 'http', 'network', 'unknown'].includes(kind)) {
                return { ok: false, error: failure };
            }
            try {
                await service.requestDocument(parent, name, {
                    by: 'agent', reason: requestErrorText(failure, doc.url), title: doc.title,
                    ...(known ? { error: known } : {}),
                }, solution);
            } catch (requestFailed) {
                this.host.log.debug(`fetch_doc: the request for ${doc.id} was not recorded (${documentFailureText(requestFailed)})`);
            }
            doc.service = {
                parent, name, scope: doc.service?.scope ?? 'user', view, requested: { by: 'agent', reason: requestErrorText(failure, doc.url) },
                ...(known ? { error: { ...known } } : {}),
            };
            return { ok: false, error: failure };
        }
    }

    private describe(target: TargetResolution): string {
        return describeResolution(target, this.options.workspaceRoot?.());
    }

    private hostWith(args: ListArgs | SearchArgs | ReadArgs | FetchArgs | PeripheralArgs): PackDocsHost {
        const includeUnlisted = 'includeUnlisted' in args && args.includeUnlisted !== undefined ? args.includeUnlisted : undefined;
        if (includeUnlisted === undefined) { return this.host; }
        return { ...this.host, settings: () => ({ ...this.host.settings(), includeUnlisted }) };
    }

    /** Timeout fence and trace for one tool call — see `runTool`. */
    private run(tool: string, args: object, body: (log: PackDocsHost['log'], deadline: number) => Promise<ToolText>): Promise<ToolText> {
        return runTool(tool, ++this.callCounter, args, this.host.log, { defaultTimeoutMs: this.options.timeoutMs, timeoutNote: TIMEOUT_NOTE }, body);
    }
}
