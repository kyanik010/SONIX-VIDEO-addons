const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

// Disable boot refresh, cron & EPG during deterministic unit tests
process.env.VAVOO_BOOT_REFRESH = '0';
process.env.VAVOO_SCHEDULE_REFRESH = '0';
process.env.VAVOO_DISABLE_EPG = '1';
process.env.VAVOO_DEBUG = '0';

const {
  app,
  isAllowedVavooUrl,
  isPrivateOrLoopbackIpHost,
  isSameTrustedOrigin,
  sanitizeUpstreamErrorMessage,
  LiveManifestManager,
  closeAddonHttpAgents,
} = require('../dist/addon.js');

function startServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => {
      resolve({ server: srv, port: srv.address().port });
    });
  });
}

function stopServer(srv) {
  srv.closeAllConnections?.();
  return new Promise((resolve) => srv.close(resolve));
}

function toB64Url(s) {
  return Buffer.from(s, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function fetchJson(baseUrl, path) {
  const res = await fetch(`${baseUrl}${path}`);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON response
  }
  return { res, text, json };
}

test('isAllowedVavooUrl allows trusted Vavoo hosts and blocks spoofed, non-HTTP, and private/loopback URLs', () => {
  // Allowed hosts
  assert.equal(isAllowedVavooUrl('https://vavoo.to/play/123456/index.m3u8'), true);
  assert.equal(isAllowedVavooUrl('https://sub.vavoo.to/vavoo-iptv/play/123'), true);
  assert.equal(isAllowedVavooUrl('https://voltop.net/live/123'), true);
  assert.equal(isAllowedVavooUrl('https://vavoo.net/live/123'), true);
  assert.equal(isAllowedVavooUrl('https://kool.to/play/123'), true);
  assert.equal(isAllowedVavooUrl('https://kool.ws/play/123'), true);
  assert.equal(isAllowedVavooUrl('https://geil.to/play/123'), true);

  // Blocked spoofed / malicious / non-HTTP / local URLs
  assert.equal(isAllowedVavooUrl('https://evil.com/?ref=vavoo.to'), false);
  assert.equal(isAllowedVavooUrl('https://vavoo.to.evil.com/play/123'), false);
  assert.equal(isAllowedVavooUrl('https://notvavoo.to/play/123'), false);
  assert.equal(isAllowedVavooUrl('http://127.0.0.1:8080/secret'), false);
  assert.equal(isAllowedVavooUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedVavooUrl('http://localhost:5000/health'), false);
  assert.equal(isAllowedVavooUrl('file:///etc/passwd'), false);
  assert.equal(isAllowedVavooUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedVavooUrl(''), false);
  assert.equal(isAllowedVavooUrl('not-a-url'), false);
});

test('isPrivateOrLoopbackIpHost flags loopback, RFC1918, metadata, IPv6 private, and allows public hosts', () => {
  for (const h of [
    '',
    'localhost',
    'sub.localhost',
    '0.0.0.0',
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '172.16.5.4',
    '172.31.255.255',
    '192.168.1.10',
    '169.254.169.254',
    '::1',
    '[::1]',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
  ]) {
    assert.equal(isPrivateOrLoopbackIpHost(h), true, `expected private/loopback for ${h}`);
  }
  for (const h of ['vavoo.to', 'voltop.net', '8.8.8.8', '172.32.0.1', '192.169.0.1']) {
    assert.equal(isPrivateOrLoopbackIpHost(h), false, `expected public for ${h}`);
  }
});

test('isSameTrustedOrigin blocks cross-domain, HTTP downgrade, and loopback port mismatch', () => {
  assert.equal(isSameTrustedOrigin('https://cdn.example.com/a/b.m3u8', 'https://cdn.example.com/c/d.ts'), true);
  assert.equal(isSameTrustedOrigin('https://cdn.example.com/a.m3u8', 'http://cdn.example.com/a.ts'), false);
  assert.equal(isSameTrustedOrigin('https://cdn.example.com/a.m3u8', 'https://other-domain.org/a.ts'), false);
  assert.equal(isSameTrustedOrigin('http://127.0.0.1:8080/a.m3u8', 'http://127.0.0.1:9090/a.ts'), false);
});

test('Manifest endpoints enforce SONIX VIDEO identity, audio isolation, search extra, and no password leaks', async (t) => {
  const { server, port } = await startServer(app);
  t.after(() => stopServer(server));
  const baseUrl = `http://127.0.0.1:${port}`;

  // Health endpoint
  const health = await fetchJson(baseUrl, '/health');
  assert.equal(health.res.status, 200);

  // Root manifest
  const root = await fetchJson(baseUrl, '/manifest.json');
  assert.equal(root.res.status, 200);
  assert.equal(root.json.id, 'org.stremio.sonix.video');
  assert.equal(root.json.name, 'SONIX VIDEO');
  assert.deepEqual(root.json.idPrefixes, ['snxvid_']);
  assert.ok(!JSON.stringify(root.json).includes('vavoo_tv_'), 'must not expose legacy audio/vavoo catalog IDs');
  assert.ok(!root.json.id.toLowerCase().includes('audio'), 'must not claim audio identity');

  // Single-country config manifest
  const ar = await fetchJson(baseUrl, '/cfg-ar/manifest.json');
  assert.equal(ar.res.status, 200);
  assert.equal(ar.json.id, 'org.stremio.sonix.video');
  assert.deepEqual(ar.json.idPrefixes, ['snxvid_']);
  assert.ok(Array.isArray(ar.json.catalogs) && ar.json.catalogs.length > 0);
  const arCat = ar.json.catalogs.find((c) => c.id === 'snxvid_tv_ar');
  assert.ok(arCat, 'expected snxvid_tv_ar catalog');
  assert.ok(
    Array.isArray(arCat.extra) && arCat.extra.some((e) => e.name === 'search'),
    'expected search extra on discovery catalog',
  );

  // Multi-country config manifest with exclude delimiter
  // (With VAVOO_BOOT_REFRESH=0, only countries with live/disk cache appear when any cache exists)
  const multi = await fetchJson(baseUrl, '/cfg-ar-uk-ex-de/manifest.json');
  assert.equal(multi.res.status, 200);
  assert.ok(multi.json.catalogs.some((c) => c.id === 'snxvid_tv_ar'));
  assert.ok(!multi.json.catalogs.some((c) => c.id === 'snxvid_tv_de'), 'excluded country de should not appear');

  // Encoded proxy password via -mfu_...-mfp_... must NEVER leak in /cfg-:cfg/manifest.json
  const secretPass = 'SUPER_SECRET_MF_PASS_9988';
  const mfu = toB64Url('https://proxy.example.com');
  const mfp = toB64Url(secretPass);
  const withProxy = await fetchJson(baseUrl, `/cfg-ar-mfu_${mfu}-mfp_${mfp}/manifest.json`);
  assert.equal(withProxy.res.status, 200);
  assert.ok(!withProxy.text.includes(secretPass), 'proxy password leaked in manifest JSON');
  assert.equal(withProxy.json.behaviorHints?.proxyConfigured, true);
});

test('Security endpoints reject disallowed URLs and audio IDs are strictly isolated', async (t) => {
  const { server, port } = await startServer(app);
  t.after(() => stopServer(server));
  const baseUrl = `http://127.0.0.1:${port}`;

  // /live/manifest.m3u8 rejects non-Vavoo / SSRF URLs
  for (const bad of [
    'https://evil.com/stream.m3u8',
    'https://evil.com/?vavoo.to',
    'http://127.0.0.1:8080/internal.m3u8',
    'http://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd',
  ]) {
    const r = await fetch(`${baseUrl}/live/manifest.m3u8?url=${encodeURIComponent(bad)}`);
    assert.equal(r.status, 400, `expected 400 for /live/manifest.m3u8?url=${bad}, got ${r.status}`);
  }

  // /debug/resolve rejects non-Vavoo / SSRF URLs
  for (const bad of ['https://evil.com/play/1', 'http://127.0.0.1:5000/health']) {
    const r = await fetch(`${baseUrl}/debug/resolve?url=${encodeURIComponent(bad)}`);
    assert.equal(r.status, 400, `expected 400 for /debug/resolve?url=${bad}, got ${r.status}`);
  }

  // Strict SONIX AUDIO isolation: vavoo_ IDs return empty/null
  const audioCat = await fetchJson(baseUrl, '/cfg-ar/catalog/tv/vavoo_tv_ar.json');
  assert.equal(audioCat.res.status, 200);
  assert.deepEqual(audioCat.json.metas, []);

  const audioMeta = await fetchJson(baseUrl, '/cfg-ar/meta/tv/vavoo_ar_12345.json');
  assert.equal(audioMeta.res.status, 200);
  assert.equal(audioMeta.json.meta, null);

  const audioStream = await fetchJson(baseUrl, '/cfg-ar/stream/tv/vavoo_ar_12345.json');
  assert.equal(audioStream.res.status, 200);
  assert.deepEqual(audioStream.json.streams, []);

  // Malformed / invalid country meta IDs return null
  for (const badId of ['snxvid_zz_12345', 'snxvid_notvalid', 'snxvid_Test|group:zz']) {
    const r = await fetchJson(baseUrl, `/cfg-ar/meta/tv/${encodeURIComponent(badId)}.json`);
    assert.equal(r.res.status, 200);
    assert.equal(r.json.meta, null, `expected null meta for ${badId}`);
  }

  // Valid group meta ID returns well-formed tv meta
  const validMeta = await fetchJson(baseUrl, `/cfg-ar/meta/tv/${encodeURIComponent('snxvid_MBC 1|group:ar')}.json`);
  assert.equal(validMeta.res.status, 200);
  assert.ok(validMeta.json.meta, 'expected valid meta for supported group:ar ID');
  assert.equal(validMeta.json.meta.type, 'tv');
  assert.ok(validMeta.json.meta.name.includes('MBC 1'));
});

test('LiveManifestManager blocks non-HTTP redirects even from local test upstream', async (t) => {
  const { server: upstream, port } = await startServer((req, res) => {
    if (req.url === '/bad-redirect') {
      res.statusCode = 302;
      res.setHeader('Location', 'file:///etc/passwd');
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  t.after(() => stopServer(upstream));

  const manager = new LiveManifestManager({
    sessionTtlMs: 5000,
    resourceTtlMs: 5000,
    fetchTimeoutMs: 3000,
  });
  t.after(() => manager.destroy());

  await assert.rejects(
    () => manager.fetchWithSafeRedirects(
      `http://127.0.0.1:${port}/bad-redirect`,
      {
        sessionId: 'test',
        vavooUrl: 'https://vavoo.to/play/1',
        streamUrl: `http://127.0.0.1:${port}/bad-redirect`,
        baseUrl: `http://127.0.0.1:${port}/`,
        headers: {},
        cookies: new Map(),
        createdAt: Date.now(),
        expiresAt: Date.now() + 5000,
        resources: new Map(),
        byFilename: new Map(),
        byRelative: new Map(),
      },
      undefined,
      3000,
    ),
    /non-HTTP|Blocked/i,
  );
});

test('Landing page serves SONIX VIDEO branding pointing to SONIX-VIDEO-addons repo', async (t) => {
  const { server, port } = await startServer(app);
  t.after(() => stopServer(server));
  const baseUrl = `http://127.0.0.1:${port}`;

  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('SONIX VIDEO'), 'expected SONIX VIDEO branding');
  assert.ok(html.includes('kyanik010/SONIX-VIDEO-addons'), 'expected video repo link');
  assert.ok(!html.includes('kyanik010/Sonix-addons'), 'must NOT link to separate audio repo');
  assert.ok(!html.includes('tvvoo-theme'), 'must not retain legacy tvvoo-theme storage key');
});

test('sanitizeUpstreamErrorMessage strips signed paths and tokens from upstream error messages', () => {
  const msg = sanitizeUpstreamErrorMessage(
    'network timeout at: http://31.43.191.154:8008/sunshine/SECRET_TOKEN_XYZ/hls/index.m3u8?token=abc123',
  );
  assert.ok(!msg.includes('SECRET_TOKEN_XYZ'), 'signed path token must be redacted');
  assert.ok(!msg.includes('abc123'), 'query token must be redacted');
  assert.equal(msg, 'network timeout at: http://31.43.191.154:8008/[redacted]');
  assert.equal(sanitizeUpstreamErrorMessage('Upstream auth error: 401'), 'Upstream auth error: 401');
});

test.after(() => {
  closeAddonHttpAgents();
});
