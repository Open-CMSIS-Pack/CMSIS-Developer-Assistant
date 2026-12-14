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
 * The arm.com resolver against trimmed copies of real documentation-service
 * responses (fixtures/packdocs/arm), the direct-PDF resolver, the download
 * guard rails, and resolveDocument — all through an injected fetch.
 */

import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { armDocApiUrl, armDocId, armDocUrl, parseArmDocId, parseArmDocUrl } from '../core/packDocs/armDocs';
import { silentLog } from '../core/packDocs/host';
import { PageStore } from '../core/packDocs/pageStore';
import { DocRef } from '../core/packDocs/pdscBooks';
import { FetchFn, ResolveContext, armResolver, blockedHostReason, directPdfResolver, downloadPdf, htmlOnlyOutcome, resolveDocument, singlePdfExtension } from '../core/packDocs/webFetch';

const FIXTURES = path.join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'packdocs');
const ARM = path.join(FIXTURES, 'arm');
const API = 'https://documentation-service.arm.com/documentation';
const PDF_BYTES = fs.readFileSync(path.join(FIXTURES, 'test-rm.pdf'));

type Route = (init?: RequestInit) => Response;

export function fakeFetch(routes: Record<string, Route>): { fn: FetchFn; calls: { url: string; init?: RequestInit }[] } {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fn: FetchFn = async (url, init) => {
        calls.push({ url, init });
        const key = url.includes('?') ? url.slice(0, url.indexOf('?')) : url;
        const route = routes[url] ?? routes[key];
        return route ? route(init) : new Response('{"status":404}', { status: 404, headers: { 'content-type': 'application/json' } });
    };
    return { fn, calls };
}

export function json(file: string): Route {
    const body = fs.readFileSync(path.join(ARM, file), 'utf-8');
    return () => new Response(body, { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' } });
}

export function pdf(bytes: Buffer = PDF_BYTES, name = 'doc.pdf'): Route {
    return (init) => new Response(init?.method === 'HEAD' ? null : new Uint8Array(bytes), {
        status: 200,
        headers: { 'content-type': 'application/pdf', 'content-length': String(bytes.length), 'content-disposition': `attachment; filename="${name}"` },
    });
}

export const ARM_ROUTES: Record<string, Route> = {
    [`${API}/ddi0553/latest`]: json('ddi0553-latest.json'),
    'https://documentation-service.arm.com/static/699eb70d77ad5021756604d8': pdf(PDF_BYTES, 'DDI0553B_z_armv8m_arm.pdf'),
    // A synthetic document with SVG resources only (no PDF) — the shape of an HTML-only publication.
    [`${API}/ddi0000/latest`]: json('html-only.json'),
    [`${API}/ddi0439/latest`]: json('ddi0439-latest.json'),
    [`${API}/ddi0439/versions`]: json('ddi0439-versions.json'),
    'https://documentation-service.arm.com/static/688210cfda264e793aeebf52': pdf(PDF_BYTES, 'DDI0439B_ERRATA_01.pdf'),
    [`${API}/ddi0439/b`]: () => new Response(JSON.stringify({
        document: 'ddi0439', version: 'b', versionLabel: 'r0p0', title: 'Cortex-M4 Technical Reference Manual', metadata: { contentFormat: 'PDFOnly' },
        _links: { resources: [{ href: 'https://documentation-service.arm.com/static/000000000000000000000439?token=', name: 'DDI0439B_cortex_m4_r0p0_trm.pdf', extension: 'pdf', contentType: 'application/pdf' }] },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
    'https://documentation-service.arm.com/static/000000000000000000000439': pdf(PDF_BYTES, 'DDI0439B_cortex_m4_r0p0_trm.pdf'),
};

function ctx(fn: FetchFn, extra: Partial<ResolveContext> = {}): ResolveContext {
    return { fetchFn: fn, userAgent: 'cmsis-pack-docs/test', log: silentLog, timeoutMs: 5000, maxBytes: 1 << 20, ...extra };
}

function armDoc(docId: string, version = 'latest'): DocRef {
    const arm = { docId, version };
    return { id: armDocId(arm), title: `Arm document ${docId}`, scope: 'arm', source: 'web', url: armDocUrl(arm), arm, cached: false, indexed: false };
}

function webDoc(url: string): DocRef {
    return { id: 'web/example-com/abc', title: 'x.pdf', scope: 'unlisted', source: 'web', url, cached: false, indexed: false };
}

suite('armDocs ids and URLs', () => {
    test('parseArmDocUrl understands every arm.com form a pdsc uses', () => {
        assert.deepStrictEqual(parseArmDocUrl('https://developer.arm.com/documentation/dui0646/latest'), { docId: 'dui0646', version: 'latest' });
        assert.deepStrictEqual(parseArmDocUrl('https://developer.arm.com/documentation/100235/latest/'), { docId: '100235', version: 'latest' });
        assert.deepStrictEqual(parseArmDocUrl('https://developer.arm.com/documentation/101273'), { docId: '101273', version: 'latest' });
        assert.deepStrictEqual(parseArmDocUrl('https://developer.arm.com/documentation/ddi0403/ee/'), { docId: 'ddi0403', version: 'ee' });
        assert.deepStrictEqual(parseArmDocUrl('https://developer.arm.com/documentation/DDI0489/f/preface?lang=en'), { docId: 'ddi0489', version: 'f' });
        assert.deepStrictEqual(parseArmDocUrl('https://developer.arm.com/documentation/100230/0100/introduction'), { docId: '100230', version: '0100' });
        assert.deepStrictEqual(parseArmDocUrl('https://support.arm.com/documentation/ddi0553/latest'), { docId: 'ddi0553', version: 'latest' });
        assert.deepStrictEqual(parseArmDocUrl('https://documentation-service.arm.com/documentation/ihi0031/h'), { docId: 'ihi0031', version: 'h' });
        assert.deepStrictEqual(parseArmDocUrl('http://infocenter.arm.com/help/topic/com.arm.doc.ddi0433c/index.html'), { docId: 'ddi0433', version: 'c' });
        assert.deepStrictEqual(parseArmDocUrl('http://infocenter.arm.com/help/topic/com.arm.doc.dui0646b/index.html'), { docId: 'dui0646', version: 'b' });
        assert.deepStrictEqual(parseArmDocUrl('http://infocenter.arm.com/help/topic/com.arm.doc.100511_0401_10_en/index.html'), { docId: '100511', version: '0401' });
        assert.strictEqual(parseArmDocUrl('https://developer.arm.com/documentation/??'), undefined);
        assert.strictEqual(parseArmDocUrl('https://developer.arm.com/tools-and-software/open-source-software/arm-platforms-software/arm-ecosystem-fvps'), undefined);
        assert.strictEqual(parseArmDocUrl('https://www.st.com/resource/en/datasheet/stm32f756bg.pdf'), undefined);
        assert.strictEqual(parseArmDocUrl('not a url'), undefined);
    });

    test('ids, API and page URLs round-trip', () => {
        const ref = { docId: 'ddi0553', version: 'latest' };
        assert.strictEqual(armDocId(ref), 'arm/ddi0553-latest');
        assert.strictEqual(armDocUrl(ref), 'https://developer.arm.com/documentation/ddi0553/latest');
        assert.strictEqual(armDocApiUrl(ref), 'https://documentation-service.arm.com/documentation/ddi0553/latest');
        assert.deepStrictEqual(parseArmDocUrl(armDocUrl(ref)), ref);
        assert.deepStrictEqual(parseArmDocId('arm/ddi0553-latest'), ref);
        assert.deepStrictEqual(parseArmDocId('DDI0553'), ref);
        assert.deepStrictEqual(parseArmDocId('ddi0439-b'), { docId: 'ddi0439', version: 'b' });
        assert.deepStrictEqual(parseArmDocId('100230'), { docId: '100230', version: 'latest' });
        assert.strictEqual(parseArmDocId('stm32f7xx-dfp/test-rm'), undefined);
        assert.strictEqual(parseArmDocId('rm0456'), undefined);
    });
});

suite('webFetch resolvers', () => {
    test('arm.com: picks the PDF resource, strips the token, reports version and edition, sends the user agent', async () => {
        const { fn, calls } = fakeFetch(ARM_ROUTES);
        const r = await armResolver.resolve(armDoc('ddi0553'), ctx(fn));
        assert.ok(!('error' in r));
        assert.strictEqual(r.kind, 'pdf');
        assert.strictEqual(r.downloadUrl, 'https://documentation-service.arm.com/static/699eb70d77ad5021756604d8');
        assert.strictEqual(r.filename, 'DDI0553B_z_armv8m_arm.pdf');
        assert.strictEqual(r.title, 'Armv8-M Architecture Reference Manual');
        assert.strictEqual(r.version, 'bz');
        assert.strictEqual(r.versionLabel, 'B.z');
        assert.strictEqual(r.contentFormat, 'PDFOnly');
        assert.strictEqual(r.alternatives, undefined);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].url, `${API}/ddi0553/latest`);
        assert.strictEqual((calls[0].init?.headers as Record<string, string>)['User-Agent'], 'cmsis-pack-docs/test');
    });

    test('arm.com: a document with SVG resources only is HTML', async () => {
        const { fn } = fakeFetch(ARM_ROUTES);
        const r = await armResolver.resolve(armDoc('ddi0000'), ctx(fn));
        assert.ok(!('error' in r));
        assert.strictEqual(r.kind, 'html');
        assert.strictEqual(r.contentFormat, 'HTMLPDF');
        assert.strictEqual(r.versionLabel, 'r1p2');
        assert.strictEqual(r.docJsonUrl, `${API}/ddi0000/latest`);
    });

    test('arm.com: an errata edition lists the other editions; unknown ids are reported with the versions URL', async () => {
        const { fn, calls } = fakeFetch(ARM_ROUTES);
        const r = await armResolver.resolve(armDoc('ddi0439'), ctx(fn));
        assert.ok(!('error' in r));
        assert.strictEqual(r.versionLabel, 'r0p0 Errata 01');
        assert.deepStrictEqual(r.alternatives, [{ version: 'b', versionLabel: 'r0p0' }]);
        assert.strictEqual(calls.length, 2);
        const missing = await armResolver.resolve(armDoc('ddi9999'), ctx(fn));
        assert.ok('error' in missing);
        assert.match(missing.error, /arm\.com has no document ddi9999\/latest .*documentation\/ddi9999\/versions/);
        const down = await armResolver.resolve(armDoc('ddi0553'), ctx(async () => { throw new Error('ECONNRESET'); }));
        assert.ok('error' in down && /did not answer.*ECONNRESET/.test(down.error));
    });

    test('direct: content type, sniffed %PDF- bodies, web pages and oversize files', async () => {
        const html: Route = () => new Response('<html><body>login</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
        const octet: Route = (init) => new Response(init?.method === 'HEAD' ? null : new Uint8Array(PDF_BYTES), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
        const big: Route = () => new Response(null, { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(5 << 20) } });
        const noHead: Route = (init) => init?.method === 'HEAD'
            ? new Response(null, { status: 405 })
            : new Response(new Uint8Array(PDF_BYTES), { status: 200, headers: { 'content-type': 'application/pdf' } });
        const { fn } = fakeFetch({ 'https://x/a.pdf': pdf(), 'https://x/page': html, 'https://x/b.pdf': octet, 'https://x/big.pdf': big, 'https://x/c.pdf': noHead });
        const c = ctx(fn);
        const a = await directPdfResolver.resolve(webDoc('https://x/a.pdf'), c);
        assert.ok(!('error' in a) && a.kind === 'pdf' && a.downloadUrl === 'https://x/a.pdf' && a.filename === 'a.pdf');
        const p = await directPdfResolver.resolve(webDoc('https://x/page'), c);
        assert.ok('error' in p && /is a web page, not a PDF/.test(p.error));
        const b = await directPdfResolver.resolve(webDoc('https://x/b.pdf'), c);
        assert.ok(!('error' in b) && b.kind === 'pdf', 'octet-stream with a %PDF- body is accepted');
        const g = await directPdfResolver.resolve(webDoc('https://x/big.pdf'), c);
        assert.ok('error' in g && /above the maxPdfMb limit/.test(g.error));
        const h = await directPdfResolver.resolve(webDoc('https://x/c.pdf'), c);
        assert.ok(!('error' in h) && h.kind === 'pdf', 'HEAD 405 falls back to a ranged GET');
        const missing = await directPdfResolver.resolve(webDoc('https://x/nope.pdf'), c);
        assert.ok('error' in missing && /HTTP 404/.test(missing.error));
    });

    test('direct: a server that ignores Range is not read past the first bytes, and its size is checked', async () => {
        // HEAD refused; the GET sends the whole 2 MB body with status 200.
        let pulled = 0;
        const whole = (lengthHeader: boolean): Route => (init) => {
            if (init?.method === 'HEAD') { return new Response(null, { status: 405 }); }
            const stream = new ReadableStream<Uint8Array>({
                pull(controller) {
                    if (pulled >= 2 << 20) { controller.close(); return; }
                    const chunk = Buffer.alloc(64 * 1024, 0x41);
                    if (pulled === 0) { PDF_BYTES.copy(chunk, 0, 0, 5); }
                    pulled += chunk.length;
                    controller.enqueue(new Uint8Array(chunk));
                },
            });
            return new Response(stream, { status: 200, headers: { 'content-type': 'application/pdf', ...(lengthHeader ? { 'content-length': String(2 << 20) } : {}) } });
        };
        const { fn } = fakeFetch({ 'https://x/sized.pdf': whole(true), 'https://x/unsized.pdf': whole(false) });
        const sized = await directPdfResolver.resolve(webDoc('https://x/sized.pdf'), ctx(fn, { maxBytes: 1024 }));
        assert.ok('error' in sized && /above the maxPdfMb limit/.test(sized.error), 'a full answer above the limit is refused by its length');
        pulled = 0;
        const unsized = await directPdfResolver.resolve(webDoc('https://x/unsized.pdf'), ctx(fn, { maxBytes: 1024 }));
        assert.ok(!('error' in unsized) && unsized.kind === 'pdf', 'the first bytes decide; the download checks the size');
        assert.ok(pulled <= 256 * 1024, `only the first chunks were read (${pulled} bytes)`);
        const ranged: Route = (init) => init?.method === 'HEAD'
            ? new Response(null, { status: 405 })
            : new Response(new Uint8Array(PDF_BYTES.subarray(0, 1024)), { status: 206, headers: { 'content-type': 'application/pdf', 'content-range': `bytes 0-1023/${5 << 20}` } });
        const { fn: fn2 } = fakeFetch({ 'https://x/ranged.pdf': ranged });
        const big = await directPdfResolver.resolve(webDoc('https://x/ranged.pdf'), ctx(fn2));
        assert.ok('error' in big && /5 MB, above the maxPdfMb limit/.test(big.error), 'the total of a Content-Range counts');
    });

    test('direct: a book named ….pdf.pdf that answers 404 is tried once with one .pdf', async () => {
        // Keil::STM32F4xx_DFP 3.1.1 names its datasheet https://www.st.com/resource/en/datasheet/stm32f427vg.pdf.pdf.
        assert.strictEqual(singlePdfExtension('https://x/datasheet/stm32f427vg.pdf.pdf'), 'https://x/datasheet/stm32f427vg.pdf');
        assert.strictEqual(singlePdfExtension('https://x/a.PDF.pdf?v=2'), 'https://x/a.PDF?v=2');
        assert.strictEqual(singlePdfExtension('https://x/a.pdf'), undefined);
        assert.strictEqual(singlePdfExtension('not a url'), undefined);
        const { fn, calls } = fakeFetch({ 'https://x/datasheet/stm32f427vg.pdf': pdf() });
        const fixed = await directPdfResolver.resolve(webDoc('https://x/datasheet/stm32f427vg.pdf.pdf'), ctx(fn));
        assert.ok(!('error' in fixed) && fixed.downloadUrl === 'https://x/datasheet/stm32f427vg.pdf' && fixed.filename === 'stm32f427vg.pdf', JSON.stringify(fixed));
        assert.ok(calls.some((call) => call.url === 'https://x/datasheet/stm32f427vg.pdf.pdf'), 'the pack\'s URL first');
        const both = await directPdfResolver.resolve(webDoc('https://x/gone.pdf.pdf'), ctx(fn));
        assert.ok('error' in both && both.error === 'https://x/gone.pdf.pdf answered HTTP 404', JSON.stringify(both));
    });
});

suite('webFetch private-address guard', () => {
    test('blockedHostReason: loopback, link-local, private, CGNAT, metadata and localhost are refused; public hosts pass', () => {
        const blocked = ['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', 'foo.localhost', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1',
            '169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1', '::1', '[::1]', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:127.0.0.1',
            'metadata.google.internal', 'metadata', 'instance-data'];
        for (const h of blocked) { assert.ok(blockedHostReason(h), `${h} should be blocked`); }
        const allowed = ['172.32.0.1', '172.15.0.1', '100.63.0.1', '100.128.0.1', 'x', 'documentation-service.arm.com', '8.8.8.8', '2606:4700::1', '11.0.0.1', 'localhost.example.com'];
        for (const h of allowed) { assert.strictEqual(blockedHostReason(h), undefined, `${h} should be allowed`); }
    });

    test('direct: a private-address URL is refused before any request is made', async () => {
        const { fn, calls } = fakeFetch({});
        const r = await directPdfResolver.resolve(webDoc('http://127.0.0.1:3001/mcp'), ctx(fn));
        assert.ok('error' in r && /points at a local or private address \(loopback address 127\.0\.0\.0\/8\)/.test(r.error), JSON.stringify(r));
        assert.ok('error' in r && /workspace docs folder/.test(r.error));
        assert.strictEqual(calls.length, 0);
        const meta = await directPdfResolver.resolve(webDoc('http://169.254.169.254/latest/meta-data'), ctx(fn));
        assert.ok('error' in meta && /link-local/.test(meta.error));
        assert.strictEqual(calls.length, 0);
    });

    test('redirects are followed one hop at a time and every target is checked', async () => {
        const redirect = (to: string): Route => () => new Response(null, { status: 302, headers: { location: to } });
        const { fn, calls } = fakeFetch({
            'https://x/bounce.pdf': redirect('http://169.254.169.254/latest/meta-data'),
            'https://x/r.pdf': redirect('/a.pdf'),
            'https://x/a.pdf': pdf(),
            'https://x/loop.pdf': redirect('https://x/loop.pdf'),
        });
        const bounced = await directPdfResolver.resolve(webDoc('https://x/bounce.pdf'), ctx(fn));
        assert.ok('error' in bounced && /169\.254\.169\.254.*link-local/.test(bounced.error), JSON.stringify(bounced));
        assert.strictEqual(calls.length, 1, 'the redirect target was never requested');
        assert.ok(calls.every(c => c.init?.redirect === 'manual'), 'redirects are never delegated to fetch');

        const followed = await directPdfResolver.resolve(webDoc('https://x/r.pdf'), ctx(fn));
        assert.ok(!('error' in followed) && followed.kind === 'pdf', JSON.stringify(followed));

        const looped = await directPdfResolver.resolve(webDoc('https://x/loop.pdf'), ctx(fn));
        assert.ok('error' in looped && /too many redirects/.test(looped.error), JSON.stringify(looped));
    });

    test('allowPrivateHosts lets a loopback fixture through', async () => {
        const { fn } = fakeFetch({ 'http://127.0.0.1:8080/a.pdf': pdf() });
        const r = await directPdfResolver.resolve(webDoc('http://127.0.0.1:8080/a.pdf'), ctx(fn, { allowPrivateHosts: true }));
        assert.ok(!('error' in r) && r.kind === 'pdf', JSON.stringify(r));
    });

    test('downloadPdf refuses a redirect onto a private host and leaves no .part file', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packdocs-dl-guard-'));
        const { fn } = fakeFetch({ 'https://x/bounce.pdf': () => new Response(null, { status: 307, headers: { location: 'http://10.0.0.5/secret.pdf' } }) });
        await assert.rejects(downloadPdf('https://x/bounce.pdf', path.join(dir, 'g.pdf'), ctx(fn)), /download of .* failed: .*private address 10\.0\.0\.0\/8/);
        assert.deepStrictEqual(fs.readdirSync(dir), []);
        await assert.rejects(downloadPdf('http://localhost:3001/x.pdf', path.join(dir, 'h.pdf'), ctx(fn)), /localhost/);
    });
});

suite('webFetch download and resolveDocument', () => {
    test('downloadPdf streams to a .part file, hashes, and refuses non-PDF or oversize bodies', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packdocs-dl-'));
        const html: Route = () => new Response('<html>no</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        const huge: Route = () => new Response(new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3000, 0x20)])), { status: 200, headers: { 'content-type': 'application/pdf' } });
        const { fn } = fakeFetch({ 'https://x/a.pdf': pdf(), 'https://x/page': html, 'https://x/huge.pdf': huge });
        const dest = path.join(dir, 'doc.pdf');
        const got = await downloadPdf('https://x/a.pdf', dest, ctx(fn));
        assert.strictEqual(got.bytes, PDF_BYTES.length);
        assert.strictEqual(got.sha256.length, 64);
        assert.deepStrictEqual(fs.readdirSync(dir), ['doc.pdf'], 'the partial file became the copy');
        await assert.rejects(downloadPdf('https://x/page', path.join(dir, 'b.pdf'), ctx(fn)), /not a PDF \(text\/html\)/);
        assert.deepStrictEqual(fs.readdirSync(dir), ['doc.pdf'], 'no leftover');
        await assert.rejects(downloadPdf('https://x/huge.pdf', path.join(dir, 'c.pdf'), ctx(fn, { maxBytes: 1000 })), /maxPdfMb/);
        await assert.rejects(downloadPdf('https://x/missing.pdf', path.join(dir, 'd.pdf'), ctx(fn)), /HTTP 404/);
    });

    test('a write-stream error rejects the download instead of crashing the host or hanging', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packdocs-dl-err-'));
        const { fn } = fakeFetch({ 'https://x/a.pdf': pdf() });
        // The name of the copy is as long as a name may be: its partial file's name is longer, and the write stream
        // fails when it opens the file, asynchronously.
        const longest = `${'e'.repeat(251)}.pdf`;
        await assert.rejects(downloadPdf('https://x/a.pdf', path.join(dir, longest), ctx(fn)), /download of .* failed: /);
        assert.deepStrictEqual(fs.readdirSync(dir), []);
    });

    test('two downloads of one document at once: a partial file each, both resolve, the copy is whole', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packdocs-dl-two-'));
        const dest = path.join(dir, 'doc.pdf');
        const { fn } = fakeFetch({ 'https://x/a.pdf': pdf() });
        const both = await Promise.all([downloadPdf('https://x/a.pdf', dest, ctx(fn)), downloadPdf('https://x/a.pdf', dest, ctx(fn))]);
        assert.deepStrictEqual(both.map((got) => got.bytes), [PDF_BYTES.length, PDF_BYTES.length]);
        assert.ok(fs.readFileSync(dest).equals(PDF_BYTES));
        assert.deepStrictEqual(fs.readdirSync(dir), ['doc.pdf']);
    });

    test('a second download that starts half way and breaks leaves the first one whole', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'packdocs-dl-late-'));
        const dest = path.join(dir, 'doc.pdf');
        const half = PDF_BYTES.length >> 1;
        const feeds: ReadableStreamDefaultController<Uint8Array>[] = [];
        const slow: Route = () => new Response(new ReadableStream<Uint8Array>({ start: (controller) => { feeds.push(controller); } }),
            { status: 200, headers: { 'content-type': 'application/pdf' } });
        const { fn } = fakeFetch({ 'https://x/slow.pdf': slow });
        const until = async (reached: () => boolean, what: string): Promise<void> => {
            for (let round = 0; round < 400 && !reached(); round++) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            assert.ok(reached(), what);
        };
        const first = downloadPdf('https://x/slow.pdf', dest, ctx(fn));
        await until(() => feeds.length === 1, 'the first download reads');
        feeds[0].enqueue(new Uint8Array(PDF_BYTES.subarray(0, half)));
        await until(() => fs.readdirSync(dir).some((name) => fs.statSync(path.join(dir, name)).size === half), 'its first half is on disk');
        const second = downloadPdf('https://x/slow.pdf', dest, ctx(fn));
        await until(() => feeds.length === 2, 'the second download reads');
        feeds[1].enqueue(new Uint8Array(PDF_BYTES.subarray(0, 16)));
        await new Promise((resolve) => setTimeout(resolve, 30));
        feeds[1].error(new Error('connection reset'));
        await assert.rejects(second, /download of .* failed: connection reset/);
        feeds[0].enqueue(new Uint8Array(PDF_BYTES.subarray(half)));
        feeds[0].close();
        assert.strictEqual((await first).bytes, PDF_BYTES.length);
        assert.ok(fs.readFileSync(dest).equals(PDF_BYTES), 'the copy is the served bytes, without a hole');
        assert.deepStrictEqual(fs.readdirSync(dir), ['doc.pdf']);
    });

    test('resolveDocument says what a web document is and takes its title and edition into the DocRef; nothing is downloaded or kept', async () => {
        const { fn, calls } = fakeFetch(ARM_ROUTES);
        const doc = armDoc('ddi0553');
        const out = await resolveDocument(doc, ctx(fn));
        assert.ok(out.ok, JSON.stringify(out));
        assert.strictEqual(out.resolver, 'arm.com');
        assert.strictEqual(out.resolved.kind, 'pdf');
        assert.strictEqual(out.resolved.downloadUrl, 'https://documentation-service.arm.com/static/699eb70d77ad5021756604d8');
        assert.strictEqual(out.resolved.filename, 'DDI0553B_z_armv8m_arm.pdf');
        assert.strictEqual(doc.revision, 'B.z');
        assert.strictEqual(doc.format, 'pdf');
        assert.strictEqual(doc.title, 'Armv8-M Architecture Reference Manual');
        assert.deepStrictEqual(doc.arm, { docId: 'ddi0553', version: 'latest', resolvedVersion: 'bz', versionLabel: 'B.z' });
        assert.strictEqual(doc.path, undefined, 'no file: the document service downloads');
        assert.strictEqual(doc.cached, false);
        assert.ok(calls.every((call) => !call.url.includes('/static/')), 'the PDF itself was not asked for');

        const html = armDoc('ddi0000');
        const h = await resolveDocument(html, ctx(fn));
        assert.ok(h.ok && h.resolved.kind === 'html', JSON.stringify(h));
        assert.strictEqual(html.format, 'html');
        assert.strictEqual(html.revision, 'r1p2');
        const answer = htmlOnlyOutcome(html, h.resolved, h.resolver);
        assert.strictEqual(answer.error, 'arm/ddi0000-latest is published as HTML on arm.com (HTMLPDF); this version fetches PDFs only');
        assert.strictEqual(answer.resolved, h.resolved, 'the reply names the document and its edition from it');

        const local: DocRef = { id: 'p/x', title: 'x', scope: 'device', source: 'pack', path: '/x.pdf', cached: false, indexed: false };
        assert.deepStrictEqual(await resolveDocument(local, ctx(fn)), { ok: false, error: 'p/x is not a web document' });
    });
});
