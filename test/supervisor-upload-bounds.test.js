'use strict';

// Supervisor upload bounds. The first group drives the bounded collector in an
// in-process loopback server with a small limit, so overflow, drain and
// cleanup timing are deterministic. The second group starts a real isolated
// `serve-shim` supervisor (with its forked worker) and checks the public
// relay, /restart and RC-control collectors end to end. Only synthetic local
// traffic is used: no credentials, live providers or hosts-file edits.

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
const {
  collectBoundedBody, CONTROL_BODY_LIMIT_BYTES, OVERSIZED_UPLOAD_DRAIN_MS, RELAY_BODY_LIMIT_BYTES,
} = require(CLI);

test('documented upload limits', () => {
  assert.equal(RELAY_BODY_LIMIT_BYTES, 67108864);
  assert.equal(CONTROL_BODY_LIMIT_BYTES, 65536);
  assert.ok(CONTROL_BODY_LIMIT_BYTES <= RELAY_BODY_LIMIT_BYTES);
  assert.equal(OVERSIZED_UPLOAD_DRAIN_MS, 250);
});

// ------------------------------------------------------------ collector unit

const SMALL_LIMIT = 1024;
const SMALL_DRAIN_MS = 100;

async function collectorServer(t) {
  const results = [];
  const server = http.createServer((req, res) => {
    const entry = { body: undefined, socketClosedAt: null, rejectedAt: null };
    results.push(entry);
    req.socket.once('close', () => { entry.socketClosedAt = Date.now(); });
    collectBoundedBody(req, res, SMALL_LIMIT, { drainMs: SMALL_DRAIN_MS }).then((body) => {
      entry.body = body;
      if (body === null) {
        entry.rejectedAt = Date.now();
        entry.dataListeners = req.listenerCount('data');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(String(body.length));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(() => resolve()));
  });
  return { port: server.address().port, results };
}

function post(port, body, { chunked = false, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/upload', agent: false,
      headers: chunked ? { 'transfer-encoding': 'chunked', ...headers } : { 'content-length': body.length, ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    if (chunked) {
      for (let offset = 0; offset < body.length; offset += 100) req.write(body.subarray(offset, offset + 100));
      req.end();
    } else req.end(body);
  });
}

// A client that declares a chunked upload and keeps writing until the server
// closes its socket. Resolves with what it read and when the socket closed.
function relentlessUpload(port, { pathName = '/upload', headers = '', contentLength = null } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let text = '';
    let firstResponseAt = null;
    const startedAt = Date.now();
    const chunk = Buffer.alloc(512, 97);
    let writer = null;
    socket.once('connect', () => {
      const framing = contentLength === null ? 'Transfer-Encoding: chunked' : `Content-Length: ${contentLength}`;
      socket.write(`POST ${pathName} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${framing}\r\n${headers}\r\n`);
      writer = setInterval(() => {
        if (socket.destroyed || !socket.writable) return;
        if (contentLength !== null) return void socket.write(chunk);
        socket.write(`${chunk.length.toString(16)}\r\n`);
        socket.write(chunk);
        socket.write('\r\n');
      }, 5);
    });
    socket.on('data', (data) => {
      if (firstResponseAt === null) firstResponseAt = Date.now();
      text += data;
    });
    socket.on('error', () => {});
    socket.once('close', () => {
      clearInterval(writer);
      resolve({ text, startedAt, firstResponseAt, closedAt: Date.now() });
    });
  });
}

function assertReadable413(text) {
  const head = text.split('\r\n\r\n')[0].toLowerCase();
  assert.match(head, /^http\/1\.1 413 /);
  assert.match(head, /\r\ncontent-length: 0(\r\n|$)/);
  assert.match(head, /\r\nconnection: close(\r\n|$)/);
  assert.match(head, /\r\nx-should-retry: false(\r\n|$)/);
}

test('collector accepts bodies up to and including the limit, with known length or chunked', async (t) => {
  const { port, results } = await collectorServer(t);
  for (const size of [0, 1, SMALL_LIMIT - 1, SMALL_LIMIT]) {
    const known = await post(port, Buffer.alloc(size, 98));
    assert.deepEqual([known.status, known.body], [200, String(size)], `known ${size}`);
    const chunked = await post(port, Buffer.alloc(size, 98), { chunked: true });
    assert.deepEqual([chunked.status, chunked.body], [200, String(size)], `chunked ${size}`);
  }
  assert.ok(results.every((entry) => Buffer.isBuffer(entry.body)));
});

test('collector rejects one byte over the limit with a readable 413, known length or chunked', async (t) => {
  const { port, results } = await collectorServer(t);
  for (const chunked of [false, true]) {
    const response = await post(port, Buffer.alloc(SMALL_LIMIT + 1, 98), { chunked });
    assert.equal(response.status, 413, `chunked=${chunked}`);
    assert.equal(response.headers['content-length'], '0');
    assert.equal(response.headers.connection, 'close');
    assert.equal(response.headers['x-should-retry'], 'false');
    assert.equal(response.body, '');
  }
  assert.deepEqual(results.map((entry) => entry.body), [null, null]);
  assert.deepEqual(results.map((entry) => entry.dataListeners), [1, 1], 'only the discarding drain listener remains during the grace');
});

test('collector rejects a declared oversized Content-Length before reading any body', async (t) => {
  const { port, results } = await collectorServer(t);
  const response = await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      // Declare an oversized body but never send it.
      socket.write(`POST /upload HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: ${SMALL_LIMIT + 1}\r\n\r\n`);
    });
    let text = '';
    socket.on('data', (data) => { text += data; });
    socket.once('close', () => resolve(text));
    socket.once('error', reject);
  });
  assertReadable413(response);
  assert.equal(results[0].body, null);
});

test('a client that keeps sending reads the 413 and is closed after the finite drain grace', async (t) => {
  const { port, results } = await collectorServer(t);
  const outcome = await relentlessUpload(port);
  assertReadable413(outcome.text);
  assert.ok(outcome.firstResponseAt !== null && outcome.firstResponseAt <= outcome.closedAt, 'the 413 arrived before the close');
  const entry = results[0];
  assert.equal(entry.body, null);
  const deadline = Date.now() + 2000;
  while (entry.socketClosedAt === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  const graceObserved = entry.socketClosedAt - entry.rejectedAt;
  assert.ok(graceObserved >= SMALL_DRAIN_MS - 20, `closed after the grace (${graceObserved} ms)`);
  assert.ok(graceObserved < SMALL_DRAIN_MS + 1000, `closed within a bounded time (${graceObserved} ms)`);
});

test('an aborted upload resolves null, dispatches nothing and leaves no rejection timers', async (t) => {
  const { port, results } = await collectorServer(t);
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const timersBefore = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

  await new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`POST /upload HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 500\r\n\r\n`);
      socket.write(Buffer.alloc(100, 97));
      setTimeout(() => socket.destroy(), 50);
    });
    socket.on('error', () => {});
    socket.once('close', resolve);
  });
  const deadline = Date.now() + 2000;
  while (results[0]?.body === undefined && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(results[0].body, null);
  await new Promise((resolve) => setTimeout(resolve, SMALL_DRAIN_MS + 50));
  assert.deepEqual(unhandled, []);
  const timersAfter = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  assert.ok(timersAfter <= timersBefore, `no lingering timers (${timersBefore} -> ${timersAfter})`);

  // The server keeps serving after the abort.
  const control = await post(port, Buffer.from('ok'));
  assert.deepEqual([control.status, control.body], [200, '2']);
});

test('a rejected upload whose client stops early retires the drain timer', async (t) => {
  const { port, results } = await collectorServer(t);
  const timersBefore = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const response = await post(port, Buffer.alloc(SMALL_LIMIT + 10, 98));
  assert.equal(response.status, 413);
  const deadline = Date.now() + 2000;
  while (results[0]?.socketClosedAt === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(results[0].socketClosedAt - results[0].rejectedAt < SMALL_DRAIN_MS, 'completed upload closes without waiting out the grace');
  const timersAfter = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  assert.ok(timersAfter <= timersBefore, `drain timer retired (${timersBefore} -> ${timersAfter})`);
});

// -------------------------------------------------------- public supervisor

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

function request(port, method, pathName, { body, headers = {}, chunked = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path: pathName, agent: false,
      headers: {
        ...(body !== undefined && !chunked ? { 'content-length': Buffer.byteLength(body) } : {}),
        ...(chunked ? { 'transfer-encoding': 'chunked' } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    if (body !== undefined && chunked) {
      const buffer = Buffer.from(body);
      for (let offset = 0; offset < buffer.length; offset += 1024 * 1024) req.write(buffer.subarray(offset, offset + 1024 * 1024));
      req.end();
    } else req.end(body);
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

// Anthropic upstream fixture: records the byte length of every body the
// worker forwards. The worker forwards unknown paths here unchanged.
async function countingUpstream(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let bytes = 0;
    req.on('data', (chunk) => { bytes += chunk.length; });
    req.once('end', () => {
      seen.push({ url: req.url, bytes });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ bytes }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return { seen, url: `http://127.0.0.1:${server.address().port}` };
}

async function startSupervisor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'model-gateway-upload-'));
  const hostsFile = path.join(home, 'hosts');
  fs.writeFileSync(hostsFile, '127.0.0.1 localhost\n');
  const upstream = await countingUpstream(t);
  const shimPort = await freePort();
  const child = spawnGatewayProcess(t, process.execPath, [CLI, 'serve-shim'], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CODEX_GATEWAY_PORT: String(shimPort),
      CODEX_GATEWAY_PROXY_PORT: String(await freePort()),
      CODEX_GATEWAY_REQUEST_LOG: '0',
      CODEX_GATEWAY_COMPAT_PORT: String(await freePort()),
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
  return { child, shimPort, hostsFile, health, upstream, restartRequests };
}

function abortedUpload(port, pathName, headers, declaredLength, sentBytes) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`POST ${pathName} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${headers}Content-Length: ${declaredLength}\r\n\r\n`);
      socket.write(Buffer.alloc(sentBytes, 97));
      setTimeout(() => socket.destroy(), 100);
    });
    socket.on('error', () => {});
    socket.once('close', resolve);
  });
}

test('public relay forwards an exact 64 MiB body and rejects anything larger without reaching the worker', async (t) => {
  const gateway = await startSupervisor(t);
  const { shimPort, upstream } = gateway;

  const exact = await request(shimPort, 'POST', '/upload-probe', { body: Buffer.alloc(RELAY_BODY_LIMIT_BYTES, 97) });
  assert.equal(exact.status, 200);
  assert.deepEqual(upstream.seen, [{ url: '/upload-probe', bytes: RELAY_BODY_LIMIT_BYTES }]);

  for (const chunked of [false, true]) {
    const over = await request(shimPort, 'POST', '/upload-probe', { body: Buffer.alloc(RELAY_BODY_LIMIT_BYTES + 1, 97), chunked });
    assert.equal(over.status, 413, `chunked=${chunked}`);
    assert.equal(over.headers['content-length'], '0');
    assert.equal(over.headers.connection, 'close');
    assert.equal(over.headers['x-should-retry'], 'false');
  }
  // A client that declares an oversized body and keeps sending reads the 413
  // and is closed after the finite drain grace.
  const keepsSending = await relentlessUpload(shimPort, { pathName: '/upload-probe', contentLength: RELAY_BODY_LIMIT_BYTES + 1 });
  assertReadable413(keepsSending.text);
  assert.ok(keepsSending.closedAt - keepsSending.firstResponseAt >= OVERSIZED_UPLOAD_DRAIN_MS - 50, 'closed after the grace');
  assert.ok(keepsSending.closedAt - keepsSending.firstResponseAt < OVERSIZED_UPLOAD_DRAIN_MS + 2000, 'closed within a bounded time');
  assert.equal(upstream.seen.length, 1, 'no oversized body was forwarded');

  await abortedUpload(shimPort, '/upload-probe', '', 1000, 100);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(upstream.seen.length, 1, 'an aborted upload was not forwarded');
  assert.equal(gateway.child.exitCode, null, 'supervisor survived the abort');

  const health = await waitForHealthz(shimPort);
  assert.equal(health.supervisorPid, gateway.health.supervisorPid);
  const small = await request(shimPort, 'POST', '/upload-probe', { body: '{"ok":true}' });
  assert.equal(small.status, 200);
  assert.equal(upstream.seen.at(-1).bytes, 11);
});

test('public restart and RC-control collectors enforce the control-body cap without dispatching', async (t) => {
  const gateway = await startSupervisor(t);
  const { shimPort, hostsFile, health } = gateway;
  const controlHeaders = { 'x-model-gateway-control': 'rc-compatibility', 'content-type': 'application/json' };

  // /restart: over the cap is refused and dispatches nothing.
  const padded = (object, size) => {
    const base = JSON.stringify({ ...object, pad: '' });
    return JSON.stringify({ ...object, pad: 'x'.repeat(size - base.length) });
  };
  const overRestart = await request(shimPort, 'POST', '/restart', { body: padded({}, CONTROL_BODY_LIMIT_BYTES + 1) });
  assert.equal(overRestart.status, 413);
  assert.equal(overRestart.headers['x-should-retry'], 'false');
  await abortedUpload(shimPort, '/restart', '', 1000, 100);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(gateway.restartRequests(), 0, 'no rejected or aborted restart was dispatched');

  // RC control: an oversized body carrying a valid identity and reconcile
  // action must not reconcile, even though the hosts entry would bind.
  fs.writeFileSync(hostsFile, '127.0.0.1 api.anthropic.com\n');
  const reconcile = { action: 'reconcile', expectedSupervisorPid: health.supervisorPid };
  const overControl = await request(shimPort, 'POST', '/internal/rc-compatibility', { body: padded(reconcile, CONTROL_BODY_LIMIT_BYTES + 1), headers: controlHeaders });
  assert.equal(overControl.status, 413);
  await abortedUpload(shimPort, '/internal/rc-compatibility', 'X-Model-Gateway-Control: rc-compatibility\r\nContent-Type: application/json\r\n', 1000, 100);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await waitForHealthz(shimPort)).compat.port80Bound, false, 'no rejected or aborted reconcile was dispatched');

  // Exact-limit control bodies still work.
  const exactControl = await request(shimPort, 'POST', '/internal/rc-compatibility', { body: padded({ action: 'probe', expectedSupervisorPid: health.supervisorPid }, CONTROL_BODY_LIMIT_BYTES), headers: controlHeaders });
  assert.equal(exactControl.status, 200);
  assert.notEqual(JSON.parse(exactControl.body).status, 'unknown');
  const exactRestart = await request(shimPort, 'POST', '/restart', { body: padded({}, CONTROL_BODY_LIMIT_BYTES) });
  assert.equal(exactRestart.status, 202);
  assert.equal(gateway.restartRequests(), 1);
  const after = await waitForHealthz(shimPort);
  assert.equal(after.supervisorPid, health.supervisorPid);
  assert.equal(gateway.child.exitCode, null);
});
