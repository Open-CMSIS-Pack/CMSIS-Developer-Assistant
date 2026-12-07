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

// The migration of an agent's entry for this server when the endpoint moved (a new
// serverPort): the endpoint is compared whichever documented field holds it.

import * as assert from 'assert';
import { agentConfigHasServer, LEGACY_SERVER_KEY, MCPServerConfig, migrateServers, SERVER_KEY } from '../utils/agentConfigurationManager';
import type { JsonAgentInfo } from '../utils/agentConfigurationManager';

const OLD = 'http://localhost:3001/mcp';
const NEW = 'http://localhost:4555/mcp';
/** What Gemini CLI is given for the new port. */
const GEMINI_WANTED: MCPServerConfig = { httpUrl: NEW, timeout: 630_000 };

suite('agent configuration: migration of an entry to a new endpoint', () => {
    test('a Gemini CLI entry in the type http and url form moves to the new port', () => {
        const servers: Record<string, unknown> = { [SERVER_KEY]: { type: 'http', url: OLD, timeout: 630_000 } };
        const step = migrateServers(servers, GEMINI_WANTED);
        assert.strictEqual(step.changed, true);
        assert.deepStrictEqual(servers[SERVER_KEY], GEMINI_WANTED);
    });

    test('an entry already at the wanted endpoint, in either field, is left alone', () => {
        for (const present of [{ httpUrl: NEW, timeout: 630_000 }, { type: 'http', url: NEW, timeout: 630_000 }]) {
            const servers: Record<string, unknown> = { [SERVER_KEY]: { ...present } };
            const step = migrateServers(servers, GEMINI_WANTED);
            assert.strictEqual(step.changed, false, JSON.stringify(present));
            assert.deepStrictEqual(servers[SERVER_KEY], present);
        }
    });

    test('an entry in the wanted field at the old port moves, as before', () => {
        const servers: Record<string, unknown> = { [SERVER_KEY]: { httpUrl: OLD, timeout: 630_000 } };
        assert.strictEqual(migrateServers(servers, GEMINI_WANTED).changed, true);
        assert.deepStrictEqual(servers[SERVER_KEY], GEMINI_WANTED);
    });
});

/** What Kilo Code is given for the new port. */
const KILO_WANTED: MCPServerConfig = { type: 'remote', url: NEW, enabled: true, oauth: false, timeout: 630_000 };
/** What Roo Code, Cline and Antigravity are given for the new port. */
const ROO_WANTED: MCPServerConfig = { autoApprove: [], disabled: false, timeout: 180, type: 'streamableHttp', url: NEW };

/** Migrate a table holding `present` under our key; the entry it leaves there, as written to the file. */
function migratedText(present: unknown, wanted: MCPServerConfig, others: Record<string, unknown> = {}): string {
    const servers: Record<string, unknown> = { ...others, [SERVER_KEY]: present };
    migrateServers(servers, wanted);
    return JSON.stringify(servers[SERVER_KEY]);
}

suite('agent configuration: a server switched off in the agent stays off when only the endpoint moved', () => {
    test('a Kilo Code entry with enabled false keeps it at the new port', () => {
        const servers: Record<string, unknown> = { [SERVER_KEY]: { type: 'remote', url: OLD, enabled: false, oauth: false, timeout: 630_000 } };
        const step = migrateServers(servers, KILO_WANTED);
        assert.strictEqual(step.changed, true);
        assert.strictEqual(step.reported, false);
        assert.strictEqual(JSON.stringify(servers[SERVER_KEY]), JSON.stringify({ ...KILO_WANTED, enabled: false }));
    });

    test('a Roo Code or Cline entry with disabled true keeps it, and its autoApprove list as before', () => {
        const servers: Record<string, unknown> = { [SERVER_KEY]: { autoApprove: ['a'], disabled: true, timeout: 10, type: 'streamableHttp', url: OLD, extra: 1 } };
        const step = migrateServers(servers, ROO_WANTED);
        assert.strictEqual(step.changed, true);
        assert.strictEqual(JSON.stringify(servers[SERVER_KEY]), JSON.stringify({ ...ROO_WANTED, autoApprove: ['a'], disabled: true }));
    });

    test('an endpoint move through the mcp-remote argument keeps nothing the shape has no field for', () => {
        const wanted: MCPServerConfig = { command: 'npx', args: ['-y', 'mcp-remote', NEW] };
        const present = { command: 'npx', args: ['-y', 'mcp-remote', OLD], disabled: true, enabled: false };
        assert.strictEqual(migratedText(present, wanted), JSON.stringify(wanted));
    });

    test('every other state is written as before', () => {
        const cases: Array<{ name: string; present: unknown; wanted: MCPServerConfig; others?: Record<string, unknown>; expected: MCPServerConfig }> = [
            { name: 'Roo without disabled', present: { type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Roo with disabled false', present: { disabled: false, type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Kilo without enabled', present: { type: 'remote', url: OLD }, wanted: KILO_WANTED, expected: KILO_WANTED },
            { name: 'Kilo with enabled true', present: { type: 'remote', url: OLD, enabled: true }, wanted: KILO_WANTED, expected: KILO_WANTED },
            { name: 'Kilo with the other key', present: { type: 'remote', url: OLD, disabled: true }, wanted: KILO_WANTED, expected: KILO_WANTED },
            { name: 'Roo with the other key', present: { type: 'streamableHttp', url: OLD, enabled: false }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Cursor (neither key) with disabled', present: { url: OLD, disabled: true }, wanted: { url: NEW }, expected: { url: NEW } },
            { name: 'Claude Code (neither key) with enabled', present: { type: 'http', url: OLD, enabled: false }, wanted: { type: 'http', url: NEW }, expected: { type: 'http', url: NEW } },
            { name: 'Roo with a disabled that is no boolean', present: { disabled: 'yes', type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Kilo with an enabled that is no boolean', present: { type: 'remote', url: OLD, enabled: null }, wanted: KILO_WANTED, expected: KILO_WANTED },
            { name: 'Roo on SSE at another port', present: { disabled: true, type: 'sse', url: 'http://localhost:3001/sse' }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Roo with an /sse URL at another port', present: { disabled: true, type: 'streamableHttp', url: 'http://localhost:3001/sse' }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Roo on another transport', present: { disabled: true, type: 'stdio', url: OLD }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Kilo on another transport', present: { type: 'local', url: OLD, enabled: false }, wanted: KILO_WANTED, expected: KILO_WANTED },
            {
                name: 'Roo, disabled at the old port, with a second entry at the new port that is removed',
                present: { disabled: true, type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED,
                others: { 'by hand': { type: 'streamableHttp', url: NEW } }, expected: ROO_WANTED,
            },
            {
                name: 'Roo, disabled at the old port, with an enabled entry of its own name at the old port too',
                present: { disabled: true, type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED,
                others: { manual: { type: 'streamableHttp', url: OLD, disabled: false } }, expected: ROO_WANTED,
            },
            {
                name: 'Roo, disabled at the old port, with a disabled entry of its own name at the old port too',
                present: { disabled: true, type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED,
                others: { manual: { type: 'streamableHttp', url: OLD, disabled: true } }, expected: ROO_WANTED,
            },
            {
                name: 'Kilo, disabled, with a local mcp-remote bridge at the old port in its command array (j2-2a)',
                present: { type: 'remote', url: OLD, enabled: false }, wanted: KILO_WANTED,
                others: { manual: { type: 'local', command: ['npx', '-y', 'mcp-remote', OLD] } }, expected: KILO_WANTED,
            },
            {
                name: 'Antigravity, disabled, with an alias in the serverUrl form at the old port (d1)',
                present: { disabled: true, type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED,
                others: { manual: { serverUrl: OLD } }, expected: ROO_WANTED,
            },
            {
                name: 'Kilo, disabled, with an alias at the old port spelt /MCP (j2-2b)',
                present: { type: 'remote', url: OLD, enabled: false }, wanted: KILO_WANTED,
                others: { manual: { type: 'remote', url: 'http://LOCALHOST:3001/MCP', enabled: true } }, expected: KILO_WANTED,
            },
            {
                name: 'Roo, disabled, with a stdio alias whose command is one string naming 127.0.0.1 at the old port',
                present: { disabled: true, type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED,
                others: { manual: { type: 'stdio', command: 'npx -y mcp-remote http://127.0.0.1:3001/mcp' } }, expected: ROO_WANTED,
            },
            {
                name: 'Cline, disabled, with a stdio alias passing the old endpoint as --url=',
                present: { disabled: true, type: 'streamableHttp', url: OLD }, wanted: ROO_WANTED,
                others: { manual: { type: 'stdio', command: 'npx', args: ['-y', 'some-bridge', '--url=http://localhost:3001/mcp'] } }, expected: ROO_WANTED,
            },
            { name: 'Roo, disabled, at an old URL without a scheme', present: { disabled: true, type: 'streamableHttp', url: 'localhost:3001/mcp' }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Kilo at the SSE route with a trailing slash', present: { type: 'remote', url: 'http://localhost:3001/sse/', enabled: false }, wanted: KILO_WANTED, expected: KILO_WANTED },
            { name: 'Kilo at the SSE route with a query', present: { type: 'remote', url: 'http://localhost:3001/sse?x=1', enabled: false }, wanted: KILO_WANTED, expected: KILO_WANTED },
            { name: 'Cline with the transportType sse selector', present: { transportType: 'sse', url: OLD, disabled: true }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Cline with type and a transportType sse selector', present: { type: 'streamableHttp', transportType: 'sse', url: OLD, disabled: true }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Cline with a URL only (SSE by default)', present: { url: OLD, disabled: true }, wanted: ROO_WANTED, expected: ROO_WANTED },
            { name: 'Kilo without a type', present: { url: OLD, enabled: false }, wanted: KILO_WANTED, expected: KILO_WANTED },
            {
                name: 'Roo, disabled under the pre-rename key at the old port',
                present: undefined, wanted: ROO_WANTED,
                others: { [LEGACY_SERVER_KEY]: { disabled: true, type: 'streamableHttp', url: OLD } }, expected: ROO_WANTED,
            },
        ];
        const wrong: string[] = [];
        for (const { name, present, wanted, others, expected } of cases) {
            const servers: Record<string, unknown> = { ...(others ?? {}) };
            if (present !== undefined) {
                servers[SERVER_KEY] = present;
            }
            const changed = migrateServers(servers, wanted).changed;
            if (!changed || JSON.stringify(servers[SERVER_KEY]) !== JSON.stringify(expected)) {
                wrong.push(`${name}: ${JSON.stringify(servers[SERVER_KEY])}`);
            }
        }
        assert.deepStrictEqual(wrong, []);
    });

    test('both keys present: our disabled entry at the old port wins and comes back on, as before', () => {
        const servers: Record<string, unknown> = {
            [LEGACY_SERVER_KEY]: { type: 'streamableHttp', url: NEW },
            [SERVER_KEY]: { disabled: true, type: 'streamableHttp', url: OLD },
        };
        migrateServers(servers, ROO_WANTED);
        assert.strictEqual(JSON.stringify(servers), JSON.stringify({ [SERVER_KEY]: ROO_WANTED }));
    });

    test('an entry already at the new endpoint keeps its setting and is not changed', () => {
        for (const [present, wanted] of [
            [{ autoApprove: [], disabled: true, timeout: 180, type: 'streamableHttp', url: NEW }, ROO_WANTED],
            [{ type: 'remote', url: NEW, enabled: false }, KILO_WANTED],
        ] as const) {
            const servers: Record<string, unknown> = { [SERVER_KEY]: { ...present } };
            assert.strictEqual(migrateServers(servers, wanted).changed, false, JSON.stringify(present));
            assert.deepStrictEqual(servers[SERVER_KEY], present);
        }
    });
});

suite('agent configuration: comments only where the agent reads them (m08-7)', () => {
    const strictAgent: JsonAgentInfo = { id: 'cline', name: 'cline', displayName: 'Cline', configPath: '/nonexistent/c.json', configFormat: 'json', mcpServerFieldName: 'mcpServers', readsComments: false };
    const commentAgent: JsonAgentInfo = { ...strictAgent, id: 'kilo', name: 'kilo', mcpServerFieldName: 'mcp', readsComments: true };
    const { readsComments: _unsaid, ...unsaidAgent } = { ...strictAgent, id: 'cursor', name: 'cursor', displayName: 'Cursor' };

    test('a commented file registers the server only for an agent that reads comments', () => {
        assert.strictEqual(agentConfigHasServer(strictAgent, `{ "mcpServers": { "${SERVER_KEY}": {} }, // c\n}`), false);
        assert.strictEqual(agentConfigHasServer(commentAgent, `{ "mcp": { "${SERVER_KEY}": {} }, // c\n}`), true);
        assert.strictEqual(agentConfigHasServer(strictAgent, `{ "mcpServers": { "${SERVER_KEY}": {} } }`), true);
    });

    test('an agent whose file is not marked strict reads comments, as before the change', () => {
        assert.strictEqual(agentConfigHasServer(unsaidAgent, `{ "mcpServers": { "${SERVER_KEY}": {} }, // c\n}`), true);
    });
});
