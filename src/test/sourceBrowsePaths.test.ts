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
 * Which paths the source tools may look at on disk: on Windows a path on a
 * network share contacts its server, so it is decided from the text alone.
 */

import * as assert from 'assert';
import { mayProbe, networkShareOf } from '../core/sourceBrowse/filePaths';

suite('Source browsing: paths on a network share', () => {
    test('on Windows a path on a network share is probed only when the project already uses that share', () => {
        // Windows paths, decided on any platform: no file system is touched.
        assert.strictEqual(networkShareOf('\\\\Host\\Share\\src\\x.c', 'win32'), '\\\\host\\share');
        assert.strictEqual(networkShareOf('//host/share/src/x.c', 'win32'), '\\\\host\\share');
        assert.strictEqual(networkShareOf('\\\\host\\share', 'win32'), '\\\\host\\share');
        assert.strictEqual(networkShareOf('\\\\host', 'win32'), '\\\\host');
        assert.strictEqual(networkShareOf('\\\\?\\UNC\\host\\share\\x.c', 'win32'), '\\\\host\\share');
        assert.strictEqual(networkShareOf('\\\\.\\UNC\\host\\share\\x.c', 'win32'), '\\\\host\\share');
        // The rest of the device namespace may reach a server: it is no local path.
        assert.strictEqual(mayProbe('\\\\?\\GLOBALROOT\\Device\\Mup\\host\\share\\x.c', [], 'win32'), false);
        assert.strictEqual(mayProbe('\\\\.\\pipe\\name', [], 'win32'), false);
        assert.strictEqual(mayProbe('\\\\?\\GLOBALROOT\\Device\\Mup\\other\\x.c', ['\\\\?\\GLOBALROOT\\Device\\Mup\\host\\share\\u.c'], 'win32'), false,
            'no project place opens the device namespace for another path');
        assert.strictEqual(mayProbe('\\\\?\\Volume{0d1c}\\x.c', [], 'win32'), false);
        assert.strictEqual(networkShareOf('\\\\.host\\share\\x.c', 'win32'), '\\\\.host\\share', 'a server whose name begins with a dot');
        for (const local of ['C:\\work\\x.c', 'c:/work/x.c', '\\\\?\\C:\\work\\x.c', '\\\\.\\C:\\work\\x.c', 'src\\x.c', '\\work\\x.c', 'x.c']) {
            assert.strictEqual(networkShareOf(local, 'win32'), undefined, local);
        }
        // On macOS and Linux no path is a network path: '\\host\share' is a relative name there, '//host' a local folder.
        for (const platform of ['darwin', 'linux'] as const) {
            for (const posix of ['//host/share/x.c', '\\\\host\\share\\x.c', '/work/x.c', 'x.c']) {
                assert.strictEqual(networkShareOf(posix, platform), undefined, `${platform}: ${posix}`);
                assert.strictEqual(mayProbe(posix, [], platform), true, `${platform}: ${posix}`);
            }
        }

        const places = ['C:\\work\\blinky', '\\\\nas\\packs\\ARM', '\\\\build\\libs\\drv.c'];
        assert.strictEqual(mayProbe('C:\\elsewhere\\x.c', places, 'win32'), true, 'a local path, as before');
        assert.strictEqual(mayProbe('\\\\NAS\\Packs\\Keil\\x.h', places, 'win32'), true, 'the share of the pack root');
        assert.strictEqual(mayProbe('//build/libs/inc/drv.h', places, 'win32'), true, 'the share of a unit');
        assert.strictEqual(mayProbe('\\\\attacker\\share\\x.c', places, 'win32'), false);
        assert.strictEqual(mayProbe('\\\\nas\\other\\x.c', places, 'win32'), false, 'another share of a known host');
        assert.strictEqual(mayProbe('\\\\?\\UNC\\attacker\\share\\x.c', places, 'win32'), false);
        assert.strictEqual(mayProbe('\\\\attacker\\share\\x.c', [], 'win32'), false);
    });
});
