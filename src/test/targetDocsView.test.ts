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
 * The Target Documents view, as far as it can be asked without the editor:
 * when it shows (a csolution in the workspace, in either spelling, also one
 * made after activation) and which task's end makes it read the target's
 * documents again. The view itself is registered once per window by the
 * extension's activation, so the tests drive the two functions behind it
 * over a workspace of their own, and its tree and its registration over a
 * handler of their own.
 */

import * as vscode from 'vscode';
import * as assert from 'assert';
import * as path from 'path';
import { LISTED_SOLUTION_GLOB, isSolutionFile } from '../core/bootstrapState';
import type { DocRef } from '../core/packDocs';
import type { PackDocsHandlers } from '../packDocsDispatch';
import { SolutionSearch, TargetDocsProvider, followSolutions, insideFolder, mayChangeTarget, registerTargetDocsView } from '../targetDocsView';

/** A workspace whose files the test names; it records the searches and hands out the watchers' listeners. */
function fakeWorkspace(files: string[], options: { watchers?: boolean } = {}): {
    workspace: SolutionSearch; files: string[]; searches: string[][]; disposed: string[];
    created(): void; deleted(): void; foldersChanged(): void;
} {
    const searches: string[][] = [];
    const disposed: string[] = [];
    const listeners: Record<'create' | 'delete' | 'folders', Array<() => void>> = { create: [], delete: [], folders: [] };
    const listen = (kind: 'create' | 'delete' | 'folders') => (listener: () => void): { dispose(): void } => {
        listeners[kind].push(listener);
        return { dispose: () => { disposed.push(kind); } };
    };
    const workspace: SolutionSearch = {
        findFiles: async (include, exclude, maxResults) => {
            searches.push([include, exclude, String(maxResults)]);
            // As the glob `**/*.csolution.{yaml,yml}` finds them.
            return files.filter(isSolutionFile).slice(0, maxResults);
        },
        onDidChangeWorkspaceFolders: listen('folders'),
    };
    if (options.watchers !== false) {
        workspace.createFileSystemWatcher = (glob, ignoreCreate, ignoreChange, ignoreDelete) => {
            searches.push(['watch', glob, [ignoreCreate, ignoreChange, ignoreDelete].join(',')]);
            return { onDidCreate: listen('create'), onDidDelete: listen('delete'), dispose: () => { disposed.push('watcher'); } };
        };
    }
    const fire = (kind: 'create' | 'delete' | 'folders') => (): void => listeners[kind].forEach((listener) => listener());
    return { workspace, files, searches, disposed, created: fire('create'), deleted: fire('delete'), foldersChanged: fire('folders') };
}

/** Let the pending searches answer. */
async function settled(): Promise<void> {
    for (let round = 0; round < 5; round++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

/**
 * Whether VS Code's own workspace API is there: the view registers against
 * it. The `vscode` stub of the headless runs (the mutation run) has no
 * `findFiles`, and a test that registers the view skips itself there.
 */
const VIEW_HOST = typeof (vscode.workspace as { findFiles?: unknown } | undefined)?.findFiles === 'function';

suite('Target Documents view: when it shows and what reloads it', () => {
    test('a workspace whose only solution is a .csolution.yaml shows the view', async () => {
        const w = fakeWorkspace(['/w/Blinky/Blinky.csolution.yaml', '/w/Blinky/main.c']);
        const seen: boolean[] = [];
        followSolutions(w.workspace, (present) => seen.push(present));
        await settled();
        assert.deepStrictEqual(seen, [true]);
        assert.strictEqual(LISTED_SOLUTION_GLOB, '**/*.csolution.{yaml,yml}');
        assert.deepStrictEqual(w.searches, [['watch', LISTED_SOLUTION_GLOB, 'false,true,false'], [LISTED_SOLUTION_GLOB, '**/node_modules/**', '1']],
            'creations and deletions are watched, changes are not; one file is enough');
    });

    test('a csolution created after activation shows the view, the last one deleted hides it, and a folder that comes is searched', async () => {
        const w = fakeWorkspace(['/w/notes.txt']);
        const seen: boolean[] = [];
        const watching = followSolutions(w.workspace, (present) => seen.push(present));
        await settled();
        assert.deepStrictEqual(seen, [false]);
        w.files.push('/w/App/App.csolution.yml');
        w.created();
        await settled();
        assert.deepStrictEqual(seen, [false, true], 'create_solution into the open folder');
        w.files.length = 1;
        w.deleted();
        await settled();
        assert.deepStrictEqual(seen, [false, true, false]);
        w.files.push('/other/Other.csolution.yml');
        w.foldersChanged();
        await settled();
        assert.deepStrictEqual(seen, [false, true, false, true], 'a workspace folder added later');
        watching.forEach((item) => item.dispose());
        assert.deepStrictEqual(w.disposed.sort(), ['create', 'delete', 'folders', 'watcher']);
    });

    test('only the newest search answers, and a host without file watchers still searches', async () => {
        const answers: Array<(found: unknown[]) => void> = [];
        const seen: boolean[] = [];
        let foldersChanged: () => void = () => undefined;
        followSolutions({
            findFiles: () => new Promise<unknown[]>((resolve) => answers.push(resolve)),
            onDidChangeWorkspaceFolders: (listener) => { foldersChanged = listener; return { dispose: () => undefined }; },
        }, (present) => seen.push(present));
        foldersChanged();
        assert.strictEqual(answers.length, 2);
        answers[1](['/w/App.csolution.yml']);
        await settled();
        answers[0]([]);
        await settled();
        assert.deepStrictEqual(seen, [true], 'the older search, answered last, is not the state');
        const failing: boolean[] = [];
        followSolutions({ findFiles: () => Promise.reject(new Error('search service gone')) }, (present) => failing.push(present));
        await settled();
        assert.deepStrictEqual(failing, [], 'a failed search sets nothing and throws nothing');
    });

    test('the end of a task of CMSIS Solution\'s build type may mean another target; other tasks do not', () => {
        assert.strictEqual(mayChangeTarget({ definition: { type: 'cmsis-csolution.build', setup: true } as { type: string } }), true, 'cbuild setup after a target switch');
        assert.strictEqual(mayChangeTarget({ definition: { type: 'cmsis-csolution.build' } }), true, 'a build: it writes the cbuild-run file');
        assert.strictEqual(mayChangeTarget({ definition: { type: 'shell' } }), false);
        assert.strictEqual(mayChangeTarget({ definition: {} }), false);
        assert.strictEqual(mayChangeTarget({}), false);
        assert.strictEqual(mayChangeTarget(undefined), false);
    });

    test('of two reloads that overlap, the later one\'s target is shown, whichever answers last', async () => {
        const answers: Array<(docs: DocRef[]) => void> = [];
        const handlers = {
            docs: { inspectTarget: () => new Promise<{ docs: DocRef[] }>((resolve) => { answers.push((docs) => resolve({ docs })); }) },
        } as unknown as PackDocsHandlers;
        const provider = new TargetDocsProvider(handlers);
        const doc = (id: string): DocRef => ({ id, title: id, scope: 'device', source: 'pack', path: `/${id}.pdf`, cached: true, indexed: false });
        const first = provider.reload();
        const second = provider.reload();
        answers[1]([doc('target-b')]);
        await second;
        answers[0]([doc('target-a')]);
        await first;
        assert.strictEqual(provider.find('target-a'), undefined, 'the older answer, of the target before the switch, is not shown');
        assert.ok(provider.find('target-b'));
    });

    test('two refreshes that overlap leave one listener on the document service', async function (this: Mocha.Context) {
        if (!VIEW_HOST) {
            this.skip();
        }
        let live = 0;
        const service = { onDidChangeDocuments: () => { live++; return { dispose: () => { live--; } }; } };
        const contexts: Array<() => void> = [];
        const handlers = {
            docs: {
                serviceContext: () => new Promise((resolve) => { contexts.push(() => resolve({ service, view: 'the Target Documents view', parents: [] })); }),
                inspectTarget: async () => ({ docs: [] }),
            },
        } as unknown as PackDocsHandlers;
        const context = { subscriptions: [] as { dispose(): unknown }[] } as unknown as vscode.ExtensionContext;
        registerTargetDocsView(context, handlers);
        try {
            const pending = contexts.length;
            await vscode.commands.executeCommand('cmsis-developer-assistant.targetDocs.refresh');
            await vscode.commands.executeCommand('cmsis-developer-assistant.targetDocs.refresh');
            for (const answer of contexts.splice(pending)) {
                answer();
            }
            await settled();
            contexts.splice(0).forEach((answer) => answer());
            await settled();
            assert.strictEqual(live, 1);
        } finally {
            context.subscriptions.forEach((subscription) => subscription.dispose());
        }
        assert.strictEqual(live, 0, 'the view\'s dispose ends it');
    });

    test('remove and dismiss on a project row make no call when the target has no csolution', async function (this: Mocha.Context) {
        if (!VIEW_HOST) {
            this.skip();
        }
        const calls: string[] = [];
        const service = {
            onDidChangeDocuments: () => ({ dispose: () => undefined }),
            removeDocument: async (_parent: unknown, name: string, solution?: string) => { calls.push(`remove ${name} ${solution}`); },
            clearRequest: async (_parent: unknown, name: string, solution?: string) => { calls.push(`clear ${name} ${solution}`); },
        };
        let solution: string | undefined;
        const handlers = {
            docs: {
                serviceContext: async () => ({ service, view: 'the Target Documents view', parents: [], ...(solution ? { solution } : {}) }),
                inspectTarget: async () => ({ docs: [] }),
            },
        } as unknown as PackDocsHandlers;
        const node = { kind: 'doc', doc: { id: 'manual', title: 'Manual', service: { scope: 'project', parent: { device: 'D' }, name: 'manual' } } };
        const window = vscode.window as unknown as { showWarningMessage: unknown };
        const warn = window.showWarningMessage;
        window.showWarningMessage = async () => 'Remove';
        const context = { subscriptions: [] as { dispose(): unknown }[] } as unknown as vscode.ExtensionContext;
        registerTargetDocsView(context, handlers);
        try {
            await vscode.commands.executeCommand('cmsis-developer-assistant.targetDocs.remove', node);
            await vscode.commands.executeCommand('cmsis-developer-assistant.targetDocs.dismiss', node);
            assert.deepStrictEqual(calls, [], 'without a csolution no call reaches the user\'s entry of that name');
            solution = '/work/demo.csolution.yml';
            await vscode.commands.executeCommand('cmsis-developer-assistant.targetDocs.remove', node);
            await vscode.commands.executeCommand('cmsis-developer-assistant.targetDocs.dismiss', node);
            assert.deepStrictEqual(calls, [`remove manual ${solution}`, `clear manual ${solution}`]);
        } finally {
            window.showWarningMessage = warn;
            context.subscriptions.forEach((subscription) => subscription.dispose());
        }
    });

    test('a file is inside the project only on its drive and under its folder', () => {
        assert.strictEqual(insideFolder('C:\\work\\proj', 'D:\\Downloads\\manual.pdf', path.win32), false, 'another drive');
        assert.strictEqual(insideFolder('C:\\work\\proj', 'C:\\work\\proj\\docs\\manual.pdf', path.win32), true);
        assert.strictEqual(insideFolder('C:\\work\\proj', 'C:\\work\\other\\manual.pdf', path.win32), false);
        assert.strictEqual(insideFolder('/work/proj', '/work/proj/docs/manual.pdf', path.posix), true);
        assert.strictEqual(insideFolder('/work/proj', '/home/u/manual.pdf', path.posix), false);
    });
});
