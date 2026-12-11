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
 * The local knowledge in the window: a folder with `.cmsis/kb/` whose
 * `.cmsis/knowledge.db` is missing or older than its units gets a
 * notification that offers to build the index, and the command *Build Local
 * Knowledge Indexes* builds every such index on demand
 * (`core/knowledge/indexer.ts`). The folders are the solution's, where
 * csolution keeps its `.cmsis/` folder: beside the `*.csolution.yml` that
 * CMSIS Solution has active, which may lie in a subfolder, and at the root of
 * each workspace folder; and the user's home folder (below). Checked at
 * activation, when a folder is added, when the window gets the focus, and a
 * moment after a unit changes. One question per folder and
 * state: *Not Now*, or a build that failed, is not asked again until a unit
 * changes, and a folder has at most one question open: changes made while it
 * is open count as answered by it. The findings of a build go to the
 * Problems view and the output channel, every time a build runs.
 *
 * The user's own units, `.cmsis/kb/` of the home folder, are built the same
 * way into `~/.cmsis/knowledge.db`, the index every window reads whatever
 * its workspace: the same command builds it, and the same question offers
 * it. Every window sees those units, so the question
 * is one for all of them: the window that has the focus asks, a window
 * without it looks again when it gets the focus, and the state asked about
 * is kept in `globalState`, where the other windows and the next start of
 * VS Code find it. So the user is asked once for each change of the units.
 *
 * A folder that has `.cmsis/units/`, the name of the previews, and no
 * `.cmsis/kb/` is told to rename it: once per window at the check, and by
 * the command. Nothing is read from the old folder and nothing is moved.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
    buildWorkspaceIndex, diagnosticLine, indexState, unitsFolderBefore, workspaceUnitsDir, WORKSPACE_UNITS, WORKSPACE_UNITS_BEFORE,
} from './core/knowledge/indexer';
import { logger } from './utils/logger';

import type { BuildIndexResult, IndexDiagnostic, IndexState } from './core/knowledge/indexer';
import type { KnowledgeHandler } from './knowledgeHandler';

const PRODUCT = 'CMSIS Developer Assistant';
const COMMAND = 'cmsis-developer-assistant.buildLocalKnowledgeIndexes';
const BUILD = 'Build Index';
const NOT_NOW = 'Not Now';
const SHOW_PROBLEMS = 'Show Problems';
/** Wait this long after the last change of a unit before checking: an editor saves several files at once. */
const SETTLE_MS = 1500;
/** `globalState`: the state of the user's own units that the user was last asked about, in whichever window. */
const USER_ASKED_KEY = 'cmsis-developer-assistant.userKnowledge.asked';

/** A folder whose knowledge units this window builds into an index. */
export interface KnowledgeFolder {
    /** The folder that holds `.cmsis`: a workspace folder, the folder of a solution, or the user's home folder. */
    root: string;
    /** The name of the workspace folder, `solution <name>` for a solution's folder below it; for the home folder a name for the log. */
    name: string;
    /** The user's own units: their index is read in every window, whatever its workspace. */
    user: boolean;
}

/** The index of a folder as a message names it. */
function indexName(folder: KnowledgeFolder): string {
    return folder.user ? `the index of your knowledge units in ${workspaceUnitsDir(folder.root)}` : `the knowledge index of ${folder.name}`;
}

/**
 * A path as plain text in a notification: VS Code turns `[text](target)` in
 * its message into a link, so brackets, `%` and control characters are
 * written as in a URL (`%5B`).
 */
function plainPath(file: string): string {
    return file.replace(/[%[\]\u0000-\u001f\u007f]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/**
 * The notification of a written index. The real place of an index written
 * through a `.cmsis` link out of the folder (`result.linkedTo`) is named as
 * plain text; not for the user's own `~/.cmsis`, under whatever name the
 * folder is reached: a link there is the user's own set-up.
 */
export function builtNotice(folder: KnowledgeFolder, home: string | undefined, result: BuildIndexResult): string {
    const units = result.counts.units;
    const warnings = result.diagnostics.filter((item) => item.severity === 'warning').length;
    const own = folder.user || (home !== undefined && sameInode(folder.root, home));
    return `${PRODUCT}: built ${indexName(folder)}: ${units} unit${units === 1 ? '' : 's'}${warnings > 0 ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}.`
        + (own || result.linkedTo === undefined ? '' : ` Its .cmsis folder is a link: the index lies in ${plainPath(result.linkedTo)}.`);
}

/** Whether two paths are one folder by device and inode; false when either cannot be read. */
function sameInode(one: string, other: string): boolean {
    try {
        const first = fs.statSync(one, { bigint: true });
        const second = fs.statSync(other, { bigint: true });
        return first.dev === second.dev && first.ino === second.ino;
    } catch {
        return false;
    }
}

/** The question a state asks; undefined when there is nothing to ask. */
function question(folder: KnowledgeFolder, state: IndexState): string | undefined {
    if (state.kind === 'missing') {
        return folder.user
            ? `${PRODUCT}: your knowledge units in ${workspaceUnitsDir(folder.root)} have no index. Build the index so that the knowledge tools find them in every workspace?`
            : `${PRODUCT}: ${folder.name} has knowledge units in ${WORKSPACE_UNITS} but no index. Build the index so that the knowledge tools find them?`;
    }
    if (state.kind === 'stale') {
        return folder.user
            ? `${PRODUCT}: the index of your knowledge units is older than the units in ${workspaceUnitsDir(folder.root)}. Build it again?`
            : `${PRODUCT}: the knowledge index of ${folder.name} is older than its units in ${WORKSPACE_UNITS}. Build it again?`;
    }
    return undefined;
}

/** What a folder is told whose units are still under the name the previews gave the folder. */
function renameText(name: string): string {
    return `${PRODUCT}: ${name} keeps its knowledge units in ${WORKSPACE_UNITS_BEFORE}, the name of the folder in the previews. `
        + `This version reads them from ${WORKSPACE_UNITS}: rename the folder, then build the index.`;
}

/** What `indexState` says, as the key of one question: a changed unit gives a new key. */
function stateKey(state: IndexState): string {
    return state.kind === 'none' ? 'none' : `${state.kind}|${state.newest}`;
}

/** Whether two paths name one folder, through whatever links. */
function sameFolder(one: string, other: string): boolean {
    const real = (dir: string): string => {
        try {
            return fs.realpathSync(dir);
        } catch {
            return path.resolve(dir);
        }
    };
    return real(one) === real(other);
}

/** The folder that holds the `.cmsis/kb` a file lies in; undefined when it lies in none. */
export function unitsRootOf(file: string, paths: typeof path.posix = path): string | undefined {
    const marker = `${paths.sep}.cmsis${paths.sep}kb${paths.sep}`;
    const at = `${file}${paths.sep}`.lastIndexOf(marker);
    return at > 0 ? file.slice(0, at) : undefined;
}

/** `solution <name>` for a folder with one `*.csolution.yml`; undefined for none or several. */
function solutionNameIn(dir: string): string | undefined {
    try {
        const solutions = fs.readdirSync(dir).filter((name) => /\.csolution\.ya?ml$/i.test(name));
        return solutions.length === 1 ? `solution ${solutions[0].replace(/\.csolution\.ya?ml$/i, '')}` : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Whether `file` is the units folder `unitsDir` or lies in it, as the Problems view
 * names it: on Windows with the drive letter in lower case. `paths` is the
 * platform's path module; a test passes `path.win32`.
 */
export function isUnitFileIn(unitsDir: string, file: string, paths: typeof path.posix = path): boolean {
    // Windows' relative() ignores case, as its file system does; a prefix test does not.
    const relative = paths.relative(unitsDir, file);
    // The folder itself too: a folder that could not be read is reported on the folder.
    return relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
}

/** Watches the knowledge units of the solution's folders and of the user, and builds their indexes. */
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
    /** The folders told to rename `.cmsis/units`. */
    private readonly told = new Set<string>();
    /** What all windows share: the state of the user's units that one of them asked about. */
    private shared: vscode.Memento | undefined;

    /**
     * @param home The user's home folder, whose `.cmsis/kb` holds the user's
     * own units; undefined leaves them alone.
     * @param activeSolutions The `*.csolution.yml` CMSIS Solution has active;
     * by default what the knowledge handler's host says.
     */
    constructor(
        private readonly knowledge: KnowledgeHandler | undefined,
        private readonly version: string,
        private readonly settleMs: number = SETTLE_MS,
        private readonly home: string | undefined = os.homedir(),
        private readonly activeSolutions: () => Promise<readonly string[]> = async () => (await knowledge?.activeSolutionFiles()) ?? [],
    ) { }

    /**
     * Register the commands; with `ask`, also the watchers, and check every
     * open folder (not under the extension test runner, where no
     * notification may wait for an answer).
     */
    public start(context: vscode.ExtensionContext, ask: boolean): void {
        context.subscriptions.push(this);
        this.shared = context.globalState;
        this.disposables.push(
            vscode.commands.registerCommand(COMMAND, () => this.buildAll()),
        );
        if (!ask) {
            return;
        }
        this.disposables.push(
            vscode.workspace.onDidChangeWorkspaceFolders((change) => {
                change.added.forEach((folder) => this.scheduleWorkspaceFolder(folder));
                change.removed.forEach((folder) => this.asked.delete(folder.uri.fsPath));
            }),
        );
        const watcher = vscode.workspace.createFileSystemWatcher(`**/${WORKSPACE_UNITS.split('\\').join('/')}/**`);
        const changed = (uri: vscode.Uri): void => {
            // The folder that holds this `.cmsis/kb`: a workspace folder, or a solution's folder below it.
            const root = uri.scheme === 'file' ? unitsRootOf(uri.fsPath) : undefined;
            if (root !== undefined && vscode.workspace.getWorkspaceFolder(uri) !== undefined) {
                this.schedule(this.folderAt(root));
            }
        };
        watcher.onDidCreate(changed);
        watcher.onDidChange(changed);
        watcher.onDidDelete(changed);
        this.disposables.push(watcher);
        (vscode.workspace.workspaceFolders ?? []).forEach((folder) => this.scheduleWorkspaceFolder(folder, 0));
        // The active solution's folder: CMSIS Solution may load it after this start, so again at each focus.
        const solutionsAgain = (delay: number): void => {
            void this.solutionFolders().then((folders) => folders.forEach((folder) => this.schedule(folder, delay)));
        };
        solutionsAgain(0);
        this.disposables.push(vscode.window.onDidChangeWindowState((state) => {
            if (state.focused) {
                solutionsAgain(this.settleMs);
            }
        }));

        const user = this.userFolder();
        if (user !== undefined) {
            // The user's units lie outside the workspace: a watcher of their own, and a look whenever the window
            // gets the focus, which is also when a question that waited for the focus is asked.
            const units = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(workspaceUnitsDir(user.root)), '**'));
            const unitChanged = (): void => this.schedule(user);
            units.onDidCreate(unitChanged);
            units.onDidChange(unitChanged);
            units.onDidDelete(unitChanged);
            this.disposables.push(units, vscode.window.onDidChangeWindowState((state) => {
                if (state.focused) {
                    this.schedule(user);
                }
            }));
            this.schedule(user, 0);
        }
    }

    public dispose(): void {
        this.timers.forEach((timer) => clearTimeout(timer));
        this.timers.clear();
        this.disposables.forEach((disposable) => disposable.dispose());
        this.problems?.dispose();
    }

    /** The user's home folder as a folder with units; undefined without one. */
    private userFolder(): KnowledgeFolder | undefined {
        return this.home ? { root: this.home, name: 'the user', user: true } : undefined;
    }

    /**
     * The folder `root` as a folder with units: the user's for the home
     * folder, a workspace folder under its own name, any other folder (that
     * of a solution) by the solution in it.
     */
    private folderAt(root: string): KnowledgeFolder {
        const user = this.userFolder();
        if (user !== undefined && sameFolder(root, user.root)) {
            return user;
        }
        const workspace = (vscode.workspace.workspaceFolders ?? []).find((each) => each.uri.scheme === 'file' && sameFolder(each.uri.fsPath, root));
        return { root, name: workspace?.name ?? solutionNameIn(root) ?? path.basename(root), user: false };
    }

    /** The folders of the active solutions; none when CMSIS Solution gives no answer. Never throws. */
    private async solutionFolders(): Promise<KnowledgeFolder[]> {
        try {
            return (await this.activeSolutions()).map((file) => this.folderAt(path.dirname(file)));
        } catch (caught) {
            logger.debug(`knowledge: no active solution: ${caught instanceof Error ? caught.message : String(caught)}`);
            return [];
        }
    }

    /** A workspace folder on disk as a folder with units; the home folder opened as a workspace folder is the user's. */
    private folderOf(folder: vscode.WorkspaceFolder): KnowledgeFolder | undefined {
        if (folder.uri.scheme !== 'file') {
            return undefined;
        }
        const user = this.userFolder();
        return user !== undefined && sameFolder(folder.uri.fsPath, user.root) ? user : { root: folder.uri.fsPath, name: folder.name, user: false };
    }

    private scheduleWorkspaceFolder(workspaceFolder: vscode.WorkspaceFolder, delay: number = this.settleMs): void {
        const folder = this.folderOf(workspaceFolder);
        if (folder !== undefined) {
            this.schedule(folder, delay);
        }
    }

    private schedule(folder: KnowledgeFolder, delay: number = this.settleMs): void {
        const key = folder.root;
        clearTimeout(this.timers.get(key));
        this.timers.set(key, setTimeout(() => {
            this.timers.delete(key);
            void this.check(folder);
        }, delay));
    }

    /** Ask once per folder and state whether to build a missing or stale index. */
    private async check(folder: KnowledgeFolder): Promise<void> {
        const key = folder.root;
        if (this.building.has(key) || this.open.has(key)) {
            return;
        }
        let state: IndexState;
        try {
            state = indexState(key);
        } catch (caught) {
            logger.debug(`knowledge: no index state for ${key}: ${caught instanceof Error ? caught.message : String(caught)}`);
            return;
        }
        if (state.kind === 'none') {
            // Told once: an index built from the old folder is still read, but it cannot be built again.
            if (!folder.user && !this.told.has(key) && unitsFolderBefore(key) !== undefined) {
                this.told.add(key);
                logger.info(`knowledge: ${folder.name} has ${WORKSPACE_UNITS_BEFORE} and no ${WORKSPACE_UNITS}; saying to rename the folder`);
                void vscode.window.showWarningMessage(renameText(folder.name));
            }
            return;
        }
        const text = question(folder, state);
        if (text === undefined || this.askedAbout(folder) === stateKey(state)) {
            return;
        }
        if (folder.user && !vscode.window.state.focused) {
            // Every window sees these units: the one the user is at asks, this one when it gets the focus.
            return;
        }
        this.setAsked(folder, stateKey(state));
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
            this.setAsked(folder, stateKey(indexState(key)));
        }
    }

    /** The state a folder was last asked about; for the user's units, by whichever window. */
    private askedAbout(folder: KnowledgeFolder): string | undefined {
        return folder.user && this.shared !== undefined ? this.shared.get<string>(USER_ASKED_KEY) : this.asked.get(folder.root);
    }

    /** Keep the state a folder was asked about, or forget it (undefined) after a build that wrote the index. */
    private setAsked(folder: KnowledgeFolder, state: string | undefined): void {
        if (folder.user && this.shared !== undefined) {
            Promise.resolve(this.shared.update(USER_ASKED_KEY, state)).catch((caught: unknown) => {
                logger.debug(`knowledge: the question about the user's units was not recorded: ${caught instanceof Error ? caught.message : String(caught)}`);
            });
        } else if (state === undefined) {
            this.asked.delete(folder.root);
        } else {
            this.asked.set(folder.root, state);
        }
    }

    /** The workspace folders on disk, each once. */
    private workspaceFolders(): KnowledgeFolder[] {
        const folders: KnowledgeFolder[] = [];
        for (const each of vscode.workspace.workspaceFolders ?? []) {
            const folder = this.folderOf(each);
            if (folder !== undefined && !folders.some((have) => have.root === folder.root)) {
                folders.push(folder);
            }
        }
        return folders;
    }

    /**
     * The command: the index of every folder with units, one after the
     * other: the user's, each workspace folder's, the active solution's.
     */
    private async buildAll(): Promise<void> {
        const all: KnowledgeFolder[] = [];
        const user = this.userFolder();
        for (const folder of [...(user === undefined ? [] : [user]), ...this.workspaceFolders(), ...await this.solutionFolders()]) {
            if (!all.some((have) => sameFolder(have.root, folder.root))) {
                all.push(folder);
            }
        }
        const folders = all.filter((folder) => indexState(folder.root).kind !== 'none');
        if (folders.length === 0) {
            const before = all.filter((folder) => !folder.user && unitsFolderBefore(folder.root) !== undefined);
            if (before.length > 0) {
                before.forEach((folder) => void vscode.window.showWarningMessage(renameText(folder.name)));
                return;
            }
            const yours = user === undefined ? '' : `, or your own in ${workspaceUnitsDir(user.root)} for every workspace`;
            void vscode.window.showInformationMessage(`${PRODUCT}: there are no knowledge units to build. Put a solution's units in ${WORKSPACE_UNITS} `
                + `beside its *.csolution.yml${yours}, as Markdown files, one per unit, and run the command again.`);
            return;
        }
        for (const folder of folders) {
            await this.build(folder);
        }
    }

    /**
     * Build the index of a folder and report the findings: in the Problems
     * view, in the output channel and in a notification. It returns when the
     * index is built, not when the notification is answered: VS Code settles
     * a notification only when somebody closes it, and one that fades into
     * the notification centre stays open. A build that waited for it kept
     * the folder marked as building, so every later run of the command did
     * nothing until the window was reloaded (issue #163).
     */
    private async build(folder: KnowledgeFolder): Promise<void> {
        const root = folder.root;
        if (this.building.has(root)) {
            return;
        }
        this.building.add(root);
        let outcome: { text: string; failed: boolean; problems: boolean };
        try {
            // A workspace's units may name the user's; the user's own are built without knowing any workspace.
            const known = (await this.knowledge?.knownIndexFiles(!folder.user)) ?? [];
            const result = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `${PRODUCT}: building ${indexName(folder)}` },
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
            const wrote = result.rewritten ? `; wrote into ${result.out}, which another program has open` : `; wrote ${result.out}`;
            logger.info(`knowledge: ${folder.name}: ${result.counts.units} units (${types}); ${findings}${result.written ? wrote : '; no index written'}`);
            if (result.written) {
                // Forgotten, so that the next change is asked about. Units dated ahead of the clock (copied from a
                // machine whose clock is) leave the new index older than they are: that state counts as asked
                // about, or every look at the folder would offer the build again.
                const after = indexState(root);
                this.setAsked(folder, after.kind === 'current' ? undefined : stateKey(after));
                outcome = {
                    text: builtNotice(folder, this.home, result),
                    failed: false, problems: warnings > 0,
                };
            } else {
                // Not asked again until a unit changes: the state key stays.
                this.setAsked(folder, stateKey(indexState(root)));
                const units = folder.user ? `your knowledge units in ${workspaceUnitsDir(root)}` : `the knowledge units of ${folder.name}`;
                outcome = {
                    text: `${PRODUCT}: ${units} have ${findings}; no index was written. Fix the errors and build again.`,
                    failed: true, problems: true,
                };
            }
        } catch (caught) {
            const reason = caught instanceof Error ? caught.message : String(caught);
            logger.warn(`knowledge: building the index of ${folder.name} failed: ${reason}`);
            void vscode.window.showWarningMessage(`${PRODUCT}: building ${indexName(folder)} failed: ${reason}`);
            return;
        } finally {
            this.building.delete(root);
        }
        void this.announce(outcome.text, outcome.failed, outcome.problems);
    }

    /** The notification of a finished build; its button opens the Problems view. Nothing waits for the answer. */
    private async announce(text: string, failed: boolean, problems: boolean): Promise<void> {
        try {
            const buttons = problems ? [SHOW_PROBLEMS] : [];
            const answer = await (failed ? vscode.window.showWarningMessage(text, ...buttons) : vscode.window.showInformationMessage(text, ...buttons));
            if (answer === SHOW_PROBLEMS) {
                await vscode.commands.executeCommand('workbench.actions.view.problems');
            }
        } catch (caught) {
            logger.debug(`knowledge: the notification of a build failed: ${caught instanceof Error ? caught.message : String(caught)}`);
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
        // Clear the earlier findings of this folder's units, then set the new ones. Its units, not everything below
        // the folder: the home folder holds the workspace folders, whose findings are their own builds'.
        const earlier: vscode.Uri[] = [];
        const unitsDir = workspaceUnitsDir(root);
        problems.forEach((uri) => {
            if (isUnitFileIn(unitsDir, uri.fsPath)) {
                earlier.push(uri);
            }
        });
        earlier.forEach((uri) => problems.delete(uri));
        byFile.forEach((diagnostics, file) => problems.set(vscode.Uri.file(file), diagnostics));
    }
}
