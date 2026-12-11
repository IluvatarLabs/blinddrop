// A team member pass must never leak: `run --app --team` gives its program a
// relay token, never the pass, and the pass never reaches the provider or the
// activity log. One run of the real CLI against an in-process team host behind
// a TLS front, plus direct security checks on the local relay.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { cli } from './support/owner-session.mjs';

const key = readFileSync(new URL('./fixtures/localhost-key.pem', import.meta.url));
const cert = readFileSync(new URL('./fixtures/localhost-cert.pem', import.meta.url));

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

async function freePort() {
  const server = createTcpServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('run --app --team never hands the member pass to its program, the provider or the log', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'blinddrop-team-relay-'));
  const hostHome = join(scratch, 'host');
  const memberHome = join(scratch, 'member');
  mkdirSync(memberHome);
  const previousHome = process.env.HOME;
  process.env.HOME = hostHome;
  const { startOwnerUi } = await import('../dist/ui.js');
  const { encodeInvite } = await import('../dist/team-invite.js');

  const pass = randomBytes(32).toString('base64url');
  const providerKey = randomBytes(32).toString('base64url');
  const seen = [];
  const provider = createHttpsServer({ key, cert }, (request, response) => {
    seen.push(JSON.stringify(request.rawHeaders) + request.url);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  // The team's HTTPS front, keeping Host; it drops hop-by-hop headers as real proxies do.
  let agentPort;
  const front = createHttpsServer({ key, cert }, (request, response) => {
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name !== 'connection'));
    const upstream = httpRequest({ host: '127.0.0.1', port: agentPort, path: request.url, method: request.method, headers }, reply => {
      response.writeHead(reply.statusCode, reply.headers);
      reply.pipe(response);
    });
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
  });
  const providerPort = await listen(provider);
  const frontPort = await listen(front);
  agentPort = await freePort();
  const ownerPort = await freePort();

  const ui = await startOwnerUi({
    port: ownerPort, sessionPort: agentPort,
    team: { admit: presented => presented === pass ? { member: { id: 'm1', name: 'alice' } } : { refused: null }, publicHost: `localhost:${frontPort}` },
  });
  try {
    const owner = async (path, body) => {
      const response = await fetch(new URL(path, ui.url), { method: 'POST', headers: { authorization: `Bearer ${ui.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(response.status, 200, path);
    };
    await owner('/api/vault/create', { name: 'default', path: join(hostHome, '.config', 'blinddrop', 'vault.enc'), passphrase: randomBytes(16).toString('hex') });
    await owner('/api/secret/set', { vault: 'default', name: 'key', type: 'api-key', fields: { value: { value: providerKey, label: 'Key', masked: true, multiline: false } } });
    await owner('/api/connection/set', { vault: 'default', name: 'echo', origin: `https://127.0.0.1:${providerPort}`, allowPrivate: true, auth: { type: 'bearer', secret: 'key' } });

    const env = { HOME: memberHome, PATH: process.env.PATH };
    const run = (args, input) => new Promise(resolve => {
      const child = spawn(process.execPath, [cli, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      child.once('exit', status => resolve({ status, output }));
      child.stdin.end(input ?? '');
    });
    const invite = encodeInvite({ name: 'alice', pass, route: { kind: 'https', url: `https://localhost:${frontPort}`, ca: cert.toString('utf8') } });
    const joined = await run(['team', 'join'], invite);
    assert.equal(joined.status, 0, joined.output);
    assert.equal(joined.output.includes(pass), false);

    const report = join(scratch, 'report.json');
    const program = `const fs = require('node:fs');
      fetch(process.env.BLINDDROP_BASE_URL + 'check', { headers: { authorization: 'Bearer ' + process.env.BLINDDROP_TOKEN } })
        .then(r => r.status, e => String(e))
        .then(status => fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({ env: process.env, status })));`;
    const ran = await run(['run', '--app', '--team', 'echo', '--api-key-env', 'OPENAI_API_KEY', '--', process.execPath, '-e', program]);
    assert.equal(ran.status, 0, ran.output);
    const { env: childEnv, status } = JSON.parse(readFileSync(report, 'utf8'));
    assert.equal(status, 200);
    assert.equal(JSON.stringify(childEnv).includes(pass), false, 'the program environment holds the pass');
    assert.match(childEnv.BLINDDROP_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/api\/echo\/$/);
    assert.notEqual(childEnv.BLINDDROP_TOKEN, pass);
    assert.equal(childEnv.OPENAI_API_KEY, childEnv.BLINDDROP_TOKEN);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].includes(pass), false, 'the provider received the pass');
    assert.equal(seen[0].includes(providerKey), true, 'the provider key was attached');
    const log = readFileSync(join(hostHome, '.config', 'blinddrop', 'vault.enc.events.jsonl'), 'utf8');
    assert.equal(log.includes(pass), false, 'the activity log holds the pass');
    assert.match(log, /"member":\{"id":"m1","name":"alice"\}/);
  } finally {
    await ui.close();
    for (const server of [front, provider]) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    process.env.HOME = previousHome;
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('relay blocks path traversal, reflects no pass in headers, and settles pre-response and post-close aborts cleanly', async () => {
  const { startRelay, TeamLink } = await import('../dist/team-client.js');
  const pass = randomBytes(32).toString('base64url');
  const seen = [];
  let holdResponse = false;
  let releaseHeld = null;
  let reflectPassHeader = false;

  const teamHost = createHttpsServer({ key, cert }, (request, response) => {
    if (request.url === '/mcp' && request.method === 'GET' && !request.headers.authorization) {
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'ACCESS_DENIED', message: 'denied' } }));
      return;
    }
    seen.push({ method: request.method, url: request.url });
    if (holdResponse) {
      releaseHeld = () => {
        if (!response.destroyed) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{"late":true}');
        }
      };
      return;
    }
    if (reflectPassHeader) {
      response.writeHead(200, { 'content-type': 'application/json', 'x-echo': `leak-${pass}-end` });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ url: request.url }));
  });
  const hostPort = await listen(teamHost);
  const link = new TeamLink();
  const team = {
    name: 'alice',
    pass,
    route: { kind: 'https', url: `https://localhost:${hostPort}`, ca: cert.toString('utf8') },
  };
  const relay = await startRelay(link, team, 'allowed');
  const baseUrl = new URL(relay.connections.allowed);

  const rawRequest = (path) => new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port: Number(baseUrl.port),
      method: 'GET',
      path,
      headers: {
        host: baseUrl.host,
        authorization: `Bearer ${relay.token}`,
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    // 1. Path traversal, encoded traversal, backslash, control chars, double slash, bad percent-encoding
    const badPaths = [
      '/api/allowed/../other/secret',
      '/api/allowed/../../mcp',
      '/api/allowed/%2e%2e/other',
      '/api/allowed/%2E./other',
      '/api/allowed/./x',
      '/api/allowed/%2e/x',
      '/api/allowed/a\\b',
      '/api/allowed/a%5cb',
      '/api/allowed/a%2fb',
      '/api/allowed//x',
      '/api/allowed//v1/items',
      '/api/allowed/%ZZ',
      '/api/allowed/x#frag',
      '/api/other/ok',
      '/mcp',
    ];
    for (const path of badPaths) {
      const res = await rawRequest(path);
      assert.equal(res.status, 403, `expected 403 for ${path}, got ${res.status}`);
      assert.equal(JSON.parse(res.body).error.code, 'ACCESS_DENIED', path);
    }
    assert.equal(seen.length, 0, `upstream should never receive traversal attempts, saw ${JSON.stringify(seen)}`);

    // Legitimate encoded connection name is canonicalized and query preserved (including URLs with //)
    const ok = await rawRequest('/api/%61llowed/v1/items?a=1&b=2');
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).url, '/api/allowed/v1/items?a=1&b=2');
    const urlQuery = await rawRequest('/api/allowed/v1/items?callback=https://example.com');
    assert.equal(urlQuery.status, 200);
    assert.equal(JSON.parse(urlQuery.body).url, '/api/allowed/v1/items?callback=https://example.com');

    // 2. Response header carrying the member pass is refused before leaking
    reflectPassHeader = true;
    const blocked = await rawRequest('/api/allowed/check');
    reflectPassHeader = false;
    assert.equal(blocked.status, 502);
    assert.equal(JSON.parse(blocked.body).error.code, 'RESPONSE_BLOCKED');
    assert.equal(blocked.body.includes(pass), false);

    // 3. Pre-response client abort settles cleanly without hanging or leaking
    holdResponse = true;
    const preAbortReq = httpRequest({
      host: '127.0.0.1',
      port: Number(baseUrl.port),
      method: 'GET',
      path: '/api/allowed/slow',
      headers: { host: baseUrl.host, authorization: `Bearer ${relay.token}` },
    });
    preAbortReq.on('error', () => undefined);
    preAbortReq.end();
    await new Promise(resolve => setTimeout(resolve, 100));
    preAbortReq.destroy();
    await new Promise(resolve => setTimeout(resolve, 100));

    // 4. Closing relay while a request is waiting before response settles promptly (post-close abort)
    const inflightReq = httpRequest({
      host: '127.0.0.1',
      port: Number(baseUrl.port),
      method: 'GET',
      path: '/api/allowed/slow2',
      headers: { host: baseUrl.host, authorization: `Bearer ${relay.token}` },
    });
    inflightReq.on('error', () => undefined);
    inflightReq.end();
    await new Promise(resolve => setTimeout(resolve, 100));
    const closeStart = Date.now();
    await relay.close();
    assert.ok(Date.now() - closeStart < 3000, 'relay.close() must settle promptly with pre-response request open');
    releaseHeld?.();
  } finally {
    await relay.close();
    link.close();
    const closed = new Promise(resolve => teamHost.close(resolve));
    teamHost.closeAllConnections();
    await closed;
  }
});
