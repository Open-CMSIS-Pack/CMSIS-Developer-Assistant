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
 * The seam between the pure pack-docs core and whatever hosts it: this
 * extension today, the CMSIS Developer Assistant after the merge. Nothing
 * under `core/packDocs/` imports `vscode`; everything it needs from the
 * host arrives through this interface.
 */

import type { ActivePackFolders } from '../solutionAnswers';
import { ActiveContextHint } from './cbuildRun';
import type { DocumentService } from '../../docService/contract';

export interface PackDocsLog {
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
    error(message: string, error?: unknown): void;
}

export interface PackDocsSettings {
    /**
     * `pdfjs` is bundled and needs nothing installed; `pdftotext` (poppler)
     * must be on the PATH; `auto` takes pdfjs.
     */
    extractor: 'auto' | 'pdftotext' | 'pdfjs';
    /** Executable name or absolute path. */
    pdftotextPath: string;
    /** PDFs above this size are listed but never extracted. */
    maxPdfMb: number;
    /** Also report PDFs inside the pack that no `<book>` references. */
    includeUnlisted: boolean;
    /**
     * Folders, relative to each workspace folder, whose PDFs are listed and
     * searched with the target's documents — where the bring-up skills ask
     * the user to drop documents they could not fetch.
     */
    workspaceDocDirs: string[];
    /**
     * The retired user documents folder, read once to copy its documents
     * into the document service. Empty: `~/.cmsis-pack-docs/user`.
     */
    userDocsDir: string;
    /**
     * Write the reason of a failed `fetch_doc` into the `error` of the
     * document in CMSIS Solution's inventory (`~/.cmsis/docs.yml`), so the
     * CMSIS view shows it (2.9.2 stage 2). Off unless set.
     */
    inventoryRequests?: boolean;
    /**
     * The document service (2.9.2): `auto` takes CMSIS Solution's when its
     * API offers one, else the emulator inside this extension; `emulated`
     * always the emulator.
     */
    documentService?: 'auto' | 'emulated';
}

export interface PackDocsHost {
    /**
     * `$CMSIS_PACK_ROOT`, else the CMSIS-Toolbox default (`%LOCALAPPDATA%\Arm\Packs`
     * on Windows, `~/.cache/arm/packs` elsewhere). `resolveTarget` prefers
     * `packRootFromToolchain()` and records the outcome as
     * `TargetResolution.packRoot`, which consumers read instead of this.
     */
    packRoot: string;
    /**
     * The extension's own store (globalStorage/packdocs): the fallback for
     * the page text, metadata and index of a document whose place in
     * `indexDir` cannot be written, and what earlier releases left there
     * until it is moved.
     */
    storageDir: string;
    /**
     * CMSIS Solution's document folder (`~/.cmsis/docs`): the page text,
     * metadata and index of a document go there, beside its copy or into the
     * folder CMSIS Solution names for it. Absent (tests): everything lies in
     * `storageDir`.
     */
    indexDir?: string;
    /**
     * CMSIS Solution's document inventory (`~/.cmsis/docs.yml`), read as a
     * source of the target's documents; absent: not read (tests).
     */
    inventoryFile?: string;
    /**
     * The document service (`src/docService/contract.ts`): CMSIS Solution's,
     * or the emulator. `view` names where the user sees and resolves the
     * documents. Absent only in tests that fetch nothing.
     */
    documentService?(): { service: DocumentService; view: string } | undefined;
    /**
     * The active target's device and board as CMSIS Solution's API version 3
     * names them (`getDeviceName`, `getBoardName`); empty without it. Never
     * rejects.
     */
    solutionHardware?(): Promise<{ device?: string; board?: string }>;
    /** The extension's `assets` directory (shipped core-peripheral SVDs under `svd/core`); absent in some tests. */
    assetsDir?: string;
    /** Every `*.cbuild-run.yml` in the workspace (solution root or out/). */
    findCbuildRunFiles(): Promise<string[]>;
    /** Absolute paths of the open workspace folders (empty when none). */
    workspaceFolders(): string[];
    /** Sent with every request `fetch_doc` makes, e.g. `cmsis-pack-docs/0.3.0`. */
    userAgent: string;
    /** Injected by tests; defaults to the global `fetch`. */
    fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
    /** Tests and loopback fixtures only: let `fetch_doc` reach local and private addresses. */
    allowPrivateHosts?: boolean;
    settings(): PackDocsSettings;
    log: PackDocsLog;
    /**
     * The csolution and target-type the CMSIS Solution panel has active, when
     * the host can ask (the VS Code extension does). Picks one cbuild-run
     * context when the workspace holds several solutions; absent or
     * undefined leaves the choice to `target` / the caller.
     */
    activeContext?(): Promise<ActiveContextHint | undefined>;
    /**
     * The pack root the CMSIS Solution extension resolves
     * (`cmsis-csolution.getPackRootPath`: `$CMSIS_PACK_ROOT` or its OS
     * default), when the host can ask and the extension is active. Asked
     * before every target resolution so both extensions look in the same
     * place; undefined, an empty answer or an error keep `packRoot`.
     */
    packRootFromToolchain?(): Promise<string | undefined>;
    /**
     * The `cbuild-run.yml` of the CMSIS Solution extension's active target
     * (`cmsis-csolution.getCbuildRunFile`), when the host can ask and the
     * extension answers with a path. `resolveTarget` takes it before the
     * workspace scan when the call names no target, file or pack, and only
     * when the file exists.
     */
    activeCbuildRunFile?(): Promise<string | undefined>;
    /**
     * The csolution the CMSIS Solution extension has active (`getSolutionFile`):
     * `active` false when it has none; undefined when it gave no answer (not
     * installed, no API version 3, a failure or no answer in time).
     */
    activeSolution?(): Promise<{ active: boolean; file?: string } | undefined>;
    /**
     * The folders the CMSIS Solution extension names for the active target's
     * DFP and BSP (`getDfpPath`, `getBspPath`), as it answers them: possibly
     * outside the pack root (a csolution `packs:` entry with `path:`), and
     * possibly relative to the cbuild.yml. A folder counts only when its
     * PDSC is the pack being located.
     */
    activePackFolders?(): Promise<ActivePackFolders>;
}

/**
 * `packRootFromToolchain()` when it answers with a non-empty path, else
 * `host.packRoot` — never throws.
 */
export async function effectivePackRoot(host: PackDocsHost): Promise<string> {
    if (!host.packRootFromToolchain) { return host.packRoot; }
    try {
        const answer = (await host.packRootFromToolchain())?.trim();
        return answer ? answer : host.packRoot;
    } catch {
        return host.packRoot;
    }
}

export const silentLog: PackDocsLog = {
    debug: () => { /* silent */ },
    info: () => { /* silent */ },
    warn: () => { /* silent */ },
    error: () => { /* silent */ },
};

export const defaultSettings: PackDocsSettings = {
    extractor: 'auto',
    pdftotextPath: 'pdftotext',
    maxPdfMb: 150,
    includeUnlisted: true,
    workspaceDocDirs: ['.agent-artifacts/docs', 'docs'],
    userDocsDir: '',
};

/** A log that prefixes every line, for the per-tool traces in the output channel. */
export function prefixedLog(log: PackDocsLog, prefix: string): PackDocsLog {
    return {
        debug: (m) => log.debug(`${prefix} ${m}`),
        info: (m) => log.info(`${prefix} ${m}`),
        warn: (m) => log.warn(`${prefix} ${m}`),
        error: (m, e) => log.error(`${prefix} ${m}`, e),
    };
}
