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

// CMSIS Solution's document inventory through the documentation tools (2.9.2 stages 1–3): the
// listing and fetch_doc of a target whose inventory file the test writes (never the real
// ~/.cmsis/docs.yml); the agent's request written into the inventory's error (stage 2, behind its
// setting), with every other byte kept; and the proposed document API (stage 3), scripted, since
// no CMSIS Solution ships it.

import * as vscode from 'vscode';
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { load } from 'js-yaml';
import { defaultSettings, PackDocsHost } from '../core/packDocs/host';
import { requestErrorText, setInventoryError, withInventoryError } from '../core/packDocs/inventoryWriter';
import { textOf } from '../core/toolResult';
import type { PackDocsHandlers } from '../packDocsDispatch';
import { PackDocsHandler } from '../packDocsHandler';
import { addDocument } from '../targetDocsView';
import { buildWorld, FakeExtractor, serviceWith, World } from './packDocsHandler.test';
import { fakeFetch, pdf } from './webFetch.test';

const RM = 'https://www.st.com/resource/en/reference_manual/rm0385-stm32f75xxx-and-stm32f74xxx-advanced-armbased-32bit-mcus-stmicroelectronics.pdf';
const SHEET = 'https://www.st.com/resource/en/datasheet/stm32f756bg.pdf';
const DEVICE = 'STMicroelectronics::STM32F756ZGTx';

/** An inventory as CMSIS Solution 1.72.1 writes it, with a quoted title, a user document, the Arm commons and a second device. */
function inventoryText(userCopy: string, armCopy: string): string {
    return [
        'docs:',
        '  commons:',
        '    - common: arm-docs',
        '      docs:',
        '        - name: https://developer.arm.com/documentation/dui0646/latest',
        '          title: Cortex-M7 Devices Generic User Guide',
        `          path: ${armCopy}`,
        '  devices:',
        `    - device: ${DEVICE}`,
        '      pack: Keil::STM32F7xx_DFP@3.0.0',
        '      docs:',
        `        - name: ${RM}`,
        '          title: "STM32F74xx/5xx Reference Manual: Rev 9"',
        `        - name: ${SHEET}`,
        '          title: STM32F756 Data Sheet',
        '        - name: /Users/me/Downloads/sensor.pdf',
        '          title: sensor.pdf',
        '          mode: user',
        `          path: ${userCopy}`,
        '    - device: STMicroelectronics::STM32H723ZGTx',
        '      docs:',
        `        - name: ${SHEET}`,
        '          title: Same URL, other device',
        '',
    ].join('\n');
}

/** Runs `run` with the pickers of Add Document answered: the file, the parent by label, "For me", the title, the category. */
async function withPickers(answers: { file: string; url?: boolean; scope?: string; parent: string; title: string; category: string; whilePicking?: () => Promise<void> }, run: () => Promise<void>): Promise<string[]> {
    const win = vscode.window as unknown as Record<string, unknown>;
    const saved = ['showQuickPick', 'showOpenDialog', 'showInputBox', 'showInformationMessage', 'showWarningMessage', 'showErrorMessage'].map((name) => [name, win[name]] as const);
    const errors: string[] = [];
    win.showOpenDialog = async () => [vscode.Uri.file(answers.file)];
    win.showInputBox = async (options?: vscode.InputBoxOptions) => (options?.title === 'URL of the document' ? answers.file : answers.title);
    win.showInformationMessage = async () => undefined;
    win.showWarningMessage = async (text: string) => { errors.push(text); return undefined; };
    win.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    win.showQuickPick = async (items: (vscode.QuickPickItem | string)[], options?: vscode.QuickPickOptions) => {
        const labelOf = (item: vscode.QuickPickItem | string): string => (typeof item === 'string' ? item : item.label);
        if (options?.title === 'Add a document to the target') { return items.find((item) => labelOf(item).includes(answers.url ? 'A URL' : 'A file')); }
        if (options?.title === 'Which targets should see it?') {
            await answers.whilePicking?.();
            return items.find((item) => labelOf(item) === answers.parent);
        }
        if (options?.title === 'Who should see it?') { return items.find((item) => labelOf(item) === (answers.scope ?? 'For me')); }
        if (options?.title === 'Category') { return answers.category; }
        throw new Error(`An unexpected picker: ${options?.title}`);
    };
    try {
        await run();
    } finally {
        for (const [name, value] of saved) { win[name] = value; }
    }
    return errors;
}

suite('CMSIS Solution document inventory through the documentation tools (2.9.2)', () => {
    let world: World;
    let inventoryFile: string;
    let userCopy: string;
    let armCopy: string;
    let original: string;

    function host(extra: Partial<PackDocsHost> = {}, requests = false): PackDocsHost {
        return {
            ...world.host,
            inventoryFile,
            settings: () => ({ ...defaultSettings, userDocsDir: path.join(world.root, 'user'), inventoryRequests: requests }),
            // A swapped fetch function reaches the document service's downloads too.
            ...(extra.fetchFn ? serviceWith(world, extra.fetchFn) : {}),
            ...extra,
        };
    }

    setup(() => {
        world = buildWorld();
        const home = path.join(world.root, 'home', '.cmsis');
        userCopy = path.join(home, 'docs', 'STMicroelectronics', 'STM32F756ZGTx', 'sensor', 'sensor.pdf');
        armCopy = path.join(home, 'docs', 'dui0646-latest', 'dui0646-latest.pdf');
        const pdf = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'packdocs', 'test-rm.pdf'));
        for (const file of [userCopy, armCopy]) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, pdf);
        }
        inventoryFile = path.join(home, 'docs.yml');
        original = inventoryText(userCopy, armCopy);
        fs.writeFileSync(inventoryFile, original);
    });

    teardown(() => {
        fs.rmSync(world.root, { recursive: true, force: true });
    });

    test('list_target_docs: the user\'s document of the CMSIS view is listed and searchable; the Arm copy is CMSIS Solution\'s', async () => {
        const handler = new PackDocsHandler(host(), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['1 Sensor\nWHO_AM_I register']) });
        const listed = textOf(await handler.handleListTargetDocs({}));
        assert.match(listed, /user\/stm32f756zgtx\/sensor · user · sensor\.pdf · 1 kB \(added in the CMSIS view\), not indexed yet/);
        assert.match(listed, /arm\/dui0646-latest · family · Cortex-M7 Generic User Guide · fetched \(CMSIS Solution's copy\), not indexed yet/);
        const found = textOf(await handler.handleSearchTargetDocs({ query: 'WHO_AM_I', doc: 'user/stm32f756zgtx/sensor' }));
        assert.match(found, /#1 user\/stm32f756zgtx\/sensor p\.1/);
        assert.strictEqual(fs.readFileSync(inventoryFile, 'utf-8'), original, 'reading never writes');
    });

    test('fetch_doc of a document CMSIS Solution downloaded indexes its copy and downloads nothing', async () => {
        const handler = new PackDocsHandler(host(), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['1 Debug\nDHCSR', '2 Reset']) });
        const calls = world.fetchCalls.length;
        const fetched = textOf(await handler.handleFetchDoc({ doc: 'arm/dui0646-latest' }));
        assert.match(fetched, /^Downloaded by CMSIS Solution \(.*dui0646-latest\.pdf\): arm\/dui0646-latest — .*; indexed 2 p, nothing downloaded again\./);
        assert.strictEqual(world.fetchCalls.length, calls, 'no request went out');
    });

    test('stage 2: with the setting on, a login wall is written into that one entry\'s error, every other byte kept; a later success clears it', async () => {
        let wall = true;
        const fetchFn = async (url: string): Promise<Response> => (url !== SHEET ? world.host.fetchFn!(url) : wall
            ? new Response('<html>Sign in</html>', { status: 403, headers: { 'content-type': 'text/html' } })
            : new Response(fs.readFileSync(userCopy), { status: 200, headers: { 'content-type': 'application/pdf' } }));
        const off = new PackDocsHandler(host({ fetchFn }), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        await off.handleListTargetDocs({});
        const sheetId = (await off.inspectTarget({})).docs.find((doc) => doc.url === SHEET)!.id;
        assert.match(textOf(await off.handleFetchDoc({ doc: sheetId })), /The request is recorded in the Target Documents view/);
        assert.strictEqual(fs.readFileSync(inventoryFile, 'utf-8'), original, 'off by default: nothing written');

        const on = new PackDocsHandler(host({ fetchFn }, true), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        await on.handleListTargetDocs({});
        await on.handleFetchDoc({ doc: sheetId });
        const written = fs.readFileSync(inventoryFile, 'utf-8');
        const expected = requestErrorText('HTTP 403 text/html', SHEET);
        assert.match(expected, /^Requested by the agent: login or manual download needed at www\.st\.com/);
        const lines = written.split('\n');
        const at = lines.indexOf(`          error: ${JSON.stringify(expected)}`);
        assert.ok(at > 0, written);
        assert.strictEqual(lines[at - 1], '          title: STM32F756 Data Sheet', 'under the data sheet of this device, not the other one');
        assert.strictEqual([...lines.slice(0, at), ...lines.slice(at + 1)].join('\n'), original, 'every other byte kept');

        wall = false;
        await on.handleFetchDoc({ doc: sheetId, refresh: true });
        assert.strictEqual(fs.readFileSync(inventoryFile, 'utf-8'), original, 'its own error cleared after the download succeeded');
    });

    test('stage 2 after a reload: a new handler clears an error with this extension\'s mark, lists it as a request, and leaves CMSIS Solution\'s own', async () => {
        const parent = { tag: 'device' as const, key: DEVICE };
        const mark = requestErrorText('HTTP 403', SHEET);
        assert.ok(setInventoryError(inventoryFile, parent, SHEET, mark).written);
        assert.ok(setInventoryError(inventoryFile, parent, RM, 'Download failed').written);
        const fetchFn = async (url: string): Promise<Response> => new Response(fs.readFileSync(userCopy), { status: 200, headers: { 'content-type': 'application/pdf' } });
        const fresh = new PackDocsHandler(host({ fetchFn }, true), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        const listed = textOf(await fresh.handleListTargetDocs({}));
        assert.match(listed, /STM32F756 Data Sheet · web — requested in the CMSIS view \(login or manual download needed at www\.st\.com;/);
        assert.match(listed, /STM32F74xx\/5xx Reference Manual · web — download failed in the CMSIS view \(Download failed\)/);
        const docs = (await fresh.inspectTarget({})).docs;
        await fresh.handleFetchDoc({ doc: docs.find((doc) => doc.url === SHEET)!.id });
        await fresh.handleFetchDoc({ doc: docs.find((doc) => doc.url === RM)!.id });
        const after = fs.readFileSync(inventoryFile, 'utf-8');
        assert.ok(!after.includes(mark), 'its own mark cleared after the download succeeded');
        assert.ok(after.includes('error: "Download failed"'), 'CMSIS Solution\'s error left alone');
    });

    test('the inventory is selected by the names CMSIS Solution\'s API gives the active target, the cbuild-run\'s otherwise', async () => {
        const run = (await world.host.findCbuildRunFiles())[0];
        fs.writeFileSync(inventoryFile, original.replace(`- device: ${DEVICE}`, '- device: STMicroelectronics::STM32F756ZG'));
        const plain = new PackDocsHandler(host(), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        assert.ok(!textOf(await plain.handleListTargetDocs({})).includes('(added in the CMSIS view)'), 'STM32F756ZGTx is not the inventory\'s key');
        const named = new PackDocsHandler(host({ activeCbuildRunFile: async () => run, solutionHardware: async () => ({ device: 'STMicroelectronics::STM32F756ZG' }) }),
            { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        assert.match(textOf(await named.handleListTargetDocs({})), /user\/stm32f756zg\/sensor · user · sensor\.pdf · 1 kB \(added in the CMSIS view\)/);
    });

    test('the states of goal 3: CMSIS Solution\'s copy removed; this window\'s fetch behind a login; a plain failure', async () => {
        fs.rmSync(armCopy);
        const fetchFn = async (url: string): Promise<Response> => (url === SHEET
            ? new Response('<html>Sign in</html>', { status: 403, headers: { 'content-type': 'text/html' } })
            : new Response('', { status: 500 }));
        const handler = new PackDocsHandler(host({ fetchFn }), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        const before = textOf(await handler.handleListTargetDocs({}));
        assert.match(before, /arm\/dui0646-latest · family · Cortex-M7 Generic User Guide · web — CMSIS Solution's copy is gone \(Remove Document in the CMSIS view\)/);
        const docs = (await handler.inspectTarget({})).docs;
        await handler.handleFetchDoc({ doc: docs.find((doc) => doc.url === SHEET)!.id });
        await handler.handleFetchDoc({ doc: docs.find((doc) => doc.url === RM)!.id });
        const after = textOf(await handler.handleListTargetDocs({}));
        assert.match(after, /STM32F756 Data Sheet · web — requested, needs the user: login or manual download at www\.st\.com; they open it from the Target Documents view/);
        assert.match(after, /STM32F74xx\/5xx Reference Manual · web — requested in the Target Documents view \(http: .*\); Download there or fetch_doc \{ doc: '.*' \} tries again/);
    });

    test('a new device document is filed under the item with the vendor when the API names the device without it; a board keeps its name', async () => {
        const run = (await world.host.findCbuildRunFiles())[0];
        const NEW = 'https://vendor.example/app-note.pdf';
        const BOARD = 'https://www.st.com/resource/en/data_brief/nucleo-f756zg.pdf';
        const bytes = fs.readFileSync(userCopy);
        const routes: Record<string, ReturnType<typeof pdf>> = { [NEW]: pdf(bytes, 'app-note.pdf'), [BOARD]: pdf(bytes, 'nucleo-f756zg.pdf') };
        const { fn } = fakeFetch(routes);
        // A user's document of an item; with a copy in the service's folder (or at `copy` below it), else a request without one.
        const item = (kind: 'device' | 'board', key: string, url: string, copied: boolean | string = true, native = false): string[] =>
            [`    - ${kind}: ${key}`, '      docs:', `        - name: ${url}`, '          title: Earlier', ...(native ? [] : ['          mode: user']),
                ...(copied ? [`          path: ROOT/docs/${typeof copied === 'string' ? copied : `${key.replace(/\W/g, '_')}/${path.basename(url, '.pdf')}/${path.basename(url)}`}`] : [])];
        type Items = { device?: string; board?: string; docs: { name: string; path?: string }[] }[];
        const holders = (file: string, list: 'devices' | 'boards', url: string): { key: string; path?: string }[] =>
            ((load(fs.readFileSync(file, 'utf-8')) as { docs: Record<string, Items | null> }).docs[list] ?? [])
                .flatMap((owner) => owner.docs.filter((doc) => doc.name === url).map((doc) => ({ key: (owner.device ?? owner.board)!, path: doc.path })));
        const filing = async (devices: string[][], boards: string[][], api: { device?: string; board?: string }, options: { fresh?: boolean; args?: { device?: string } } = {}) => {
            const chosen = serviceWith(world, fn).documentService!()!;
            const docsFile = (chosen.service as unknown as { inventoryFile: string }).inventoryFile;
            const text = ['docs:', '  devices:', ...devices.flat(), '  boards:', ...boards.flat(), ''].join('\n').split('ROOT').join(path.dirname(docsFile));
            for (const copy of text.match(/(?<=path: ).*/g) ?? []) {
                fs.mkdirSync(path.dirname(copy), { recursive: true });
                fs.writeFileSync(copy, `old copy ${copy}`);
            }
            fs.writeFileSync(docsFile, text);
            const handler = new PackDocsHandler(host({ fetchFn: fn, inventoryFile: docsFile, documentService: () => chosen, activeCbuildRunFile: async () => run,
                solutionHardware: async () => api }), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
            const listed = async () => (await handler.inspectTarget(options.args ?? {})).docs.map((doc) => doc.url ?? doc.path ?? doc.id);
            const seeded = (text.match(/(?<=- name: ).*/g) ?? []).filter((url) => url.startsWith('https://'));
            const before = options.fresh ? [] : await listed();
            assert.deepStrictEqual(seeded.filter((url) => !options.fresh && !before.includes(url)), [], 'every seeded document is listed before');
            const fetched = textOf(await handler.handleFetchDoc({ url: NEW }));
            const book = (await handler.inspectTarget(options.args ?? {})).docs.find((doc) => doc.url === BOARD)!;
            const board = textOf(await handler.handleFetchDoc({ doc: book.id }));
            const after = await listed();
            assert.deepStrictEqual(seeded.filter((url) => !after.includes(url)), [], 'every seeded document is listed after');
            return { handler, docsFile, fetched, board, after };
        };
        const VENDORED = 'STMicroelectronics::STM32F756ZGTx';
        const BOARD_VENDORED = 'STMicroelectronics::NUCLEO-F756ZG:Rev.B';
        const api = { device: 'STM32F756ZGTx', board: 'NUCLEO-F756ZG:Rev.B' };
        const url = (owner: string) => `https://vendor.example/${owner}.pdf`;
        const cases: [string, string[][], string[][]][] = [
            ['(a) only the item with the vendor', [item('device', VENDORED, url('dev-vendored'))], [item('board', BOARD_VENDORED, url('board-vendored'))]],
            ['(b) only an item without it', [item('device', 'STM32F756ZGTx', url('dev-plain'))], [item('board', 'NUCLEO-F756ZG:Rev.B', url('board-plain'))]],
            ['(c) both', [item('device', 'STM32F756ZGTx', url('dev-plain')), item('device', VENDORED, url('dev-vendored'))],
                [item('board', 'NUCLEO-F756ZG:Rev.B', url('board-plain')), item('board', BOARD_VENDORED, url('board-vendored'))]],
            ['(d) neither', [], []],
        ];
        for (const fresh of [false, true]) {
            for (const [name, devices, boards] of cases) {
                const label = `${name}, listed first: ${!fresh}`;
                const { handler, docsFile, fetched, board, after } = await filing(devices, boards, api, { fresh });
                assert.match(fetched, /^Fetched /, `${label}: ${fetched}`);
                assert.match(board, /^Fetched /, `${label}: ${board}`);
                const device = holders(docsFile, 'devices', NEW);
                assert.deepStrictEqual(device.map((h) => h.key), [VENDORED], `${label}: the device document is filed once, under the vendored item`);
                assert.ok(device[0].path?.includes(path.join('docs', 'STMicroelectronics', 'STM32F756ZGTx', 'app-note') + path.sep), `${label}: ${device[0].path}`);
                // A board keeps the API's name, which CMSIS Solution's outline uses as it comes.
                assert.deepStrictEqual(holders(docsFile, 'boards', BOARD).map((h) => h.key), ['NUCLEO-F756ZG:Rev.B'], label);
                assert.deepStrictEqual(handler.targetKeys().device, 'STM32F756ZGTx', label);
                for (const seeded of ['dev-vendored', 'dev-plain', 'board-vendored', 'board-plain'].map(url)) {
                    const was = [...devices, ...boards].some((lines) => lines.includes(`        - name: ${seeded}`));
                    assert.strictEqual(after.includes(seeded), was, `${label}: ${seeded}`);
                    assert.strictEqual(holders(docsFile, seeded.includes('/dev-') ? 'devices' : 'boards', seeded).length, was ? 1 : 0, `${label}: ${seeded} stays one row`);
                }
            }
        }

        // A URL the inventory or its state names already keeps the API's key: its row is used, nothing is filed twice.
        for (const fresh of [false, true]) {
            for (const [label, devices] of [
                ['a request without a copy, no vendor', [item('device', 'STM32F756ZGTx', NEW, false)]],
                ['a request without a copy, the vendored item', [item('device', VENDORED, NEW, false)]],
                ['another vendor', [item('device', 'Other Vendor::STM32F756ZGTx', NEW, false)]],
                ['a pack book of CMSIS Solution, no copy and no state', [item('device', 'STM32F756ZGTx', NEW, false, true)]],
            ] as [string, string[][]][]) {
                const { docsFile } = await filing(devices, [], api, { fresh });
                const held = holders(docsFile, 'devices', NEW);
                assert.strictEqual(held.length, 1, `${label}, listed first: ${!fresh}: ${JSON.stringify(held)}`);
                // Without a listing first, its copy goes where the API's key sends it, as before; a row under the vendored item
                // itself (another window's fetch that runs) gets its copy in that item's folder.
                const folder = label.includes('the vendored item') ? path.join('docs', 'STMicroelectronics', 'STM32F756ZGTx', 'app-note') : path.join('docs', 'STM32F756ZGTx', 'app-note');
                assert.ok(!fresh || held[0].path?.includes(`${path.sep}${folder}${path.sep}`), `${label}: ${held[0].path}`);
            }
        }
        // A copy folder under the vendored item whose name differs only in case keeps the API's key, so no copy is replaced.
        for (const fresh of [false, true]) {
            const caseOnly = 'https://vendor.example/App-Note.pdf';
            const { docsFile } = await filing([item('device', VENDORED, caseOnly, 'STMicroelectronics/STM32F756ZGTx/App-Note/App-Note.pdf')], [], api, { fresh });
            assert.deepStrictEqual(holders(docsFile, 'devices', NEW).map((h) => h.key), ['STM32F756ZGTx'], `listed first: ${!fresh}`);
            const old = path.join(path.dirname(docsFile), 'docs', 'STMicroelectronics', 'STM32F756ZGTx', 'App-Note', 'App-Note.pdf');
            assert.ok(fs.readFileSync(old, 'utf-8').startsWith('old copy '), 'the other copy is kept');
        }
        // The checker's cases: in each the document is filed as before (under the API's key), and nothing is lost or doubled.
        const marked = (mark: string): Buffer => Buffer.concat([bytes, Buffer.from(`\n%MARK-${mark}\n`)]);
        const fetchOnce = async (docs: string, url: string, fresh: boolean, prepare: (root: string) => void = () => undefined) => {
            routes[url] = pdf(marked('NEW'), path.posix.basename(new URL(url).pathname));
            const chosen = serviceWith(world, fn).documentService!()!;
            const docsFile = (chosen.service as unknown as { inventoryFile: string }).inventoryFile;
            const root = path.dirname(docsFile);
            fs.mkdirSync(root, { recursive: true });
            fs.writeFileSync(docsFile, docs.split('ROOT').join(root));
            prepare(root);
            const handler = new PackDocsHandler(host({ fetchFn: fn, inventoryFile: docsFile, documentService: () => chosen, activeCbuildRunFile: async () => run,
                solutionHardware: async () => api }), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
            if (!fresh) { await handler.inspectTarget({}); }
            const reply = textOf(await handler.handleFetchDoc({ url }));
            return { reply, docsFile, root, text: fs.readFileSync(docsFile, 'utf-8') };
        };
        const copyOf = (root: string, ...parts: string[]): string => path.join(root, 'docs', ...parts);
        for (const fresh of [false, true]) {
            const label = `listed first: ${!fresh}`;
            // v2-1: a native row of the vendored item whose file name differs only in case: no shared copy folder later.
            const v21 = await fetchOnce(['docs:', '  devices:', `    - device: ${VENDORED}`, '      docs:', '        - name: https://b.example/App-Note.pdf', '          title: Native book', ''].join('\n'),
                'https://a.example/app-note.pdf', fresh);
            assert.match(v21.reply, /^Fetched /, `${label}: ${v21.reply}`);
            assert.deepStrictEqual(holders(v21.docsFile, 'devices', 'https://a.example/app-note.pdf').map((h) => h.key), ['STM32F756ZGTx'], `v2-1 ${label}`);
            // v2-2: a name whose folder the store spells otherwise, beside a user copy whose name differs only in case.
            const v22 = await fetchOnce(['docs:', '  devices:', `    - device: ${VENDORED}`, '      docs:', '        - name: https://x.example/App_Note.pdf', '          mode: user',
                '          path: ROOT/docs/STMicroelectronics/STM32F756ZGTx/App_Note/App_Note.pdf', ''].join('\n'), 'https://manuals.example/app:note.pdf', fresh, (root) => {
                fs.mkdirSync(copyOf(root, 'STMicroelectronics', 'STM32F756ZGTx', 'App_Note'), { recursive: true });
                fs.writeFileSync(copyOf(root, 'STMicroelectronics', 'STM32F756ZGTx', 'App_Note', 'App_Note.pdf'), marked('OLD'));
            });
            assert.deepStrictEqual(holders(v22.docsFile, 'devices', 'https://manuals.example/app:note.pdf').map((h) => h.key), ['STM32F756ZGTx'], `v2-2 ${label}`);
            assert.ok(fs.readFileSync(copyOf(v22.root, 'STMicroelectronics', 'STM32F756ZGTx', 'App_Note', 'App_Note.pdf')).includes('%MARK-OLD'), `v2-2 ${label}: the user's copy is kept`);
            // v2-5: a native row whose URL the YAML writer quotes: its row is used.
            const quoted = "https://manuals.example/O'Brien.pdf";
            const v25 = await fetchOnce(['docs:', '  devices:', '    - device: STM32F756ZGTx', '      docs:', "        - name: 'https://manuals.example/O''Brien.pdf'", '          title: Native', ''].join('\n'), quoted, fresh);
            assert.deepStrictEqual(holders(v25.docsFile, 'devices', quoted).map((h) => [h.key, !!h.path]), [['STM32F756ZGTx', true]], `v2-5 ${label}`);
            // v2-6: a list shared by two devices through an alias: nothing lands under the other device.
            const v26 = await fetchOnce(['docs:', '  devices:', `    - device: ${VENDORED}`, '      docs: &shared []', '    - device: STMicroelectronics::Other', '      docs: *shared', ''].join('\n'),
                'https://manuals.example/guide.pdf', fresh);
            assert.deepStrictEqual(holders(v26.docsFile, 'devices', 'https://manuals.example/guide.pdf').map((h) => h.key), ['STM32F756ZGTx'], `v2-6 ${label}`);
            // v2-10: the vendor's copy folder is a link (here to a folder that cannot be written): filed as before, and fetched.
            // Not on Windows: chmod makes no folder unwritable there, and with the read-only folder and the link of this
            // case the teardown could not remove the world (EPERM on both Windows runners).
            if (process.platform !== 'win32') {
                const v210 = await fetchOnce('docs:\n  devices: []\n', 'https://manuals.example/store.pdf', fresh, (root) => {
                    const store = path.join(world.root, `ro-store-${Math.random().toString(16).slice(2, 8)}`);
                    fs.mkdirSync(path.join(store, 'STM32F756ZGTx'), { recursive: true });
                    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
                    fs.symlinkSync(store, copyOf(root, 'STMicroelectronics'));
                    fs.chmodSync(path.join(store, 'STM32F756ZGTx'), 0o555);
                });
                assert.match(v210.reply, /^Fetched /, `v2-10 ${label}: ${v210.reply}`);
                assert.deepStrictEqual(holders(v210.docsFile, 'devices', 'https://manuals.example/store.pdf').map((h) => h.key), ['STM32F756ZGTx'], `v2-10 ${label}`);
            }
            // v2-3: another window's fetch of the URL runs (its row under the vendored item, its folder made): one row, one copy, no stray.
            const v23 = await fetchOnce(['docs:', '  devices:', `    - device: ${VENDORED}`, '      docs:', '        - name: https://manuals.example/running.pdf', '          title: running.pdf', '          mode: user', ''].join('\n'),
                'https://manuals.example/running.pdf', fresh, (root) => fs.mkdirSync(copyOf(root, 'STMicroelectronics', 'STM32F756ZGTx', 'running'), { recursive: true }));
            assert.deepStrictEqual(holders(v23.docsFile, 'devices', 'https://manuals.example/running.pdf').map((h) => h.key), [VENDORED], `v2-3 ${label}`);
            assert.ok(!fs.existsSync(copyOf(v23.root, 'STM32F756ZGTx', 'running')), `v2-3 ${label}: no copy under the other key`);
        }
        // A device argument that drops the vendor: the vendor still comes from the cbuild-run, for a book the listing knows.
        routes[RM] = pdf(bytes, 'rm0385.pdf');
        {
            const { handler, docsFile } = await filing([], [], api, { args: { device: 'STM32F756ZGTx' } });
            const book = (await handler.inspectTarget({ device: 'STM32F756ZGTx' })).docs.find((doc) => doc.url === RM)!;
            assert.ok(!book.inventory && !book.service, 'a pack book without an inventory entry');
            const reply = textOf(await handler.handleFetchDoc({ doc: book.id }));
            assert.match(reply, /^Fetched /, reply);
            assert.deepStrictEqual(holders(docsFile, 'devices', RM).map((h) => h.key), [VENDORED]);
        }
        // Another name, a vendor of the API's own, or no API answer: the key as before.
        for (const named of [{ device: 'STM32F756NGHx' }, { device: 'Other::STM32F756ZGTx' }, {}] as { device?: string }[]) {
            const { docsFile } = await filing([], [], named);
            assert.deepStrictEqual(holders(docsFile, 'devices', NEW).map((h) => h.key), [named.device ?? VENDORED], JSON.stringify(named));
        }
    });

    test('Add Document of the view files a user\'s device document as fetch_doc does: under the item with the vendor', async () => {
        const run = (await world.host.findCbuildRunFiles())[0];
        const { fn } = fakeFetch({});
        const chosen = serviceWith(world, fn).documentService!()!;
        const docsFile = (chosen.service as unknown as { inventoryFile: string }).inventoryFile;
        const known = 'https://vendor.example/known.pdf';
        fs.writeFileSync(docsFile, ['docs:', '  devices:', '    - device: STM32F756ZGTx', '      docs:', `        - name: ${known}`, '          mode: user', ''].join('\n'));
        let hardware = { device: 'STM32F756ZGTx', board: 'NUCLEO-F756ZG:Rev.B' };
        const handler = new PackDocsHandler(host({ fetchFn: fn, inventoryFile: docsFile, documentService: () => chosen, activeCbuildRunFile: async () => run,
            solutionHardware: async () => hardware }), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        const context = await handler.serviceContext();
        assert.ok(context);
        // The picker offers the parents as before.
        assert.deepStrictEqual(context.parents.slice(0, 2), [{ device: 'STM32F756ZGTx' }, { board: 'NUCLEO-F756ZG:Rev.B' }]);
        const file = path.join(world.root, 'Sensor-Note.pdf');
        fs.copyFileSync(userCopy, file);
        const VENDORED = { device: 'STMicroelectronics::STM32F756ZGTx' };
        assert.deepStrictEqual(handler.filingParent({ device: 'STM32F756ZGTx' }, file), VENDORED, 'a file');
        assert.deepStrictEqual(handler.filingParent({ device: 'STM32F756ZGTx' }, 'https://vendor.example/new.pdf'), VENDORED, 'a URL');
        // As before: a name the inventory holds, a board, another parent, another device.
        assert.deepStrictEqual(handler.filingParent({ device: 'STM32F756ZGTx' }, known), { device: 'STM32F756ZGTx' });
        assert.deepStrictEqual(handler.filingParent({ board: 'NUCLEO-F756ZG:Rev.B' }, file), { board: 'NUCLEO-F756ZG:Rev.B' });
        assert.deepStrictEqual(handler.filingParent({ core: 'Cortex-M7' }, file), { core: 'Cortex-M7' });
        assert.deepStrictEqual(handler.filingParent({ device: 'STM32F756NGHx' }, file), { device: 'STM32F756NGHx' });
        // As before where the store would spell the copy folder otherwise (v3-2): `Guide?` becomes `Guide_`, which may meet a
        // folder of another document, so the vendored folder is not used.
        const copiesDir = (chosen.service as unknown as { copiesDir: string }).copiesDir;
        fs.mkdirSync(path.join(copiesDir, 'STMicroelectronics', 'STM32F756ZGTx', 'guide_'), { recursive: true });
        fs.writeFileSync(path.join(copiesDir, 'STMicroelectronics', 'STM32F756ZGTx', 'guide_', 'guide_.pdf'), 'kept');
        assert.deepStrictEqual(handler.filingParent({ device: 'STM32F756ZGTx' }, path.join(world.root, 'Guide?.pdf')), { device: 'STM32F756ZGTx' }, 'v3-2');
        assert.strictEqual(fs.readFileSync(path.join(copiesDir, 'STMicroelectronics', 'STM32F756ZGTx', 'guide_', 'guide_.pdf'), 'utf-8'), 'kept');
        fs.rmSync(path.join(copiesDir, 'STMicroelectronics'), { recursive: true });
        // As before for a name a row holds in its YAML escaping (v3-10): the row of `Other::STM32F756ZGTx` is found by value.
        const before = fs.readFileSync(docsFile, 'utf-8');
        const quoted = 'https://example.org/O\'Brien.pdf';
        fs.writeFileSync(docsFile, before + ['    - device: Other::STM32F756ZGTx', '      docs:', "        - name: 'https://example.org/O''Brien.pdf'", ''].join('\n'));
        assert.deepStrictEqual(handler.filingParent({ device: 'STM32F756ZGTx' }, quoted), { device: 'STM32F756ZGTx' }, 'v3-10');
        // ...and a longer URL that contains the new one does not keep it from the vendored item.
        assert.deepStrictEqual(handler.filingParent({ device: 'STM32F756ZGTx' }, 'https://example.org/O'), VENDORED, 'v3-10 prefix');
        fs.writeFileSync(docsFile, before);
        // The view's own flow, with the pickers answered; a listing of another device while the picker is open does not
        // change where it files (the keys come with the picker's context).
        let between: string | undefined;
        const shown = await withPickers({ file, parent: 'Device STM32F756ZGTx', title: 'Sensor note', category: 'manual',
            whilePicking: async () => {
                hardware = { device: 'STM32F756NGHx', board: 'NUCLEO-F756ZG:Rev.B' };
                await handler.inspectTarget({});
                hardware = { device: 'STM32F756ZGTx', board: 'NUCLEO-F756ZG:Rev.B' };
                between = (handler as unknown as { lastTarget: { filedDevice?: string } }).lastTarget.filedDevice ?? 'none';
            } }, () => addDocument({ docs: handler } as unknown as PackDocsHandlers));
        assert.deepStrictEqual(shown, []);
        assert.strictEqual(between, 'none', 'the listing in between replaced the remembered target');
        const copies = (chosen.service as unknown as { copiesDir: string }).copiesDir;
        assert.ok(fs.existsSync(path.join(copies, 'STMicroelectronics', 'STM32F756ZGTx', 'Sensor-Note')), 'the copy under the vendored item');
        assert.ok(!fs.existsSync(path.join(copies, 'STM32F756ZGTx', 'Sensor-Note')), 'no copy under the API key');
        const items = (load(fs.readFileSync(docsFile, 'utf-8')) as { docs: { devices: { device: string; docs: { name: string }[] }[] } }).docs.devices;
        // The name is the path as the file picker gives it (`Uri.fsPath`: on Windows with the drive letter in lower case).
        assert.deepStrictEqual(items.map((owner) => [owner.device, owner.docs.map((doc) => doc.name)]),
            [['STM32F756ZGTx', [known]], ['STMicroelectronics::STM32F756ZGTx', [vscode.Uri.file(file).fsPath]]]);
        // Without the vendor gap (the API names the vendor) the parent stays.
        const plain = new PackDocsHandler(host({ fetchFn: fn, inventoryFile: docsFile, documentService: () => chosen }), { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        const plainContext = await plain.serviceContext();
        assert.deepStrictEqual(plain.filingParent(plainContext!.parents[0], file), plainContext!.parents[0]);
    });

    test('Add Document writes no project entry into another checkout\'s csolution that stopped being active while the pickers were open', async function () {
        if (process.platform === 'win32') { this.skip(); }
        const otherDir = path.join(world.root, 'other-checkout');
        const outside = path.join(otherDir, 'Blinky.csolution.yml');
        fs.mkdirSync(otherDir, { recursive: true });
        fs.writeFileSync(outside, 'solution:\n');
        const run = path.join(world.workspace, 'out', 'other.cbuild-run.yml');
        fs.writeFileSync(run, fs.readFileSync((await world.host.findCbuildRunFiles())[0], 'utf-8').replace(/^  solution: .*$/m, `  solution: ${outside}`));
        let active = true;
        const handler = new PackDocsHandler(host({ findCbuildRunFiles: async () => [run], activeCbuildRunFile: async () => run,
            activeSolution: async () => (active ? { active: true, file: outside } : { active: false }) }),
        { timeoutMs: 30_000, workspaceRoot: () => world.workspace, extractor: new FakeExtractor(['x']) });
        const project = async (switchOff: boolean): Promise<string[]> => withPickers({ file: 'https://vendor.example/project-note.pdf', url: true, scope: 'For the project',
            parent: 'All targets', title: 'Project note', category: 'manual', whilePicking: async () => { if (switchOff) { active = false; } } },
        () => addDocument({ docs: handler } as unknown as PackDocsHandlers));
        const projectFile = path.join(otherDir, '.cmsis', 'docs.yml');
        const shown = await project(true);
        assert.strictEqual(shown.length, 1, JSON.stringify(shown));
        assert.match(shown[0], /no longer the active project; nothing was added/);
        assert.ok(!fs.existsSync(projectFile) || !fs.readFileSync(projectFile, 'utf-8').includes('project-note'), 'nothing written into the other checkout');
        // Still active: written there, as before.
        active = true;
        assert.deepStrictEqual(await project(false), []);
        assert.ok(fs.readFileSync(projectFile, 'utf-8').includes('project-note'));
    });

    test('the edit itself: a quoted title is found by value; a missing entry or a multi-line error is refused; onlyIf guards the clearing', () => {
        const parent = { tag: 'device' as const, key: DEVICE };
        const set = withInventoryError(original, parent, RM, 'needs the user');
        assert.ok('text' in set);
        assert.deepStrictEqual((load(set.text) as { docs: { devices: { docs: { error?: string }[] }[] } }).docs.devices[0].docs[0].error, 'needs the user');
        assert.deepStrictEqual(withInventoryError(original, parent, 'https://nowhere/x.pdf', 'x'), { reason: `no document https://nowhere/x.pdf under ${DEVICE}` });
        assert.deepStrictEqual(withInventoryError(original, { tag: 'board', key: 'X::Y' }, RM, 'x'), { reason: 'no board X::Y in the inventory' });
        const multi = original.replace('          title: STM32F756 Data Sheet', '          title: STM32F756 Data Sheet\n          error: |\n            two\n            lines');
        assert.deepStrictEqual(withInventoryError(multi, parent, SHEET, 'x'), { reason: 'the entry\'s error field is not a one-line scalar' });
        assert.ok(setInventoryError(inventoryFile, parent, RM, 'mine').written);
        assert.deepStrictEqual(setInventoryError(inventoryFile, parent, RM, undefined, 'not mine'), { written: false, reason: 'the error is no longer the one written' });
        assert.ok(setInventoryError(inventoryFile, parent, RM, undefined, 'mine').written);
        assert.strictEqual(fs.readFileSync(inventoryFile, 'utf-8'), original);
        assert.deepStrictEqual(fs.readdirSync(path.dirname(inventoryFile)).filter((name) => name.endsWith('.tmp')), [], 'no temporary file left');
    });

    test('a request keeps the inventory\'s narrower file mode, never makes it wider than a plain write, and gets past a stale temporary file', function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) {
            this.skip();
        }
        const parent = { tag: 'device' as const, key: DEVICE };
        const probe = path.join(path.dirname(inventoryFile), 'plain-write');
        fs.writeFileSync(probe, 'x');
        const plain = fs.statSync(probe).mode & 0o777;
        fs.rmSync(probe);
        // The old mode, never more than a plain write gives under this process's umask (0444 is 0400 under 077).
        for (const [mode, kept] of [0o600, 0o444, 0o666].map((bits) => [bits, bits & plain])) {
            fs.rmSync(inventoryFile);
            fs.writeFileSync(inventoryFile, original);
            fs.chmodSync(inventoryFile, mode);
            assert.ok(setInventoryError(inventoryFile, parent, RM, 'mine').written, mode.toString(8));
            assert.strictEqual((fs.statSync(inventoryFile).mode & 0o777).toString(8), kept.toString(8), `mode ${mode.toString(8)}`);
            assert.ok(setInventoryError(inventoryFile, parent, RM, undefined, 'mine').written, mode.toString(8));
            assert.strictEqual(fs.readFileSync(inventoryFile, 'utf-8'), original);
            assert.strictEqual((fs.statSync(inventoryFile).mode & 0o777).toString(8), kept.toString(8), `mode ${mode.toString(8)} after the clearing`);
        }
        const stale = path.join(path.dirname(inventoryFile), `.docs.yml.cda-${process.pid}.tmp`);
        fs.writeFileSync(stale, 'left by a crashed process');
        assert.ok(setInventoryError(inventoryFile, parent, RM, 'mine').written, 'a stale temporary file of the same name is replaced');
        assert.ok(fs.readFileSync(inventoryFile, 'utf-8').includes('error: "mine"'));
        assert.deepStrictEqual(fs.readdirSync(path.dirname(inventoryFile)).filter((name) => name.endsWith('.tmp')), [], 'no temporary file left');
    });
});
