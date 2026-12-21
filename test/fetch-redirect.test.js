'use strict';

// fetchUrl redirect safety: Location resolution, chain-local Authorization
// stripping on origin change, caller-header immutability and malformed-target
// rejection. Every server here is a synthetic loopback fixture and every
// credential is a made-up string; nothing leaves the machine.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fetchUrl, proxyModelsAnswering, redirectTarget } = require('../lib/process-supervision.js');

const SECRET = 'Bearer synthetic-test-credential';

function listen(server, host = '127.0.0.1') {
  return new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
}

function close(server) {
  return new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

// A loopback HTTP server that records the headers each request arrived with
// and answers from a per-path routing table.
async function recordingServer(t, routes) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: { ...req.headers } });
    const route = routes[req.url];
    if (!route) {
      res.writeHead(404);
      return res.end();
    }
    if (route.location) {
      res.writeHead(route.status || 302, { location: typeof route.location === 'function' ? route.location() : route.location });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(route.body ?? 'ok');
  });
  const port = await listen(server);
  t.after(() => close(server));
  return { port, seen, origin: `http://127.0.0.1:${port}` };
}

function authorizationOf(headers) {
  return Object.entries(headers).filter(([name]) => name.toLowerCase() === 'authorization').map(([, value]) => value);
}

test('redirectTarget resolves relative Locations against the current URL', () => {
  const headers = { Authorization: SECRET };
  assert.equal(redirectTarget('http://127.0.0.1:9/a/b?x=1', '/c', headers).url, 'http://127.0.0.1:9/c');
  assert.equal(redirectTarget('http://127.0.0.1:9/a/b', 'd', headers).url, 'http://127.0.0.1:9/a/d');
  assert.equal(redirectTarget('http://127.0.0.1:9/a', '//127.0.0.1:10/e', headers).url, 'http://127.0.0.1:10/e');
});

test('redirectTarget treats explicit default ports as the same origin', () => {
  const headers = { Authorization: SECRET };
  assert.equal(redirectTarget('http://gateway.test/a', 'http://gateway.test:80/b', headers).headers, headers);
  assert.equal(redirectTarget('https://gateway.test:443/a', 'https://gateway.test/b', headers).headers, headers);
  assert.equal(redirectTarget('HTTP://Gateway.Test/a', 'http://gateway.test/b', headers).headers, headers);
});

test('redirectTarget strips every Authorization spelling on scheme, host or port change', () => {
  const headers = Object.freeze({ Authorization: SECRET, authorization: SECRET, AUTHORIZATION: SECRET, aUtHoRiZaTiOn: SECRET, 'x-trace': 'keep' });
  for (const location of [
    'http://other.test/b',
    'http://gateway.test:8080/b',
    'http://gateway.test/b',
  ]) {
    const next = redirectTarget('https://gateway.test/a', location, headers);
    assert.deepEqual(authorizationOf(next.headers), [], location);
    assert.equal(next.headers['x-trace'], 'keep', location);
  }
  assert.equal(authorizationOf(headers).length, 4, 'caller headers are not mutated');
});

test('redirectTarget throws for a malformed Location', () => {
  assert.throws(() => redirectTarget('http://127.0.0.1:9/a', 'http://[', {}), { code: 'ERR_INVALID_URL' });
});

test('same-origin absolute and relative redirects keep Authorization and return the body', async (t) => {
  const server = await recordingServer(t, {
    '/start-absolute': { location: () => `${server.origin}/middle` },
    '/middle': { location: '/final' },
    '/final': { body: 'payload' },
  });
  const headers = { Authorization: SECRET, 'x-trace': 'keep' };
  const response = await fetchUrl(`${server.origin}/start-absolute`, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.body.toString(), 'payload');
  assert.deepEqual(server.seen.map((entry) => entry.url), ['/start-absolute', '/middle', '/final']);
  for (const entry of server.seen) {
    assert.equal(entry.headers.authorization, SECRET, entry.url);
    assert.equal(entry.headers['x-trace'], 'keep', entry.url);
    assert.equal(entry.headers['user-agent'], 'model-gateway', entry.url);
  }
});

test('cross-port redirects strip mixed-case Authorization but keep unrelated headers', async (t) => {
  const target = await recordingServer(t, { '/landing': { body: 'landed' } });
  const source = await recordingServer(t, { '/go': { location: `${target.origin}/landing` } });
  const headers = { AuThOrIzAtIoN: SECRET, 'x-trace': 'keep' };
  const response = await fetchUrl(`${source.origin}/go`, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.body.toString(), 'landed');
  assert.equal(source.seen[0].headers.authorization, SECRET);
  assert.equal(target.seen[0].headers.authorization, undefined);
  assert.equal(target.seen[0].headers['x-trace'], 'keep');
  assert.equal(target.seen[0].headers['user-agent'], 'model-gateway');
  assert.equal(headers.AuThOrIzAtIoN, SECRET, 'caller headers are not mutated');
});

test('cross-host redirects to the same port strip Authorization', async (t) => {
  const server = await recordingServer(t, {
    '/go': { location: () => `http://localhost:${server.port}/landing` },
    '/landing': { body: 'landed' },
  });
  const response = await fetchUrl(`${server.origin}/go`, { headers: { Authorization: SECRET } });
  assert.equal(response.status, 200);
  assert.equal(server.seen[0].headers.authorization, SECRET);
  assert.equal(server.seen[1].headers.authorization, undefined);
  assert.equal(server.seen[1].headers.host, `localhost:${server.port}`);
});

test('Authorization stays stripped for the rest of a chain that returns to the original origin', async (t) => {
  const a = await recordingServer(t, {
    '/one': { location: () => `${b.origin}/two` },
    '/three': { location: '/four' },
    '/four': { body: 'done' },
  });
  const b = await recordingServer(t, { '/two': { location: `${a.origin}/three` } });
  const headers = Object.freeze({ Authorization: SECRET, 'x-trace': 'keep' });
  const response = await fetchUrl(`${a.origin}/one`, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.body.toString(), 'done');
  assert.deepEqual(a.seen.map((entry) => [entry.url, entry.headers.authorization]), [
    ['/one', SECRET],
    ['/three', undefined],
    ['/four', undefined],
  ]);
  assert.equal(b.seen[0].headers.authorization, undefined);
  for (const entry of [...a.seen, ...b.seen]) assert.equal(entry.headers['x-trace'], 'keep');

  // The same frozen headers object, reused for an independent request, still
  // carries Authorization: stripping was local to the earlier chain.
  const independent = await fetchUrl(`${a.origin}/four`, { headers });
  assert.equal(independent.status, 200);
  assert.equal(a.seen.at(-1).headers.authorization, SECRET);
  assert.deepEqual(headers, { Authorization: SECRET, 'x-trace': 'keep' });
});

test('a malformed Location rejects fetchUrl and leaves the caller running', async (t) => {
  const server = await recordingServer(t, {
    '/v1/models': { location: 'http://[' },
    '/ok': { body: 'fine' },
  });
  await assert.rejects(fetchUrl(`${server.origin}/v1/models`, { headers: { Authorization: SECRET } }), { code: 'ERR_INVALID_URL' });
  // An existing models consumer keeps its established false fallback.
  assert.equal(await proxyModelsAnswering(server.port), false);
  // The process is still serving ordinary requests afterwards.
  const control = await fetchUrl(`${server.origin}/ok`);
  assert.equal(control.status, 200);
  assert.equal(control.body.toString(), 'fine');
});

test('proxyModelsAnswering still answers true for a healthy models endpoint', async (t) => {
  const server = await recordingServer(t, { '/v1/models': { body: '{"data":[]}' } });
  assert.equal(await proxyModelsAnswering(server.port), true);
});

test('the timeout still applies to a redirect target that never answers', async (t) => {
  const silent = http.createServer(() => {});
  const silentPort = await listen(silent);
  t.after(() => close(silent));
  const source = await recordingServer(t, { '/go': { location: `http://127.0.0.1:${silentPort}/hang` } });
  await assert.rejects(fetchUrl(`${source.origin}/go`, { timeout: 200 }), /timeout: http:\/\/127\.0\.0\.1:\d+\/hang/);
});

// HTTPS to HTTP on the same hostname and port: one loopback port serves both
// protocols by sniffing the first byte of each connection (0x16 opens a TLS
// handshake). The certificate is generated per run, so the test skips when no
// openssl binary is available rather than committing a private key.
function makeCertificate() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-redirect-tls-'));
  const key = path.join(directory, 'key.pem');
  const cert = path.join(directory, 'cert.pem');
  const result = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', key, '-out', cert,
  ], { stdio: 'ignore' });
  try {
    if (result.status !== 0) return null;
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const tls = (() => {
  try { return makeCertificate(); } catch { return null; }
})();

test('same-host HTTPS to HTTP downgrade strips Authorization', { skip: tls ? false : 'openssl is unavailable to generate a loopback certificate' }, async (t) => {
  const seen = [];
  let port;
  const app = (req, res) => {
    seen.push({ secure: !!req.socket.encrypted, url: req.url, authorization: req.headers.authorization, trace: req.headers['x-trace'] });
    if (req.url === '/secure') {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/plain` });
      return res.end();
    }
    res.end('plain-body');
  };
  const plain = http.createServer(app);
  const secure = https.createServer({ key: tls.key, cert: tls.cert }, app);
  const plainPort = await listen(plain);
  const securePort = await listen(secure);
  const sockets = new Set();
  const track = (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    return socket;
  };
  // The front port relays each raw TCP connection to the HTTP or HTTPS
  // backend, so the client sees one scheme-agnostic origin authority.
  const front = net.createServer((socket) => {
    track(socket);
    socket.once('data', (first) => {
      const backend = track(net.connect(first[0] === 0x16 ? securePort : plainPort, '127.0.0.1'));
      backend.write(first);
      socket.pipe(backend);
      backend.pipe(socket);
      backend.once('error', () => socket.destroy());
      socket.once('error', () => backend.destroy());
    });
  });
  port = await listen(front);
  const previousCa = https.globalAgent.options.ca;
  https.globalAgent.options.ca = tls.cert;
  t.after(() => {
    https.globalAgent.options.ca = previousCa;
    for (const socket of sockets) socket.destroy();
    return Promise.all([close(front), close(plain), close(secure)]);
  });

  const response = await fetchUrl(`https://127.0.0.1:${port}/secure`, { headers: { Authorization: SECRET, 'x-trace': 'keep' } });
  assert.equal(response.status, 200);
  assert.equal(response.body.toString(), 'plain-body');
  assert.deepEqual(seen, [
    { secure: true, url: '/secure', authorization: SECRET, trace: 'keep' },
    { secure: false, url: '/plain', authorization: undefined, trace: 'keep' },
  ]);
});
