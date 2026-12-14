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

// CMSIS Solution's API version 3 behind cmsis_query and cmsis_action (2.9.1): the seam asks for
// version 3 and falls back to 2; every method of version 3 is detected by name; the new query
// kinds (packs, toolchains, debuggers, environment) against a scripted version 3, shaped as the
// nightly 1.72.1-86 answers; the install result of installPacks; the getters through the API;
// the warning a window shows at activation for a CMSIS Solution without version 3, and the
// manifest's dependency on the extension.

import * as vscode from 'vscode';
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { SOLUTION_EXTENSION_ID } from '../core/bootstrapState';
import {
    acquireSolutionApi,
    ApiPackQuery,
    Clock,
    peekSolutionApi,
    requireV3Method,
    SolutionApi,
    solutionApiTooOld,
    solutionTooOldLine,
    solutionTooOldNotice,
    SolutionExtensionHandle,
    v3Method,
} from '../core/solutionApi';
import { querySolution, SolutionQuery } from '../core/solutionQuery';
import { ErrorCode, errorDetail, ToolError, ToolReply } from '../core/toolResult';
import { convertResult } from '../handler/cmsisAction';
import { folderOfInstall } from '../handler/installPack';
import {
    DO_NOT_SHOW_AGAIN,
    SHOW_SOLUTION_EXTENSION,
    SILENCED_VERSION_KEY,
    SolutionNoticeHost,
    tellWhenSolutionTooOld,
    windowSolutionNoticeHost,
} from '../solutionNotice';
import { activeTargetAnswer, apiToolsEnvironment, askSolution, cachedApiToolsEnvironment, resetApiToolsEnvironment, solutionGetter, SolutionSource } from '../utils/solutionQueries';

const CLOCK: Clock = {
    now: () => Date.now(),
    startTimer: (ms, fire) => {
        const handle = setTimeout(fire, ms);
        return () => clearTimeout(handle);
    },
};
const soon = (ms = 2_000): number => Date.now() + ms;
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

/** The four methods of version 2; the catalog is not what these tests ask. */
function v2(): SolutionApi {
    return {
        getBoards: () => Promise.resolve([]),
        getDevices: () => Promise.resolve([]),
        getDraftProjects: () => Promise.resolve([]),
        createNewSolution: () => Promise.resolve(),
    };
}

const ENVIRONMENT_YAML = [
    'cmsis-tools-environment:',
    '  version: 1.1.0',
    '  environment:',
    '    path:',
    '      - /Users/me/.vcpkg/artifacts/compilers.arm.armclang/6.24.0/bin',
    '      - /Users/me/.vscode/extensions/arm.cmsis-csolution/tools/cmsis-toolbox/bin',
    '    variables:',
    '      AC6_TOOLCHAIN_6_24_0: /Users/me/.vcpkg/artifacts/compilers.arm.armclang/6.24.0/bin',
    '      GITHUB_TOKEN: ghp_0123456789abcdefghijABCDEFGHIJ0123456789',
    '      ARTIFACTORY_PASSWORD: hunter2',
    '      MY_API_KEY: x',
    '  tools:',
    '    - name: CMSIS-Toolbox',
    '      version: 2.14.1',
    '      directory: /Users/me/.vscode/extensions/arm.cmsis-csolution/tools/cmsis-toolbox/bin',
].join('\n');

/** A version 3 as the nightly answers, with every call recorded. */
function v3(overrides: Partial<SolutionApi> = {}): SolutionApi & { calls: string[]; packQueries: ApiPackQuery[] } {
    const calls: string[] = [];
    const packQueries: ApiPackQuery[] = [];
    const api = {
        ...v2(),
        calls,
        packQueries,
        getTargets: async () => { calls.push('getTargets'); return ['HP@debug', 'HP@release', 'HE']; },
        getActiveTarget: async () => { calls.push('getActiveTarget'); return 'HP@debug'; },
        getCbuildRunFile: async () => { calls.push('getCbuildRunFile'); return '/w/out/Blinky+HP.cbuild-run.yml'; },
        getToolchains: async () => [
            { name: 'AC6', version: '6.24.0', path: '/Users/me/.vcpkg/artifacts/compilers.arm.armclang/6.24.0/bin', registrationVariable: 'AC6_TOOLCHAIN_6_24_0' },
            { name: 'GCC', version: '14.3.1', path: '/opt/gcc/bin', registrationVariable: 'GCC_TOOLCHAIN_14_3_1' },
        ],
        getDebuggers: async () => ['CMSIS-DAP@pyOCD', 'J-Link Server', 'Arm-FVP'],
        getToolsEnvironment: async () => ENVIRONMENT_YAML,
        getPacks: async (options?: ApiPackQuery) => {
            packQueries.push(options ?? {});
            if ((options?.scope === 'missing' || options?.scope === 'used') && options.context !== 'Blinky.Debug+HP') {
                throw new Error(`Unknown context: ${options.context}`);
            }
            if (options?.scope === 'missing') {
                return {
                    packs: [
                        { pack: 'ARM::CMSIS-RTX@5.9.0', origin: 'Blinky.cproject.yml' },
                        { pack: 'Keil::STM32U5xx_DFP@>=3.0.0', origin: 'Blinky.csolution.yml' },
                        { pack: 'AlifSemiconductor::Ensemble', origin: 'Blinky.csolution.yml', resolvedPack: 'AlifSemiconductor::Ensemble@2.0.4' },
                    ],
                };
            }
            const all = [
                { id: 'ARM::CMSIS@6.2.0', version: '6.2.0', installed: true, path: '/packs/ARM/CMSIS/6.2.0', description: 'CMSIS (Common Microcontroller Software Interface Standard)' },
                { id: 'ARM::CMSIS-RTX@5.9.0', version: '5.9.0', description: 'CMSIS-RTOS2 RTX5' },
                { id: 'Keil::STM32U5xx_DFP@3.1.0', version: '3.1.0', installed: false, description: 'STMicroelectronics STM32U5 Series Device Support' },
            ];
            const text = options?.filter?.text?.toLowerCase();
            return { packs: text ? all.filter((pack) => pack.id.toLowerCase().includes(text) || pack.description.toLowerCase().includes(text)) : all };
        },
        installPacks: async (options: { packs: string[]; approved: boolean }) => options.packs.map((pack) => ({ pack, status: 'installed', path: `/packs/${pack}` })),
        ...overrides,
    };
    return api as SolutionApi & { calls: string[]; packQueries: ApiPackQuery[] };
}

/** An installed CMSIS Solution extension whose getApi answers the versions in `apis`. */
function installed(apis: Record<number, unknown>, options: { active?: boolean } = {}): SolutionExtensionHandle & { asked: number[]; activations: number } {
    const handle = {
        isActive: options.active ?? true,
        version: '1.72.1-86',
        asked: [] as number[],
        activations: 0,
        exports: {
            getApi: (version: number): unknown => {
                handle.asked.push(version);
                if (!(version in apis)) {
                    throw new Error(`No API version ${version} found`);
                }
                return apis[version];
            },
        },
        activate: async (): Promise<unknown> => {
            handle.activations++;
            handle.isActive = true;
            return handle.exports;
        },
    };
    return handle;
}

async function refusalOf(pending: Promise<unknown>, code: ErrorCode): Promise<ToolError> {
    try {
        await pending;
    } catch (caught) {
        assert.ok(caught instanceof ToolError, `expected a ToolError, got ${String(caught)}`);
        assert.strictEqual(caught.code, code, errorDetail(caught));
        return caught;
    }
    assert.fail('expected the call to reject');
}

function ask(api: SolutionApi, query: SolutionQuery, deadline = soon(), redact?: Parameters<typeof querySolution>[4]): Promise<ToolReply> {
    return querySolution(api, query, CLOCK, deadline, redact);
}

/** What a window was shown and asked by the notice of a CMSIS Solution that is too old. */
interface NoticeWindow {
    host: SolutionNoticeHost;
    warnings: { message: string; buttons: string[] }[];
    opened: string[];
    silenced: string | undefined;
}

/** A window for that notice: the extension it has, the button its user picks, the version the notice is silenced for. */
function noticeWindow(extension: SolutionExtensionHandle | undefined, answer?: string, silenced?: string): NoticeWindow {
    const seen: NoticeWindow = {
        warnings: [],
        opened: [],
        silenced,
        host: {
            solutionExtension: () => extension,
            warn: (message, ...buttons) => {
                seen.warnings.push({ message, buttons });
                return Promise.resolve(answer);
            },
            showExtension: (id) => {
                seen.opened.push(id);
                return Promise.resolve();
            },
            silencedVersion: () => seen.silenced,
            silence: (version) => {
                seen.silenced = version;
                return Promise.resolve();
            },
        },
    };
    return seen;
}

const TOO_OLD_NOTICE = 'CMSIS Developer Assistant: the CMSIS Solution extension 1.72.0 is too old. Build, load, run and target selection by an agent '
    + '(cmsis_action, cmsis_query) need its API version 3, which CMSIS Solution 1.74.0 and later offer; update CMSIS Solution to use them.';

suite('CMSIS Solution API version 3 (2.9.1)', () => {
    suite('the notice of a CMSIS Solution that is too old (2.9.4)', () => {
        const old = (version = '1.72.0'): SolutionExtensionHandle => ({ ...installed({ 2: v2() }), version });
        /** The same extension with a manifest that names no version. */
        const unversioned = (): SolutionExtensionHandle => ({ ...installed({ 2: v2() }), version: undefined });

        test('an active CMSIS Solution without version 3 is reported, with both buttons; an absent, inactive or current one is not', async () => {
            const window = noticeWindow(old());
            assert.strictEqual(await tellWhenSolutionTooOld(window.host), true);
            assert.deepStrictEqual(window.warnings, [{ message: TOO_OLD_NOTICE, buttons: [SHOW_SOLUTION_EXTENSION, DO_NOT_SHOW_AGAIN] }]);
            assert.deepStrictEqual([window.opened, window.silenced], [[], undefined], 'a warning the user closes changes nothing');

            for (const [what, extension] of [
                ['not installed', undefined],
                ['not active yet: its API is not known', { ...installed({ 2: v2() }, { active: false }), version: '1.72.0' }],
                ['version 3', { ...installed({ 3: v3() }), version: '1.73.0' }],
            ] as const) {
                const quiet = noticeWindow(extension);
                assert.strictEqual(solutionTooOldNotice(extension), undefined, what);
                assert.strictEqual(await tellWhenSolutionTooOld(quiet.host), false, what);
                assert.deepStrictEqual(quiet.warnings, [], what);
            }
            assert.match(solutionTooOldNotice(unversioned()) ?? '', /^the CMSIS Solution extension is too old\. /, 'a manifest without a version');
        });

        test('Show CMSIS Solution opens the page of the extension, by its id', async () => {
            const window = noticeWindow(old(), SHOW_SOLUTION_EXTENSION);
            assert.strictEqual(await tellWhenSolutionTooOld(window.host), true);
            assert.deepStrictEqual(window.opened, [SOLUTION_EXTENSION_ID]);
            assert.strictEqual(window.silenced, undefined);
        });

        test('Don\'t Show Again silences the notice for that version only', async () => {
            const window = noticeWindow(old(), DO_NOT_SHOW_AGAIN);
            assert.strictEqual(await tellWhenSolutionTooOld(window.host), true);
            assert.deepStrictEqual([window.opened, window.silenced], [[], '1.72.0']);
            assert.strictEqual(await tellWhenSolutionTooOld(window.host), false, 'the same version again');
            assert.strictEqual(window.warnings.length, 1);

            const other = noticeWindow(old('1.71.2'), undefined, '1.72.0');
            assert.strictEqual(await tellWhenSolutionTooOld(other.host), true, 'another version that is too old');
            assert.match(other.warnings[0].message, /the CMSIS Solution extension 1\.71\.2 is too old/);

            const unnamed = noticeWindow(unversioned(), DO_NOT_SHOW_AGAIN);
            assert.strictEqual(await tellWhenSolutionTooOld(unnamed.host), true);
            assert.strictEqual(unnamed.silenced, 'unknown');
            assert.strictEqual(await tellWhenSolutionTooOld(unnamed.host), false);
        });

        test('a window that cannot show the warning, open the page or keep the answer does not make the call reject', async () => {
            const broken = (part: Partial<SolutionNoticeHost>, answer?: string): SolutionNoticeHost => ({ ...noticeWindow(old(), answer).host, ...part });
            const refuse = (): Promise<never> => Promise.reject(new Error('not in this window'));
            assert.strictEqual(await tellWhenSolutionTooOld(broken({ warn: refuse })), false);
            assert.strictEqual(await tellWhenSolutionTooOld(broken({ showExtension: refuse }, SHOW_SOLUTION_EXTENSION)), false);
            assert.strictEqual(await tellWhenSolutionTooOld(broken({ silence: refuse }, DO_NOT_SHOW_AGAIN)), false);
            assert.strictEqual(await tellWhenSolutionTooOld(broken({ solutionExtension: () => { throw new Error('no extensions'); } })), false);
        });

        test('the window\'s own host keeps the silenced version in the global state; this VS Code has no CMSIS Solution', async () => {
            const kept = new Map<string, unknown>();
            const context = {
                globalState: {
                    get: (key: string): unknown => kept.get(key),
                    update: (key: string, value: unknown): Promise<void> => {
                        kept.set(key, value);
                        return Promise.resolve();
                    },
                },
            } as unknown as vscode.ExtensionContext;
            const host = windowSolutionNoticeHost(context);
            assert.strictEqual(host.silencedVersion(), undefined);
            await host.silence('1.72.0');
            assert.deepStrictEqual([...kept], [[SILENCED_VERSION_KEY, '1.72.0']]);
            assert.strictEqual(host.silencedVersion(), '1.72.0');
            assert.strictEqual(host.solutionExtension(), undefined);
            assert.strictEqual(await tellWhenSolutionTooOld(host), false);
        });

        test('the manifest names CMSIS Solution as its one extension dependency, and the test run does not install it', () => {
            // out/src/test -> repository root
            const repoRoot = path.resolve(__dirname, '../../..');
            const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { extensionDependencies?: unknown };
            assert.deepStrictEqual(manifest.extensionDependencies, [SOLUTION_EXTENSION_ID]);
            // With the real extension in the test host its commands exist twice and its API answers in place of the stand-ins.
            assert.match(fs.readFileSync(path.join(repoRoot, '.vscode-test.mjs'), 'utf8'), /^ {4}skipExtensionDependencies: true,$/m);
        });
    });

    suite('the seam', () => {
        test('version 3 is asked, and kept; its methods are found by name', async () => {
            const api = v3();
            const handle = installed({ 3: api, 2: v2() });
            const got = await acquireSolutionApi(handle, 'cmsis_query', CLOCK);
            assert.strictEqual(got, api);
            assert.strictEqual(await acquireSolutionApi(handle, 'cmsis_query', CLOCK), api);
            assert.deepStrictEqual(handle.asked, [3]);
            assert.ok(v3Method(got, 'getToolchains'));
            assert.strictEqual(v3Method(got, 'convertSolution'), undefined, 'a method the scripted version 3 lacks is undefined');
        });

        test('1.72.0 has only version 2: it is refused with the update hint, and version 2 is never asked', async () => {
            const handle = installed({ 2: v2() });
            const refused = await refusalOf(acquireSolutionApi(handle, 'cmsis_query {what:\'boards\'}', CLOCK), 'TOOL_DISABLED');
            assert.strictEqual(refused.message,
                'cmsis_query {what:\'boards\'} not attempted: the CMSIS Solution extension 1.72.1-86 offers no API version 3 (No API version 3 found).');
            assert.match(refused.hint ?? '', /API version 3, which CMSIS Solution 1\.74\.0 and later offer/);
            assert.deepStrictEqual(handle.asked, [3]);
            assert.strictEqual(peekSolutionApi(handle), undefined, 'the getters get no API object either');
        });

        test('a version 3 method the API lacks refuses that call only', async () => {
            const got = await acquireSolutionApi(installed({ 3: v3() }), 'cmsis_query', CLOCK);
            assert.ok(v3Method(got, 'getToolchains'));
            const refused = await refusalOf(Promise.resolve().then(() => requireV3Method(got, 'convertSolution', 'CMSIS \'convert\'')), 'TOOL_DISABLED');
            assert.strictEqual(refused.message, 'CMSIS \'convert\' not attempted: the CMSIS Solution extension offers no convertSolution (API version 3).');
            assert.match(refused.hint ?? '', /API version 3, which CMSIS Solution 1\.74\.0 and later offer/);
        });

        test('a version 3 without the catalog methods is refused: version 2 is not taken in its place', async () => {
            const partial = { getToolchains: async () => [] };
            const handle = installed({ 3: partial, 2: v2() });
            const refused = await refusalOf(acquireSolutionApi(handle, 'cmsis_query', CLOCK), 'TOOL_DISABLED');
            assert.match(refused.message, /^cmsis_query not attempted: API version 3 of the CMSIS Solution extension 1\.72\.1-86 lacks getBoards, getDevices, getDraftProjects, createNewSolution\.$/);
            assert.deepStrictEqual(handle.asked, [3]);
        });

        test('get_session_status says that an active CMSIS Solution without version 3 is too old; an absent or inactive one says nothing', () => {
            const old = { ...installed({ 2: v2() }), version: '1.72.0' };
            assert.strictEqual(solutionApiTooOld(old), true);
            assert.strictEqual(solutionTooOldLine(old),
                'CMSIS Solution 1.72.0 is too old: it offers no API version 3, so cmsis_query and cmsis_action are refused until the user updates it '
                + '(to 1.74.0 or later); only cmsis_action status, and open_solution for a folder that is not open yet, still answer. '
                + 'flash and the debugging, documentation and build-artefact tools work as before.');
            assert.strictEqual(solutionTooOldLine(installed({ 3: v3() })), undefined);
            assert.strictEqual(solutionTooOldLine(installed({ 2: v2() }, { active: false })), undefined, 'not active yet: its API is not known');
            assert.strictEqual(solutionTooOldLine(undefined), undefined);
        });

        test('peek neither activates nor throws, and shares the memo', async () => {
            const api = v3();
            const inactive = installed({ 3: api }, { active: false });
            assert.strictEqual(peekSolutionApi(inactive), undefined);
            assert.strictEqual(inactive.activations, 0);
            assert.deepStrictEqual(inactive.asked, []);
            assert.strictEqual(peekSolutionApi(undefined), undefined);
            assert.strictEqual(peekSolutionApi({ isActive: true, exports: {}, activate: async () => ({}) }), undefined);
            assert.strictEqual(peekSolutionApi(installed({})), undefined, 'neither version: undefined, not a refusal');
            const active = installed({ 3: api });
            assert.strictEqual(peekSolutionApi(active), api);
            assert.strictEqual(await acquireSolutionApi(active, 'x', CLOCK), api);
            assert.deepStrictEqual(active.asked, [3]);
        });
    });

    suite('the getters through the API', () => {
        /** A source whose API is `api`; undefined is a CMSIS Solution that offers no API version 3, as `peekSolutionApi` answers for 1.72.0. */
        function asking(api: SolutionApi | undefined): SolutionSource {
            return { extensionActive: () => true, api: () => api, timeoutMs: 200 };
        }

        test('askSolution and solutionGetter take the getter of version 3', async () => {
            const api = v3();
            assert.strictEqual(await askSolution('getCbuildRunFile', asking(api)), '/w/out/Blinky+HP.cbuild-run.yml');
            assert.strictEqual(await askSolution('getActiveTarget', asking(api)), 'HP@debug');
            assert.strictEqual(await solutionGetter('getCbuildRunFile', asking(api)), '/w/out/Blinky+HP.cbuild-run.yml');
            assert.deepStrictEqual(api.calls, ['getCbuildRunFile', 'getActiveTarget', 'getCbuildRunFile']);
        });

        test('without version 3 there is no answer: the hidden commands of 1.72.0 are not asked', async () => {
            const ran: string[] = [];
            const hidden = ['cmsis-csolution.getCbuildRunFile', 'cmsis-csolution.getSolutionFile', 'cmsis-csolution.getActiveTargetSet']
                .map((id) => vscode.commands.registerCommand(id, () => { ran.push(id); return '/w/from-command'; }));
            try {
                // What peekSolutionApi answers for an extension with version 2 only, and an API object without the getters.
                for (const source of [asking(undefined), asking(v2())]) {
                    assert.strictEqual(await askSolution('getCbuildRunFile', source), undefined);
                    assert.strictEqual(await solutionGetter('getSolutionFile', source), undefined);
                    assert.strictEqual(await activeTargetAnswer(source), undefined, 'no answer at all');
                }
                assert.deepStrictEqual(ran, []);
            } finally {
                hidden.forEach((command) => command.dispose());
            }
        });

        test('the active target set and the declared ones (#141)', async () => {
            const api = v3();
            assert.deepStrictEqual(await activeTargetAnswer(asking(api)), { active: 'HP@debug', declared: ['HP@debug', 'HP@release', 'HE'] });
            assert.deepStrictEqual(api.calls, ['getActiveTarget', 'getTargets']);
            assert.deepStrictEqual(await activeTargetAnswer(asking(v3({ getActiveTarget: async () => '' }))), { declared: ['HP@debug', 'HP@release', 'HE'] },
                'answered, and none is selected');
            const slow = v3({ getTargets: () => never<string[]>() });
            assert.deepStrictEqual(await activeTargetAnswer(asking(slow)), { active: 'HP@debug' }, 'a list that does not come leaves the active one');
        });

        test('a list of targets that does not come leaves the active one within the status line\'s grace', async () => {
            const slow = v3({ getTargets: () => never<string[]>() });
            const began = Date.now();
            const answer = await activeTargetAnswer({ extensionActive: () => true, api: () => slow });
            assert.deepStrictEqual(answer, { active: 'HP@debug' });
            assert.ok(Date.now() - began < 250, `answered after ${Date.now() - began} ms`);
        });

        test('a getter of version 3 that does not answer in time is no answer', async () => {
            const api = v3({ getCbuildRunFile: () => never<string>() });
            assert.strictEqual(await askSolution('getCbuildRunFile', asking(api)), undefined);
        });
    });

    suite('the tools environment for a solution without the file (phase 4.3)', () => {
        function source(api: SolutionApi | undefined, active = true): SolutionSource {
            return { extensionActive: () => active, api: () => api };
        }
        teardown(() => resetApiToolsEnvironment());

        test('the API\'s text, cached for the synchronous readers; one ask at a time; dropped by the reset after an activation', async () => {
            let asks = 0;
            let text = ENVIRONMENT_YAML;
            const api = v3({ getToolsEnvironment: async () => { asks++; return text; } });
            assert.strictEqual(cachedApiToolsEnvironment(source(api)), undefined, 'nothing until an ask answered');
            const [a, b] = await Promise.all([apiToolsEnvironment(source(api)), apiToolsEnvironment(source(api))]);
            assert.deepStrictEqual([a, b, asks], [ENVIRONMENT_YAML, ENVIRONMENT_YAML, 1], 'the sync read started the ask; the two calls joined it');
            assert.strictEqual(cachedApiToolsEnvironment(source(api)), ENVIRONMENT_YAML);
            resetApiToolsEnvironment();
            text = 'cmsis-tools-environment: {}';
            assert.strictEqual(await apiToolsEnvironment(source(api)), text);
        });

        test('an ask from before the reset does not replace the answer of the ask after it', async () => {
            let answerOld: (text: string) => void = () => undefined;
            let asks = 0;
            const api = v3({
                getToolsEnvironment: () => (++asks === 1 ? new Promise<string>((resolve) => { answerOld = resolve; }) : Promise.resolve('cmsis-tools-environment: {} # new')),
            });
            const old = apiToolsEnvironment(source(api));
            await new Promise<void>((resolve) => setImmediate(resolve));
            resetApiToolsEnvironment();
            assert.strictEqual(await apiToolsEnvironment(source(api)), 'cmsis-tools-environment: {} # new');
            answerOld('cmsis-tools-environment: {} # old');
            await old;
            assert.strictEqual(cachedApiToolsEnvironment(source(api, false)), 'cmsis-tools-environment: {} # new');
        });

        test('no answer: without version 3, an inactive extension, an empty text, a rejection, or none within the fence', async () => {
            assert.strictEqual(await apiToolsEnvironment(source(v2())), undefined);
            assert.strictEqual(await apiToolsEnvironment(source(v3(), false)), undefined);
            let asks = 0;
            assert.strictEqual(await apiToolsEnvironment(source(v3({ getToolsEnvironment: async () => { asks++; return '  '; } }))), undefined);
            assert.strictEqual(await apiToolsEnvironment(source(v3({ getToolsEnvironment: async () => { asks++; throw new Error('Arm Tools failed'); } }))), undefined);
            const started = Date.now();
            assert.strictEqual(await apiToolsEnvironment(source(v3({ getToolsEnvironment: () => { asks++; return never<string>(); } })), 100), undefined);
            const waited = Date.now() - started;
            assert.ok(waited >= 90 && waited < 1_000, `the fence holds (${waited} ms)`);
            assert.strictEqual(asks, 3, 'each getter was asked: no earlier answer stood in for it');
        });

        test('an ask that ends before it waits does not stay as the answer: the next call asks again', async () => {
            const early: Array<[string, () => SolutionSource]> = [
                ['an inactive extension', () => source(v3(), false)],
                ['no version 3', () => source(v2())],
                ['no API at all', () => source(undefined)],
                ['an extension that cannot be asked', () => ({ ...source(v3()), extensionActive: () => { throw new Error('host gone'); } })],
                ['an API that throws', () => ({ ...source(v3()), api: () => { throw new Error('no exports'); } })],
            ];
            for (const [label, make] of early) {
                let asks = 0;
                const api = v3({ getToolsEnvironment: async () => { asks++; return ENVIRONMENT_YAML; } });
                assert.strictEqual(await apiToolsEnvironment(make()), undefined, label);
                assert.strictEqual(await apiToolsEnvironment(source(api)), ENVIRONMENT_YAML, `${label}, then CMSIS Solution answers`);
                assert.strictEqual(asks, 1, label);
                resetApiToolsEnvironment();
            }
            let asks = 0;
            const api = v3({ getToolsEnvironment: async () => { asks++; return ENVIRONMENT_YAML; } });
            assert.strictEqual(cachedApiToolsEnvironment(source(api, false)), undefined, 'a synchronous read while the extension is inactive');
            // A call in the same tick joins the ask the read started; the next one asks.
            await new Promise<void>((resolve) => setImmediate(resolve));
            assert.strictEqual(await apiToolsEnvironment(source(api)), ENVIRONMENT_YAML);
            assert.strictEqual(asks, 1);
        });
    });

    suite('cmsis_query packs, toolchains, debuggers, environment', () => {
        test('packs: all by default, name as the API\'s text filter, limit with the rest counted', async () => {
            const api = v3();
            const reply = await ask(api, { what: 'packs', name: 'cmsis', limit: 1 });
            assert.deepStrictEqual(api.packQueries, [{ scope: 'all', filter: { text: 'cmsis' } }]);
            assert.strictEqual(reply.status, 'ok');
            assert.strictEqual(reply.text, [
                'Packs (all, name \'cmsis\'): 2, the first 1 listed.',
                '- ARM::CMSIS@6.2.0 — installed — CMSIS (Common Microcontroller Software Interface Standard)',
                '1 more not listed: narrow name, or raise limit (at most 100).',
            ].join('\n'));
            assert.deepStrictEqual(reply.data?.entries, [{ id: 'ARM::CMSIS@6.2.0', installed: true, path: '/packs/ARM/CMSIS/6.2.0',
                description: 'CMSIS (Common Microcontroller Software Interface Standard)' }]);
        });

        test('packs missing: needs a context; each requirement with its origin and the install call, or how to find a version', async () => {
            const api = v3();
            const refused = await refusalOf(ask(api, { what: 'packs', scope: 'missing' }), 'INVALID_ARGUMENT');
            assert.match(refused.message, /the scope missing needs a context of the loaded solution/);
            assert.deepStrictEqual(api.packQueries, [], 'refused before the API is asked');
            const reply = await ask(api, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP' });
            assert.deepStrictEqual(api.packQueries, [{ scope: 'missing', context: 'Blinky.Debug+HP' }]);
            assert.strictEqual(reply.text, [
                'Packs (missing, context Blinky.Debug+HP): 3.',
                '- ARM::CMSIS-RTX@5.9.0 (required by Blinky.cproject.yml) → cmsis_action {action:\'install_pack\', pack:\'ARM::CMSIS-RTX@5.9.0\'}',
                '- Keil::STM32U5xx_DFP@>=3.0.0 (required by Blinky.csolution.yml) → no exact version: cmsis_query {what:\'packs\', name:\'STM32U5xx_DFP\'} lists the versions there are',
                '- AlifSemiconductor::Ensemble (required by Blinky.csolution.yml) → cmsis_action {action:\'install_pack\', pack:\'AlifSemiconductor::Ensemble@2.0.4\'}',
                'Install each with cmsis_action {action:\'install_pack\', pack:\'Vendor::Name@version\'}, then build again.',
            ].join('\n'));
        });

        test('packs missing with a name: an empty list is no claim that nothing is missing (p07-2)', async () => {
            // CMSIS Solution 1.74.0 applies the name to the missing list as well.
            const missing = [{ pack: 'Vendor::Board_DFP@1.0.0', origin: 'Blinky.csolution.yml' }, { pack: 'ARM::CMSIS@6.2.0', origin: 'Blinky.cproject.yml' }];
            const api = v3({ getPacks: async (options?: ApiPackQuery) => {
                const text = options?.filter?.text?.toLowerCase();
                return { packs: missing.filter((entry) => !text || entry.pack.toLowerCase().includes(text)) };
            } });
            const filtered = await ask(api, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP', name: 'Nordic' });
            assert.strictEqual(filtered.text, [
                'Packs (missing, name \'Nordic\', context Blinky.Debug+HP): none.',
                'No missing pack matches name \'Nordic\': omit name to check for other missing packs.',
            ].join('\n'));
            assert.deepStrictEqual(filtered.data, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP', total: 0, listed: 0, entries: [] });
            const matched = await ask(api, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP', name: 'cmsis' });
            assert.match(matched.text, /^Packs \(missing, name 'cmsis', context Blinky\.Debug\+HP\): 1\.\n- ARM::CMSIS@6\.2\.0 /);
            assert.match(matched.text, /\nInstall each with cmsis_action/);
            const several = await ask(api, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP' });
            assert.match(several.text, /^Packs \(missing, context Blinky\.Debug\+HP\): 2\./);
            // Without a name an empty list is the whole answer, as before.
            const none = await ask(v3({ getPacks: async () => ({ packs: [] }) }), { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP' });
            assert.strictEqual(none.text, 'Packs (missing, context Blinky.Debug+HP): none.\nNothing to install for this context.');
            const used = await ask(v3({ getPacks: async () => ({ packs: [] }) }), { what: 'packs', scope: 'used', context: 'Blinky.Debug+HP', name: 'Nordic' });
            assert.strictEqual(used.text, 'Packs (used, name \'Nordic\', context Blinky.Debug+HP): none.');
        });

        test('packs: an unknown context is INVALID_ARGUMENT with the form a context has', async () => {
            const refused = await refusalOf(ask(v3(), { what: 'packs', scope: 'used', context: 'Nope' }), 'INVALID_ARGUMENT');
            assert.match(refused.message, /getPacks rejected \(Unknown context: Nope\)/);
            assert.match(refused.hint ?? '', /<project>\.<build-type>\+<target-type>/);
        });

        test('packs missing: a version install_pack refuses is not offered for install', async () => {
            const api = v3({ getPacks: async () => ({ packs: [{ pack: 'Vendor::DFP@1.2', origin: 'Blinky.csolution.yml' }] }) });
            const reply = await ask(api, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP' });
            const entries = reply.data?.entries as Array<{ install?: string }> | undefined;
            assert.strictEqual(entries?.[0].install, undefined, JSON.stringify(entries));
            assert.match(reply.text, /- Vendor::DFP@1\.2 \(required by Blinky\.csolution\.yml\) → no exact version: cmsis_query \{what:'packs', name:'DFP'\} lists the versions there are/);
        });

        test('packs: a solution or target change during the query is no wrong context (p07-8)', async () => {
            // The words CMSIS Solution 1.74.0 rejects with when the target changes while it answers.
            const changed = v3({ getPacks: async () => { throw new Error('Solution or context changed during used pack query'); } });
            const failed = await refusalOf(ask(changed, { what: 'packs', scope: 'used', context: 'Blinky.Debug+HP' }), 'TASK_FAILED');
            assert.match(failed.message, /getPacks rejected \(Solution or context changed during used pack query\)/);
            assert.doesNotMatch(failed.hint ?? '', /<project>\.<build-type>\+<target-type>/);
            // True also when the solution was unloaded meanwhile: the retry waits for it to be loaded.
            assert.strictEqual(failed.hint, 'The solution or its active target changed while CMSIS Solution answered: once the solution '
                + 'you mean is loaded, ask again with a context of its active target set.');
            const missingRace = v3({ getPacks: async () => { throw new Error('Solution or context changed during missing pack query'); } });
            await refusalOf(ask(missingRace, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HP' }), 'TASK_FAILED');
            // CMSIS Solution echoes the context it does not know; words of the race inside it are no race.
            const echoed = v3({ getPacks: async () => { throw new Error('Unknown pack context: Changed During Boot.Debug+HE'); } });
            const named = await refusalOf(ask(echoed, { what: 'packs', scope: 'used', context: 'Changed During Boot.Debug+HE' }), 'INVALID_ARGUMENT');
            assert.match(named.hint ?? '', /<project>\.<build-type>\+<target-type>/);
            const echoedRace = v3({ getPacks: async () => { throw new Error('Unknown pack context: Solution or context changed during used pack query'); } });
            await refusalOf(ask(echoedRace, { what: 'packs', scope: 'used', context: 'Solution or context changed during used pack query' }), 'INVALID_ARGUMENT');
            const tail = 'x). CMSIS Solution\'s getPacks rejected (Solution or context changed during used pack query';
            const echoedTail = v3({ getPacks: async () => { throw new Error(`Unknown pack context: ${tail}`); } });
            await refusalOf(ask(echoedTail, { what: 'packs', scope: 'used', context: tail }), 'INVALID_ARGUMENT');
            // Its rejection of a context the active target set does not have stays INVALID_ARGUMENT with the form.
            const unknown = v3({ getPacks: async () => { throw new Error('Unknown pack context: Blinky.Debug+HE'); } });
            const refused = await refusalOf(ask(unknown, { what: 'packs', scope: 'missing', context: 'Blinky.Debug+HE' }), 'INVALID_ARGUMENT');
            assert.match(refused.hint ?? '', /<project>\.<build-type>\+<target-type>/);
            // A rejection that does not name a context stays TASK_FAILED with the general hint.
            const unloaded = v3({ getPacks: async () => { throw new Error('Used pack query requires a loaded solution'); } });
            const other = await refusalOf(ask(unloaded, { what: 'packs', scope: 'used', context: 'Blinky.Debug+HP' }), 'TASK_FAILED');
            assert.strictEqual(other.hint, 'get_recent_problems shows what the extension reported.');
        });

        test('toolchains and debuggers: as registered, and the adapters labelled as a catalog', async () => {
            const toolchains = await ask(v3(), { what: 'toolchains' });
            assert.strictEqual(toolchains.text, [
                'Toolchains registered in this window\'s environment: 2.',
                '- AC6 6.24.0 — /Users/me/.vcpkg/artifacts/compilers.arm.armclang/6.24.0/bin (AC6_TOOLCHAIN_6_24_0)',
                '- GCC 14.3.1 — /opt/gcc/bin (GCC_TOOLCHAIN_14_3_1)',
            ].join('\n'));
            const none = await ask(v3({ getToolchains: async () => [] }), { what: 'toolchains' });
            assert.match(none.text, /^Toolchains registered in this window's environment: none\. /);
            const debuggers = await ask(v3(), { what: 'debuggers' });
            assert.match(debuggers.text, /^Debug adapters CMSIS Solution knows \(its catalog, not the probes connected .*\): CMSIS-DAP@pyOCD, J-Link Server, Arm-FVP\./);
            assert.deepStrictEqual(debuggers.data?.entries, ['CMSIS-DAP@pyOCD', 'J-Link Server', 'Arm-FVP']);
        });

        test('environment: PATH, variables and tools; a secret-looking value is withheld by the redaction, never shown', async () => {
            const redact = (name: string, value: string): { value: string; redacted: boolean } =>
                (/TOKEN/.test(name) ? { value: '<redacted: possible secret>', redacted: true } : { value, redacted: false });
            const reply = await ask(v3(), { what: 'environment' }, soon(), redact);
            assert.ok(!reply.text.includes('ghp_'), reply.text);
            assert.ok(!JSON.stringify(reply.data).includes('ghp_'));
            assert.match(reply.text, /PATH entries \(2, in order\):\n {2}\/Users\/me\/\.vcpkg/);
            assert.match(reply.text, /AC6_TOOLCHAIN_6_24_0=\/Users\/me/);
            assert.match(reply.text, /GITHUB_TOKEN=<redacted: possible secret>/);
            assert.match(reply.text, /CMSIS-Toolbox 2\.14\.1 — /);
            assert.ok(!reply.text.includes('hunter2'), 'a prefixed credential name is withheld too');
            assert.match(reply.text, /MY_API_KEY=<redacted: possible secret>/);
            assert.match(reply.text, /3 variable values withheld as possible secrets/);
            assert.strictEqual(reply.data?.withheld, 3);
        });

        test('environment: a URL with a user\'s password is withheld under any name; one without a password is shown', async () => {
            const yaml = [
                'cmsis-tools-environment:',
                '  environment:',
                '    variables:',
                '      HTTPS_PROXY: http://alice:example-password@proxy.example:8080',
                '      HTTP_PROXY: http://proxy.example:8080',
                '      USER_ONLY: http://alice@proxy.example:8080',
                '      USER_EMPTY: http://alice:@proxy.example:8080',
                '      AT_IN_PATH: http://proxy.example:8080/a@b',
            ].join('\n');
            const passAll = (_name: string, value: string): { value: string; redacted: boolean } => ({ value, redacted: false });
            const reply = await ask(v3({ getToolsEnvironment: async () => yaml }), { what: 'environment' }, soon(), passAll);
            assert.ok(!reply.text.includes('example-password'), reply.text);
            assert.ok(!JSON.stringify(reply.data).includes('example-password'));
            assert.match(reply.text, /HTTPS_PROXY=<redacted: possible secret>/);
            assert.strictEqual(reply.data?.withheld, 1);
            assert.deepStrictEqual(reply.data?.variables, {
                AT_IN_PATH: 'http://proxy.example:8080/a@b',
                USER_EMPTY: 'http://alice:@proxy.example:8080',
                HTTP_PROXY: 'http://proxy.example:8080',
                HTTPS_PROXY: '<redacted: possible secret>',
                USER_ONLY: 'http://alice@proxy.example:8080',
            });
            const unredacted = await ask(v3({ getToolsEnvironment: async () => yaml }), { what: 'environment' });
            assert.match(unredacted.text, /HTTPS_PROXY=http:\/\/alice:example-password@proxy\.example:8080/, 'without redaction every value is shown');
        });

        test('environment: a proxy setting without a scheme is read as an authority, and its password is withheld', async () => {
            const yaml = [
                'cmsis-tools-environment:',
                '  environment:',
                '    variables:',
                '      HTTPS_PROXY: alice:example-password@proxy.example:8080',
                '      all_proxy: bob:other-password@proxy.example:1080',
                '      HTTP_PROXY: proxy.example:8080',
                '      NOT_A_PROXY: carol:kept@example',
            ].join('\n');
            const passAll = (_name: string, value: string): { value: string; redacted: boolean } => ({ value, redacted: false });
            const reply = await ask(v3({ getToolsEnvironment: async () => yaml }), { what: 'environment' }, soon(), passAll);
            for (const secret of ['example-password', 'other-password']) {
                assert.ok(!reply.text.includes(secret), reply.text);
                assert.ok(!JSON.stringify(reply.data).includes(secret));
            }
            assert.strictEqual(reply.data?.withheld, 2);
            assert.deepStrictEqual(reply.data?.variables, {
                all_proxy: '<redacted: possible secret>',
                HTTP_PROXY: 'proxy.example:8080',
                HTTPS_PROXY: '<redacted: possible secret>',
                NOT_A_PROXY: 'carol:kept@example',
            });
        });

        test('a getter waiting for Arm Tools answers running; a version 2 is TOOL_DISABLED for each kind', async () => {
            const waiting = await ask(v3({ getToolchains: () => never() }), { what: 'toolchains' }, soon(50));
            assert.strictEqual(waiting.status, 'running');
            assert.strictEqual(waiting.text, 'cmsis_query {what:\'toolchains\'}: CMSIS Solution waits for Arm Tools to activate the environment (getToolchains); repeat the same call.');
            for (const what of ['packs', 'toolchains', 'debuggers', 'environment'] as const) {
                await refusalOf(ask(v2(), { what }), 'TOOL_DISABLED');
            }
        });

        test('a rejection is TASK_FAILED naming the method', async () => {
            const refused = await refusalOf(ask(v3({ getDebuggers: async () => { throw new Error('Unable to load debugger adapters'); } }), { what: 'debuggers' }), 'TASK_FAILED');
            assert.strictEqual(refused.message, 'cmsis_query {what:\'debuggers\'} failed: CMSIS Solution\'s getDebuggers rejected (Unable to load debugger adapters).');
        });

        test('environment: a document that cannot be read is TASK_FAILED, not an empty environment', async () => {
            for (const yaml of ['cmsis-tools-environment:\n  environment:\n    variables: [unclosed', 'other-root:\n  environment:\n    path: []']) {
                const refused = await refusalOf(ask(v3({ getToolsEnvironment: async () => yaml }), { what: 'environment' }), 'TASK_FAILED');
                assert.match(refused.message, /^cmsis_query \{what:'environment'\} failed: CMSIS Solution's tools environment could not be read \(/);
            }
            const empty = await ask(v3({ getToolsEnvironment: async () => 'cmsis-tools-environment: {}' }), { what: 'environment' });
            assert.strictEqual(empty.status, 'ok', 'an environment without entries is one');
        });
    });

    suite('cmsis_action convert', () => {
        test('success with warnings, the detection hint; a failure is TASK_FAILED with the errors first', () => {
            const ok = convertResult('CMSIS \'convert\' on HP@debug', { success: true, severity: 'warning', detection: true,
                logMessages: { warnings: ['pack ARM::CMSIS@6.1.0 is deprecated'] } }, 1_200);
            assert.ok(typeof ok !== 'string');
            assert.match(ok.text, /^✅ CMSIS 'convert' on HP@debug: csolution convert succeeded after .* \(0 error\(s\), 1 warning\(s\), without the RTE update\)\. A compiler or a layer has to be chosen first/);
            assert.match(ok.text, / {2}warning: pack ARM::CMSIS@6\.1\.0 is deprecated\nNext: cmsis_action build\.$/);
            assert.deepStrictEqual(ok.data, { action: 'convert', success: true, severity: 'warning', detection: true, errors: 0, warnings: 1 });
            assert.throws(() => convertResult('CMSIS \'convert\'', { success: false, severity: 'error', detection: false,
                logMessages: { errors: ['required pack: ARM::CMSIS-RTX@5.9.0 not installed'], warnings: ['w'] } }, 900), (caught: unknown) => {
                assert.ok(caught instanceof ToolError && caught.code === 'TASK_FAILED');
                assert.match(caught.message, /^❌ CMSIS 'convert': csolution convert failed \(severity error, 1 error\(s\), 1 warning\(s\)\) after .*:\n {2}error: required pack: ARM::CMSIS-RTX@5\.9\.0 not installed\n {2}warning: w$/);
                assert.match(caught.hint ?? '', /scope:'missing'/);
                return true;
            });
        });
        test('a failure whose reason is only in the tools\' output shows it after the warnings', () => {
            assert.throws(() => convertResult('CMSIS \'convert\'', { success: false, severity: 'error', detection: false,
                logMessages: { warnings: ['w'] }, toolsOutputMessages: ['error cpackget: download failed'] }, 900), (caught: unknown) => {
                assert.ok(caught instanceof ToolError && caught.code === 'TASK_FAILED');
                assert.match(caught.message, /:\n {2}warning: w\n {2}error cpackget: download failed$/);
                return true;
            });
        });
    });

    suite('install_pack through installPacks', () => {
        test('installed answers the folder, or nothing to check where the pack root puts it; failed and cancelled reject with the reason', () => {
            assert.strictEqual(folderOfInstall([{ pack: 'ARM::CMSIS@6.2.0', status: 'installed', path: '/packs/ARM/CMSIS/6.2.0' }]), '/packs/ARM/CMSIS/6.2.0');
            assert.strictEqual(folderOfInstall([{ pack: 'ARM::CMSIS@6.2.0', status: 'installed' }]), undefined);
            assert.throws(() => folderOfInstall([{ pack: 'ARM::CMSIS@9.9.9', status: 'failed', error: 'pack not found in index' }]),
                /^Error: failed: pack not found in index$/);
            assert.throws(() => folderOfInstall([{ pack: 'ARM::CMSIS@6.2.0', status: 'cancelled' }]), /^Error: cancelled: no reason given$/);
            assert.throws(() => folderOfInstall([]), /installPacks answered no result/);
        });
    });
});
