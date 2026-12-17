'use strict';

// Truthful termination for relayed HTTP responses.
//
// When an upstream response is interrupted (socket destroyed, `aborted`,
// `error`, or `close` before the message completed), a relay that only pipes
// or waits for `end` leaves its downstream response open forever. These
// helpers make that interruption reach the downstream client in bounded time:
//
// - After downstream headers were sent, the downstream response is destroyed.
//   Bytes already delivered stay delivered; headers are never rewritten and a
//   successful completion is never synthesized.
// - Before downstream headers, a complete 502 is sent instead of a reset. A
//   reset before headers looks like a failed request to the supervisor, whose
//   existing request-error retry would then replay the inference request.

function onUpstreamInterrupted(upstream, handler) {
  let fired = false;
  const fire = () => {
    if (fired) return;
    fired = true;
    handler();
  };
  upstream.once('aborted', fire);
  upstream.on('error', fire);
  upstream.once('close', () => {
    if (!upstream.complete) fire();
  });
}

function failRelayedResponse(downstream, message) {
  if (downstream.writableEnded || downstream.destroyed) return;
  if (downstream.headersSent) {
    downstream.destroy();
    return;
  }
  const body = JSON.stringify({ type: 'error', error: { type: 'api_error', message } });
  downstream.writeHead(502, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  downstream.end(body);
}

module.exports = { failRelayedResponse, onUpstreamInterrupted };
