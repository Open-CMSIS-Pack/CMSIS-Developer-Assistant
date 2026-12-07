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
 * On-disk cache of extracted pages and their index, three sidecars per
 * document:
 *
 *   <file name>.pages.jsonl   {p, heading, text} per line
 *   <file name>.meta.json     the file, its size, mtime, sha256, page count …
 *   <file name>.idx.json      DocIndex
 *
 * With an index root, which the extension sets to CMSIS Solution's document
 * folder (`~/.cmsis/docs`), they lie there:
 *
 *   <copy folder>/                    beside the copy of a document kept in that folder, or
 *                                     kept by the document service for the user: they go when
 *                                     the copy is replaced or removed
 *   <index root>/<Vendor>/<Name>/<base>/ …   in the folder CMSIS Solution names for the document
 *                                     (`indexDir.ts`), for a file that lies elsewhere: a PDF
 *                                     of a pack, a file of a project
 *
 * Two files of one name would share such a folder: the one that comes
 * second, while the first is still there, gets `<base>-<hash of its path>`.
 * In the index root the store creates folders, writes and removes its three
 * sidecars and removes a folder it emptied; it never removes anything else
 * there. The roots the service keeps copies under are registered (`addRoot`)
 * so the listing and the clear operations find their sidecars too.
 *
 * The storage directory, the extension's own, holds the layout of earlier
 * releases. It is what a store without an index root uses (the tests), and
 * the fallback for a folder that cannot be written; sidecars found there
 * move to the document's place on first use. It also holds what the retired
 * download path left (`arm/`, `web/`), until the move to the document
 * service takes it (`legacyMigration.ts`).
 *
 *   <storageDir>/<vendor>/<pack>/<version>/<file slug>.*   pack PDFs
 *   <storageDir>/workspace/<folder hash>/<file slug>.*     workspace PDFs
 *   <storageDir>/user/<folder hash>/<file slug>.*          user documents
 *   <storageDir>/web/<id path>/doc.{pdf,pages.jsonl,meta.json,idx.json} + fetch.json   fetched web documents
 *
 * A document is re-extracted when its size or mtime changed. Concurrent
 * requests for the same document share one extraction. Pages and indexes
 * kept in memory count only while the metadata on disk is the one they
 * were read with, so a document another window extracted again is read
 * again. The store never
 * touches the network: web documents are downloaded by the handler first.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { lookupArmDoc, parseArmDocId } from './armDocs';
import { DocIndex, INDEX_VERSION, buildIndex } from './bm25Index';
import { detectHeading } from './headings';
import { PackDocsLog, silentLog } from './host';
import { indexDirOf } from './indexDir';
import { DocRef, DocSource, slug } from './pdscBooks';
import { PdfExtractor } from './pdfExtract';

export interface PageRecord {
    /** 1-based page number (section ordinal for HTML documents). */
    p: number;
    heading: string;
    text: string;
}

export interface StoreMeta {
    /** 1: written by 0.1.x for pack documents; 2: adds source, title, unit, revision. */
    version: 1 | 2;
    docId: string;
    file: string;
    size: number;
    mtimeMs: number;
    sha256: string;
    pageCount: number;
    extractor: string;
    extractMs: number;
    createdAt: string;
    source?: DocSource;
    title?: string;
    unit?: 'page' | 'section';
    revision?: string;
    arm?: { docId: string; version: string; resolvedVersion?: string; versionLabel?: string };
    sourceUrl?: string;
}

/** What the store needs to know about pages that did not come from a PDF extractor. */
export interface PagesInfo {
    extractor: string;
    extractMs: number;
    unit?: 'page' | 'section';
}

/** One extracted document as the store sees it (debug listing). */
export interface CachedDoc {
    id: string;
    title: string;
    source: DocSource;
    unit: 'page' | 'section';
    revision?: string;
    pageCount: number;
    /** Size of the source file when extracted. */
    sizeBytes: number;
    /** Size of the sidecars (pages, index, meta). */
    storedBytes: number;
    createdAt: string;
    extractor: string;
    file: string;
    fileExists: boolean;
    dir: string;
    metaPath: string;
    pagesPath: string;
    indexPath: string;
    fetch?: FetchRecord;
}

/**
 * Provenance of a web document the retired path fetched (`fetch.json` next
 * to the download). Nothing writes one any more; `html` marked a document
 * found to be HTML only, which the document service records now.
 */
export interface FetchRecord {
    version: 1;
    docId: string;
    sourceUrl: string;
    resolver: string;
    kind: 'pdf' | 'html';
    title: string;
    resolvedVersion?: string;
    versionLabel?: string;
    contentFormat?: string;
    filename?: string;
    downloadUrl: string;
    bytes: number;
    sha256: string;
    fetchedAt: string;
    userAgent: string;
}

export interface LoadedDoc {
    doc: DocRef;
    meta: StoreMeta;
    index: DocIndex;
    /** Loaded lazily; the whole document's pages. */
    pages: () => PageRecord[];
}

export interface Paths {
    dir: string;
    pages: string;
    meta: string;
    index: string;
    /** Web documents: the cached download and the record of where it came from. */
    download: string;
    fetchRecord: string;
}

function sha256File(file: string): string {
    const h = crypto.createHash('sha256');
    h.update(fs.readFileSync(file));
    return h.digest('hex');
}

/** Files and bytes a clear operation covers, and the documents they belong to. */
export interface ClearResult {
    documents: number;
    files: number;
    bytes: number;
}

export interface StoreUsage {
    /** Extracted text, metadata and index sidecars, store-wide. */
    extracted: ClearResult;
    /** The `arm/` and `web/` trees: downloads, fetch records and their extraction. */
    downloads: ClearResult;
}

/** Where `fetch_doc` keeps what it downloaded (see the layout above). */
const DOWNLOAD_DIRS = ['arm', 'web'] as const;

function isSidecar(name: string): boolean {
    return name.endsWith('.pages.jsonl') || name.endsWith('.meta.json') || name.endsWith('.idx.json');
}

/** Whether a `.meta.json` file is one this store wrote: it parses, and holds the version, document and file the store writes. */
function isStoreMeta(file: string): boolean {
    try {
        const meta = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<StoreMeta> | null;
        return meta !== null && (meta.version === 1 || meta.version === 2) && typeof meta.docId === 'string' && typeof meta.file === 'string';
    } catch {
        return false;
    }
}

/**
 * The sidecars among `files` that are the store's own: a `.meta.json` this
 * store wrote, and the `.pages.jsonl` and `.idx.json` of the same base name
 * beside it. A file of such a name that another tool or the user put there
 * is not one.
 */
function ownSidecars<T extends { path: string; name: string }>(files: readonly T[]): T[] {
    const baseOf = (file: string): string => file.replace(/\.(pages\.jsonl|meta\.json|idx\.json)$/, '');
    const bases = new Set(files.filter((f) => f.name.endsWith('.meta.json') && isStoreMeta(f.path)).map((f) => baseOf(f.path)));
    return files.filter((f) => isSidecar(f.name) && bases.has(baseOf(f.path)));
}

/** A folder as the file system spells it, links resolved; as given where it cannot be asked. */
function realDir(dir: string): string {
    try {
        return fs.realpathSync.native(dir);
    } catch {
        return path.resolve(dir);
    }
}

/** Whether two paths name one file: the same text, or the same file as the file system spells it (a link, another case). */
function sameFile(a: string, b: string): boolean {
    if (path.resolve(a) === path.resolve(b)) {
        return true;
    }
    try {
        return fs.realpathSync.native(a) === fs.realpathSync.native(b);
    } catch {
        return false;
    }
}

/** Whether `file` lies below `dir`. */
function inside(dir: string, file: string): boolean {
    const relative = path.relative(path.resolve(dir), path.resolve(file));
    return relative.length > 0 && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Whether `dir` can be written, or made: the nearest folder that exists decides. */
function canHold(dir: string): boolean {
    for (let at = path.resolve(dir); ;) {
        try {
            fs.accessSync(at, fs.constants.W_OK);
            return fs.statSync(at).isDirectory();
        } catch (caught) {
            const up = path.dirname(at);
            if ((caught as NodeJS.ErrnoException).code !== 'ENOENT' || up === at) {
                return false;
            }
            at = up;
        }
    }
}

/** 12 hex characters of sha1 — enough to keep two workspace folders apart. */
export function shortHash(text: string): string {
    return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
}

/** CMSIS Solution's local copy of a document, from its inventory, when it is a PDF on disk. */
export function inventoryPdf(doc: DocRef): { path: string; size: number } | undefined {
    // The document service's copy first (2.9.2), then CMSIS Solution's inventory's.
    const copy = doc.service?.copy ?? doc.inventory?.copy;
    if (copy === undefined || path.extname(copy).toLowerCase() !== '.pdf') {
        return undefined;
    }
    try {
        const st = fs.statSync(copy);
        return st.isFile() ? { path: copy, size: st.size } : undefined;
    } catch {
        return undefined;
    }
}

/** An entry of the memory caches: the value, and the stamp of the metadata it was read or written with. */
interface Cached<T> {
    stamp: string;
    value: T;
}

/** What tells one extraction from another: the file, its hash, when and by what it was extracted. */
function stampOf(meta: StoreMeta): string {
    return JSON.stringify([meta.file, meta.sha256, meta.createdAt, meta.extractor, meta.pageCount]);
}

export class PageStore {
    private readonly inFlight = new Map<string, Promise<LoadedDoc>>();
    /**
     * Pages and indexes read, keyed by the sidecar they came from and kept
     * with the stamp of the metadata they belong to (`stampOf`). A document
     * id names no pack version and no folder, and another window can write
     * the same sidecar: an entry counts only while the metadata read for the
     * call, which every call reads anyway, still carries its stamp.
     */
    private readonly pageCache = new Map<string, Cached<PageRecord[]>>();
    private readonly indexCache = new Map<string, Cached<DocIndex>>();
    private readonly maxCached = 6;

    /** Folders outside the storage directory that hold sidecars next to the document service's copies. */
    private readonly roots = new Set<string>();

    /**
     * `storageDir`: the extension's own store. `indexRoot`: CMSIS Solution's
     * document folder, where the index of every document goes that has a
     * place there; without it everything lies in the storage directory.
     */
    constructor(private readonly storageDir: string, private readonly log: PackDocsLog = silentLog, private readonly indexRoot?: string) { }

    /** The storage directory (for diagnostics). */
    get dir(): string { return this.storageDir; }

    /** The index root, when the store has one (for diagnostics). */
    get indexDir(): string | undefined { return this.indexRoot; }

    /** Register a folder the document service keeps its copies under, for the listing and the clear operations. */
    addRoot(dir: string): void {
        this.roots.add(path.resolve(dir));
    }

    /** The storage directory, the index root and the registered roots, each once. */
    private allRoots(): string[] {
        const roots = new Set([path.resolve(this.storageDir), ...(this.indexRoot !== undefined ? [path.resolve(this.indexRoot)] : []), ...this.roots]);
        roots.delete(path.resolve(this.storageDir));
        return [this.storageDir, ...roots];
    }

    /**
     * Every file under the storage directory and the registered roots, each
     * once: the handler registers the copy store and the folders of single
     * copies inside it, and a root can be a link to another. A file is told
     * by its place under the root as the file system spells that root; its
     * path stays as the caller's root names it.
     */
    private *allFiles(): Generator<{ path: string; name: string; size: number }> {
        const seen = new Set<string>();
        for (const root of this.allRoots()) {
            const real = realDir(root);
            for (const file of this.walkFiles(root)) {
                const key = path.join(real, path.relative(root, file.path));
                if (seen.has(key)) { continue; }
                seen.add(key);
                yield file;
            }
        }
    }

    /**
     * The sidecars of `doc` next to its file, when this extension may write
     * beside it: a PDF the document service keeps for the user, or any PDF
     * inside the index root (a copy CMSIS Solution or the service keeps
     * there, also a project document's). A project's own file lives in the
     * project and stays out of it.
     */
    private inPlace(doc: DocRef): { dir: string; fileSlug: string } | undefined {
        const kept = doc.service?.copy !== undefined && doc.service.scope !== 'project' ? doc.service.copy : undefined;
        const local = doc.path !== undefined && this.indexRoot !== undefined && inside(this.indexRoot, doc.path) ? doc.path : undefined;
        const copy = kept ?? local;
        if (!copy || path.extname(copy).toLowerCase() !== '.pdf') {
            return undefined;
        }
        const dir = path.dirname(copy);
        try {
            fs.accessSync(dir, fs.constants.W_OK);
        } catch {
            return undefined;
        }
        return { dir, fileSlug: path.basename(copy).replace(/\.pdf$/i, '') };
    }

    /**
     * The sidecars of `doc` in the folder CMSIS Solution names for it in the
     * index root, for a PDF that lies elsewhere. Another file of the same
     * name that is still there keeps the folder; this one gets a folder of
     * its own.
     */
    private inIndexRoot(doc: DocRef): { dir: string; fileSlug: string } | undefined {
        if (this.indexRoot === undefined || !doc.path || path.extname(doc.path).toLowerCase() !== '.pdf') {
            return undefined;
        }
        const dir = indexDirOf(doc, this.indexRoot);
        if (dir === undefined || !canHold(dir)) {
            return undefined;
        }
        const fileSlug = path.basename(doc.path).replace(/\.pdf$/i, '');
        const own = `${dir}-${shortHash(path.resolve(doc.path)).slice(0, 8)}`;
        if (fs.existsSync(path.join(own, `${fileSlug}.meta.json`))) {
            return { dir: own, fileSlug };
        }
        let owner: unknown;
        try {
            owner = (JSON.parse(fs.readFileSync(path.join(dir, `${fileSlug}.meta.json`), 'utf-8')) as { file?: unknown }).file;
        } catch {
            owner = undefined;
        }
        const taken = typeof owner === 'string' && !sameFile(owner, doc.path) && fs.existsSync(owner);
        return { dir: taken ? own : dir, fileSlug };
    }

    paths(doc: DocRef): Paths {
        const legacy = this.legacyPaths(doc);
        const place = this.inPlace(doc) ?? this.inIndexRoot(doc);
        if (!place) {
            return legacy;
        }
        const placed: Paths = {
            ...legacy,
            dir: place.dir,
            pages: path.join(place.dir, `${place.fileSlug}.pages.jsonl`),
            meta: path.join(place.dir, `${place.fileSlug}.meta.json`),
            index: path.join(place.dir, `${place.fileSlug}.idx.json`),
        };
        if (!this.adoptLegacy(doc, legacy, placed)) {
            return legacy;
        }
        // An index the storage directory took because the place could not be written: while it is current and the
        // place's is not, it is the one in use. Nothing at the place is removed or replaced for it.
        if (legacy.meta !== placed.meta && fs.existsSync(legacy.meta) && !this.currentAt(doc, this.metaAt(placed), placed) && this.currentAt(doc, this.metaAt(legacy), legacy)) {
            return legacy;
        }
        return placed;
    }

    /**
     * Move sidecars the storage directory holds (an earlier release's, or
     * those of a place that could not be written) to the document's place,
     * once. False when they could not be moved: they stay, and stay in use.
     */
    private adoptLegacy(doc: DocRef, from: Paths, to: Paths): boolean {
        if (fs.existsSync(to.meta) || !fs.existsSync(from.meta)) {
            return true;
        }
        try {
            fs.mkdirSync(to.dir, { recursive: true });
            for (const key of ['pages', 'index', 'meta'] as const) {
                if (!fs.existsSync(from[key])) { continue; }
                try {
                    fs.renameSync(from[key], to[key]);
                } catch {
                    // Another volume: copy, then remove.
                    fs.copyFileSync(from[key], to[key]);
                    fs.rmSync(from[key], { force: true });
                }
            }
            const meta = JSON.parse(fs.readFileSync(to.meta, 'utf-8')) as StoreMeta;
            if (doc.path && meta.file !== doc.path) {
                fs.writeFileSync(to.meta, JSON.stringify({ ...meta, file: doc.path }, null, 2));
            }
            this.pruneEmptyDirs(this.storageDir);
            this.log.info(`${doc.id}: extracted text moved to ${to.dir}`);
            return true;
        } catch (caught) {
            this.log.debug(`${doc.id}: extracted text stays in ${from.dir} (${caught instanceof Error ? caught.message : String(caught)})`);
            return false;
        }
    }

    /** The layout inside the storage directory (see the module comment). */
    private legacyPaths(doc: DocRef): Paths {
        let dir: string;
        let fileSlug: string;
        if (doc.source === 'pack' && doc.packId) {
            dir = path.join(this.storageDir, slug(doc.packId.vendor), slug(doc.packId.name), doc.packId.version ?? 'unversioned');
            fileSlug = slug(path.basename(doc.path ?? doc.id).replace(/\.pdf$/i, ''));
        } else if ((doc.source === 'workspace' || doc.source === 'user') && doc.path) {
            dir = path.join(this.storageDir, doc.source, shortHash(path.dirname(doc.path)));
            fileSlug = slug(path.basename(doc.path).replace(/\.pdf$/i, ''));
        } else {
            // Web documents: the id is the identity (arm/ddi0553-latest, web/<host>/<hash>).
            dir = path.join(this.storageDir, ...doc.id.split('/').map(s => slug(s)));
            fileSlug = 'doc';
        }
        return {
            dir,
            pages: path.join(dir, `${fileSlug}.pages.jsonl`),
            meta: path.join(dir, `${fileSlug}.meta.json`),
            index: path.join(dir, `${fileSlug}.idx.json`),
            download: path.join(dir, 'doc.pdf'),
            fetchRecord: path.join(dir, 'fetch.json'),
        };
    }

    readMeta(doc: DocRef): StoreMeta | undefined {
        return this.metaAt(this.paths(doc));
    }

    /** The store's metadata at `p`, when it is there and of a version the store reads. */
    private metaAt(p: Paths): StoreMeta | undefined {
        try {
            const meta = JSON.parse(fs.readFileSync(p.meta, 'utf-8')) as StoreMeta;
            return meta.version === 1 || meta.version === 2 ? meta : undefined;
        } catch {
            return undefined;
        }
    }

    /** Whether the cached extraction still matches the file on disk. */
    isCurrent(doc: DocRef, meta: StoreMeta | undefined = this.readMeta(doc)): boolean {
        return this.currentAt(doc, meta, this.paths(doc));
    }

    /** Whether `meta`, with the pages and index at `p`, is an extraction of the file `doc` names as it is now. */
    private currentAt(doc: DocRef, meta: StoreMeta | undefined, p: Paths): boolean {
        if (!meta || !doc.path) { return false; }
        if (!fs.existsSync(p.pages) || !fs.existsSync(p.index)) { return false; }
        try {
            const st = fs.statSync(doc.path);
            // The file it was extracted from: a folder in the index root is named by the file's name, not by its place.
            return st.size === meta.size && Math.floor(st.mtimeMs) === Math.floor(meta.mtimeMs) && typeof meta.file === 'string' && sameFile(meta.file, doc.path);
        } catch {
            return false;
        }
    }

    /**
     * Every extracted document in the store, from its `.meta.json` sidecar —
     * for the debug panel and diagnostics, not for the tools (those start
     * from the target).
     */
    listCached(): CachedDoc[] {
        const out: CachedDoc[] = [];
        for (const found of this.allFiles()) {
            if (!found.name.endsWith('.meta.json')) { continue; }
            const full = found.path;
            const dir = path.dirname(full);
            let meta: StoreMeta;
            try {
                meta = JSON.parse(fs.readFileSync(full, 'utf-8')) as StoreMeta;
            } catch {
                continue;
            }
            if (meta.version !== 1 && meta.version !== 2) { continue; }
            const base = full.slice(0, -'.meta.json'.length);
            let fetch: FetchRecord | undefined;
            try {
                fetch = JSON.parse(fs.readFileSync(path.join(dir, 'fetch.json'), 'utf-8')) as FetchRecord;
            } catch {
                fetch = undefined;
            }
            const pagesPath = `${base}.pages.jsonl`;
            let storedBytes = 0;
            for (const f of [pagesPath, `${base}.idx.json`, full]) {
                try { storedBytes += fs.statSync(f).size; } catch { /* partial */ }
            }
            out.push({
                id: meta.docId,
                title: meta.title ?? fetch?.title ?? path.basename(base),
                source: meta.source ?? (fetch ? 'web' : 'pack'),
                unit: meta.unit ?? 'page',
                ...(meta.revision ? { revision: meta.revision } : {}),
                pageCount: meta.pageCount,
                sizeBytes: meta.size,
                storedBytes,
                createdAt: meta.createdAt,
                extractor: meta.extractor,
                file: meta.file,
                fileExists: fs.existsSync(meta.file),
                dir,
                metaPath: full,
                pagesPath,
                indexPath: `${base}.idx.json`,
                ...(fetch ? { fetch } : {}),
            });
        }
        return out.sort((a, b) => a.id.localeCompare(b.id));
    }

    /** The pages of a cached document (from the debug listing). */
    readCachedPages(entry: CachedDoc): PageRecord[] {
        return fs.readFileSync(entry.pagesPath, 'utf-8').split('\n').filter(l => l.length).map(l => JSON.parse(l) as PageRecord);
    }

    readCachedIndex(entry: CachedDoc): DocIndex {
        return JSON.parse(fs.readFileSync(entry.indexPath, 'utf-8')) as DocIndex;
    }

    /**
     * Every web document the retired path fetched (or found to be HTML) —
     * read from the `fetch.json` records under `arm/` and `web/`: what the
     * move to the document service has to take, and what joins the current
     * target for as long as it could not be moved.
     */
    listFetched(): DocRef[] {
        const out: DocRef[] = [];
        const readDir = (dir: string): string[] => {
            try {
                return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(dir, e.name));
            } catch {
                return [];
            }
        };
        const dirs = [...readDir(path.join(this.storageDir, 'arm')), ...readDir(path.join(this.storageDir, 'web')).flatMap(readDir)];
        for (const dir of dirs) {
            let record: FetchRecord;
            try {
                record = JSON.parse(fs.readFileSync(path.join(dir, 'fetch.json'), 'utf-8')) as FetchRecord;
            } catch {
                continue;
            }
            if (record.version !== 1 || !record.docId) { continue; }
            const arm = parseArmDocId(record.docId);
            const entry = arm ? lookupArmDoc(arm.docId) : undefined;
            out.push({
                id: record.docId,
                title: record.title || record.docId,
                scope: arm ? 'arm' : 'unlisted',
                source: 'web',
                url: record.sourceUrl,
                ...(arm ? { arm: { ...arm, ...(record.resolvedVersion ? { resolvedVersion: record.resolvedVersion } : {}), ...(record.versionLabel ? { versionLabel: record.versionLabel } : {}) } } : {}),
                ...(entry ? { kind: entry.kind } : {}),
                ...(record.versionLabel ? { revision: record.versionLabel } : {}),
                format: record.kind,
                cached: false,
                indexed: false,
            });
        }
        return out;
    }

    /**
     * What the two clear operations would remove: the extracted text,
     * metadata and index sidecars of every document, and the `arm/` and
     * `web/` trees holding the documents `fetch_doc` downloaded (a fetched
     * document's sidecars count in both).
     */
    storeUsage(): StoreUsage {
        const usage: StoreUsage = { extracted: { documents: 0, files: 0, bytes: 0 }, downloads: { documents: 0, files: 0, bytes: 0 } };
        for (const f of ownSidecars([...this.allFiles()])) {
            usage.extracted.files++;
            usage.extracted.bytes += f.size;
            if (f.name.endsWith('.meta.json')) { usage.extracted.documents++; }
        }
        for (const sub of DOWNLOAD_DIRS) {
            for (const f of this.walkFiles(path.join(this.storageDir, sub))) {
                usage.downloads.files++;
                usage.downloads.bytes += f.size;
                if (f.name === 'fetch.json') { usage.downloads.documents++; }
            }
        }
        return usage;
    }

    /**
     * Remove every extracted text, metadata and index file the store wrote
     * (`ownSidecars`); a file of such a name it did not write stays. Downloads and
     * fetch records stay, so a fetched document is still fetched; every
     * document is extracted and indexed again on its next use. Directories
     * left empty are pruned, the store root stays.
     */
    clearExtracted(): ClearResult {
        const result: ClearResult = { documents: 0, files: 0, bytes: 0 };
        const emptied = new Set<string>();
        // Listed, and told the store's own, before the first removal: the walk must not run over folders that change under it.
        for (const f of ownSidecars([...this.allFiles()])) {
            try {
                fs.unlinkSync(f.path);
                result.files++;
                result.bytes += f.size;
                if (f.name.endsWith('.meta.json')) { result.documents++; }
                if (this.indexRoot !== undefined && inside(this.indexRoot, path.dirname(f.path))) { emptied.add(path.dirname(f.path)); }
            } catch (e) {
                this.log.warn(`page store: could not remove ${f.path}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        // In the index root only the folder a sidecar lay in goes, and only when nothing is left in it: the rest is not this store's.
        for (const dir of emptied) {
            try { fs.rmdirSync(dir); } catch { /* a copy or another file is still there */ }
        }
        this.pruneEmptyDirs(this.storageDir);
        this.pageCache.clear();
        this.indexCache.clear();
        return result;
    }

    /**
     * Remove the documents `fetch_doc` downloaded — the `arm/` and `web/`
     * trees with their PDFs, fetch records and extraction. They are offered
     * as "not fetched" again and can be fetched anew.
     */
    clearDownloads(): ClearResult {
        const result: ClearResult = { documents: 0, files: 0, bytes: 0 };
        for (const sub of DOWNLOAD_DIRS) {
            const dir = path.join(this.storageDir, sub);
            for (const f of this.walkFiles(dir)) {
                result.files++;
                result.bytes += f.size;
                if (f.name === 'fetch.json') { result.documents++; }
            }
            fs.rmSync(dir, { recursive: true, force: true });
        }
        this.pageCache.clear();
        this.indexCache.clear();
        return result;
    }

    private *walkFiles(dir: string, depth = 0): Generator<{ path: string; name: string; size: number }> {
        if (depth > 8) { return; }
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                yield* this.walkFiles(full, depth + 1);
            } else if (e.isFile()) {
                let size = 0;
                try { size = fs.statSync(full).size; } catch { /* gone meanwhile */ }
                yield { path: full, name: e.name, size };
            }
        }
    }

    /** Remove directories under `root` that hold nothing any more; `root` itself stays. */
    private pruneEmptyDirs(root: string): void {
        const prune = (dir: string, depth: number): boolean => {
            if (depth > 8) { return false; }
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return false;
            }
            let empty = true;
            for (const e of entries) {
                if (e.isDirectory() && prune(path.join(dir, e.name), depth + 1)) { continue; }
                empty = false;
            }
            if (empty && dir !== root) {
                try { fs.rmdirSync(dir); return true; } catch { return false; }
            }
            return false;
        };
        prune(root, 0);
    }

    /** The download record of a web document, when it was fetched. */
    readFetchRecord(doc: DocRef): FetchRecord | undefined {
        const p = this.paths(doc);
        try {
            const record = JSON.parse(fs.readFileSync(p.fetchRecord, 'utf-8')) as FetchRecord;
            return record.version === 1 ? record : undefined;
        } catch {
            return undefined;
        }
    }

    /** Delete a web document's download and its fetch record; its extracted text and index stay. A folder left empty goes. */
    removeDownload(doc: DocRef): void {
        const p = this.paths(doc);
        fs.rmSync(p.download, { force: true });
        fs.rmSync(p.fetchRecord, { force: true });
        this.pruneEmptyDirs(this.storageDir);
    }

    /**
     * Fill `cached`, `indexed`, `pages` (and `revision`/`unit` when stored) on
     * a DocRef without extracting. A web document this extension has not
     * downloaded is read from CMSIS Solution's copy, when its inventory has
     * one that is a PDF.
     */
    annotate(doc: DocRef): DocRef {
        if (doc.source === 'web') {
            const record = this.readFetchRecord(doc);
            const p = this.paths(doc);
            const copy = inventoryPdf(doc);
            if ((!record || record.kind !== 'pdf' || !fs.existsSync(p.download)) && copy) {
                doc.path = copy.path;
                doc.cached = true;
                doc.format = 'pdf';
                doc.sizeBytes = copy.size;
            } else if (record && record.kind === 'pdf' && fs.existsSync(p.download)) {
                doc.path = p.download;
                doc.cached = true;
                doc.format = 'pdf';
                doc.sizeBytes = record.bytes;
                if (record.versionLabel) { doc.revision = record.versionLabel; }
                if (record.title && doc.arm) { doc.title = record.title; }
            } else {
                doc.cached = false;
                doc.indexed = false;
                return doc;
            }
        }
        const meta = this.readMeta(doc);
        if (meta && this.isCurrent(doc, meta)) {
            doc.cached = true;
            doc.indexed = true;
            doc.pages = meta.pageCount;
            if (meta.revision && !doc.revision) { doc.revision = meta.revision; }
            if (meta.unit) { doc.unit = meta.unit; }
        } else {
            doc.indexed = false;
            if (doc.source !== 'web') { doc.cached = false; }
        }
        return doc;
    }

    /** Pages and index for a document, extracting and indexing on first use. */
    ensure(doc: DocRef, extractor: PdfExtractor, opts: { timeoutMs?: number; log?: PackDocsLog } = {}): Promise<LoadedDoc> {
        const key = doc.path ?? doc.id;
        const running = this.inFlight.get(key);
        if (running) {
            (opts.log ?? this.log).debug(`${doc.id}: extraction already in progress, joining`);
            return running;
        }
        const task = this.ensureNow(doc, extractor, opts).finally(() => this.inFlight.delete(key));
        this.inFlight.set(key, task);
        return task;
    }

    private async ensureNow(doc: DocRef, extractor: PdfExtractor, opts: { timeoutMs?: number; log?: PackDocsLog }): Promise<LoadedDoc> {
        const log = opts.log ?? this.log;
        if (!doc.path) { throw new Error(`${doc.id} is not a local document`); }
        const p = this.paths(doc);
        const meta = this.readMeta(doc);
        if (meta && this.isCurrent(doc, meta) && meta.extractor !== extractor.name && meta.extractor !== 'fake') {
            // A different extractor is selected now: re-extract, so one
            // document's text never mixes pdftotext and pdf.js pages.
            log.info(`${doc.id}: cached text is from ${meta.extractor}, re-extracting with ${extractor.name}`);
        } else if (meta && this.isCurrent(doc, meta)) {
            log.debug(`${doc.id}: cache hit (${meta.pageCount} pages, extracted ${meta.createdAt})`);
            const index = this.loadIndex(doc, p, meta);
            doc.cached = doc.indexed = true;
            doc.pages = meta.pageCount;
            if (meta.unit) { doc.unit = meta.unit; }
            return { doc, meta, index, pages: () => this.loadPages(doc, p, meta) };
        }

        const st = fs.statSync(doc.path);
        log.info(`${doc.id}: extracting ${path.basename(doc.path)} (${(st.size / 1024 / 1024).toFixed(1)} MB) with ${extractor.name}`);
        const result = await extractor.extract(doc.path, { timeoutMs: opts.timeoutMs, log });
        const pages: PageRecord[] = result.pages.map((text, i) => ({ p: i + 1, heading: detectHeading(text), text }));
        const now = fs.statSync(doc.path);
        if (now.size !== st.size || now.mtimeMs !== st.mtimeMs) {
            // The file changed while it was read (another window may have indexed the new one): this call gets what was
            // read, but it is neither written nor kept, so it never stands for the new file.
            log.info(`${doc.id}: ${path.basename(doc.path)} changed during the extraction; its text is not kept`);
            const index = buildIndex(doc.id, pages);
            const meta: StoreMeta = {
                version: 2, docId: doc.id, file: doc.path, size: st.size, mtimeMs: st.mtimeMs, sha256: '', pageCount: pages.length,
                extractor: result.extractor, extractMs: result.ms, createdAt: new Date().toISOString(), source: doc.source, title: doc.title, unit: 'page',
            };
            doc.pages = pages.length;
            doc.unit = 'page';
            return { doc, meta, index, pages: () => pages };
        }
        return this.ensureFromPages(doc, pages, { extractor: result.extractor, extractMs: result.ms, unit: 'page' }, log);
    }

    /**
     * Index and persist pages that are already text — the tail of an
     * extraction, or sections fetched from an HTML document. `doc.path` is
     * the file whose size/mtime decide when the cache is stale.
     */
    ensureFromPages(doc: DocRef, pages: PageRecord[], info: PagesInfo, log: PackDocsLog = this.log): LoadedDoc {
        if (!doc.path) { throw new Error(`${doc.id} has no file to key the cache on`); }
        let p = this.paths(doc);
        const st = fs.statSync(doc.path);
        const t0 = Date.now();
        const index = buildIndex(doc.id, pages);
        const indexMs = Date.now() - t0;
        const t1 = Date.now();
        const newMeta: StoreMeta = {
            version: 2,
            docId: doc.id,
            file: doc.path,
            size: st.size,
            mtimeMs: st.mtimeMs,
            sha256: sha256File(doc.path),
            pageCount: pages.length,
            extractor: info.extractor,
            extractMs: info.extractMs,
            createdAt: new Date().toISOString(),
            source: doc.source,
            title: doc.title,
            unit: info.unit ?? doc.unit ?? 'page',
            ...(doc.revision ? { revision: doc.revision } : {}),
            ...(doc.arm ? { arm: { ...doc.arm } } : {}),
            ...(doc.url ? { sourceUrl: doc.url } : {}),
        };
        const write = (to: Paths): void => {
            fs.mkdirSync(to.dir, { recursive: true });
            fs.writeFileSync(to.pages, pages.map(r => JSON.stringify(r)).join('\n') + '\n');
            fs.writeFileSync(to.index, JSON.stringify(index));
            // Last: a document counts as extracted by its metadata.
            fs.writeFileSync(to.meta, JSON.stringify(newMeta, null, 2));
        };
        try {
            write(p);
        } catch (caught) {
            // The document's place cannot be written after all: the storage directory takes the index, and paths() finds it there.
            const own = this.legacyPaths(doc);
            if (own.meta === p.meta) { throw caught; }
            log.info(`${doc.id}: the index goes to ${own.dir}, ${p.dir} cannot be written (${caught instanceof Error ? caught.message : String(caught)})`);
            write(own);
            p = own;
        }
        const tokens = Object.keys(index.postings).length;
        log.info(`${doc.id}: ${pages.length} ${newMeta.unit}s, ${tokens} distinct tokens — extract ${info.extractMs} ms, index ${indexMs} ms, write ${Date.now() - t1} ms → ${p.dir}`);
        this.remember(this.pageCache, p.pages, stampOf(newMeta), pages);
        this.remember(this.indexCache, p.index, stampOf(newMeta), index);
        doc.cached = doc.indexed = true;
        doc.pages = pages.length;
        doc.unit = newMeta.unit;
        return { doc, meta: newMeta, index, pages: () => pages };
    }

    /** Pages of an already-extracted document, or undefined when not cached. */
    load(doc: DocRef): LoadedDoc | undefined {
        const meta = this.readMeta(doc);
        if (!meta || !this.isCurrent(doc, meta)) { return undefined; }
        const p = this.paths(doc);
        doc.cached = doc.indexed = true;
        doc.pages = meta.pageCount;
        if (meta.unit) { doc.unit = meta.unit; }
        return { doc, meta, index: this.loadIndex(doc, p, meta), pages: () => this.loadPages(doc, p, meta) };
    }

    private loadIndex(doc: DocRef, p: Paths, meta: StoreMeta): DocIndex {
        const stamp = stampOf(meta);
        const hit = this.indexCache.get(p.index);
        if (hit?.stamp === stamp) { return hit.value; }
        const t0 = Date.now();
        let index = JSON.parse(fs.readFileSync(p.index, 'utf-8')) as DocIndex;
        if (index.version !== INDEX_VERSION) {
            // An index from before the heading field: rebuild it from the
            // persisted pages — seconds, and no re-extraction.
            index = buildIndex(doc.id, this.loadPages(doc, p, meta));
            fs.writeFileSync(p.index, JSON.stringify(index));
            this.log.info(`${doc.id}: index rebuilt as version ${INDEX_VERSION} (heading field) in ${Date.now() - t0} ms`);
        } else {
            this.log.debug(`${doc.id}: loaded index (${Object.keys(index.postings).length} tokens) in ${Date.now() - t0} ms`);
        }
        this.remember(this.indexCache, p.index, stamp, index);
        return index;
    }

    private loadPages(doc: DocRef, p: Paths, meta: StoreMeta): PageRecord[] {
        const stamp = stampOf(meta);
        const hit = this.pageCache.get(p.pages);
        if (hit?.stamp === stamp) { return hit.value; }
        const t0 = Date.now();
        const pages = fs.readFileSync(p.pages, 'utf-8').split('\n').filter(l => l.length).map(l => JSON.parse(l) as PageRecord);
        this.log.debug(`${doc.id}: loaded ${pages.length} pages in ${Date.now() - t0} ms`);
        this.remember(this.pageCache, p.pages, stamp, pages);
        return pages;
    }

    private remember<T>(cache: Map<string, Cached<T>>, key: string, stamp: string, value: T): void {
        cache.delete(key);
        cache.set(key, { stamp, value });
        while (cache.size > this.maxCached) {
            const oldest = cache.keys().next().value;
            if (oldest === undefined) { break; }
            cache.delete(oldest);
        }
    }
}
