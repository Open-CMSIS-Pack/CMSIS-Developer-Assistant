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
 * The knowledge of a workspace folder in the window: a folder with
 * `.cmsis/units/` whose `.cmsis/knowledge.db` is missing or older than its
 * units gets a notification that offers to build the index, and the command
 * *Build Workspace Knowledge Index* builds it on demand
 * (`core/knowledge/indexer.ts`). Checked at activation, when a folder is
 * added, and a moment after a unit changes. One question per folder and
 * state: *Not Now*, or a build that failed, is not asked again until a unit
 * changes, and a folder has at most one question open: changes made while it
 * is open count as answered by it. The findings of a build go to the
 * Problems view and the output channel.
 */

import * as vscode from 'vscode';
import * as path from 'path';

import { buildWorkspaceIndex, diagnosticLine, indexState, WORKSPACE_UNITS } from './core/knowledge/indexer';
import { logger } from './utils/logger';

import type { IndexDiagnostic, IndexState } from './core/knowledge/indexer';
import type { KnowledgeHandler } from './knowledgeHandler';

const PRODUCT = 'CMSIS Developer Assistant';
const COMMAND = 'cmsis-developer-assistant.buildWorkspaceKnowledgeIndex';
const BUILD = 'Build Index';
const NOT_NOW = 'Not Now';
const SHOW_PROBLEMS = 'Show Problems';
/** Wait this long after the last change of a unit before checking: an editor saves several files at once. */
const SETTLE_MS = 1500;

/** The question a state asks; undefined when there is nothing to ask. */
function question(name: string, state: IndexState): string | undefined {
    if (state.kind === 'missing') {
        return `${PRODUCT}: ${name} has knowledge units in ${WORKSPACE_UNITS} but no index. Build the index so that the knowledge tools find them?`;
    }
    if (state.kind === 'stale') {
        return `${PRODUCT}: the knowledge index of ${name} is older than its units in ${WORKSPACE_UNITS}. Build it again?`;
    }
    return undefined;
}

/** What `indexState` says, as the key of one question: a changed unit gives a new key. */
function stateKey(state: IndexState): string {
    return state.kind === 'none' ? 'none' : `${state.kind}|${state.newest}`;
}

/** Watches the workspace folders' knowledge units and builds their indexes. */
export class WorkspaceKnowledge implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];
    /** Made at the first build: activation under a minimal stub creates nothing it does not use. */
    private problems: vscode.DiagnosticCollection | undefined;
    /** The state each folder was last asked about (or built in, when the build failed). */
    private readonly asked = new Map<string, string>();
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly building = new Set<string>();
    /** The folders whose question is open. */
    private readonly open = new Set<string>();

    constructor(
        private readonly knowledge: KnowledgeHandler | undefined,
        private readonly version: string,
        private readonly settleMs: number = SETTLE_MS,
    ) { }

    /**
     * Register the command; with `ask`, also the watchers, and check every
     * open folder (not under the extension test runner, where no
     * notification may wait for an answer).
     */
    public start(context: vscode.ExtensionContext, ask: boolean): void {
        context.subscriptions.push(this);
        this.disposables.push(vscode.commands.registerCommand(COMMAND, () => this.buildPicked()));
        if (!ask) {
            return;
        }
        this.disposables.push(
            vscode.workspace.onDidChangeWorkspaceFolders((change) => {
                change.added.forEach((folder) => this.schedule(folder));
                change.removed.forEach((folder) => this.asked.delete(folder.uri.fsPath));
            }),
        );
        const watcher = vscode.workspace.createFileSystemWatcher(`**/${WORKSPACE_UNITS.split('\\').join('/')}/**`);
        const changed = (uri: vscode.Uri): void => {
            const folder = vscode.workspace.getWorkspaceFolder(uri);
            if (folder !== undefined) {
                this.schedule(folder);
            }
        };
        watcher.onDidCreate(changed);
        watcher.onDidChange(changed);
        watcher.onDidDelete(changed);
        this.disposables.push(watcher);
        (vscode.workspace.workspaceFolders ?? []).forEach((folder) => this.schedule(folder, 0));
    }

    public dispose(): void {
        this.timers.forEach((timer) => clearTimeout(timer));
        this.timers.clear();
        this.disposables.forEach((disposable) => disposable.dispose());
        this.problems?.dispose();
    }

    private schedule(folder: vscode.WorkspaceFolder, delay: number = this.settleMs): void {
        const key = folder.uri.fsPath;
        clearTimeout(this.timers.get(key));
        this.timers.set(key, setTimeout(() => {
            this.timers.delete(key);
            void this.check(folder);
        }, delay));
    }

    /** Ask once per folder and state whether to build a missing or stale index. */
    private async check(folder: vscode.WorkspaceFolder): Promise<void> {
        const key = folder.uri.fsPath;
        if (folder.uri.scheme !== 'file' || this.building.has(key) || this.open.has(key)) {
            return;
        }
        let state: IndexState;
        try {
            state = indexState(key);
        } catch (caught) {
            logger.debug(`knowledge: no index state for ${key}: ${caught instanceof Error ? caught.message : String(caught)}`);
            return;
        }
        const text = question(folder.name, state);
        if (text === undefined || this.asked.get(key) === stateKey(state)) {
            return;
        }
        this.asked.set(key, stateKey(state));
        logger.info(`knowledge: the index of ${folder.name} is ${state.kind === 'missing' ? 'missing' : 'older than its units'}; asking whether to build it`);
        this.open.add(key);
        let answer: string | undefined;
        try {
            answer = await vscode.window.showInformationMessage(text, BUILD, NOT_NOW);
        } finally {
            this.open.delete(key);
        }
        if (answer === BUILD) {
            await this.build(folder);
        } else {
            // Not Now, or closed: the units as they are now count as asked about, edits made meanwhile included.
            this.asked.set(key, stateKey(indexState(key)));
        }
    }

    /** The command: the folder with units, or the one the user picks. */
    private async buildPicked(): Promise<void> {
        const folders = (vscode.workspace.workspaceFolders ?? [])
            .filter((folder) => folder.uri.scheme === 'file' && indexState(folder.uri.fsPath).kind !== 'none');
        if (folders.length === 0) {
            void vscode.window.showInformationMessage(`${PRODUCT}: no workspace folder has knowledge units in ${WORKSPACE_UNITS}. Put the units there as Markdown files, one per unit, and run the command again.`);
            return;
        }
        const folder = folders.length === 1 ? folders[0]
            : (await vscode.window.showQuickPick(folders.map((each) => ({ label: each.name, description: each.uri.fsPath, folder: each })),
                { title: 'Build Workspace Knowledge Index' }))?.folder;
        if (folder !== undefined) {
            await this.build(folder);
        }
    }

    private async build(folder: vscode.WorkspaceFolder): Promise<void> {
        const root = folder.uri.fsPath;
        if (this.building.has(root)) {
            return;
        }
        this.building.add(root);
        try {
            const known = (await this.knowledge?.knownIndexFiles()) ?? [];
            const result = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `${PRODUCT}: building the knowledge index of ${folder.name}` },
                async () => buildWorkspaceIndex(root, {
                    known,
                    builderVersion: this.version,
                    // The window's open index set holds the old file; Windows refuses to replace an open file.
                    beforeReplace: () => this.knowledge?.dispose(),
                }),
            );
            this.report(root, result.diagnostics);
            const errors = result.diagnostics.filter((item) => item.severity === 'error').length;
            const warnings = result.diagnostics.filter((item) => item.severity === 'warning').length;
            const types = Object.entries(result.counts.types).map(([type, count]) => `${type} ${count}`).join(', ') || 'none';
            const findings = `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
            logger.info(`knowledge: ${folder.name}: ${result.counts.units} units (${types}); ${findings}${result.written ? `; wrote ${result.out}` : '; no index written'}`);
            if (result.written) {
                this.asked.delete(root);
                const message = `${PRODUCT}: built the knowledge index of ${folder.name}: ${result.counts.units} units${warnings > 0 ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}.`;
                const answer = await (warnings > 0 ? vscode.window.showInformationMessage(message, SHOW_PROBLEMS) : vscode.window.showInformationMessage(message));
                if (answer === SHOW_PROBLEMS) {
                    await vscode.commands.executeCommand('workbench.actions.view.problems');
                }
            } else {
                // Not asked again until a unit changes: the state key stays.
                this.asked.set(root, stateKey(indexState(root)));
                const answer = await vscode.window.showWarningMessage(
                    `${PRODUCT}: the knowledge units of ${folder.name} have ${findings}; no index was written. Fix the errors and build again.`, SHOW_PROBLEMS);
                if (answer === SHOW_PROBLEMS) {
                    await vscode.commands.executeCommand('workbench.actions.view.problems');
                }
            }
        } catch (caught) {
            const reason = caught instanceof Error ? caught.message : String(caught);
            logger.warn(`knowledge: building the index of ${folder.name} failed: ${reason}`);
            void vscode.window.showWarningMessage(`${PRODUCT}: building the knowledge index of ${folder.name} failed: ${reason}`);
        } finally {
            this.building.delete(root);
        }
    }

    /** The findings in the Problems view, by unit file; those without a file in the output channel only. */
    private report(root: string, items: readonly IndexDiagnostic[]): void {
        const problems = this.problems ??= vscode.languages.createDiagnosticCollection('cmsis-knowledge');
        const byFile = new Map<string, vscode.Diagnostic[]>();
        for (const item of items) {
            if (item.severity !== 'note') {
                logger.info(`knowledge: ${diagnosticLine(root, item)}`);
            }
            if (item.file === undefined) {
                continue;
            }
            const line = Math.max(0, (item.line ?? 1) - 1);
            const severity = item.severity === 'error' ? vscode.DiagnosticSeverity.Error
                : item.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
            const diagnostic = new vscode.Diagnostic(new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER), item.message, severity);
            diagnostic.source = 'knowledge index';
            byFile.set(item.file, [...(byFile.get(item.file) ?? []), diagnostic]);
        }
        // Clear this folder's earlier findings, then set the new ones.
        const earlier: vscode.Uri[] = [];
        const inside = root.endsWith(path.sep) ? root : root + path.sep;
        problems.forEach((uri) => {
            if (uri.fsPath.startsWith(inside)) {
                earlier.push(uri);
            }
        });
        earlier.forEach((uri) => problems.delete(uri));
        byFile.forEach((diagnostics, file) => problems.set(vscode.Uri.file(file), diagnostics));
    }
}
