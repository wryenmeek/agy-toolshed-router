'use strict';

// Supervisor-wide Origin/Host admission. Unit cases exercise the pure policy;
// integration cases start a real isolated `serve-shim` supervisor (with its
// forked worker) on ephemeral ports and drive it with synthetic local clients.
// Nothing here touches a real hosts file, real credentials or live providers.

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnGatewayProcess } = require('./support.js');

const CLI = path.join(__dirname, '..', 'bin', 'model-gateway.js');
const { supervisorRequestAdmitted } = require(CLI);

// ---------------------------------------------------------------- policy unit

test('admission accepts loopback authorities for the accepted listener port only', () => {
  const admitted = (host, extra = {}) => supervisorRequestAdmitted({ headers: { host, ...extra }, localPort: 18764 });
  assert.equal(admitted('127.0.0.1:18764'), true);
  assert.equal(admitted('localhost:18764'), true);
  assert.equal(admitted('LOCALHOST:18764'), true, 'hostnames compare case-insensitively');
  assert.equal(admitted('127.0.0.1:18765'), false, 'wrong port');
  assert.equal(admitted('127.0.0.1'), false, 'implicit port 80 is not this listener');
  assert.equal(admitted('evil.example:18764'), false, 'foreign hostname');
  assert.equal(admitted('api.anthropic.com:18764'), false, 'RC hostname is not accepted on the main listener');
  assert.equal(admitted('127.0.0.2:18764'), false, 'only the listed loopback names are accepted');
  assert.equal(admitted('[::1]:18764'), false, 'IPv6 literals are not a supported authority');
  assert.equal(admitted('user@127.0.0.1:18764'), false);
  assert.equal(admitted('127.0.0.1:18764/x'), false);
  assert.equal(admitted('127.0.0.1:0'), false);
  assert.equal(admitted(''), false, 'empty Host');
  assert.equal(supervisorRequestAdmitted({ headers: {}, localPort: 18764 }), false, 'missing Host');
});

test('admission rejects every present Origin header, including empty and null', () => {
  for (const origin of ['http://127.0.0.1:18764', 'https://evil.example', 'null', '']) {
    assert.equal(supervisorRequestAdmitted({ headers: { host: '127.0.0.1:18764', origin }, localPort: 18764 }), false, JSON.stringify(origin));
  }
});

test('admission accepts the RC-compatibility hostname only on the compatibility listener', () => {
  const compat = (host) => supervisorRequestAdmitted({ headers: { host }, localPort: 80, compatibilityListener: true });
  assert.equal(compat('api.anthropic.com'), true, 'implicit port 80');
  assert.equal(compat('api.anthropic.com:80'), true);
  assert.equal(compat('API.Anthropic.com'), true);
  assert.equal(compat('127.0.0.1'), true, 'loopback for the compatibility port');
  assert.equal(compat('api.anthropic.com:443'), false, 'wrong port');
  assert.equal(compat('evil.example'), false);
  assert.equal(supervisorRequestAdmitted({ headers: { host: 'api.anthropic.com' }, localPort: 80, compatibilityListener: false }), false);
  assert.equal(supervisorRequestAdmitted({ headers: { host: 'api.anthropic.com', origin: 'null' }, localPort: 80, compatibilityListener: true }), false);
});

test('admission refuses when the accepted listener port is unknown', () => {
  assert.equal(supervisorRequestAdmitted({ headers: { host: '127.0.0.1:18764' }, localPort: undefined }), false);
});

// --------------------------------------------------------- live supervisor

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function request(port, method, pathname, { body, headers = {}, setHost = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: pathname,
      setHost,
      agent: false,
      headers: { ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

// Send raw bytes and resolve with whatever the server answers before closing.
function rawExchange(port, text, { timeout = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks = [];
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ text: Buffer.concat(chunks).toString(), timedOut: true });
    }, timeout);
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      // Resolve as soon as a complete status line and header block arrive.
      if (Buffer.concat(chunks).includes('\r\n\r\n')) {
        clearTimeout(timer);
        socket.destroy();
        resolve({ text: Buffer.concat(chunks).toString(), timedOut: false });
      }
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.write(text);
  });
}

async function waitForHealthz(port) {
  const deadline = Date.now() + 10000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await request(port, 'GET', '/healthz');
      if (response.status === 200) return JSON.parse(response.body);
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`supervisor on ${port} did not become healthy${lastError ? `: ${lastError.message}` : ''}`);
}

// A synthetic Anthropic upstream that counts every request the worker
// forwards to it. A non-zero count after a rejected request would mean the
// supervisor routed it to the worker.
async function countingUpstream(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    req.resume();
    req.once('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return { seen, url: `http://127.0.0.1:${server.address().port}` };
}

async function startSupervisor(t, { hostsLine = '127.0.0.1 localhost\n' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'model-gateway-admission-'));
  const hostsFile = path.join(home, 'hosts');
  fs.writeFileSync(hostsFile, hostsLine);
  const upstream = await countingUpstream(t);
  const shimPort = await freePort();
  const proxyPort = await freePort();
  const compatPort = await freePort();
  const child = spawnGatewayProcess(t, process.execPath, [CLI, 'serve-shim'], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CODEX_GATEWAY_PORT: String(shimPort),
      CODEX_GATEWAY_PROXY_PORT: String(proxyPort),
      CODEX_GATEWAY_REQUEST_LOG: '0',
      CODEX_GATEWAY_COMPAT_PORT: String(compatPort),
      CODEX_GATEWAY_HOSTS_FILE: hostsFile,
      CODEX_GATEWAY_ANTHROPIC_UPSTREAM: upstream.url,
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    if (!child.closed) await once(child, 'close');
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const health = await waitForHealthz(shimPort);
  const lifecycleLog = path.join(home, '.claude', 'model-gateway', 'logs', 'lifecycle.jsonl');
  const restartRequests = () => {
    try {
      return fs.readFileSync(lifecycleLog, 'utf8').split('\n').filter((line) => line.includes('"restart-worker-requested"')).length;
    } catch { return 0; }
  };
  return { shimPort, compatPort, hostsFile, health, upstream, restartRequests };
}

function assertAdmissionDenied(response, label) {
  assert.equal(response.status, 403, label);
  assert.equal(response.headers.connection, 'close', label);
  assert.equal(JSON.parse(response.body).error.type, 'permission_error', label);
}

const MESSAGE = JSON.stringify({ model: 'claude-haiku-4-5', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] });

test('supervisor rejects Origin and foreign Host before routing, collection or dispatch', async (t) => {
  const gateway = await startSupervisor(t);
  const { shimPort } = gateway;
  const deniedHeaders = [
    { origin: 'https://evil.example' },
    { origin: 'null' },
    { origin: '' },
    { origin: `http://127.0.0.1:${shimPort}` },
    { host: 'evil.example' },
    { host: `evil.example:${shimPort}` },
    { host: `127.0.0.1:${shimPort + 1}` },
    { host: `api.anthropic.com:${shimPort}` },
  ];
  for (const headers of deniedHeaders) {
    const label = JSON.stringify(headers);
    assertAdmissionDenied(await request(shimPort, 'GET', '/healthz', { headers }), `health ${label}`);
    assertAdmissionDenied(await request(shimPort, 'GET', '/v1/models', { headers }), `models ${label}`);
    assertAdmissionDenied(await request(shimPort, 'POST', '/v1/messages', { body: MESSAGE, headers }), `inference ${label}`);
    assertAdmissionDenied(await request(shimPort, 'POST', '/restart', { body: '{}', headers }), `restart ${label}`);
  }
  assert.deepEqual(gateway.upstream.seen, [], 'no rejected request reached the worker');
  assert.equal(gateway.restartRequests(), 0, 'no rejected restart was dispatched');

  // A declared body that never arrives: admission answers at once instead of
  // waiting to collect it.
  const pending = await rawExchange(shimPort, `POST /v1/messages HTTP/1.1\r\nHost: 127.0.0.1:${shimPort}\r\nOrigin: null\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n`);
  assert.equal(pending.timedOut, false, 'rejection did not wait for the body');
  assert.match(pending.text, /^HTTP\/1\.1 403 /);
  assert.deepEqual(gateway.upstream.seen, []);

  // HTTP/1.0 may omit Host, so Node's parser lets it through to admission.
  const hostless = await rawExchange(shimPort, 'GET /healthz HTTP/1.0\r\n\r\n');
  assert.match(hostless.text, /^HTTP\/1\.1 403 /, 'missing Host is an admission denial');
  // HTTP/1.1 without Host is refused earlier by Node's own header parsing.
  const framing = await rawExchange(shimPort, 'GET /healthz HTTP/1.1\r\n\r\n');
  assert.match(framing.text, /^HTTP\/1\.1 400 /, 'missing HTTP/1.1 Host is a framing rejection');

  // Positive controls still work after every denial.
  const health = await waitForHealthz(shimPort);
  assert.equal(health.supervisorPid, gateway.health.supervisorPid);
  const localhost = await request(shimPort, 'GET', '/healthz', { headers: { host: `localhost:${shimPort}` } });
  assert.equal(localhost.status, 200);
  const models = await request(shimPort, 'GET', '/v1/models');
  assert.equal(models.status, 200);
  assert.ok(JSON.parse(models.body).data.length > 0);
  const inference = await request(shimPort, 'POST', '/v1/messages', { body: MESSAGE });
  assert.equal(inference.status, 200);
  assert.deepEqual(gateway.upstream.seen, ['/v1/messages'], 'an admitted inference request is forwarded once');
  const restart = await request(shimPort, 'POST', '/restart', { body: '{}' });
  assert.equal(restart.status, 202);
  assert.equal(gateway.restartRequests(), 1, 'an admitted restart is dispatched');
  await waitForHealthz(shimPort);
});

test('RC control keeps its stricter checks behind the outer admission gate', async (t) => {
  const gateway = await startSupervisor(t);
  const { shimPort, compatPort, hostsFile, health } = gateway;
  const controlHeaders = { 'x-model-gateway-control': 'rc-compatibility' };
  const probe = JSON.stringify({ action: 'probe', expectedSupervisorPid: health.supervisorPid });
  const reconcile = JSON.stringify({ action: 'reconcile', expectedSupervisorPid: health.supervisorPid });

  // Outer admission denials (403): browser Origin or foreign Host.
  assertAdmissionDenied(await request(shimPort, 'POST', '/internal/rc-compatibility', { body: probe, headers: { ...controlHeaders, origin: 'http://127.0.0.1' } }), 'origin');
  assertAdmissionDenied(await request(shimPort, 'POST', '/internal/rc-compatibility', { body: probe, headers: { ...controlHeaders, origin: 'null' } }), 'null origin');
  assertAdmissionDenied(await request(shimPort, 'POST', '/internal/rc-compatibility', { body: probe, headers: { ...controlHeaders, host: 'evil.example' } }), 'foreign host');

  // Inner RC denials (404): admitted by the outer gate, refused by RC control.
  for (const [label, method, headers] of [
    ['missing control header', 'POST', {}],
    ['localhost authority', 'POST', { ...controlHeaders, host: `localhost:${shimPort}` }],
    ['wrong content type', 'POST', { ...controlHeaders, 'content-type': 'text/plain' }],
  ]) {
    const response = await request(shimPort, method, '/internal/rc-compatibility', { body: probe, headers });
    assert.equal(response.status, 404, label);
  }
  assert.equal((await request(shimPort, 'GET', '/internal/rc-compatibility', { headers: controlHeaders })).status, 404, 'wrong method');

  // A denied reconcile must not bind the compatibility listener.
  fs.writeFileSync(hostsFile, '127.0.0.1 api.anthropic.com\n');
  assertAdmissionDenied(await request(shimPort, 'POST', '/internal/rc-compatibility', { body: reconcile, headers: { ...controlHeaders, origin: 'null' } }), 'denied reconcile');
  assert.equal((await waitForHealthz(shimPort)).compat.port80Bound, false, 'denied reconcile dispatched no action');

  // A valid reconcile binds it; the compatibility listener then admits its
  // own authorities but never serves RC control.
  const activate = await request(shimPort, 'POST', '/internal/rc-compatibility', { body: reconcile, headers: controlHeaders });
  assert.equal(activate.status, 200);
  assert.equal(JSON.parse(activate.body).status, 'bound');
  assert.equal((await request(compatPort, 'GET', '/healthz')).status, 200, 'loopback authority on the compatibility listener');
  assert.equal((await request(compatPort, 'GET', '/healthz', { headers: { host: `api.anthropic.com:${compatPort}` } })).status, 200, 'RC hostname on the compatibility listener');
  assertAdmissionDenied(await request(compatPort, 'GET', '/healthz', { headers: { host: `api.anthropic.com:${shimPort}` } }), 'RC hostname with the main port on the compatibility listener');
  assertAdmissionDenied(await request(compatPort, 'GET', '/healthz', { headers: { host: 'api.anthropic.com' } }), 'RC hostname with an implicit port that is not this listener');
  assertAdmissionDenied(await request(compatPort, 'GET', '/healthz', { headers: { origin: 'null' } }), 'Origin on the compatibility listener');
  assertAdmissionDenied(await request(shimPort, 'GET', '/healthz', { headers: { host: `api.anthropic.com:${compatPort}` } }), 'compatibility authority on the main listener');
  const compatControl = await request(compatPort, 'POST', '/internal/rc-compatibility', { body: probe, headers: controlHeaders });
  assert.equal(compatControl.status, 404, 'RC control stays main-listener-only');
  const wrongIdentity = await request(shimPort, 'POST', '/internal/rc-compatibility', { body: JSON.stringify({ action: 'probe', expectedSupervisorPid: health.supervisorPid + 1 }), headers: controlHeaders });
  assert.equal(JSON.parse(wrongIdentity.body).status, 'unknown');

  fs.writeFileSync(hostsFile, '127.0.0.1 localhost\n');
  const deactivate = await request(shimPort, 'POST', '/internal/rc-compatibility', { body: reconcile, headers: controlHeaders });
  assert.equal(JSON.parse(deactivate.body).status, 'bound');
  assert.equal((await waitForHealthz(shimPort)).compat.port80Bound, false);
  assert.deepEqual(gateway.upstream.seen, []);
});
