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
 * The knowledge of a workspace folder in the window: which Problems entries
 * belong to a folder's units, so that a build clears its earlier findings;
 * and the text of the notification of a build whose `.cmsis` is a link,
 * built from the build's own result.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { buildWorkspaceIndex } from '../core/knowledge/indexer';
import { builtNotice, isUnitFileIn } from '../workspaceKnowledge';

suite('Workspace knowledge in the window', () => {
    test('a Problems entry is a unit\'s of the folder also when Windows spells the drive letter in lower case; the home folder\'s workspaces are not', () => {
        const units = path.win32.join('C:\\Users\\a', '.cmsis', 'kb');
        assert.deepStrictEqual([
            isUnitFileIn(units, 'c:\\Users\\a\\.cmsis\\kb\\x.md', path.win32),
            isUnitFileIn(units, 'C:\\Users\\a\\.cmsis\\kb\\sub\\y.md', path.win32),
            isUnitFileIn(units, 'c:\\users\\a\\project\\.cmsis\\kb\\x.md', path.win32),
            isUnitFileIn(units, 'c:\\Users\\a\\.cmsis\\kb-old\\x.md', path.win32),
        ], [true, true, false, false]);
        assert.deepStrictEqual([
            isUnitFileIn('/home/a/.cmsis/kb', '/home/a/.cmsis/kb/x.md', path.posix),
            isUnitFileIn('/home/a/.cmsis/kb', '/home/a/.CMSIS/kb/x.md', path.posix),
            isUnitFileIn('/home/a/.cmsis/kb', '/home/a/project/.cmsis/kb/x.md', path.posix),
        ], [true, false, false]);
    });

    test('the units folder itself is the folder\'s: the error of a folder that could not be read goes with the next good build', () => {
        assert.deepStrictEqual([
            isUnitFileIn('/home/a/.cmsis/kb', '/home/a/.cmsis/kb', path.posix),
            isUnitFileIn('/home/a/.cmsis/kb', '/home/a/.cmsis/kb/sub', path.posix),
            isUnitFileIn(path.win32.join('C:\\Users\\a', '.cmsis', 'kb'), 'c:\\Users\\a\\.cmsis\\kb', path.win32),
            isUnitFileIn('/home/a/.cmsis/kb', '/home/a/.cmsis', path.posix),
        ], [true, true, true, false]);
    });
});

const FIXTURE_UNITS = path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'knowledge', 'workspace', '.cmsis', 'kb');

interface Folder {
    root: string;
    name: string;
    user: boolean;
}

/** The text of the notification of one build of the folder: the build's result through the function the window shows. */
async function noticeOf(folder: Folder, home: string | undefined): Promise<string[]> {
    const result = buildWorkspaceIndex(folder.root, { builderVersion: '0' });
    assert.strictEqual(result.written, true);
    return [builtNotice(folder, home, result)];
}

suite('Workspace knowledge: the notification of a build', () => {
    let top: string;

    setup(function () {
        if (process.platform === 'win32') {
            this.skip();
        }
        top = fs.mkdtempSync(path.join(os.tmpdir(), 'cda-ws-notice-'));
    });

    teardown(() => {
        if (top) {
            fs.rmSync(top, { recursive: true, force: true });
        }
    });

    test('a real .cmsis: today\'s text', async () => {
        const root = path.join(top, 'proj');
        fs.cpSync(FIXTURE_UNITS, path.join(root, '.cmsis', 'kb'), { recursive: true });
        const shown = await noticeOf({ root, name: 'proj', user: false }, undefined);
        assert.strictEqual(shown.length, 1, shown.join('\n'));
        assert.match(shown[0], /^CMSIS Developer Assistant: built the knowledge index of proj: \d+ units?(, \d+ warnings?)?\.$/);
    });

    test('a .cmsis linked out of the folder: the real place, as plain text even where its name looks like a link', async () => {
        const root = path.join(top, 'proj');
        const shared = path.join(top, 'shared', '[notes](file:readme)', '.cmsis');
        fs.mkdirSync(root, { recursive: true });
        fs.cpSync(FIXTURE_UNITS, path.join(shared, 'kb'), { recursive: true });
        fs.symlinkSync(shared, path.join(root, '.cmsis'));
        const shown = await noticeOf({ root, name: 'proj', user: false }, undefined);
        assert.strictEqual(shown.length, 1, shown.join('\n'));
        const real = path.join(fs.realpathSync.native(shared), 'knowledge.db').replace(/\[/g, '%5B').replace(/\]/g, '%5D');
        assert.match(shown[0], /^CMSIS Developer Assistant: built the knowledge index of proj: \d+ units?(, \d+ warnings?)?\. /);
        assert.ok(shown[0].endsWith(` Its .cmsis folder is a link: the index lies in ${real}.`), shown[0]);
        assert.ok(!shown[0].includes('[notes]'), shown[0]);
    });

    test('a .cmsis link that stays in the folder: today\'s text', async () => {
        const root = path.join(top, 'proj');
        fs.cpSync(FIXTURE_UNITS, path.join(root, 'cache', 'kb'), { recursive: true });
        fs.symlinkSync(path.join(root, 'cache'), path.join(root, '.cmsis'));
        const shown = await noticeOf({ root, name: 'proj', user: false }, undefined);
        assert.strictEqual(shown.length, 1, shown.join('\n'));
        assert.match(shown[0], /^CMSIS Developer Assistant: built the knowledge index of proj: \d+ units?(, \d+ warnings?)?\.$/);
    });

    test('the home folder under another name, its .cmsis a link: the user\'s own set-up, today\'s text', async () => {
        const home = path.join(top, 'home');
        const shared = path.join(top, 'dotfiles', '.cmsis');
        fs.mkdirSync(home, { recursive: true });
        fs.cpSync(FIXTURE_UNITS, path.join(shared, 'kb'), { recursive: true });
        fs.symlinkSync(shared, path.join(home, '.cmsis'));
        const alias = path.join(top, 'home-alias');
        fs.symlinkSync(home, alias);
        const shown = await noticeOf({ root: alias, name: 'home', user: false }, home);
        assert.strictEqual(shown.length, 1, shown.join('\n'));
        assert.ok(!shown[0].includes('Its .cmsis folder is a link'), shown[0]);
    });
});
