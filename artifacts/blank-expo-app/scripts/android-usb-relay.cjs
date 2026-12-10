// Run on the connected computer; adb reverse tcp:8787 tcp:8787 forwards
// Android's loopback port here. No dependencies, storage, or public listener.
const http = require('node:http');
const https = require('node:https');

const origin = process.env.TRANSLATION_TEST_UPSTREAM;
if (!origin || !/^https:\/\/[^/]+\/?$/.test(origin)) {
  console.error('Set TRANSLATION_TEST_UPSTREAM to the HTTPS origin of the running test API.');
  process.exit(1);
}

const upstreamOrigin = new URL(origin);
const server = http.createServer((incoming, outgoing) => {
  // Restrict this helper to the test API. Do not make it an open HTTP proxy.
  if (!incoming.url?.startsWith('/api/translation/')) {
    outgoing.writeHead(404).end();
    return;
  }

  const target = new URL(incoming.url, upstreamOrigin);
  const headers = { ...incoming.headers, host: upstreamOrigin.host };
  delete headers.connection;
  // A private Replit development URL needs a Development external-access
  // token. Keep it on the computer, never in the installed Android APK.
  if (process.env.REPLIT_TEST_ACCESS_TOKEN) {
    headers.authorization = `Bearer ${process.env.REPLIT_TEST_ACCESS_TOKEN}`;
  }
  const upstream = https.request(target, { method: incoming.method, headers }, (response) => {
    outgoing.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(outgoing);
  });
  upstream.on('error', (error) => {
    console.error(`Upstream request failed: ${error.message}`);
    if (!outgoing.headersSent) outgoing.writeHead(502).end('Test API unavailable.');
    else outgoing.destroy(error);
  });
  incoming.on('aborted', () => upstream.destroy());
  incoming.pipe(upstream);
});

server.listen(8787, '127.0.0.1', () => {
  console.log('Android USB relay listening on 127.0.0.1:8787 (keep this window open).');
});