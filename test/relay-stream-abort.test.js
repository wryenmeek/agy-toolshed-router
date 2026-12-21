'use strict';

// Upstream truncation must reach the client in bounded time, through the
// worker alone and through the public supervisor. One synthetic loopback
// "provider" plays the Anthropic upstream, the Codex proxy and the Grok
// endpoint; each scenario says how the next response is cut short. Nothing
// here uses real credentials, live providers or hosts-file edits.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { startGateway } = require('./support.js');

const CLIENT_DEADLINE_MS = 8000;

function sse(type, data) {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

const ANTHROPIC_START = sse('message_start', { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model: 'fixture', content: [], stop_reason: null } })
  + sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  + sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial ' } });
const ANTHROPIC_END = sse('content_block_stop', { type: 'content_block_stop', index: 0 })
  + sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } })
  + sse('message_stop', { type: 'message_stop' });

function grokSse(data) {
  return `data: ${JSON.stringify(data)}\n\n`;
}

const GROK_START = grokSse({ type: 'response.created', response: { id: 'resp_fixture' } })
  + grokSse({ type: 'response.output_text.delta', delta: 'partial ' });

// Each scenario writes a response, possibly cut short by destroying the
// socket after the bytes are flushed.
const SCENARIOS = {
  'sse-truncated': (res) => cut(res, 200, { 'content-type': 'text/event-stream' }, ANTHROPIC_START),
  'sse-complete': (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(ANTHROPIC_START + ANTHROPIC_END);
  },
  'json-truncated': (res) => cut(res, 200, { 'content-type': 'application/json', 'content-length': 500 }, '{"id":"msg_fixture","content":[{"type":"text","text":"par'),
  'grok-sse-truncated': (res) => cut(res, 200, { 'content-type': 'text/event-stream' }, GROK_START),
  'grok-json-truncated': (res) => cut(res, 200, { 'content-type': 'application/json', 'content-length': 500 }, '{"id":"resp_fixture","output":[{"type":"message"'),
  'grok-json-complete': (res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'resp_fixture', output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello' }] }], usage: { input_tokens: 3, output_tokens: 2 } }));
  },
  'grok-426-truncated': (res) => cut(res, 426, { 'content-type': 'application/json', 'content-length': 300 }, '{"error":"upgr'),
  'grok-426-complete': (res) => {
    res.writeHead(426, { 'content-type': 'application/json' });
    res.end('{"error":"upgrade required"}');
  },
  'grok-401-truncated': (res) => cut(res, 401, { 'content-type': 'application/json', 'content-length': 300 }, '{"error":{"message":"tok'),
  'grok-401-complete': (res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":{"message":"token expired"}}');
  },
};

function cut(res, status, headers, partial) {
  res.writeHead(status, headers);
  res.write(partial);
  setTimeout(() => res.socket.destroy(), 50);
}

async function startProvider(t) {
  const provider = { queue: [], dispatches: [] };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'gpt-5.6-sol' }] }));
    }
    req.resume();
    req.once('end', () => {
      provider.dispatches.push(req.url);
      const scenario = provider.queue.shift() || 'sse-complete';
      SCENARIOS[scenario](res);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(() => resolve()));
  });
  provider.port = server.address().port;
  provider.url = `http://127.0.0.1:${provider.port}`;
  return provider;
}

function grokHome(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'model-gateway-relay-grok-'));
  fs.writeFileSync(path.join(directory, 'auth.json'), JSON.stringify({
    'https://auth.x.ai::fixture-client': { key: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Date.now() + 3600000, oidc_client_id: 'fixture-client' },
  }));
  fs.writeFileSync(path.join(directory, 'models_cache.json'), JSON.stringify({
    models: { 'grok-4.5': { info: { id: 'grok-4.5', context_window: 500000, supports_reasoning_effort: true } } },
  }));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function gatewayEnvironment(t, provider, extra = {}) {
  return {
    CODEX_GATEWAY_ANTHROPIC_UPSTREAM: provider.url,
    CODEX_GATEWAY_PROXY_PORT: String(provider.port),
    CODEX_GATEWAY_GROK_HOME: grokHome(t),
    CODEX_GATEWAY_GROK_ENDPOINT: `${provider.url}/v1/responses`,
    CODEX_GATEWAY_REQUEST_LOG: '0',
    CODEX_GATEWAY_SENTRY: '0',
    CODEX_GATEWAY_COMPACT_STREAM_RETRY_DELAY_MS: '0',
    ...extra,
  };
}

// Posts a message and reports how the response ended: 'end' for a complete
// message, 'interrupted' when the connection closed before completion, or
// 'hung' if nothing terminal happened before the deadline.
function observe(port, payload) {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/v1/messages', agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, (res) => {
      const chunks = [];
      let settled = false;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString(), outcome, ms: Date.now() - startedAt });
      };
      const timer = setTimeout(() => {
        finish('hung');
        req.destroy();
      }, CLIENT_DEADLINE_MS);
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => finish('end'));
      res.on('error', () => finish('interrupted'));
      res.on('close', () => finish(res.complete ? 'end' : 'interrupted'));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function getJson(port, pathName) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: pathName, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

async function waitForIdleWorker(port) {
  const deadline = Date.now() + 5000;
  let health;
  while (Date.now() < deadline) {
    health = (await getJson(port, '/healthz')).body;
    if (health.activeRequests === 0) return health;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return health;
}

const ANTHROPIC = (stream) => ({ model: 'claude-haiku-4-5', max_tokens: 16, stream, messages: [{ role: 'user', content: 'hi' }] });
const GROK = (stream) => ({ model: 'claude-grok-4.5[1m]', max_tokens: 16, stream, messages: [{ role: 'user', content: 'hi' }] });
const CODEX = { model: 'claude-gpt-5.6-sol', max_tokens: 16, stream: true, system: [{ type: 'text', text: 'You are Claude Code.' }], messages: [{ role: 'user', content: 'hi' }] };

for (const mode of ['serve-worker', 'serve-shim']) {
  const where = mode === 'serve-worker' ? 'worker' : 'public supervisor';

  test(`${where}: truncated passthrough SSE and JSON end the client response without replay`, async (t) => {
    const provider = await startProvider(t);
    const { port } = await startGateway(t, mode, gatewayEnvironment(t, provider));

    provider.queue.push('sse-truncated');
    const stream = await observe(port, ANTHROPIC(true));
    assert.equal(stream.outcome, 'interrupted');
    assert.equal(stream.status, 200);
    assert.match(stream.body, /partial /, 'bytes already delivered are kept');
    assert.doesNotMatch(stream.body, /message_stop/, 'no completion is synthesized');

    provider.queue.push('json-truncated');
    const json = await observe(port, ANTHROPIC(false));
    assert.equal(json.outcome, 'interrupted');
    assert.equal(json.status, 200, 'headers already sent are not rewritten');

    assert.deepEqual(provider.dispatches, ['/v1/messages', '/v1/messages'], 'each interrupted request was dispatched once');

    provider.queue.push('sse-complete');
    const complete = await observe(port, ANTHROPIC(true));
    assert.equal(complete.outcome, 'end');
    assert.match(complete.body, /message_stop/);
  });

  test(`${where}: truncated Grok SSE is destroyed and buffered Grok responses fail completely`, async (t) => {
    const provider = await startProvider(t);
    const { port } = await startGateway(t, mode, gatewayEnvironment(t, provider));

    provider.queue.push('grok-sse-truncated');
    const stream = await observe(port, GROK(true));
    assert.equal(stream.status, 200);
    assert.equal(stream.outcome, 'interrupted');
    assert.doesNotMatch(stream.body, /message_stop/);

    for (const scenario of ['grok-json-truncated', 'grok-426-truncated', 'grok-401-truncated']) {
      provider.queue.push(scenario);
      const response = await observe(port, GROK(false));
      assert.equal(response.outcome, 'end', `${scenario} gets a complete response`);
      assert.equal(response.status, 502, scenario);
      assert.match(JSON.parse(response.body).error.message, /Grok upstream response ended early/, scenario);
    }
    assert.equal(provider.dispatches.length, 4, 'no interrupted Grok request was replayed');

    // Complete error and success controls keep their status and diagnostics.
    provider.queue.push('grok-426-complete');
    const upgrade = await observe(port, GROK(false));
    assert.deepEqual([upgrade.status, upgrade.outcome], [426, 'end']);
    assert.match(JSON.parse(upgrade.body).error.message, /Grok CLI version header is outdated/);
    provider.queue.push('grok-401-complete');
    const auth = await observe(port, GROK(false));
    assert.deepEqual([auth.status, auth.outcome], [401, 'end']);
    assert.equal(JSON.parse(auth.body).error.type, 'authentication_error');
    assert.match(JSON.parse(auth.body).error.message, /token expired/);
    provider.queue.push('grok-json-complete');
    const ok = await observe(port, GROK(false));
    assert.deepEqual([ok.status, ok.outcome], [200, 'end']);
    assert.equal(JSON.parse(ok.body).content[0].text, 'hello');
  });

  test(`${where}: a truncated Codex stream ends the client response`, async (t) => {
    const provider = await startProvider(t);
    const { port } = await startGateway(t, mode, gatewayEnvironment(t, provider));
    provider.queue.push('sse-truncated');
    const stream = await observe(port, CODEX);
    assert.equal(stream.status, 200);
    assert.equal(stream.outcome, 'interrupted');
    assert.match(stream.body, /partial /);
    assert.doesNotMatch(stream.body, /message_stop/);
    assert.deepEqual(provider.dispatches, ['/v1/messages']);
  });
}

test('a Codex compaction attempt cut by a socket reset still retries once and completes', async (t) => {
  const provider = await startProvider(t);
  const { port } = await startGateway(t, 'serve-shim', gatewayEnvironment(t, provider));
  provider.queue.push('sse-truncated', 'sse-complete');
  const response = await observe(port, {
    ...CODEX,
    system: [{ type: 'text', text: 'You are a helpful AI assistant tasked with summarizing conversations.' }],
  });
  assert.equal(response.outcome, 'end');
  assert.equal(response.status, 200);
  assert.equal(provider.dispatches.length, 2, 'existing compaction retry semantics are unchanged');
  assert.equal(response.body.split('"type":"message_start"').length - 1, 1);
  assert.match(response.body, /message_stop/);
});

test('after interrupted inference the worker returns to zero active requests and a planned drain completes', async (t) => {
  const provider = await startProvider(t);
  const { child, port } = await startGateway(t, 'serve-worker', gatewayEnvironment(t, provider));
  provider.queue.push('sse-truncated', 'grok-sse-truncated', 'grok-json-truncated');
  assert.equal((await observe(port, ANTHROPIC(true))).outcome, 'interrupted');
  assert.equal((await observe(port, GROK(true))).outcome, 'interrupted');
  assert.equal((await observe(port, GROK(false))).status, 502);
  const health = await waitForIdleWorker(port);
  assert.equal(health.activeRequests, 0);

  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  const drain = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/drain', agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(drain, 202);
  const outcome = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(false), 5000))]);
  assert.equal(outcome, true, 'the planned drain completed and the worker exited');
});

// --------------------------------------- supervisor health response buffering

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

test('an interrupted worker health response fails boundedly without stopping the supervisor', async (t) => {
  // A stand-in worker on the configured worker port lets the test cut the
  // health body that the supervisor buffers and decorates.
  let healthMode = 'ok';
  const fakeWorker = http.createServer((req, res) => {
    if (req.url === '/healthz' && healthMode === 'truncated') {
      healthMode = 'ok';
      return cut(res, 200, { 'content-type': 'application/json', 'content-length': 400 }, '{"ok":true,"vers');
    }
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, version: 'fixture', compat: {} }));
    }
    res.writeHead(404);
    res.end();
  });
  const workerPort = await freePort();
  await new Promise((resolve) => fakeWorker.listen(workerPort, '127.0.0.1', resolve));
  t.after(() => {
    fakeWorker.closeAllConnections();
    return new Promise((resolve) => fakeWorker.close(() => resolve()));
  });
  const provider = await startProvider(t);
  const { child, port } = await startGateway(t, 'serve-shim', gatewayEnvironment(t, provider, { CODEX_GATEWAY_WORKER_PORT: String(workerPort) }));

  healthMode = 'truncated';
  const interrupted = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/healthz', agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject);
  });
  assert.equal(interrupted.status, 502);
  assert.match(JSON.parse(interrupted.body).error.message, /worker health response ended early/);
  assert.equal(child.exitCode, null, 'the supervisor is still running');

  const health = await getJson(port, '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.supervisorPid, child.pid);
  assert.equal(health.body.proxyRecovery, true);
  assert.equal(typeof health.body.supervisorVersion, 'string');
  assert.equal(typeof health.body.compat, 'object');
});
