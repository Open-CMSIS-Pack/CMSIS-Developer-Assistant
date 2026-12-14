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
 * The knowledge tools against a small index written here with `node:sqlite`,
 * in the layout `build_index.py` of the knowledge-base prototype produces:
 * the retrieval cases of its `tests/test_kb.py`, the handler's replies and
 * failures, and the dispatch.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { componentsOf, packsOf } from '../core/knowledge/projectFacts';
import { appliesIn, contextEntities, inScope, isIncomplete, knownMessages, messageLines, ProjectFacts, searchKnowledge, sectionOf, unitsNamed } from '../core/knowledge/search';
import { detailOf, graphAround, overviewOf, renderMarkdown, TYPE_ORDER, unitRows } from '../core/knowledge/browse';
import { discoverIndexes, installedPackIndexes, localRepositoryIndexes, sameIndexFile, solutionIndexes, userIndexes, workspaceIndexes } from '../core/knowledge/packIndexes';
import { interleaveByRank, KnowledgeIndex, KnowledgeSet, packScopeOf, READ_RELATIONS, readRank, safeSymptomPattern } from '../core/knowledge/store';
import type { KnowledgeNode } from '../core/knowledge/store';
import { isKnowledgeOp, isKnownOp, isPackDocsDocOp, isPackDocsOp, KNOWLEDGE_OPS } from '../core/opTable';
import { composeInstructions } from '../core/serverInstructions';
import { silentLog } from '../core/packDocs/host';
import { isToolReply, Refusal, ToolError, textOf } from '../core/toolResult';
import { KnowledgeHandler } from '../knowledgeHandler';
import { externalUrl, graphDepth, knowledgePanelHtml } from '../knowledgePanel';
import { KNOWLEDGE_PANEL_SCRIPT } from '../knowledgePanelPage';
import { localPackDocsDispatch, PackDocsHandlers } from '../packDocsDispatch';

interface Unit {
    id: string;
    type: string;
    title: string;
    summary?: string;
    body: string;
    domain?: string;
    meta?: Record<string, unknown>;
    appliesTo?: string[];
    edges?: [relation: string, to: string][];
}

const CAUSE = '## Symptom\n\n`x`\n\n## Cause\n\nThe device pack is not installed.\n\n## Fix\n\nAdd the DFP to packs:.';
const NO_CAUSE = '## Symptom\n\n`x`\n\n## Cause\n\n_offen, im Review ergänzen_\n\n## Fix\n\n_offen, im Review ergänzen_';

const UNITS: Unit[] = [
    { id: 'fx-generic', type: 'pattern', title: 'Stack sizing pattern', summary: 'Size the stack from the call depth.', body: 'stack sizing fixture body generic' },
    {
        id: 'fx-m55', type: 'pattern', title: 'Stack sizing pattern for Cortex-M55', summary: 'Stack sizing with Helium.',
        body: 'stack sizing fixture body m55', appliesTo: ['core:Cortex-M55', 'toolchain:AC6'], edges: [['refines', 'fx-generic']],
    },
    {
        id: 'ts-csolution-board-mounted-device', type: 'troubleshooting', title: 'csolution: board mounted device not found', body: CAUSE,
        domain: 'error-catalog', appliesTo: ['tool:csolution'],
        meta: { tool: 'csolution', symptoms: ['board mounted device not found'], symptom_regex: "^board mounted device '?.+?'? not found$" },
    },
    {
        id: 'ts-csolution-processing-context', type: 'troubleshooting', title: "csolution: processing context '…' failed",
        body: '## Symptom\n\n`x`\n\n## Cause\n\nAn earlier error stopped the context.\n\n## Fix\n\nFix that error first.',
        domain: 'error-catalog', appliesTo: ['tool:csolution'],
        // A summary unit, as the knowledge base marks csolution's line after every error of a context.
        meta: { tool: 'csolution', role: 'summary', symptoms: ["processing context '<…>' failed"], symptom_regex: "^processing context '.+?' failed$" },
    },
    {
        id: 'ts-csolution-no-board', type: 'troubleshooting', title: 'csolution: no installed board was found', body: NO_CAUSE,
        domain: 'error-catalog', appliesTo: ['tool:csolution'],
        meta: { tool: 'csolution', symptoms: ['no installed board was found'], symptom_regex: '^no installed board was found$' },
    },
    {
        id: 'ts-packchk-m302', type: 'troubleshooting', title: 'packchk M302: No vendor tag found', body: CAUSE, appliesTo: ['tool:packchk'],
        meta: { tool: 'packchk', code: 'M302', symptoms: ['M302', 'No vendor tag found in the PDSC file'], symptom_regex: '^No vendor tag found' },
    },
    {
        id: 'ts-svdconv-m302', type: 'troubleshooting', title: 'svdconv M302: Name not C conformant', body: CAUSE, appliesTo: ['tool:svdconv'],
        meta: { tool: 'svdconv', code: 'M302', symptoms: ['M302', 'Name not C conformant'], symptom_regex: '(unclosed' },
    },
    {
        id: 'proc-long', type: 'procedure', title: 'generate-debug-sequences', summary: 'Adds debug sequences to a PDSC.',
        body: `# Generate Debug Sequences\n\n${'Step text. '.repeat(600)}END`, domain: 'pack', edges: [['requires', 'fx-generic']],
        meta: { status: 'reviewed', stop_conditions: ['Stop when confirmation is absent.'] },
    },
    { id: 'rule-empty', type: 'rule', title: 'No installation', body: '_Kanonischer Text: wird von Hand geschrieben._' },
    // Three how-to units as the core index has them: a skill name for a title, the task in the triggers and the
    // description, and a long body; next to them reference units that carry the task's words in a short title.
    {
        id: 'proc-debug-live', type: 'procedure', title: 'cmsis-debug-live', domain: 'debug',
        summary: 'Investigate a firmware runtime bug on a live Cortex-M debug session: faults, hangs, wrong values',
        body: `# Live Cortex-M debugging\n\n${'Halt the CPU and look before adding a print. '.repeat(200)}`,
        meta: {
            triggers: ['first investigation step whenever live inspection is practical'],
            description: 'Drive a live Arm Cortex-M debug session to investigate firmware runtime bugs — HardFaults and other faults, '
                + 'crashes, hangs, failing tests, wrong values that are right in simulation.',
        },
    },
    {
        id: 'route-project', type: 'concept', title: 'CMSIS project setup: which procedure', domain: 'project',
        summary: 'Create, extend or retarget CMSIS csolution projects: which procedure fits a task, and the usual order.',
        body: '| If the task is to … | Procedure |\n|---|---|\n| Go from an empty window to a solution | `proc-bootstrap` |',
        meta: {
            triggers: ['Set up and extend CMSIS csolution projects: verify the toolchain, resolve a board name, or create an initial '
                + 'Blinky solution for a board. Use when the user wants to create, extend or retarget a csolution.'],
        },
    },
    {
        id: 'proc-bootstrap', type: 'procedure', title: 'cmsis-bootstrap', domain: 'project',
        summary: 'Go from an empty VS Code window to a CMSIS solution that builds and debugs',
        body: `# From an empty VS Code window to a debugged board\n\n${'Find out what is missing and hand over. '.repeat(200)}`,
        meta: {
            triggers: ['start a new CMSIS project for a board'],
            description: 'Get from an empty VS Code window (no folder open, no project on disk) to a CMSIS solution that builds: '
                + 'create the solution for the board or device, build, wire the debugger.',
        },
    },
    { id: 'ref-hardfault', type: 'concept', title: 'HardFault', summary: 'The HardFault exception.', body: 'HardFault entry and its status registers.' },
    { id: 'ref-hardfault-mpu', type: 'concept', title: 'MPU CTRL: HardFault', summary: 'HardFault with the MPU on.', body: 'The HFNMIENA bit.' },
    { id: 'ref-crash', type: 'concept', title: 'Firmware crashes', summary: 'A firmware crash on boot.', body: 'Check the vector table first.' },
    { id: 'ref-eclipse', type: 'concept', title: 'Create a new project in Eclipse', summary: 'Create the new project.', body: 'File, New, Project.' },
    { id: 'ref-rtx', type: 'concept', title: 'Create an RTX5 project', summary: 'A new project with RTX5.', body: 'Add the RTX component.' },
    { id: 'ref-blinky', type: 'concept', title: 'Blinky: run on a board', summary: 'The Blinky example on a board.', body: 'Flash and watch the LED.' },
    { id: 'ref-start', type: 'concept', title: 'Start a project', summary: 'Start a project with west.', body: 'west init, west build.' },
    // A unit for one vendor's startup component, as a pack's knowledge may scope it.
    {
        id: 'pat-keil-startup', type: 'pattern', title: 'Keil startup file: weak handlers', summary: 'Override a weak handler of the Keil startup file.',
        body: 'Every vector of the Keil startup file is a weak alias of Default_Handler.', appliesTo: ['component:Keil::Device:Startup'],
    },
];

const ENTITIES: [id: string, type: string, title: string][] = [
    ['device:AE722F80F55D5LS', 'device', 'AE722F80F55D5LS'], ['core:Cortex-M55', 'core', 'Cortex-M55'], ['core:Cortex-M33', 'core', 'Cortex-M33'],
    ['device:STM32U585AIIx', 'device', 'STM32U585AIIx'], ['family:STMicroelectronics::STM32U5 Series', 'family', 'STM32U5 Series'],
    ['toolchain:AC6', 'toolchain', 'AC6'], ['toolchain:GCC', 'toolchain', 'GCC'], ['pack:Big::Pack', 'pack', 'Big::Pack'],
    ['component:ARM::CMSIS:CORE', 'component', 'CMSIS:CORE'], ['component:ARM::CMSIS:RTOS2:Keil RTX5', 'component', 'CMSIS:RTOS2:Keil RTX5'],
    ['component:Keil::Device:Startup', 'component', 'Device:Startup'], ['component:Infineon::Device:Startup', 'component', 'Device:Startup'],
    ['tool:csolution', 'tool', 'csolution'], ['tool:packchk', 'tool', 'packchk'], ['tool:svdconv', 'tool', 'svdconv'],
];

/**
 * Write an index file the way the prototype's build does; `info` rows are optional. One
 * transaction: a commit per row takes seconds on a Windows runner and runs a test out of time.
 */
function writeIndex(file: string, info: Record<string, string> = {}): void {
    const db = new DatabaseSync(file);
    db.exec(`
        BEGIN;
        CREATE TABLE nodes(id TEXT PRIMARY KEY, kind TEXT, type TEXT, domain TEXT, title TEXT, summary TEXT, body TEXT, meta JSON);
        CREATE TABLE edges(src TEXT, rel TEXT, dst TEXT, qual JSON, PRIMARY KEY(src, rel, dst));
        CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, title, summary, body, symptoms, triggers, tokenize='porter unicode61');
        CREATE TABLE info(key TEXT PRIMARY KEY, value TEXT);
    `);
    const node = db.prepare('INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?)');
    const fts = db.prepare('INSERT INTO nodes_fts VALUES(?,?,?,?,?,?)');
    const edge = db.prepare('INSERT OR IGNORE INTO edges VALUES(?,?,?,NULL)');
    for (const [id, type, title] of ENTITIES) {
        node.run(id, 'entity', type, null, title, null, null, '{}');
    }
    for (const unit of UNITS) {
        const meta: Record<string, unknown> = { status: 'draft', ...unit.meta };
        node.run(unit.id, 'knowledge', unit.type, unit.domain ?? null, unit.title, unit.summary ?? '', unit.body, JSON.stringify(meta));
        const symptoms = Array.isArray(meta.symptoms) ? (meta.symptoms as string[]).join(' ') : '';
        // As build_index.py fills the triggers column: the triggers, then the description.
        const triggers = [...(Array.isArray(meta.triggers) ? meta.triggers as string[] : []), ...(typeof meta.description === 'string' ? [meta.description] : [])];
        fts.run(unit.id, unit.title, unit.summary ?? '', unit.body, symptoms, triggers.join(' '));
        for (const target of unit.appliesTo ?? []) {
            edge.run(unit.id, 'applies_to', target);
        }
        for (const [relation, to] of unit.edges ?? []) {
            edge.run(unit.id, relation, to);
        }
    }
    edge.run('device:AE722F80F55D5LS', 'has_core', 'core:Cortex-M55');
    edge.run('device:STM32U585AIIx', 'has_core', 'core:Cortex-M33');
    edge.run('device:STM32U585AIIx', 'part_of', 'family:STMicroelectronics::STM32U5 Series');
    for (let i = 0; i < 60; i++) {
        node.run(`device:BIG${i}`, 'entity', 'device', null, `BIG${i}`, null, null, '{}');
        edge.run(`device:BIG${i}`, 'part_of', 'pack:Big::Pack');
    }
    edge.run('proc-long', 'references', 'pack:Big::Pack');
    // A file the procedure ships: an entity with the content as body, outside the search index.
    node.run('asset-long-assets-template-yml', 'entity', 'asset', null, 'assets/template.yml', null, 'solution:\n  compiler: __COMPILER__\n',
        JSON.stringify({ of: 'proc-long', source: 'pack/long/assets/template.yml' }));
    edge.run('proc-long', 'references', 'asset-long-assets-template-yml');
    const infoRow = db.prepare('INSERT INTO info VALUES(?,?)');
    for (const [key, value] of Object.entries(info)) {
        infoRow.run(key, value);
    }
    db.exec('COMMIT');
    db.close();
}

suite('knowledge tools', () => {
    let dir: string;
    let file: string;
    let index: KnowledgeIndex;

    suiteSetup(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-knowledge-'));
        file = path.join(dir, 'knowledge.db');
        writeIndex(file);
        index = new KnowledgeIndex(file);
    });

    suiteTeardown(() => {
        index.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const ids = (query: string, facts?: ProjectFacts, options: { includeIncomplete?: boolean; k?: number; budgetTokens?: number } = {}): string[] =>
        searchKnowledge(index, query, { ...options, context: facts ? contextEntities(index, facts) : undefined }).results.map((hit) => hit.id);

    suite('search', () => {
        test('an exact error text stands first, also as tool output with a prefix and a second line', () => {
            const plain = searchKnowledge(index, "board mounted device 'XYZ123' not found").results[0];
            assert.strictEqual(plain.id, 'ts-csolution-board-mounted-device');
            assert.strictEqual(plain.exactSymptom, true);
            const output = 'error csolution: board mounted device STM32U585AIIx not found\nerror csolution: processing context \'app+U5\' failed';
            assert.deepStrictEqual(messageLines(output), ['board mounted device STM32U585AIIx not found', "processing context 'app+U5' failed"]);
            const fromOutput = searchKnowledge(index, output).results[0];
            assert.strictEqual(fromOutput.id, 'ts-csolution-board-mounted-device');
            assert.strictEqual(fromOutput.exactSymptom, true);
        });

        test('of two known messages in tool output, the first line leads: it is the cause, the later one follows from it', () => {
            const cause = 'error csolution: board mounted device STM32U585AIIx not found';
            const consequence = "error csolution: processing context 'app+U5' failed";
            const both = searchKnowledge(index, `${cause}\n${consequence}`).results;
            assert.deepStrictEqual(both.slice(0, 2).map((hit) => [hit.id, hit.exactSymptom]),
                [['ts-csolution-board-mounted-device', true], ['ts-csolution-processing-context', true]]);
            assert.strictEqual(searchKnowledge(index, `${consequence}\n${cause}`).results[0].id, 'ts-csolution-processing-context');
            assert.deepStrictEqual(index.exactSymptoms(messageLines(`${consequence}\n${cause}`)),
                ['ts-csolution-processing-context', 'ts-csolution-board-mounted-device']);
        });

        test('the function words of a question match nothing on their own', () => {
            assert.deepStrictEqual(ids('how do I do this with my'), []);
            assert.ok(['fx-generic', 'fx-m55'].includes(ids('how do I size the stack')[0]));
        });

        test('a message code that two tools share is resolved by the tool', () => {
            assert.deepStrictEqual(new Set(ids('M302').slice(0, 2)), new Set(['ts-packchk-m302', 'ts-svdconv-m302']));
            assert.deepStrictEqual(ids('M302', { tools: ['packchk'] }), ['ts-packchk-m302']);
        });

        test('a symptom pattern that is no JavaScript expression is skipped and counted', () => {
            assert.strictEqual(index.skippedSymptoms, 1);
        });

        test('without a context the specific unit replaces the general one it refines', () => {
            const found = ids('stack sizing pattern');
            assert.ok(found.includes('fx-m55') && !found.includes('fx-generic'), found.join());
        });

        test('the context filters: AND across dimensions, with the cores the index knows for a device', () => {
            const m55 = contextEntities(index, { device: 'Alif Semiconductor::AE722F80F55D5LS:M55_HE', compiler: 'AC6@>=6.20' });
            assert.ok(m55.has('core:Cortex-M55') && m55.has('toolchain:AC6'), [...m55].join());
            assert.strictEqual(ids('stack sizing pattern', { device: 'AE722F80F55D5LS:M55_HE', compiler: 'AC6' })[0], 'fx-m55');
            assert.deepStrictEqual(ids('stack sizing pattern', { device: 'STM32U585AIIx', compiler: 'GCC' }), ['fx-generic']);
            assert.deepStrictEqual(ids('stack sizing pattern', { device: 'STM32U585AIIx', compiler: 'AC6' }), ['fx-generic']);
        });

        test('cores from the pack on disk stand in for a device the index does not know', () => {
            assert.strictEqual(ids('stack sizing pattern', { device: 'MYNEWCHIP', cores: ['Cortex-M55'], compiler: 'AC6' })[0], 'fx-m55');
        });

        test('a dimension the context says nothing about leaves the unit in, unverified, next to the general one', () => {
            const result = searchKnowledge(index, 'stack sizing pattern', { context: contextEntities(index, { device: 'MYNEWCHIP', compiler: 'AC6' }) });
            const specific = result.results.find((hit) => hit.id === 'fx-m55');
            assert.strictEqual(specific?.applies, 'unverified');
            assert.ok(result.results.some((hit) => hit.id === 'fx-generic'));
            assert.deepStrictEqual(appliesIn(['core:Cortex-M55'], new Set(['toolchain:AC6'])), { applies: true, unverified: true });
            assert.deepStrictEqual(appliesIn(['core:Cortex-M55'], new Set(['core:Cortex-M33'])), { applies: false, unverified: false });
            assert.deepStrictEqual(appliesIn([], new Set(['core:Cortex-M33'])), { applies: true, unverified: false });
            // The tool is a matter of the question, not of the project: unnamed, it neither excludes nor marks.
            assert.deepStrictEqual(appliesIn(['tool:csolution'], new Set(['core:Cortex-M33'])), { applies: true, unverified: false });
            assert.deepStrictEqual(appliesIn(['tool:csolution'], new Set(['tool:packchk'])), { applies: false, unverified: false });
        });

        test('components resolve by their name without the vendor, boards and packs by their id', () => {
            const context = contextEntities(index, { components: ['CMSIS:CORE@6.1.0'], board: 'STMicroelectronics::B-U585I-IOT02A:Rev.C', packs: ['Keil::STM32U5xx_DFP'] });
            assert.ok(context.has('component:ARM::CMSIS:CORE'));
            assert.ok(context.has('board:STMicroelectronics::B-U585I-IOT02A') && context.has('pack:Keil::STM32U5xx_DFP'));
        });

        test('a component with its vendor brings that vendor\'s entity alone, without bundle and variant', () => {
            // The components of an XMC4700 project's cbuild.yml: Device:Startup used to bring every vendor's.
            const components = ['ARM::CMSIS:CORE@6.1.0', 'Infineon::Device:Startup@2.14.0', 'ARM::CMSIS:RTOS2:Keil RTX5&Source@5.9.0'];
            const context = contextEntities(index, { device: 'XMC4700-F144x2048', components });
            assert.deepStrictEqual([...context].filter((id) => id.startsWith('component:')).sort(), [
                'component:ARM::CMSIS:CORE', 'component:ARM::CMSIS:RTOS2:Keil RTX5', 'component:Infineon::Device:Startup',
            ]);
            // The unit of Keil's startup file is not this project's; a project with Keil's startup component sees it.
            assert.ok(!ids('weak handlers startup file', { device: 'XMC4700-F144x2048', components }).includes('pat-keil-startup'));
            assert.strictEqual(ids('weak handlers startup file', { device: 'STM32U585AIIx', components: ['Keil::Device:Startup&C Startup@2.0.0'] })[0], 'pat-keil-startup');
            // Without a vendor the name finds every vendor's, as before; the vendor's spelling is compared without case.
            const bare = contextEntities(index, { components: ['Device:Startup'] });
            assert.ok(bare.has('component:Keil::Device:Startup') && bare.has('component:Infineon::Device:Startup'));
            assert.ok(contextEntities(index, { components: ['infineon::Device:Startup'] }).has('component:Infineon::Device:Startup'));
        });

        test('units without a cause or text are left out and counted, unless asked for', () => {
            const hidden = searchKnowledge(index, 'no installed board was found');
            assert.ok(!hidden.results.some((hit) => hit.id === 'ts-csolution-no-board'));
            assert.strictEqual(hidden.incompleteHidden, 2);
            assert.deepStrictEqual(hidden.incompleteExact, ['ts-csolution-no-board']);
            const shown = searchKnowledge(index, 'no installed board was found', { includeIncomplete: true }).results[0];
            assert.strictEqual(shown.id, 'ts-csolution-no-board');
            assert.strictEqual(shown.incomplete, true);
            assert.ok(!ids('No installation').includes('rule-empty'));
            assert.strictEqual(isIncomplete(index.node('rule-empty')!), true);
            assert.strictEqual(isIncomplete(index.node('ts-packchk-m302')!), false);
            assert.strictEqual(sectionOf(CAUSE, 'cause'), 'The device pack is not installed.');
        });

        test('a unit without any text is incomplete, as the builder says when it leaves it out of search; an entity is not', () => {
            const node = (kind: string, body: string): KnowledgeNode => ({ id: 'x', kind, type: 'troubleshooting', title: 'X', summary: '', body, meta: {} });
            assert.strictEqual(isIncomplete(node('knowledge', '')), true);
            assert.strictEqual(isIncomplete(node('knowledge', ' \n\t ')), true);
            assert.strictEqual(isIncomplete(node('entity', '')), false);
            assert.strictEqual(isIncomplete(node('knowledge', 'Some text.')), false);
        });

        test('the budget and k bound the answer; the first hit always fits', () => {
            const all = searchKnowledge(index, 'stack sizing pattern debug sequences M302 board', { includeIncomplete: true });
            assert.ok(all.results.length > 2);
            const tight = searchKnowledge(index, 'stack sizing pattern debug sequences M302 board', { budgetTokens: 1 });
            assert.strictEqual(tight.results.length, 1);
            assert.strictEqual(searchKnowledge(index, 'stack sizing pattern debug sequences M302 board', { k: 2 }).results.length, 2);
            assert.ok(all.budgetUsed <= 800);
        });

        test('types and domain narrow the answer; the status comes from the unit', () => {
            const procedures = searchKnowledge(index, 'debug sequences stack', { types: ['procedure'] }).results;
            assert.deepStrictEqual(procedures.map((hit) => [hit.id, hit.status])[0], ['proc-long', 'reviewed']);
            assert.ok(procedures.every((hit) => hit.type === 'procedure'), procedures.map((hit) => hit.id).join());
            assert.deepStrictEqual(searchKnowledge(index, 'board device', { domain: 'error-catalog' }).results.map((hit) => hit.id),
                ['ts-csolution-board-mounted-device']);
        });

        test('a failed build is pointed only to complete units', () => {
            assert.deepStrictEqual(knownMessages(index, ['board mounted device STM32U585AIIx not found', 'no installed board was found', 'something else']),
                [{ message: 'board mounted device STM32U585AIIx not found', id: 'ts-csolution-board-mounted-device' }]);
        });

        test('a failed build keeps the message order of its units; a summary unit comes last, and only when no unit was found before it', () => {
            const vendor = 'No vendor tag found in the PDSC file';
            const board = 'board mounted device STM32U585AIIx not found';
            const context = (name: string): string => `processing context '${name}' failed`;
            const knownIds = (messages: string[]): string[] => knownMessages(index, messages).map((known) => known.id);
            // Units without a role, as before: in the order of their messages, without a summary flag.
            assert.deepStrictEqual(knownIds([vendor, board]), ['ts-packchk-m302', 'ts-csolution-board-mounted-device']);
            assert.deepStrictEqual(knownIds([board, vendor]), ['ts-csolution-board-mounted-device', 'ts-packchk-m302']);
            assert.ok(knownMessages(index, [vendor, board]).every((known) => !('summary' in known)));
            // The summary alone, also after an error the index does not know.
            assert.deepStrictEqual(knownMessages(index, ['something else', context('app+U5')]),
                [{ message: context('app+U5'), id: 'ts-csolution-processing-context', summary: true }]);
            // A unit for an earlier error is what the agent needs: the summary is left out.
            assert.deepStrictEqual(knownIds([board, context('app+U5')]), ['ts-csolution-board-mounted-device']);
            assert.deepStrictEqual(knownIds([vendor, context('a'), board, context('b')]), ['ts-packchk-m302', 'ts-csolution-board-mounted-device']);
            // A summary before every other unit stays, after them.
            assert.deepStrictEqual(knownMessages(index, ['something else', context('a'), board, context('b')]), [
                { message: board, id: 'ts-csolution-board-mounted-device' },
                { message: context('a'), id: 'ts-csolution-processing-context', summary: true },
            ]);
        });

        test('a task name of a few words leads to the procedure whose "when to use" text names it, past the reference units', () => {
            // BM25 alone: a short reference title with the word beats a long description that names it once.
            assert.deepStrictEqual(index.bm25('HardFault', 3), ['ref-hardfault', 'ref-hardfault-mpu', 'proc-debug-live']);
            assert.strictEqual(ids('HardFault')[0], 'proc-debug-live');
            // Two words written apart find the identifier written together.
            assert.strictEqual(ids('hard fault')[0], 'proc-debug-live');
            assert.strictEqual(ids('the firmware crashes')[0], 'proc-debug-live');
            const create = ids('create a new project').slice(0, 3);
            assert.ok(create.includes('proc-bootstrap') && create.includes('route-project'), create.join());
            const blinky = ids('new Blinky for my board').slice(0, 3);
            assert.ok(blinky.includes('route-project') || blinky.includes('proc-bootstrap'), blinky.join());
            const start = ids('start a project').slice(0, 3);
            assert.ok(start.includes('proc-bootstrap') || start.includes('route-project'), start.join());
            assert.deepStrictEqual(index.howToCoverage(['hard', 'fault']), new Map([['proc-debug-live', 2]]));
        });

        test('the how-to bonus needs the task named: a three-word name all but one word, a longer question gets none', () => {
            // Only one of three words named (project): the reference unit stays first.
            assert.strictEqual(ids('RTX5 kernel project')[0], 'ref-rtx');
            assert.deepStrictEqual(index.howToCoverage(['RTX5', 'kernel', 'project']), new Map([['proc-bootstrap', 1], ['route-project', 1]]));
            // Four content words are a question with specifics, not a task name: the routing unit, which no prior
            // lifts, stays behind the reference unit, where the three-word name put it in the top three.
            const question = ids('create a new project in Eclipse');
            assert.ok(question.indexOf('ref-eclipse') < question.indexOf('route-project'), question.join());
            // A word in the body alone does not count: the long procedure says nothing about that in its triggers.
            assert.deepStrictEqual(index.howToCoverage(['confirmation']), new Map());
        });

        test('a unit named by its id stands first, alone or in a sentence; a short id prefix puts its few units first', () => {
            // BM25 alone splits the id into words that other units carry as well: m302 is the code of two units.
            assert.strictEqual(ids('ts-svdconv-m302')[0], 'ts-svdconv-m302');
            assert.strictEqual(ids('ts-packchk-m302')[0], 'ts-packchk-m302');
            assert.strictEqual(ids('get procedure full text proc-debug-live')[0], 'proc-debug-live');
            assert.strictEqual(ids('knowledge_get("proc-bootstrap")')[0], 'proc-bootstrap');
            assert.strictEqual(searchKnowledge(index, 'PROC-LONG', { types: ['procedure'] }).results[0].id, 'proc-long');
            // The filters still hold: a procedure named while asking for troubleshooting units is not listed.
            assert.ok(!searchKnowledge(index, 'proc-long', { types: ['troubleshooting'] }).results.some((hit) => hit.id === 'proc-long'));
            // An id prefix of one word: its units first, in rank order; a word that starts no id changes nothing.
            assert.deepStrictEqual(unitsNamed(index, 'fx-'), new Map([['fx-generic', 0.5], ['fx-m55', 0.5]]));
            assert.strictEqual(ids('fx-')[0], 'fx-m55', 'the general unit stays replaced by the one that refines it');
            assert.deepStrictEqual(unitsNamed(index, 'ts-csolution'), new Map([
                ['ts-csolution-board-mounted-device', 0.5], ['ts-csolution-no-board', 0.5], ['ts-csolution-processing-context', 0.5],
            ]));
            assert.deepStrictEqual(unitsNamed(index, 'stack sizing ts-csolution'), new Map(), 'a prefix counts only as the whole query');
            assert.deepStrictEqual(unitsNamed(index, 'cortex-m55'), new Map());
            assert.deepStrictEqual(unitsNamed(index, 'error: --update-rte'), new Map());
        });
    });

    suite('the shipped core index', () => {
        const core = path.resolve(__dirname, '..', '..', '..', 'resources', 'knowledge', 'core.db');

        test('the task names of the preview-1 check lead to their procedures and routing units', function () {
            if (!fs.existsSync(core)) {
                this.skip();
            }
            const shipped = new KnowledgeIndex(core);
            try {
                const top = (query: string, n: number): string[] => searchKnowledge(shipped, query, { k: n }).results.map((hit) => hit.id);
                for (const query of ['HardFault', 'hard fault', 'the firmware crashes']) {
                    assert.ok(top(query, 3).includes('proc-cmsis-debug-live'), `${query}: ${top(query, 3).join()}`);
                }
                for (const query of ['create a new project', 'new Blinky for my board', 'start a project']) {
                    const found = top(query, 3);
                    assert.ok(found.includes('route-project') || found.includes('proc-cmsis-bootstrap'), `${query}: ${found.join()}`);
                }
            } finally {
                shipped.close();
            }
        });

        test('a unit id as the query finds that unit first, as a tester\'s agent searched for proc-cmsis-debug-live nine times', function () {
            if (!fs.existsSync(core)) {
                this.skip();
            }
            const shipped = new KnowledgeIndex(core);
            try {
                const top = (query: string, n: number, types?: string[]): string[] =>
                    searchKnowledge(shipped, query, { k: n, types }).results.map((hit) => hit.id);
                // Before: proc-cmsis-bootstrap first, and proc-cmsis-debug-live not among the first four.
                assert.strictEqual(top('proc-cmsis-debug-live', 1, ['procedure'])[0], 'proc-cmsis-debug-live');
                assert.strictEqual(top('get procedure full text proc-cmsis-debug-live', 2, ['procedure'])[0], 'proc-cmsis-debug-live');
                assert.strictEqual(top('ts-csolution-processing-context', 1)[0], 'ts-csolution-processing-context');
                assert.deepStrictEqual(new Set(top('proc-cmsis-debug', 2)), new Set(['proc-cmsis-debug-live', 'proc-cmsis-debugger-setup']));
                // A prefix that starts many ids lifts none of them.
                assert.ok(searchKnowledge(shipped, 'proc-', { k: 3 }).results.every((hit) => hit.score < 0.5));
            } finally {
                shipped.close();
            }
        });
    });

    suite('handler', () => {
        const facts: ProjectFacts = { device: 'STM32U585AIIx', cores: ['Cortex-M33'], compiler: 'GCC' };
        const handlerFor = (settings: { indexPath?: string; includeIncomplete?: boolean; facts?: ProjectFacts; note?: string; packRoot?: string; folders?: string[] }): KnowledgeHandler =>
            new KnowledgeHandler({
                indexPath: () => settings.indexPath,
                includeIncomplete: () => settings.includeIncomplete === true,
                packRoot: async () => settings.packRoot,
                workspaceFolders: () => settings.folders ?? [],
                projectFacts: async () => ({ ...(settings.facts ? { facts: settings.facts } : {}), ...(settings.note ? { note: settings.note } : {}) }),
                log: silentLog,
            }, { timeoutMs: 5_000 });
        let handler: KnowledgeHandler;

        setup(() => { handler = handlerFor({ indexPath: file, facts }); });
        teardown(() => { handler.dispose(); });

        const refusedAs = (code: string, work: Promise<unknown>, message: RegExp): Promise<void> =>
            assert.rejects(work, (failure: unknown) => failure instanceof ToolError && failure.code === code && message.test(failure.message));

        test('knowledge_search names the context, the hits with their marks and the next step', async () => {
            const reply = await handler.handleKnowledgeSearch({ query: 'error csolution: board mounted device STM32U585AIIx not found' });
            assert.ok(isToolReply(reply));
            const text = textOf(reply);
            assert.match(text, /^Knowledge search: \d+ of \d+ matching units, about \d+ tokens\.\nContext: STM32U585AIIx, Cortex-M33, GCC \(active target\)\./);
            assert.match(text, /\n1\. ts-csolution-board-mounted-device · troubleshooting · draft · exact symptom · full text about \d+ tokens\n/);
            assert.match(text, /Next: knowledge_get \{ id \}/);
            assert.strictEqual(reply.data?.contextFilter, true);
            // The context's entities are counted, not listed: the ids cost every reply about 1.7 KB.
            assert.ok(typeof reply.data?.contextEntities === 'number' && reply.data.contextEntities > 0, String(reply.data?.contextEntities));
            assert.strictEqual(reply.data?.context, undefined);
        });

        test('knowledge_search without a project says why, and tools still filter', async () => {
            const bare = handlerFor({ indexPath: file, note: 'no folder is open' });
            const text = textOf(await bare.handleKnowledgeSearch({ query: 'M302', tools: ['svdconv'] }));
            assert.match(text, /Context: tools svdconv\./);
            assert.match(text, /1\. ts-svdconv-m302/);
            assert.doesNotMatch(text, /ts-packchk-m302/);
            assert.match(textOf(await bare.handleKnowledgeSearch({ query: 'M302' })), /No project context: no folder is open\./);
            assert.match(textOf(await bare.handleKnowledgeSearch({ query: 'zzzz' })), /Nothing matched/);
            bare.dispose();
        });

        test('knowledge_search counts what it leaves out, and shows it when the setting says so', async () => {
            const hidden = textOf(await handler.handleKnowledgeSearch({ query: 'no installed board was found' }));
            assert.match(hidden, /The index knows this message as ts-csolution-no-board, but no cause or fix is recorded for it yet; /);
            assert.match(hidden, /2 matching units have no cause or text yet and are left out\./);
            const all = handlerFor({ indexPath: file, includeIncomplete: true });
            assert.match(textOf(await all.handleKnowledgeSearch({ query: 'no installed board was found' })), /ts-csolution-no-board · troubleshooting · draft · exact symptom · no cause recorded/);
            all.dispose();
        });

        test('the browser reads the open index and searches it whole: every match, the incomplete ones too, in the project or outside it', async () => {
            const reader = await handler.browseIndex();
            assert.strictEqual(reader.file, file);
            assert.strictEqual(reader.unitCount(), index.unitCount());
            assert.strictEqual(handler.indexFile(), file);

            const inProject = await handler.browseSearch('stack sizing pattern', true);
            assert.deepStrictEqual(inProject.ids, ['fx-generic'], 'the Cortex-M55 unit is not for this project');
            assert.strictEqual(inProject.context, 'STM32U585AIIx, Cortex-M33, GCC');
            assert.strictEqual(inProject.note, undefined);
            assert.ok(inProject.matched >= 1, String(inProject.matched));
            const everywhere = await handler.browseSearch('stack sizing pattern', false);
            assert.ok(everywhere.ids.includes('fx-m55') && !everywhere.ids.includes('fx-generic'), everywhere.ids.join());
            assert.strictEqual(everywhere.context, undefined);
            assert.strictEqual(everywhere.note, undefined, 'no project was asked for');

            const message = await handler.browseSearch("board mounted device 'XYZ123' not found", false);
            assert.strictEqual(message.ids[0], 'ts-csolution-board-mounted-device');
            assert.deepStrictEqual(message.exact, ['ts-csolution-board-mounted-device']);
            // knowledge_search leaves this unit out and counts it; the browser lists it.
            const incomplete = await handler.browseSearch('no installed board was found', false);
            assert.ok(incomplete.ids.includes('ts-csolution-no-board'), incomplete.ids.join());

            const others = [
                handlerFor({ indexPath: file, facts: { device: 'MYNEWCHIP', compiler: 'AC6' } }),
                handlerFor({ indexPath: file, note: 'no folder is open' }),
                handlerFor({ indexPath: file }),
                handlerFor({}),
            ];
            try {
                const unknownCore = await others[0].browseSearch('stack sizing pattern', true);
                assert.deepStrictEqual(unknownCore.unverified, ['fx-m55'], JSON.stringify(unknownCore));
                assert.strictEqual(unknownCore.context, 'MYNEWCHIP, AC6');
                const noFolder = await others[1].browseSearch('stack sizing pattern', true);
                assert.strictEqual(noFolder.note, 'no folder is open');
                assert.strictEqual(noFolder.context, undefined);
                assert.deepStrictEqual(noFolder.ids, everywhere.ids, 'without a project nothing is filtered');
                assert.strictEqual((await others[2].browseSearch('stack sizing pattern', true)).note, 'no active project');
                assert.strictEqual(others[3].indexFile(), undefined);
                await refusedAs('TOOL_DISABLED', others[3].browseIndex(), /No knowledge index is set/);
                await refusedAs('TOOL_DISABLED', others[3].browseSearch('stack', false), /No knowledge index is set/);
            } finally {
                others.forEach((each) => each.dispose());
            }
        });

        test('knowledge_get returns the whole body, however long', async () => {
            const reply = await handler.handleKnowledgeGet({ id: 'proc-long' });
            const text = textOf(reply);
            assert.ok(text.startsWith('proc-long · procedure · reviewed · pack\ngenerate-debug-sequences\n'));
            assert.match(text, /stop_conditions: Stop when confirmation is absent\./);
            assert.ok(text.endsWith('END') && text.length > 6_000, `${text.length} chars`);
            assert.match(textOf(await handler.handleKnowledgeGet({ id: 'rule-empty' })), /has no cause or text yet/);
            assert.match(textOf(await handler.handleKnowledgeGet({ id: 'core:Cortex-M55' })), /^core:Cortex-M55 · core\nCortex-M55$/);
        });

        test('knowledge_get lists the files a procedure ships, and returns one by its id; search never finds a file', async () => {
            const reply = await handler.handleKnowledgeGet({ id: 'proc-long' });
            assert.match(textOf(reply), /\nfiles \(the text names them by path; knowledge_get with the id returns the file\):\n {2}assets\/template\.yml → asset-long-assets-template-yml\n/);
            assert.ok(isToolReply(reply));
            assert.deepStrictEqual(reply.data?.files, [{ id: 'asset-long-assets-template-yml', path: 'assets/template.yml' }]);
            const file = textOf(await handler.handleKnowledgeGet({ id: 'asset-long-assets-template-yml' }));
            assert.ok(file.startsWith('asset-long-assets-template-yml · asset\nassets/template.yml\n'), file);
            assert.ok(file.endsWith('\n\nsolution:\n  compiler: __COMPILER__\n') || file.endsWith('\n\nsolution:\n  compiler: __COMPILER__'), file);
            assert.doesNotMatch(textOf(await handler.handleKnowledgeGet({ id: 'fx-generic' })), /\nfiles \(/);
            assert.doesNotMatch(textOf(await handler.handleKnowledgeSearch({ query: '__COMPILER__ template' })), /asset-long/);
        });

        test('knowledge_expand lists one hop, units first, and caps a large neighbourhood', async () => {
            const text = textOf(await handler.handleKnowledgeExpand({ id: 'fx-generic' }));
            assert.match(text, /2 relations:\n {2}← refines fx-m55 · pattern · Stack sizing pattern for Cortex-M55\n {6}Stack sizing with Helium\.\n {2}← requires proc-long/);
            assert.match(textOf(await handler.handleKnowledgeExpand({ id: 'fx-generic', relation: 'requires' })), /1 relation of kind requires:/);
            const big = await handler.handleKnowledgeExpand({ id: 'pack:Big::Pack' });
            assert.match(textOf(big), /61 relations \(part_of 60, references 1\), the first 40 shown, knowledge units first:\n {2}← references proc-long/);
            assert.match(textOf(big), /21 more are not shown; pass relation to narrow\./);
            assert.ok(isToolReply(big) && big.data?.total === 61);
            assert.deepStrictEqual(big.data?.byRelation, { part_of: 60, references: 1 });
            // One relation alone names no counts.
            const one = await handler.handleKnowledgeExpand({ id: 'pack:Big::Pack', relation: 'part_of' });
            assert.match(textOf(one), /^pack:Big::Pack · pack · Big::Pack\n60 relations of kind part_of, the first 40 shown, knowledge units first:\n/);
            assert.ok(isToolReply(one) && one.data?.byRelation === undefined);
            assert.match(textOf(await handler.handleKnowledgeExpand({ id: 'rule-empty' })), /No relations\./);
        });

        test('missing arguments, unknown ids and a missing index are typed failures', async () => {
            await refusedAs('INVALID_ARGUMENT', handler.handleKnowledgeSearch({ query: '  ' }), /needs a query/);
            await refusedAs('INVALID_ARGUMENT', handler.handleKnowledgeGet({}), /needs an id/);
            await refusedAs('INVALID_ARGUMENT', handler.handleKnowledgeGet({ id: 'nope' }), /has no "nope"/);
            await refusedAs('TOOL_DISABLED', handlerFor({}).handleKnowledgeSearch({ query: 'x' }), /No knowledge index is set/);
            await refusedAs('INVALID_ARGUMENT', handlerFor({ indexPath: path.join(dir, 'absent.db') }).handleKnowledgeGet({ id: 'x' }), /does not exist/);
        });

        test('only a confirmed miss is a Refusal, which the runner keeps out of the error log; an index failure is not', async () => {
            const refusal = (work: Promise<unknown>): Promise<void> => assert.rejects(work, (failure: unknown) => failure instanceof Refusal);
            const failure = (work: Promise<unknown>): Promise<void> =>
                assert.rejects(work, (caught: unknown) => caught instanceof ToolError && !(caught instanceof Refusal));
            await refusal(handler.handleKnowledgeSearch({ query: '  ' }));
            await refusal(handler.handleKnowledgeGet({ id: '  ' }));
            await refusal(handler.handleKnowledgeExpand({ id: '' }));
            await refusal(handler.handleKnowledgeGet({ id: 'nope' }));
            await refusal(handler.handleKnowledgeExpand({ id: 'x'.repeat(300) }));
            await failure(handlerFor({}).handleKnowledgeSearch({ query: 'x' }));
            await failure(handlerFor({ indexPath: path.join(dir, 'absent.db') }).handleKnowledgeGet({ id: 'x' }));
            const text = path.join(dir, 'refusal-notes.db');
            fs.writeFileSync(text, 'not a database');
            const broken = handlerFor({ indexPath: text });
            try {
                await failure(broken.handleKnowledgeGet({ id: 'x' }));
            } finally {
                broken.dispose();
            }
        });

        test('a miss while an index place cannot be read is no confirmed miss: the same failure, not a Refusal', async function () {
            if (process.platform === 'win32' || process.getuid?.() === 0) {
                this.skip();
            }
            const folder = path.join(dir, 'locked-ws');
            const dotCmsis = path.join(folder, '.cmsis');
            fs.mkdirSync(dotCmsis, { recursive: true });
            const locked = handlerFor({ indexPath: file, folders: [folder] });
            fs.chmodSync(dotCmsis, 0o000);
            try {
                await assert.rejects(locked.handleKnowledgeGet({ id: 'ws-clock' }), (caught: unknown) => caught instanceof ToolError
                    && !(caught instanceof Refusal) && caught.code === 'INVALID_ARGUMENT' && caught.message === 'The knowledge index has no "ws-clock"'
                    && caught.hint === 'Take the id from a knowledge_search result.');
                fs.chmodSync(dotCmsis, 0o755);
                await assert.rejects(locked.handleKnowledgeGet({ id: 'ws-clock' }), (caught: unknown) => caught instanceof Refusal);
            } finally {
                fs.chmodSync(dotCmsis, 0o755);
                locked.dispose();
            }
        });

        test('a file that is no index, and an index of another schema version, are refused', async () => {
            const text = path.join(dir, 'notes.db');
            fs.writeFileSync(text, 'not a database');
            const later = path.join(dir, 'later.db');
            writeIndex(later, { schema_version: '2' });
            const stated = path.join(dir, 'stated.db');
            writeIndex(stated, { schema_version: '1.2' });
            const handlers = [text, later, stated].map((indexPath) => handlerFor({ indexPath }));
            try {
                await refusedAs('INVALID_ARGUMENT', handlers[0].handleKnowledgeGet({ id: 'x' }), /is not a knowledge index/);
                await refusedAs('INVALID_ARGUMENT', handlers[1].handleKnowledgeGet({ id: 'x' }), /schema version 2; this extension reads version 1/);
                assert.match(textOf(await handlers[2].handleKnowledgeGet({ id: 'fx-generic' })), /^fx-generic/);
            } finally {
                handlers.forEach((each) => each.dispose());
            }
        });

        test('a rebuilt index file is picked up on the next call', async () => {
            const own = path.join(dir, 'rebuilt.db');
            writeIndex(own);
            const live = handlerFor({ indexPath: own });
            await live.handleKnowledgeGet({ id: 'fx-generic' });
            const db = new DatabaseSync(own);
            db.prepare("INSERT INTO nodes VALUES('fx-new', 'knowledge', 'concept', NULL, 'New', '', 'new body', '{}')").run();
            db.close();
            fs.utimesSync(own, new Date(), new Date(Date.now() + 5_000));
            assert.match(textOf(await live.handleKnowledgeGet({ id: 'fx-new' })), /new body$/);
            live.dispose();
        });

        test('a search that waits for the project is not broken when the set is closed meanwhile, as a build in this window does', async () => {
            let release = (): void => undefined;
            const gate = new Promise<void>((resolve) => { release = resolve; });
            let waiting = 0;
            const slow = new KnowledgeHandler({
                indexPath: () => file, includeIncomplete: () => false, packRoot: async () => undefined, workspaceFolders: () => [],
                projectFacts: async () => { waiting++; await gate; return { facts }; }, log: silentLog,
            }, { timeoutMs: 5_000 });
            try {
                const search = slow.handleKnowledgeSearch({ query: 'board mounted device STM32U585AIIx not found' })
                    .then((reply) => textOf(reply).split('\n')[0], (failure: unknown) => `failed: ${failure instanceof Error ? failure.message : String(failure)}`);
                const browse = slow.browseSearch('stack sizing pattern', true)
                    .then((found) => found.ids.join(), (failure: unknown) => `failed: ${failure instanceof Error ? failure.message : String(failure)}`);
                const lines = slow.knownMessageLines(['board mounted device X not found']).then((found) => found.length);
                while (waiting < 3) {
                    await new Promise((resolve) => setTimeout(resolve, 5));
                }
                slow.dispose();
                release();
                const [searched, browsed, known] = await Promise.all([search, browse, lines]);
                assert.deepStrictEqual({ searched: /^Knowledge search: /.test(searched) ? 'answered' : searched, browsed, known },
                    { searched: 'answered', browsed: 'fx-generic', known: 1 });
            } finally {
                release();
                slow.dispose();
            }
        });

        test('the lines for a failed build name complete units, and never throw', async () => {
            assert.deepStrictEqual(await handler.knownMessageLines(['board mounted device X not found', 'no installed board was found']),
                ['Known message: knowledge_get { id: "ts-csolution-board-mounted-device" } has its cause and fix.']);
            assert.deepStrictEqual(await handlerFor({}).knownMessageLines(['board mounted device X not found']), []);
            assert.deepStrictEqual(await handlerFor({ indexPath: path.join(dir, 'absent.db') }).knownMessageLines(['x']), []);
        });

        test('the line of a summary unit promises no cause, comes last and is left out after a unit for an earlier error', async () => {
            const board = 'Known message: knowledge_get { id: "ts-csolution-board-mounted-device" } has its cause and fix.';
            const summary = 'Known message: knowledge_get { id: "ts-csolution-processing-context" } — the error line it matches only sums up the errors before it; '
                + 'fix the first of those.';
            assert.deepStrictEqual(await handler.knownMessageLines(["processing context 'app+U5' failed"]), [summary]);
            assert.deepStrictEqual(await handler.knownMessageLines(['board mounted device X not found', "processing context 'app+U5' failed"]), [board]);
            assert.deepStrictEqual(await handler.knownMessageLines(
                ['something else', "processing context 'a' failed", 'board mounted device X not found', "processing context 'b' failed"]), [board, summary]);
        });
    });

    suite('browser', () => {
        let index: KnowledgeIndex;
        suiteSetup(() => {
            index = new KnowledgeIndex(file);
        });
        suiteTeardown(() => index.close());

        test('the list holds every unit, procedures first, with state and file count', () => {
            const rows = unitRows(index);
            assert.strictEqual(rows.length, index.unitCount());
            assert.strictEqual(rows[0].type, 'procedure');
            const long = rows.find((row) => row.id === 'proc-long');
            assert.ok(long && long.files === 1 && long.status === 'reviewed' && !long.incomplete && long.tokens > 1_000, JSON.stringify(long));
            assert.strictEqual(rows.find((row) => row.id === 'rule-empty')?.incomplete, true);
            const order = rows.map((row) => TYPE_ORDER.indexOf(row.type));
            assert.deepStrictEqual(order, [...order].sort((a, b) => a - b), 'types in the listed order');
        });

        test('the overview counts by type, domain, tool and state, and the graph by entity and relation', () => {
            const rows = unitRows(index);
            const overview = overviewOf(index, rows);
            assert.strictEqual(overview.units, rows.length);
            assert.strictEqual(overview.byType.reduce((sum, entry) => sum + entry.count, 0), rows.length);
            assert.strictEqual(overview.incomplete, rows.filter((row) => row.incomplete).length);
            assert.ok(overview.entities.some((entry) => entry.name === 'asset' && entry.count === 1));
            assert.ok(overview.entities.some((entry) => entry.name === 'device' && entry.count >= 60));
            assert.ok(overview.relations.some((entry) => entry.name === 'part_of'));
            assert.deepStrictEqual(overview.routes.map((route) => route.id), ['route-project'], 'the routing units, by their id prefix');
            assert.strictEqual(overview.byCollection.reduce((sum, entry) => sum + entry.count, 0), rows.length);
            assert.strictEqual(rows.find((row) => row.id === 'ts-packchk-m302')?.collection, 'error-catalog', 'a catalog message names no collection');
            assert.strictEqual(rows.find((row) => row.id === 'proc-long')?.collection, 'skills');
        });

        test('a node in full: text as HTML, files, relations, frontmatter; a file as a code block; an entity without text', () => {
            const detail = detailOf(index, 'proc-long');
            assert.ok(detail);
            assert.deepStrictEqual(detail.files, [{ id: 'asset-long-assets-template-yml', path: 'assets/template.yml' }]);
            assert.ok(detail.html.length > 0 && detail.status === 'reviewed' && detail.relationTotal >= 2);
            assert.ok(detail.relations.every((relation) => relation.known));
            assert.ok(detail.meta.some((entry) => entry.key === 'stop_conditions'));
            assert.ok(!detail.meta.some((entry) => entry.key === 'status'), 'the status has its own place');
            const fileDetail = detailOf(index, 'asset-long-assets-template-yml');
            assert.strictEqual(fileDetail?.html, '<pre class="file"><code>solution:\n  compiler: __COMPILER__\n</code></pre>');
            const entity = detailOf(index, 'core:Cortex-M55');
            assert.ok(entity && entity.html === '' && entity.kind === 'entity' && entity.relationTotal > 0);
            assert.strictEqual(detailOf(index, 'no-such-node'), undefined);
        });

        test('the neighbourhood: the centre, one hop, then two, capped, each edge in the index direction', () => {
            const one = graphAround(index, 'fx-generic', 1);
            assert.ok(one);
            assert.strictEqual(one.nodes.filter((node) => node.ring === 0).length, 1);
            assert.deepStrictEqual(one.nodes.filter((node) => node.ring === 1).map((node) => node.id).sort(), ['fx-m55', 'proc-long']);
            assert.ok(one.edges.some((edge) => edge.from === 'fx-m55' && edge.relation === 'refines' && edge.to === 'fx-generic'));
            assert.strictEqual(one.hidden, 0);
            const two = graphAround(index, 'fx-generic', 2);
            assert.ok(two && two.nodes.some((node) => node.ring === 2 && node.parent !== undefined) && two.nodes.length > one.nodes.length);
            const big = graphAround(index, 'pack:Big::Pack', 1);
            assert.ok(big && big.nodes.length <= 70 && big.hidden > 0, `${big?.nodes.length} nodes, ${big?.hidden} hidden`);
            assert.strictEqual(graphAround(index, 'no-such-node', 1), undefined);
        });

        test('Markdown becomes HTML of its own tags only: the source is escaped, references become links', () => {
            const known = new Set(['proc-other', 'asset-x']);
            const resolve = (reference: string): string | undefined =>
                known.has(reference) ? reference : known.has(`proc-${reference}`) ? `proc-${reference}` : reference === 'assets/x.yml' ? 'asset-x' : undefined;
            const html = renderMarkdown([
                '# Title <script>alert(1)</script>', '', 'Run `$other` then **stop**. See [the doc](https://example.com/a?b=1&c=2) and',
                '[assets/x.yml](assets/x.yml), not [bad](javascript:alert(1)).', '', '- one', '  - nested `code <b>`', '1. first', '',
                '| a | b |', '|---|---|', '| 1 | `proc-other` |', '', '```yaml', 'k: <v> & "q"', '```', '', '> quoted', '<img src=x onerror=alert(1)>', '<!-- hidden -->',
            ].join('\n'), resolve);
            assert.ok(!/<script|<img|onerror=|javascript:alert\(1\)"/.test(html.replace(/&lt;[^&]*&gt;/g, '')), html);
            assert.match(html, /<h2>Title &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/h2>/);
            assert.match(html, /<a class="ref" data-id="proc-other"><code>\$other<\/code><\/a> then <strong>stop<\/strong>/);
            assert.match(html, /<a class="ext" data-url="https:\/\/example\.com\/a\?b=1&amp;c=2"/);
            assert.match(html, /<a class="ref" data-id="asset-x">assets\/x\.yml<\/a>/);
            assert.match(html, /bad <span class="muted">\(javascript:alert\(1\)<\/span>/);
            assert.match(html, /<div class="li d0"><span class="mark">•<\/span><span>one<\/span><\/div>\n<div class="li d1">.*<code>code &lt;b&gt;<\/code>/);
            assert.match(html, /<div class="li d0"><span class="mark">1\.<\/span>/);
            assert.match(html, /<table class="md"><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td><a class="ref" data-id="proc-other">/);
            assert.match(html, /<pre data-lang="yaml"><code>k: &lt;v&gt; &amp; &quot;q&quot;<\/code><\/pre>/);
            assert.match(html, /<blockquote>quoted<\/blockquote>/);
            assert.ok(!html.includes('hidden'), 'an HTML comment of the source is dropped');
        });

        test('the page admits one script by its nonce, and the panel opens only http links and asks for depth 1 or 2', () => {
            const page = knowledgePanelHtml('abc123');
            assert.match(page, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-abc123';"/);
            assert.strictEqual(page.match(/<script/g)?.length, 1);
            assert.match(page, /<script nonce="abc123">/);
            assert.ok(!KNOWLEDGE_PANEL_SCRIPT.includes('`') && !KNOWLEDGE_PANEL_SCRIPT.includes('${'), 'the script is a raw string');
            assert.doesNotThrow(() => new Function('acquireVsCodeApi', 'document', 'window', KNOWLEDGE_PANEL_SCRIPT.replace(/^\s*\(function/, 'return (function').replace(/\)\(\);\s*$/, ');')));
            assert.strictEqual(externalUrl('https://example.com/x'), 'https://example.com/x');
            for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'vscode://x', 'command:workbench.action.reloadWindow', '', 42, undefined]) {
                assert.strictEqual(externalUrl(bad), undefined, String(bad));
            }
            assert.deepStrictEqual([graphDepth(2), graphDepth(1), graphDepth(9), graphDepth('2')], [2, 1, 1, 1]);
        });
    });

    suite('index set: packs and the workspace', () => {
        const handlerFor = (settings: { indexPath: string; packRoot?: string; folders?: string[] }): KnowledgeHandler =>
            new KnowledgeHandler({
                indexPath: () => settings.indexPath, includeIncomplete: () => false, packRoot: async () => settings.packRoot,
                workspaceFolders: () => settings.folders ?? [], projectFacts: async () => ({ note: 'no folder is open' }), log: silentLog,
            }, { timeoutMs: 5_000 });
        const refusedAs = (code: string, work: Promise<unknown>, message: RegExp): Promise<void> =>
            assert.rejects(work, (failure: unknown) => failure instanceof ToolError && failure.code === code && message.test(failure.message));
        let root: string;
        let packFile: string;
        let wsFile: string;

        /** A second index with units of its own, as a pack would ship it. */
        function writePackIndex(file: string): void {
            const db = new DatabaseSync(file);
            db.exec(`
                BEGIN;
                CREATE TABLE nodes(id TEXT PRIMARY KEY, kind TEXT, type TEXT, domain TEXT, title TEXT, summary TEXT, body TEXT, meta JSON);
                CREATE TABLE edges(src TEXT, rel TEXT, dst TEXT, qual JSON, PRIMARY KEY(src, rel, dst));
                CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, title, summary, body, symptoms, triggers, tokenize='porter unicode61');
                CREATE TABLE info(key TEXT PRIMARY KEY, value TEXT);
            `);
            const node = db.prepare('INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?)');
            const fts = db.prepare('INSERT INTO nodes_fts VALUES(?,?,?,?,?,?)');
            const edge = db.prepare('INSERT OR IGNORE INTO edges VALUES(?,?,?,NULL)');
            node.run('pk-errata-dma', 'knowledge', 'concept', 'device', 'MYCHIP DMA errata', 'The DMA stalls on a stack sizing pattern.', 'pack body about stack sizing', JSON.stringify({ status: 'reviewed' }));
            fts.run('pk-errata-dma', 'MYCHIP DMA errata', 'The DMA stalls on a stack sizing pattern.', 'pack body about stack sizing', '', '');
            node.run('ts-pack-boot', 'knowledge', 'troubleshooting', 'error-catalog', 'boot ROM: image not signed', '', CAUSE, JSON.stringify({ status: 'draft', tool: 'bootrom', symptoms: ['image not signed'], symptom_regex: '^image not signed$' }));
            fts.run('ts-pack-boot', 'boot ROM: image not signed', '', CAUSE, 'image not signed', '');
            node.run('device:MYCHIP', 'entity', 'device', null, 'MYCHIP', null, null, '{}');
            edge.run('device:MYCHIP', 'has_core', 'core:Cortex-M55');
            edge.run('pk-errata-dma', 'applies_to', 'device:MYCHIP');
            edge.run('pk-errata-dma', 'refines', 'fx-generic');
            db.exec('COMMIT');
            db.close();
        }

        suiteSetup(() => {
            root = path.join(dir, 'packs');
            const packDir = path.join(root, 'MyVendor', 'MYCHIP_DFP', '1.2.0');
            fs.mkdirSync(path.join(packDir, '.knowledge'), { recursive: true });
            packFile = path.join(packDir, '.knowledge', 'knowledge.db');
            writePackIndex(packFile);
            fs.mkdirSync(path.join(root, 'Other', 'NoKnowledge_DFP', '1.0.0'), { recursive: true });
            // The places of the knowledge-base prototype are not read any more.
            for (const old of [path.join(root, 'Old', 'Root_DFP', '1.0.0'), path.join(root, 'Old', 'Folder_DFP', '1.0.0', 'knowledge')]) {
                fs.mkdirSync(old, { recursive: true });
                writePackIndex(path.join(old, 'knowledge.db'));
            }
            fs.mkdirSync(path.join(root, '.Web'), { recursive: true });
            const localPack = path.join(dir, 'local-pack');
            fs.mkdirSync(path.join(localPack, '.knowledge'), { recursive: true });
            writePackIndex(path.join(localPack, '.knowledge', 'knowledge.db'));
            fs.mkdirSync(path.join(root, '.Local'), { recursive: true });
            fs.writeFileSync(path.join(root, '.Local', 'local_repository.pidx'),
                `<?xml version="1.0"?><index><pindex><pdsc url="file://${localPack}/" vendor="Local" name="Knowledge" version="0.1.0"/></pindex></index>`);
            const ws = path.join(dir, 'ws');
            fs.mkdirSync(path.join(ws, '.cmsis'), { recursive: true });
            wsFile = path.join(ws, '.cmsis', 'knowledge.db');
            writePackIndex(wsFile);
        });

        test('indexes are found in installed packs, the local repository and the workspace, each once', () => {
            assert.deepStrictEqual(installedPackIndexes(root), [{ label: 'MyVendor::MYCHIP_DFP@1.2.0', file: packFile }]);
            assert.deepStrictEqual(localRepositoryIndexes(root).map((f) => f.label), ['Local::Knowledge@0.1.0 (local)']);
            assert.deepStrictEqual(workspaceIndexes([path.join(dir, 'ws')]), [{ label: 'workspace', file: wsFile }]);
            assert.deepStrictEqual(discoverIndexes(root, [path.join(dir, 'ws'), path.join(dir, 'nowhere')]).map((f) => f.label),
                ['MyVendor::MYCHIP_DFP@1.2.0', 'Local::Knowledge@0.1.0 (local)', 'workspace:ws']);
            assert.deepStrictEqual(discoverIndexes(undefined, []), []);
            assert.deepStrictEqual(discoverIndexes(path.join(dir, 'absent'), []), []);
        });

        test('the .cmsis folder of the active solution is read, as csolution keeps it beside the csolution file', () => {
            const app = path.join(dir, 'ws', 'apps', 'blinky');
            fs.mkdirSync(path.join(app, '.cmsis'), { recursive: true });
            const appFile = path.join(app, '.cmsis', 'knowledge.db');
            writePackIndex(appFile);
            const solution = path.join(app, 'Blinky.csolution.yml');
            assert.deepStrictEqual(solutionIndexes([solution]), [{ label: 'solution:Blinky', file: appFile }]);
            assert.deepStrictEqual(solutionIndexes([path.join(dir, 'nowhere', 'X.csolution.yml')]), []);
            assert.deepStrictEqual(discoverIndexes(undefined, [path.join(dir, 'ws')], [], undefined, [solution]),
                [{ label: 'workspace', file: wsFile }, { label: 'solution:Blinky', file: appFile }]);
            // A solution at the root of the folder: one file, the folder's label.
            assert.deepStrictEqual(discoverIndexes(undefined, [path.join(dir, 'ws')], [], undefined, [path.join(dir, 'ws', 'Root.csolution.yml')]),
                [{ label: 'workspace', file: wsFile }]);
        });

        test('ranked lists are merged by rank, the base first within a rank', () => {
            assert.deepStrictEqual(interleaveByRank([['a', 'b', 'c'], ['x', 'b', 'y', 'z']], 10), ['a', 'x', 'b', 'c', 'y', 'z']);
            assert.deepStrictEqual(interleaveByRank([['a', 'b'], ['x']], 2), ['a', 'x']);
            assert.deepStrictEqual(interleaveByRank([], 5), []);
        });

        test('the pack an index is scoped to comes from its info table, else from its label; the base and a workspace are not scoped', () => {
            assert.strictEqual(packScopeOf('Acme::Mini_BSP@0.2.0', { scope: 'pack', pack: 'Acme::Mini_BSP@0.2.0' }), 'pack:Acme::Mini_BSP');
            assert.strictEqual(packScopeOf('Local::CPP_Architecture@1.0.0', {}), 'pack:Local::CPP_Architecture');
            assert.strictEqual(packScopeOf('MyVendor::MYCHIP_DFP@1.3.0-dev (local)', {}), 'pack:MyVendor::MYCHIP_DFP');
            assert.strictEqual(packScopeOf('renamed', { pack: 'V::P@1.0.0' }), 'pack:V::P');
            assert.strictEqual(packScopeOf('base', {}), undefined);
            assert.strictEqual(packScopeOf('workspace', {}), undefined);
            assert.strictEqual(packScopeOf('workspace:my-project', {}), undefined);
            assert.strictEqual(packScopeOf('user', { scope: 'workspace' }), undefined);
        });

        test('symptom patterns outside the bounded grammar are refused and counted; matching uses no backtracking', () => {
            for (const unsafe of ['(a|aa)+$', '(a+)+$', '(\\w*\\s?)*x', '(?:x+){2,}', '((ab)*c)+', '(a)\\1', '(?=a)a', 'a'.repeat(501)]) {
                assert.strictEqual(safeSymptomPattern(unsafe), false, unsafe);
            }
            for (const safe of ["^board mounted device '?.+?'? not found$", '(?:foo|bar) baz', 'a{1,3}', '[(+]+', '\\(a+\\)+', '(a+)b+', '^a+a+$']) {
                assert.strictEqual(safeSymptomPattern(safe), true, safe);
            }
            const own = path.join(dir, 'unsafe-pattern.db');
            const db = new DatabaseSync(own);
            db.exec(`
                CREATE TABLE nodes(id TEXT PRIMARY KEY, kind TEXT, type TEXT, domain TEXT, title TEXT, summary TEXT, body TEXT, meta JSON);
                CREATE TABLE edges(src TEXT, rel TEXT, dst TEXT, qual JSON, PRIMARY KEY(src, rel, dst));
                CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, title, summary, body, symptoms, triggers, tokenize='porter unicode61');
            `);
            const node = db.prepare('INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?)');
            node.run('ts-unsafe', 'knowledge', 'troubleshooting', 'error-catalog', 'unsafe', '', CAUSE, JSON.stringify({ symptom_regex: '(a+)+$' }));
            node.run('ts-overlap', 'knowledge', 'troubleshooting', 'error-catalog', 'overlap', '', CAUSE, JSON.stringify({ symptom_regex: '(a|aa)+$' }));
            node.run('ts-safe', 'knowledge', 'troubleshooting', 'error-catalog', 'safe', '', CAUSE, JSON.stringify({ symptom_regex: '^a+$' }));
            db.close();
            const opened = new KnowledgeIndex(own);
            try {
                assert.strictEqual(opened.skippedSymptoms, 2);
                assert.deepStrictEqual(opened.exactSymptoms(['aaaa']), ['ts-safe']);
                assert.deepStrictEqual(opened.exactSymptoms([`${'a'.repeat(42)}!`]), [], 'the ambiguous pattern never executes');
                // A long line is cut before the pattern runs.
                assert.deepStrictEqual(opened.exactSymptoms([`${'b'.repeat(2_500)}aaaa`]), []);
            } finally {
                opened.close();
            }
        });

        test('a set reads the base and a pack as one: lookups, symptoms, ancestors, refines and the source of a hit', () => {
            const set = new KnowledgeSet([{ label: 'base', file }, { label: 'MyVendor::MYCHIP_DFP@1.2.0', file: packFile }]);
            try {
                assert.strictEqual(set.sources().length, 2);
                assert.strictEqual(set.unitCount(), index.unitCount() + 2);
                assert.strictEqual(set.node('pk-errata-dma')?.title, 'MYCHIP DMA errata');
                assert.strictEqual(set.sourceOf('pk-errata-dma'), 'MyVendor::MYCHIP_DFP@1.2.0');
                assert.strictEqual(set.sourceOf('fx-generic'), undefined);
                assert.deepStrictEqual(set.exactSymptoms(['image not signed']), ['ts-pack-boot']);
                assert.ok(set.ancestors('device:MYCHIP').has('core:Cortex-M55'));
                assert.ok(set.refinements().some(([s, g]) => s === 'pk-errata-dma' && g === 'fx-generic'));
                // The pack's index has no scoped_to edges: its units are scoped to the pack by the index they come from.
                assert.deepStrictEqual(set.scopesOf('pk-errata-dma'), ['pack:MyVendor::MYCHIP_DFP']);
                assert.deepStrictEqual(set.scopesOf('fx-generic'), []);
                // In a project with the pack, the unit applies to its device and replaces the general pattern there.
                const onChip = searchKnowledge(set, 'stack sizing pattern',
                    { context: contextEntities(set, { device: 'MYCHIP', packs: ['MyVendor::MYCHIP_DFP@1.2.0'], compiler: 'GCC' }) });
                assert.ok(onChip.results.some((hit) => hit.id === 'pk-errata-dma' && hit.source === 'MyVendor::MYCHIP_DFP@1.2.0'), JSON.stringify(onChip.results));
                assert.ok(!onChip.results.some((hit) => hit.id === 'fx-generic'));
                // The device alone, without its pack, does not bring the pack's units; nor does another project; nor no project.
                for (const context of [contextEntities(set, { device: 'MYCHIP', compiler: 'GCC' }), contextEntities(set, { device: 'STM32U585AIIx', compiler: 'GCC' }), undefined]) {
                    const elsewhere = searchKnowledge(set, 'stack sizing pattern', { context });
                    assert.ok(!elsewhere.results.some((hit) => hit.id === 'pk-errata-dma'), JSON.stringify(elsewhere.results));
                    // With a context the general pattern stays (fx-m55 is for AC6); without one every refinement counts as certain and replaces it.
                    assert.strictEqual(elsewhere.results.some((hit) => hit.id === 'fx-generic'), context !== undefined, JSON.stringify(elsewhere.results));
                }
                // The view of a project narrows to the indexes it may see; the set itself keeps every file open.
                assert.deepStrictEqual(set.forContext(undefined).sources().map((source) => source.label), ['base']);
                assert.deepStrictEqual(set.forContext(new Set(['pack:MyVendor::MYCHIP_DFP'])).sources().map((source) => source.label), ['base', 'MyVendor::MYCHIP_DFP@1.2.0']);
                assert.ok(!set.forContext(undefined).bm25('stack sizing', 10).includes('pk-errata-dma'), 'an inactive pack takes no candidate slot');
                assert.ok(set.bm25('stack sizing', 10).includes('pk-errata-dma'));
                assert.deepStrictEqual(set.forContext(undefined).exactSymptoms(['image not signed']), [], 'an inactive pack\'s patterns do not run');
                assert.strictEqual(set.forContext(new Set(['pack:MyVendor::MYCHIP_DFP'])), set, 'with every member active, the set is its own view');
                assert.ok(set.nodeCounts().some((entry) => entry.type === 'device' && entry.count >= 2));
                assert.strictEqual(set.info.indexes, 'base, MyVendor::MYCHIP_DFP@1.2.0');
            } finally {
                set.close();
            }
        });

        test('what the browser and the id lookup read from a set is what its indexes hold together; a view owns no file', () => {
            const pack = new KnowledgeIndex(packFile);
            const set = new KnowledgeSet([{ label: 'base', file }, { label: 'MyVendor::MYCHIP_DFP@1.2.0', file: packFile }]);
            try {
                assert.strictEqual(set.file, file, 'the base file names the set');
                assert.deepStrictEqual(index.sources(), [{ label: 'base', file, units: index.unitCount() }]);
                assert.strictEqual(index.fileOf('fx-generic'), file);
                assert.strictEqual(index.fileOf('pk-errata-dma'), undefined);
                assert.strictEqual(set.fileOf('fx-generic'), file);
                assert.strictEqual(set.fileOf('pk-errata-dma'), packFile);
                assert.strictEqual(set.fileOf('no-such-unit'), undefined);
                assert.deepStrictEqual(set.scopesOf('no-such-unit'), []);

                const units = set.units().map((unit) => unit.id);
                assert.deepStrictEqual(units, [...index.units(), ...pack.units()].map((unit) => unit.id), 'the base first, each index in its own order');
                assert.strictEqual(units.length, set.unitCount());
                assert.ok(units.includes('pk-errata-dma') && units.includes('fx-generic'), units.join());
                // The base wins a clash: the same file a second time adds no unit to the list.
                const twice = new KnowledgeSet([{ label: 'base', file }, { label: 'again', file }]);
                try {
                    assert.strictEqual(twice.units().length, index.unitCount());
                } finally {
                    twice.close();
                }

                const troubleshooting = set.unitIdsWithPrefix('ts-', 20);
                assert.strictEqual(troubleshooting.length, index.unitIdsWithPrefix('ts-', 20).length + 1);
                assert.ok(troubleshooting.includes('ts-pack-boot') && troubleshooting.includes('ts-packchk-m302'), troubleshooting.join());
                assert.deepStrictEqual(troubleshooting, [...troubleshooting].sort(), 'in id order across the indexes');
                assert.deepStrictEqual(set.unitIdsWithPrefix('ts-', 2), ['ts-csolution-board-mounted-device', 'ts-csolution-no-board'], 'the limit holds for the set');

                const startup = set.componentIds('Device:Startup').sort();
                assert.deepStrictEqual(startup, ['component:Infineon::Device:Startup', 'component:Keil::Device:Startup']);
                assert.deepStrictEqual(pack.componentIds('Device:Startup'), [], 'both come from the base');

                const edges = (reader: { relationCounts(): { relation: string; count: number }[] }, relation: string): number =>
                    reader.relationCounts().find((entry) => entry.relation === relation)?.count ?? 0;
                for (const relation of ['applies_to', 'refines', 'has_core']) {
                    assert.ok(edges(pack, relation) > 0, relation);
                    assert.strictEqual(edges(set, relation), edges(index, relation) + edges(pack, relation), relation);
                }
                const counts = set.relationCounts().map((entry) => entry.count);
                assert.deepStrictEqual(counts, [...counts].sort((a, b) => b - a), 'the largest first');
                assert.deepStrictEqual([...set.assetCounts()], [...index.assetCounts(), ...pack.assetCounts()]);
                assert.strictEqual(set.assetCounts().get('proc-long'), 1);

                assert.deepStrictEqual(index.howToCoverage([]), new Map());
                assert.deepStrictEqual(set.howToCoverage(['hard', 'fault']), new Map([['proc-debug-live', 2]]), 'the pack has no procedure that names them');

                const view = set.forContext(undefined);
                assert.notStrictEqual(view, set);
                assert.strictEqual(view.file, file);
                view.close();
                assert.strictEqual(set.node('pk-errata-dma')?.title, 'MYCHIP DMA errata', 'closing a view closes no file');
            } finally {
                set.close();
                pack.close();
            }
        });

        test('no file at all, and a database without the tables of an index, are typed failures', () => {
            assert.throws(() => new KnowledgeSet([]), (failure: unknown) =>
                failure instanceof ToolError && failure.code === 'TOOL_DISABLED' && /No knowledge index is set/.test(failure.message));
            const partial = path.join(dir, 'partial.db');
            const db = new DatabaseSync(partial);
            db.exec('CREATE TABLE nodes(id TEXT PRIMARY KEY)');
            db.close();
            const notAnIndex = (failure: unknown): boolean => failure instanceof ToolError && failure.code === 'INVALID_ARGUMENT'
                && failure.message.includes(`${partial} is not a knowledge index: it has no edges, nodes_fts table`);
            assert.throws(() => new KnowledgeIndex(partial), notAnIndex);
            assert.throws(() => new KnowledgeSet([{ label: 'base', file }, { label: 'Some::Pack@1.0.0', file: partial }]), notAnIndex);
        });

        test('the handler opens the packs of the pack root and the workspace with the base, and reopens when one appears', async () => {
            const own = path.join(dir, 'set-root');
            fs.mkdirSync(own, { recursive: true });
            const live = handlerFor({ indexPath: file, packRoot: own, folders: [path.join(dir, 'ws')] });
            let text = textOf(await live.handleKnowledgeSearch({ query: 'image not signed' }));
            assert.match(text, /Indexes: base and workspace \(2 units\)\./);
            assert.match(text, /1\. ts-pack-boot · troubleshooting · draft · exact symptom · from workspace/);
            const late = path.join(own, 'V', 'P', '2.0.0', '.knowledge');
            fs.mkdirSync(late, { recursive: true });
            fs.copyFileSync(packFile, path.join(late, 'knowledge.db'));
            text = textOf(await live.handleKnowledgeSearch({ query: 'image not signed' }));
            assert.match(text, /Indexes: base and V::P@2\.0\.0 \(2 units; its pack is not in the project\), workspace \(2 units\)\./);
            assert.match(textOf(await live.handleKnowledgeGet({ id: 'ts-pack-boot' })), /^ts-pack-boot · troubleshooting · draft · error-catalog · from V::P@2\.0\.0\n/);
            live.dispose();
        });

        test('the user\'s own index, .cmsis/knowledge.db of the home folder: read after the packs and before the workspace, whatever the workspace', async () => {
            const home = path.join(dir, 'home');
            fs.mkdirSync(path.join(home, '.cmsis', 'kb'), { recursive: true });
            assert.deepStrictEqual(userIndexes(home), [], 'units without an index are not read');
            assert.deepStrictEqual(userIndexes(undefined), []);
            assert.deepStrictEqual(userIndexes(''), []);
            const userFile = path.join(home, '.cmsis', 'knowledge.db');
            writePackIndex(userFile);
            assert.deepStrictEqual(userIndexes(home), [{ label: 'user', file: userFile }]);
            assert.deepStrictEqual(discoverIndexes(root, [path.join(dir, 'ws')], [], home).map((f) => f.label),
                ['MyVendor::MYCHIP_DFP@1.2.0', 'Local::Knowledge@0.1.0 (local)', 'user', 'workspace']);
            assert.deepStrictEqual(discoverIndexes(root, [], [], undefined).map((f) => f.label), ['MyVendor::MYCHIP_DFP@1.2.0', 'Local::Knowledge@0.1.0 (local)']);
            // The home folder opened as a workspace folder: one index, the user's.
            assert.deepStrictEqual(discoverIndexes(undefined, [home, path.join(dir, 'ws')], [], home).map((f) => f.label), ['user', 'workspace:ws']);

            const own = path.join(dir, 'user-root');
            fs.mkdirSync(own, { recursive: true });
            const hostWith = (userFolder: (() => string | undefined) | undefined, folders: string[]): KnowledgeHandler => new KnowledgeHandler({
                indexPath: () => file, includeIncomplete: () => false, packRoot: async () => own,
                workspaceFolders: () => folders, projectFacts: async () => ({ note: 'no folder is open' }), log: silentLog,
                ...(userFolder ? { userFolder } : {}),
            }, { timeoutMs: 5_000 });
            // No folder open: the user's units are there all the same.
            let live = hostWith(() => home, []);
            let text = textOf(await live.handleKnowledgeSearch({ query: 'image not signed' }));
            assert.match(text, /Indexes: base and user \(2 units\)\./);
            assert.match(text, /1\. ts-pack-boot · troubleshooting · draft · exact symptom · from user/);
            live.dispose();
            // With a workspace: the user's first, so its unit answers for an id both have.
            live = hostWith(() => home, [path.join(dir, 'ws')]);
            text = textOf(await live.handleKnowledgeSearch({ query: 'image not signed' }));
            assert.match(text, /Indexes: base and user \(2 units\), workspace \(2 units\)\./);
            assert.match(textOf(await live.handleKnowledgeGet({ id: 'ts-pack-boot' })), / · from user\n/);
            // A workspace's index is built against the user's; the user's own against the base and the packs only.
            assert.deepStrictEqual(await live.knownIndexFiles(), [file, userFile]);
            assert.deepStrictEqual(await live.knownIndexFiles(false), [file]);
            live.dispose();
            // A host that names no home folder, or fails to: no such index, and no failure.
            for (const none of [undefined, (): undefined => undefined, (): string => {
                throw new Error('no home');
            }]) {
                live = hostWith(none, [path.join(dir, 'ws')]);
                assert.match(textOf(await live.handleKnowledgeSearch({ query: 'image not signed' })), /Indexes: base and workspace \(2 units\)\./);
                assert.deepStrictEqual(await live.knownIndexFiles(), [file]);
                live.dispose();
            }
        });

        test('the setting naming the user\'s own index through a link: the index is opened once, and its relations are counted once', async function () {
            if (process.platform === 'win32') {
                this.skip();
            }
            const home = path.join(dir, 'linked-home');
            fs.mkdirSync(path.join(home, '.cmsis'), { recursive: true });
            const userFile = path.join(home, '.cmsis', 'knowledge.db');
            writePackIndex(userFile);
            const link = path.join(dir, 'linked-index.db');
            fs.symlinkSync(userFile, link);
            const live = new KnowledgeHandler({
                indexPath: () => link, includeIncomplete: () => false, packRoot: async () => undefined, userFolder: () => home,
                workspaceFolders: () => [], projectFacts: async () => ({ note: 'no folder is open' }), log: silentLog,
            }, { timeoutMs: 5_000 });
            try {
                assert.match(textOf(await live.handleKnowledgeExpand({ id: 'pk-errata-dma', relation: 'applies_to' })), /\n1 relation of kind applies_to:\n/);
                assert.doesNotMatch(textOf(await live.handleKnowledgeSearch({ query: 'image not signed' })), /Indexes:/);
                assert.deepStrictEqual(await live.knownIndexFiles(), [link]);
            } finally {
                live.dispose();
            }
            assert.strictEqual(sameIndexFile(link, userFile), true);
            assert.strictEqual(sameIndexFile(userFile, packFile), false);
            // A file that cannot be resolved is compared by its spelling, as before.
            const gone = path.join(dir, 'no-such-index.db');
            assert.strictEqual(sameIndexFile(gone, gone), true);
            assert.strictEqual(sameIndexFile(gone, `${dir}/./no-such-index.db`), false);
        });

        test('the index beside the active csolution in a subfolder is searched and read; a failing or absent answer costs nothing', async () => {
            const app = path.join(dir, 'ws2', 'apps', 'blinky');
            fs.mkdirSync(path.join(app, '.cmsis'), { recursive: true });
            fs.copyFileSync(packFile, path.join(app, '.cmsis', 'knowledge.db'));
            const hostWith = (solutionFiles?: () => Promise<string[]>): KnowledgeHandler => new KnowledgeHandler({
                indexPath: () => file, includeIncomplete: () => false, packRoot: async () => undefined,
                workspaceFolders: () => [path.join(dir, 'ws2')], projectFacts: async () => ({ note: 'no folder is open' }), solutionFiles, log: silentLog,
            }, { timeoutMs: 5_000 });
            let live = hostWith(async () => [path.join(app, 'Blinky.csolution.yml')]);
            assert.match(textOf(await live.handleKnowledgeSearch({ query: 'image not signed' })), /Indexes: base and solution:Blinky \(2 units\)\./);
            assert.match(textOf(await live.handleKnowledgeGet({ id: 'ts-pack-boot' })), / · from solution:Blinky\n/);
            live.dispose();
            for (const none of [undefined, async (): Promise<string[]> => [], async (): Promise<string[]> => {
                throw new Error('no answer');
            }]) {
                live = hostWith(none);
                assert.doesNotMatch(textOf(await live.handleKnowledgeSearch({ query: 'image not signed' })), /solution:Blinky/);
                live.dispose();
            }
        });

        test('the index of the active target\'s pack in a folder outside the pack root is read, labelled like a local pack', async () => {
            const outside = path.join(dir, 'dev-pack');
            fs.mkdirSync(path.join(outside, '.knowledge'), { recursive: true });
            fs.copyFileSync(packFile, path.join(outside, '.knowledge', 'knowledge.db'));
            const hostWith = (packFolders: () => Promise<{ pack: string; dir: string }[]>): KnowledgeHandler => new KnowledgeHandler({
                indexPath: () => file, includeIncomplete: () => false, packRoot: async () => undefined,
                workspaceFolders: () => [], projectFacts: async () => ({ note: 'no folder is open' }), packFolders, log: silentLog,
            }, { timeoutMs: 5_000 });
            const live = hostWith(async () => [{ pack: 'MyVendor::MYCHIP_DFP@1.3.0-dev', dir: outside }]);
            const text = textOf(await live.handleKnowledgeSearch({ query: 'image not signed' }));
            assert.match(text, /Indexes: base and MyVendor::MYCHIP_DFP@1\.3\.0-dev \(local\) \(2 units; its pack is not in the project\)\./);
            assert.match(textOf(await live.handleKnowledgeGet({ id: 'ts-pack-boot' })), / · from MyVendor::MYCHIP_DFP@1\.3\.0-dev \(local\)\n/);
            live.dispose();
            const failing = hostWith(async () => { throw new Error('the extension went away'); });
            assert.ok(!textOf(await failing.handleKnowledgeSearch({ query: 'image not signed' })).includes('(local)'), 'a failing host adds nothing');
            failing.dispose();
        });

        test('the indexes a build knows are found within a deadline: a pack root or pack folders that never come leave the base alone', async () => {
            const never = (): Promise<never> => new Promise<never>(() => undefined);
            const hosts = [
                new KnowledgeHandler({
                    indexPath: () => file, includeIncomplete: () => false, packRoot: async () => undefined, packFolders: never,
                    workspaceFolders: () => [], projectFacts: async () => ({}), log: silentLog,
                }, { timeoutMs: 5_000, knownIndexesMs: 50 }),
                new KnowledgeHandler({
                    indexPath: () => file, includeIncomplete: () => false, packRoot: never,
                    workspaceFolders: () => [], projectFacts: async () => ({}), log: silentLog,
                }, { timeoutMs: 5_000, knownIndexesMs: 50 }),
            ];
            const answers = await Promise.all(hosts.map((host) => Promise.race([
                host.knownIndexFiles(false),
                new Promise<string>((resolve) => setTimeout(() => resolve('no answer after 2 s'), 2_000)),
            ])));
            assert.deepStrictEqual(answers, [[file], [file]]);
        });

        test('an unreadable pack index fails the call with its file named', async () => {
            const bad = path.join(dir, 'bad-root', 'V', 'P', '1.0.0', '.knowledge');
            fs.mkdirSync(bad, { recursive: true });
            fs.writeFileSync(path.join(bad, 'knowledge.db'), 'not a database');
            const live = handlerFor({ indexPath: file, packRoot: path.join(dir, 'bad-root') });
            await refusedAs('INVALID_ARGUMENT', live.handleKnowledgeGet({ id: 'fx-generic' }), /bad-root.*is not a knowledge index/);
            live.dispose();
        });

        /** A pack root with Acme::Mini_BSP 0.2.0, whose .knowledge folder cmsis-knowledge 0.1.0 built. */
        const BUILT_PACKS = path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'knowledge', 'packs');
        const LOCKED = 'flash is locked (result code 0x42)';

        test('a scoped unit needs one of its packs in the context, and without a context it is out', () => {
            assert.strictEqual(inScope([], undefined), true);
            assert.strictEqual(inScope(['pack:A::B'], undefined), false);
            assert.strictEqual(inScope(['pack:A::B'], new Set(['pack:C::D', 'pack:A::B'])), true);
            assert.strictEqual(inScope(['pack:A::B'], new Set(['pack:C::D'])), false);
        });

        test('a pack built by cmsis-knowledge: its units only where the pack is used, the parts of its board in the context', () => {
            const found = installedPackIndexes(BUILT_PACKS);
            assert.deepStrictEqual(found.map((entry) => entry.label), ['Acme::Mini_BSP@0.2.0']);
            const own = new KnowledgeIndex(found[0].file);
            assert.deepStrictEqual([own.info.schema_version, own.info.scope, own.info.pack, own.info.builder], ['1', 'pack', 'Acme::Mini_BSP@0.2.0', 'cmsis-knowledge']);
            own.close();
            const set = new KnowledgeSet([{ label: 'base', file }, ...found]);
            try {
                assert.strictEqual(set.sources()[1].units, 3);
                assert.deepStrictEqual(set.scopesOf('ts-mini-flash-locked'), ['pack:Acme::Mini_BSP']);
                assert.deepStrictEqual(set.scopesOf('fx-generic'), []);
                assert.strictEqual(set.fileOf('ts-mini-flash-locked'), found[0].file);
                assert.strictEqual(set.fileOf('fx-generic'), file);
                assert.strictEqual(set.fileOf('nothing'), undefined);
                const mini = (results: { id: string }[]): string[] => results.map((hit) => hit.id).filter((id) => id.includes('mini'));

                // Without a project, and in a project without the pack, its units are not offered, not even by their message.
                assert.deepStrictEqual(mini(searchKnowledge(set, LOCKED).results), []);
                const elsewhere = contextEntities(set, { board: 'Other::board', packs: ['Other::BSP'], compiler: 'GCC' });
                assert.deepStrictEqual(mini(searchKnowledge(set, LOCKED, { context: elsewhere }).results), []);
                assert.deepStrictEqual(knownMessages(set, [LOCKED]), []);

                // The board of the pack brings the pack itself, its device and the parts mounted on it.
                assert.ok(contextEntities(set, { board: 'Acme::mini-board' }).has('pack:Acme::Mini_BSP'));
                const context = contextEntities(set, { board: 'Acme::mini-board', packs: ['Acme::Mini_BSP', 'Acme::Acme_DFP'], compiler: 'GCC' });
                assert.ok(context.has('part:LSM6DSO') && context.has('device:AC12_xA'), [...context].join(', '));
                const onBoard = searchKnowledge(set, LOCKED, { context });
                assert.deepStrictEqual([onBoard.results[0]?.id, onBoard.results[0]?.exactSymptom, onBoard.results[0]?.source],
                    ['ts-mini-flash-locked', true, 'Acme::Mini_BSP@0.2.0']);
                const sensor = searchKnowledge(set, 'motion sensor I2C address', { context });
                assert.ok(sensor.results.some((hit) => hit.id === 'concept-mini-board' && hit.applies === undefined), JSON.stringify(sensor.results));
                assert.deepStrictEqual(knownMessages(set, [LOCKED], context).map((known) => known.id), ['ts-mini-flash-locked']);
                // The unit names its Markdown file relative to the pack folder, which ships it next to the index.
                const source = detailOf(set, 'ts-mini-flash-locked')?.sourcePath ?? '';
                assert.strictEqual(source, '.knowledge/units/ts-mini-flash-locked.md');
                assert.ok(fs.existsSync(path.resolve(path.dirname(found[0].file), '..', source)));
            } finally {
                set.close();
            }
        });

        test('a failed build names the unit of a pack of the active target, with no search before it and not after the target changed', async () => {
            let facts: ProjectFacts = { board: 'Acme::mini-board', packs: ['Acme::Mini_BSP'], compiler: 'GCC' };
            const live = new KnowledgeHandler({
                indexPath: () => file, includeIncomplete: () => false, packRoot: async () => BUILT_PACKS, workspaceFolders: () => [],
                projectFacts: async () => ({ facts }), log: silentLog,
            }, { timeoutMs: 5_000 });
            const known = ['Known message: knowledge_get { id: "ts-mini-flash-locked" } has its cause and fix.'];
            assert.deepStrictEqual(await live.knownMessageLines([LOCKED]), known, 'the first lookup reads the project itself');
            assert.match(textOf(await live.handleKnowledgeSearch({ query: LOCKED })), /1\. ts-mini-flash-locked · troubleshooting · draft · exact symptom · from Acme::Mini_BSP@0\.2\.0/);
            // The target switched to a project without the pack: the lookup follows the target, not the last search.
            facts = { board: 'Other::board', packs: ['Other::BSP'], compiler: 'GCC' };
            assert.deepStrictEqual(await live.knownMessageLines([LOCKED]), []);
            facts = { board: 'Acme::mini-board', packs: ['Acme::Mini_BSP'], compiler: 'GCC' };
            assert.deepStrictEqual(await live.knownMessageLines([LOCKED]), known);
            live.dispose();
        });
    });

    suite('read links', () => {
        type Qual = string | { quote?: string; other?: string };
        let readFile: string;
        let packFile: string;

        /** An index of units, entities and edges; the fourth part of an edge is its `qual`, an object or the text as it is stored. */
        function writeEdgeIndex(file: string, units: [id: string, type: string][], entities: [id: string, type: string][],
            edges: [src: string, relation: string, dst: string, qual?: Qual][]): void {
            const db = new DatabaseSync(file);
            db.exec(`
                BEGIN;
                CREATE TABLE nodes(id TEXT PRIMARY KEY, kind TEXT, type TEXT, domain TEXT, title TEXT, summary TEXT, body TEXT, meta JSON);
                CREATE TABLE edges(src TEXT, rel TEXT, dst TEXT, qual JSON, PRIMARY KEY(src, rel, dst));
                CREATE VIRTUAL TABLE nodes_fts USING fts5(id UNINDEXED, title, summary, body, symptoms, triggers, tokenize='porter unicode61');
                CREATE TABLE info(key TEXT PRIMARY KEY, value TEXT);
            `);
            const node = db.prepare('INSERT INTO nodes VALUES(?,?,?,?,?,?,?,?)');
            for (const [id, type] of units) {
                node.run(id, 'knowledge', type, null, `Unit ${id}`, '', 'text', '{}');
            }
            for (const [id, type] of entities) {
                node.run(id, 'entity', type, null, id.slice(id.indexOf(':') + 1), null, null, '{}');
            }
            const edge = db.prepare('INSERT INTO edges VALUES(?,?,?,?)');
            for (const [src, relation, dst, qual] of edges) {
                edge.run(src, relation, dst, qual === undefined ? null : typeof qual === 'string' ? qual : JSON.stringify(qual));
            }
            db.exec('COMMIT');
            db.close();
        }

        const about = Array.from({ length: 41 }, (_, i) => `rl-about-${String(i).padStart(2, '0')}`);
        const lineOf = (neighbour: { direction: string; relation: string; id: string }): string =>
            (neighbour.direction === 'out' ? `${neighbour.relation} → ${neighbour.id}` : `← ${neighbour.relation} ${neighbour.id}`);
        const handlerOn = (indexPath: string): KnowledgeHandler => new KnowledgeHandler({
            indexPath: () => indexPath, includeIncomplete: () => false, packRoot: async () => undefined,
            workspaceFolders: () => [], projectFacts: async () => ({ note: 'no folder is open' }), log: silentLog,
        }, { timeoutMs: 5_000 });

        suiteSetup(() => {
            // `device:RL0` has a stated relation from a unit, one to an entity, 41 `about` links that units gave and one `example`.
            // `rl-hub` has one stated relation and a read link of every kind, with the forms of `qual` that an index can hold.
            readFile = path.join(dir, 'read-links.db');
            writeEdgeIndex(readFile, [['rl-stated', 'rule'], ['rl-hub', 'concept'], ...about.map((id): [string, string] => [id, 'concept'])],
                [['device:RL0', 'device'], ['pack:RL::Pack', 'pack'], ['tool:rl', 'tool']],
                [['rl-stated', 'applies_to', 'device:RL0'], ['device:RL0', 'part_of', 'pack:RL::Pack'],
                    ...about.map((id): [string, string, string, Qual] => [id, 'about', 'device:RL0', { quote: 'the RL0 device' }]),
                    ['rl-hub', 'requires', 'rl-stated', { quote: 'a stated relation has no quote' }],
                    ['rl-hub', 'details', 'rl-about-01', { quote: 'one case\n    of the general text', other: 'the general text' }],
                    ['rl-hub', 'builds_on', 'rl-about-00', 'no JSON'],
                    ['rl-hub', 'uses', 'tool:rl', { quote: 'run rl --check' }],
                    ['rl-hub', 'about', 'pack:RL::Pack', { quote: 'the pack RL::Pack' }],
                    // Without a direction: stored once, from the lower id, here with the place in the target's text only.
                    ['rl-about-02', 'see_also', 'rl-hub', { other: 'see the hub' }],
                    ['rl-hub', 'example', 'device:RL0', { quote: 'x'.repeat(320) }]]);
            // A second index, as a pack ships it, with one stated relation and one read link of the same device.
            packFile = path.join(dir, 'read-links-pack.db');
            writeEdgeIndex(packFile, [['rl-pack-rule', 'rule'], ['rl-pack-note', 'concept']], [],
                [['rl-pack-rule', 'constrains', 'device:RL0'], ['rl-pack-note', 'about', 'device:RL0', { quote: 'RL0 in this pack' }]]);
        });

        test('the six relations of a read link in the order of their use, and none is a relation that the search or the scope reads', () => {
            assert.deepStrictEqual([...READ_RELATIONS], ['details', 'builds_on', 'uses', 'about', 'see_also', 'example']);
            // The names of the knowledge base (`READ_RELATIONS` of its tools/build_index.py), whatever their order there.
            assert.deepStrictEqual([...READ_RELATIONS].sort(), ['about', 'builds_on', 'details', 'example', 'see_also', 'uses']);
            assert.deepStrictEqual(['applies_to', 'runs', 'details', 'example'].map(readRank), [0, 0, 1, 6]);
            // The relations that store.ts reads by name: a read link under one of them would replace a hit, scope a unit or ship a file.
            for (const stated of ['refines', 'applies_to', 'scoped_to', 'part_of', 'has_core', 'mounted_on', 'has_part', 'references']) {
                assert.strictEqual(readRank(stated), 0, stated);
            }
        });

        test('one index lists the stated relations before the read links, and the read links in the order of their use', () => {
            const one = new KnowledgeIndex(readFile);
            try {
                const { neighbours, total } = one.neighbours('device:RL0', undefined, 40);
                assert.strictEqual(total, 44);
                assert.deepStrictEqual(neighbours.map(lineOf),
                    ['← applies_to rl-stated', 'part_of → pack:RL::Pack', ...about.slice(0, 38).map((id) => `← about ${id}`)]);
                assert.ok(neighbours.every((neighbour) => neighbour.quote === undefined), 'no quote unless asked for');
                // One relation alone keeps its order, by id.
                const only = one.neighbours('device:RL0', 'about', 40);
                assert.strictEqual(only.total, 41);
                assert.deepStrictEqual(only.neighbours.map(lineOf), about.slice(0, 40).map((id) => `← about ${id}`));
                // A unit: its stated relation, then the text it details, what it builds on, its tool, what it is about, what to read with it, its example.
                assert.deepStrictEqual(one.neighbours('rl-hub', undefined, 40).neighbours.map(lineOf), ['requires → rl-stated', 'details → rl-about-01',
                    'builds_on → rl-about-00', 'uses → tool:rl', 'about → pack:RL::Pack', '← see_also rl-about-02', 'example → device:RL0']);
                assert.deepStrictEqual(one.neighbours('rl-about-00', undefined, 40).neighbours.map(lineOf), ['← builds_on rl-hub', 'about → device:RL0']);
                assert.deepStrictEqual(one.neighbours('rl-about-07', undefined, 40).neighbours.map(lineOf), ['about → device:RL0']);
            } finally {
                one.close();
            }
        });

        test('a quote that is no text, an array, an object or a number, gives no quote', () => {
            const odd = path.join(dir, 'read-links-odd.db');
            writeEdgeIndex(odd, [['q-hub', 'concept'], ['q-array', 'concept'], ['q-object', 'concept'], ['q-number', 'concept'], ['q-text', 'concept']], [],
                [['q-hub', 'about', 'q-array', '{"quote": ["a", "b"]}'], ['q-hub', 'about', 'q-object', '{"quote": {"x": 1}, "other": ["c"]}'],
                    ['q-hub', 'about', 'q-number', '{"quote": 5}'], ['q-hub', 'about', 'q-text', { quote: 'a text' }]]);
            const one = new KnowledgeIndex(odd);
            try {
                const quotes = one.neighbours('q-hub', undefined, 40, true).neighbours.map((neighbour) => [neighbour.id, neighbour.quote]);
                assert.deepStrictEqual(quotes, [['q-array', undefined], ['q-number', undefined], ['q-object', undefined], ['q-text', { here: 'a text' }]]);
            } finally {
                one.close();
            }
        });

        test('a set keeps that order over its indexes: no read link of one index stands before a stated relation of another', () => {
            const alone = new KnowledgeSet([{ label: 'base', file: readFile }]);
            const both = new KnowledgeSet([{ label: 'base', file: readFile }, { label: 'RL::Pack@1.0.0', file: packFile }]);
            try {
                assert.deepStrictEqual(alone.neighbours('device:RL0', undefined, 40).neighbours.map(lineOf),
                    ['← applies_to rl-stated', 'part_of → pack:RL::Pack', ...about.slice(0, 38).map((id) => `← about ${id}`)]);
                assert.deepStrictEqual(alone.neighbours('rl-hub', undefined, 40).neighbours.map(lineOf), ['requires → rl-stated', 'details → rl-about-01',
                    'builds_on → rl-about-00', 'uses → tool:rl', 'about → pack:RL::Pack', '← see_also rl-about-02', 'example → device:RL0']);
                const { neighbours, total } = both.neighbours('device:RL0', undefined, 40);
                assert.strictEqual(total, 46);
                assert.deepStrictEqual(neighbours.map(lineOf),
                    ['← applies_to rl-stated', '← constrains rl-pack-rule', 'part_of → pack:RL::Pack', ...about.slice(0, 37).map((id) => `← about ${id}`)]);
                // A smaller limit than the stated relations: the read links have no line.
                assert.deepStrictEqual(both.neighbours('device:RL0', undefined, 2).neighbours.map(lineOf), ['← applies_to rl-stated', '← constrains rl-pack-rule']);
            } finally {
                alone.close();
                both.close();
            }
        });

        test('the counts of a node name every relation it has, in the order of the list, and add up to its total', () => {
            const one = new KnowledgeIndex(readFile);
            const both = new KnowledgeSet([{ label: 'base', file: readFile }, { label: 'RL::Pack@1.0.0', file: packFile }]);
            try {
                assert.deepStrictEqual(one.relationCountsOf('device:RL0'), [{ relation: 'applies_to', count: 1 }, { relation: 'part_of', count: 1 },
                    { relation: 'about', count: 41 }, { relation: 'example', count: 1 }]);
                assert.deepStrictEqual(both.relationCountsOf('device:RL0').map((entry) => `${entry.relation} ${entry.count}`),
                    ['applies_to 1', 'constrains 1', 'part_of 1', 'about 42', 'example 1']);
                for (const reader of [one, both]) {
                    for (const id of ['device:RL0', 'rl-hub', 'rl-about-00', 'pack:RL::Pack', 'tool:rl', 'rl-stated']) {
                        const counts = reader.relationCountsOf(id);
                        assert.strictEqual(counts.reduce((sum, entry) => sum + entry.count, 0), reader.neighbours(id, undefined, 1).total, id);
                        for (const entry of counts) {
                            assert.strictEqual(reader.neighbours(id, entry.relation, 1).total, entry.count, `${id} ${entry.relation}`);
                        }
                    }
                }
                assert.deepStrictEqual(one.relationCountsOf('no-such-node'), []);
            } finally {
                one.close();
                both.close();
            }
        });

        test('knowledge_expand names the relations of a cut list with their counts, and its order when read links are among the lines', async () => {
            const handler = handlerOn(readFile);
            try {
                const reply = await handler.handleKnowledgeExpand({ id: 'device:RL0' });
                const text = textOf(reply);
                assert.ok(text.startsWith('device:RL0 · device · RL0\n'
                    + '44 relations (applies_to 1, part_of 1, about 41, example 1), the first 40 shown, '
                    + 'stated relations (knowledge units first) before links read from the texts:\n'
                    + '  ← applies_to rl-stated · rule · Unit rl-stated\n  part_of → pack:RL::Pack · pack · RL::Pack\n  ← about rl-about-00 · concept · Unit rl-about-00\n'), text);
                assert.ok(text.endsWith('\n  ← about rl-about-37 · concept · Unit rl-about-37\n4 more are not shown; pass relation to narrow.'), text);
                assert.ok(isToolReply(reply));
                assert.deepStrictEqual(reply.data?.byRelation, { applies_to: 1, part_of: 1, about: 41, example: 1 });
                // A list that is whole names no counts and no order: the lines say it all.
                assert.strictEqual(textOf(await handler.handleKnowledgeExpand({ id: 'rl-hub' })), ['rl-hub · concept · Unit rl-hub', '7 relations:',
                    '  requires → rl-stated · rule · Unit rl-stated', '  details → rl-about-01 · concept · Unit rl-about-01',
                    '  builds_on → rl-about-00 · concept · Unit rl-about-00', '  uses → tool:rl · tool · rl', '  about → pack:RL::Pack · pack · RL::Pack',
                    '  ← see_also rl-about-02 · concept · Unit rl-about-02', '  example → device:RL0 · device · RL0'].join('\n'));
            } finally {
                handler.dispose();
            }
        });

        test('knowledge_expand shows the quotes of a read link for one relation only, each on a line, by the text it is in', async () => {
            const handler = handlerOn(readFile);
            const expand = async (id: string, relation?: string): Promise<string> => textOf(await handler.handleKnowledgeExpand({ id, relation }));
            try {
                // Without a relation: no quote, in the text and in the data.
                const mixed = await handler.handleKnowledgeExpand({ id: 'rl-hub' });
                assert.doesNotMatch(textOf(mixed), /this text|its text/);
                assert.ok(isToolReply(mixed) && !JSON.stringify(mixed.data).includes('quote'));
                // `quote` is a place in the text of the source, `other` one in the text of the target; a line break in it is a space.
                assert.strictEqual(await expand('rl-hub', 'details'), 'rl-hub · concept · Unit rl-hub\n1 relation of kind details:\n'
                    + '  details → rl-about-01 · concept · Unit rl-about-01\n      this text: "one case of the general text"\n      its text: "the general text"');
                assert.ok((await expand('rl-about-01', 'details')).endsWith(
                    '  ← details rl-hub · concept · Unit rl-hub\n      this text: "the general text"\n      its text: "one case of the general text"'));
                // An edge without a direction is stored once: the same quote from both ends.
                assert.ok((await expand('rl-hub', 'see_also')).endsWith('  ← see_also rl-about-02 · concept · Unit rl-about-02\n      this text: "see the hub"'));
                assert.ok((await expand('rl-about-02', 'see_also')).endsWith('  see_also → rl-hub · concept · Unit rl-hub\n      its text: "see the hub"'));
                // From the entity, the quote is in the text of the unit on the line.
                const cut = await handler.handleKnowledgeExpand({ id: 'device:RL0', relation: 'about' });
                assert.ok(textOf(cut).startsWith('device:RL0 · device · RL0\n41 relations of kind about, the first 40 shown, knowledge units first:\n'
                    + '  ← about rl-about-00 · concept · Unit rl-about-00\n      its text: "the RL0 device"\n'), textOf(cut));
                assert.ok(isToolReply(cut) && cut.data?.byRelation === undefined);
                assert.deepStrictEqual((cut.data?.neighbours as { quote?: unknown }[])[0].quote, { there: 'the RL0 device' });
                // A `qual` that is no JSON gives no quote and no failure; a stated relation shows none; a long quote is cut.
                assert.ok((await expand('rl-hub', 'builds_on')).endsWith('  builds_on → rl-about-00 · concept · Unit rl-about-00'));
                assert.ok((await expand('rl-hub', 'requires')).endsWith('  requires → rl-stated · rule · Unit rl-stated'));
                assert.ok((await expand('rl-hub', 'example')).endsWith(`  example → device:RL0 · device · RL0\n      this text: "${'x'.repeat(300)}…"`));
            } finally {
                handler.dispose();
            }
        });

        test('knowledge_expand cuts a quote over 300 characters in its data as in its text, and returns a shorter one as it is', async () => {
            const long = path.join(dir, 'read-links-long.db');
            const exact = `  ${'ab\n\t'.repeat(74)}  `; // 300 characters, white space at both ends and inside
            const longHere = `${'y'.repeat(299)}\n${'z'.repeat(700)}`;
            const longThere = 'w'.repeat(301);
            writeEdgeIndex(long, [['lq-hub', 'concept'], ['lq-long', 'concept'], ['lq-exact', 'concept']], [],
                [['lq-hub', 'about', 'lq-long', { quote: longHere, other: longThere }], ['lq-hub', 'about', 'lq-exact', { quote: exact, other: 'short' }]]);
            const handler = handlerOn(long);
            try {
                assert.strictEqual(exact.length, 300);
                const reply = await handler.handleKnowledgeExpand({ id: 'lq-hub', relation: 'about' });
                assert.ok(isToolReply(reply));
                const quotes = Object.fromEntries((reply.data?.neighbours as { id: string; quote?: unknown }[]).map((neighbour) => [neighbour.id, neighbour.quote]));
                assert.deepStrictEqual(quotes['lq-exact'], { here: exact, there: 'short' });
                assert.deepStrictEqual(quotes['lq-long'], { here: `${longHere.slice(0, 300)}…`, there: `${'w'.repeat(300)}…` });
                // The text as before: white space made one space, then cut.
                assert.ok(textOf(reply).includes(`\n      this text: "${'y'.repeat(299)} …"\n      its text: "${'w'.repeat(300)}…"`), textOf(reply));
                assert.ok(textOf(reply).includes(`\n      this text: "${exact.replace(/\s+/g, ' ').trim()}"\n      its text: "short"`), textOf(reply));
            } finally {
                handler.dispose();
            }
        });

        test('knowledge_expand never cuts a quote inside a character of two UTF-16 units, in its data and in its text', async () => {
            const file = path.join(dir, 'read-links-astral.db');
            const bulb = '\u{1F4A1}';
            const quoteA = ` ${'a'.repeat(298)}${bulb}`; // 301 UTF-16 units; unit 300 is the second half of the bulb
            const quoteB = `${'b'.repeat(299)}${bulb} more text`; // the cut at 300 falls inside the bulb in both renderings
            writeEdgeIndex(file, [['as-hub', 'concept'], ['as-a', 'concept'], ['as-b', 'concept']], [],
                [['as-hub', 'about', 'as-a', { quote: quoteA, other: 'x' }], ['as-hub', 'about', 'as-b', { quote: quoteB, other: 'y' }]]);
            const handler = handlerOn(file);
            try {
                const reply = await handler.handleKnowledgeExpand({ id: 'as-hub', relation: 'about' });
                assert.ok(isToolReply(reply));
                const quotes = Object.fromEntries((reply.data?.neighbours as { id: string; quote?: { here?: string } }[])
                    .map((neighbour) => [neighbour.id, neighbour.quote?.here]));
                assert.strictEqual(quotes['as-a'], ` ${'a'.repeat(298)}…`);
                assert.strictEqual(quotes['as-b'], `${'b'.repeat(299)}…`);
                // The text: quote A fits once trimmed and stays whole; quote B loses the whole bulb, not half of it.
                assert.ok(textOf(reply).includes(`\n      this text: "${'a'.repeat(298)}${bulb}"\n`), textOf(reply));
                assert.ok(textOf(reply).includes(`\n      this text: "${'b'.repeat(299)}…"\n`), textOf(reply));
                assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(JSON.stringify(reply.data) + textOf(reply)), 'a lone high surrogate');
            } finally {
                handler.dispose();
            }
        });

        test('knowledge_get says that a unit has read links, with the counts that knowledge_expand lists', async () => {
            const handler = handlerOn(readFile);
            try {
                const hub = await handler.handleKnowledgeGet({ id: 'rl-hub' });
                assert.strictEqual(textOf(hub), 'rl-hub · concept\nUnit rl-hub\n'
                    + 'links read from the texts (knowledge_expand with the id lists them): details 1, builds_on 1, uses 1, about 1, see_also 1, example 1\n\ntext');
                assert.ok(isToolReply(hub));
                assert.deepStrictEqual(hub.data?.readLinks, { details: 1, builds_on: 1, uses: 1, about: 1, see_also: 1, example: 1 });
                // A link that another unit gave counts too: knowledge_expand lists it.
                assert.match(textOf(await handler.handleKnowledgeGet({ id: 'rl-about-01' })), /\nlinks read from the texts \(knowledge_expand with the id lists them\): details 1, about 1\n/);
                // A unit with stated relations only, and an entity, get no such line.
                const stated = await handler.handleKnowledgeGet({ id: 'rl-stated' });
                assert.strictEqual(textOf(stated), 'rl-stated · rule\nUnit rl-stated\n\ntext');
                assert.ok(isToolReply(stated) && stated.data?.readLinks === undefined);
                assert.strictEqual(textOf(await handler.handleKnowledgeGet({ id: 'device:RL0' })), 'device:RL0 · device\nRL0');
            } finally {
                handler.dispose();
            }
        });

        test('the browser gets the same order, no quotes, and a line style for every read relation', () => {
            const one = new KnowledgeIndex(readFile);
            try {
                const detail = detailOf(one, 'device:RL0');
                assert.deepStrictEqual(detail?.relations.slice(0, 3).map((relation) => relation.relation), ['applies_to', 'part_of', 'about']);
                assert.ok(detail?.relations.every((relation) => !('quote' in relation)));
                assert.deepStrictEqual(detailOf(one, 'rl-hub')?.relations.map((relation) => relation.relation),
                    ['requires', 'details', 'builds_on', 'uses', 'about', 'see_also', 'example']);
                const graph = graphAround(one, 'device:RL0', 1);
                assert.ok(graph && graph.hidden > 0 && ['rl-stated', 'pack:RL::Pack'].every((id) => graph.nodes.some((node) => node.id === id)),
                    'the graph draws the stated relations of a node that has more relations than it draws');
            } finally {
                one.close();
            }
            const page = knowledgePanelHtml('abc123');
            for (const relation of READ_RELATIONS) {
                assert.match(page, new RegExp(`\\.r-${relation} \\{ --rc: `), `a colour for ${relation}`);
            }
            assert.ok(page.includes(`${READ_RELATIONS.map((relation) => `.r-${relation}`).join(', ')} { --rs: dashed; --rd: 4 3; }`), 'every read relation is dashed');
        });
    });

    suite('wiring', () => {
        test('the knowledge ops are known ops of the pack-docs dispatch, and no documentation ops', () => {
            assert.deepStrictEqual([...KNOWLEDGE_OPS], ['handleKnowledgeSearch', 'handleKnowledgeGet', 'handleKnowledgeExpand']);
            for (const op of KNOWLEDGE_OPS) {
                assert.ok(isKnownOp(op) && isPackDocsOp(op) && isKnowledgeOp(op) && !isPackDocsDocOp(op), op);
            }
            assert.strictEqual(isKnowledgeOp('handleListTargetDocs'), false);
        });

        test('the dispatch reaches the knowledge handler, and refuses without one', async () => {
            const knowledge = new KnowledgeHandler(
                { indexPath: () => file, includeIncomplete: () => false, packRoot: async () => undefined, workspaceFolders: () => [], projectFacts: async () => ({}), log: silentLog }, { timeoutMs: 5_000 });
            const others = {} as unknown as Pick<PackDocsHandlers, 'docs' | 'build'>;
            const dispatch = localPackDocsDispatch({ ...others, knowledge });
            assert.match(textOf(await dispatch('handleKnowledgeGet', { id: 'fx-generic' })), /^fx-generic · pattern · draft/);
            knowledge.dispose();
            await assert.rejects(localPackDocsDispatch({ ...others })('handleKnowledgeGet', { id: 'fx-generic' }),
                (failure: unknown) => failure instanceof ToolError && failure.code === 'TOOL_DISABLED');
        });

        test('the instructions name the knowledge tools, the one installed skill and the procedures behind the knowledge', () => {
            const text = composeInstructions({ packDocsEnabled: true, buildInfoEnabled: true });
            assert.match(text, /knowledge_search, knowledge_get, knowledge_expand/);
            assert.match(text, /invoke the Agent Skill "cmsis-help"/);
            assert.match(text, /The only Agent Skill installed is cmsis-help/);
            // What a skill's description did by itself has to be said: look the procedure up before the work, and first of all.
            assert.ok(text.startsWith('Knowledge first: before you start a CMSIS task'), text.slice(0, 80));
            assert.match(text, /call knowledge_search with the task's name in two or three words \(new project, board layer, HardFault\), read the procedure it finds with knowledge_get and follow it; do not work such a task from memory/);
            assert.match(text, /route-project, route-bring-up, route-pack, route-debug-description and route-debug, where the index has them/);
        });

        test('the components of a cbuild.yml are read from its component lines', () => {
            const yml = 'build:\n  components:\n    - component: ARM::CMSIS:CORE@6.1.0\n      condition: x\n    - component: "Keil::Device:Startup@1.0.0"\n';
            assert.deepStrictEqual(componentsOf(yml), ['ARM::CMSIS:CORE@6.1.0', 'Keil::Device:Startup@1.0.0']);
        });

        test('the packs of a cbuild.yml are read from its pack lines, without their version', () => {
            const yml = 'build:\n  packs:\n    - pack: ARM::CMSIS@6.1.0\n      path: ${CMSIS_PACK_ROOT}/ARM/CMSIS/6.1.0\n'
                + '    - pack: "MicroBit::MicroBit_V2_BSP@0.1.0"\n  components:\n    - component: ARM::CMSIS:CORE@6.1.0\n      from-pack: ARM::CMSIS@6.1.0\n';
            assert.deepStrictEqual(packsOf(yml), ['ARM::CMSIS', 'MicroBit::MicroBit_V2_BSP']);
        });
    });
});
