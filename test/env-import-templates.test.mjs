// Functional proof for the owner page's .env import and template runtime paths:
// - `.env` parsing matches only self-contained bundled recipes by case-exact
//   variable name, resolves aliases in preference order without dropping unused
//   aliases, and skips partial matches and templates needing extra owner config.
// - Confirmed batch import writes shaped typed secrets and working connections
//   matching `openConn`, authenticates every mechanism (Bearer, Header, Basic
//   single/pair, AWS SigV4 with optional session token, and prefixed-header
//   bindings) against a disposable HTTPS receiver via the real MCP endpoint,
//   keeps unticked and unmatched variables as plain `api-key` secrets, and
//   never leaks values.
// - Collisions (existing connection, existing secret, duplicate batch name) and
//   locked vaults fail before any write, leaving existing records untouched and
//   creating no half-made connections or stray secrets.
// - `/api/recipes/open-key-url` opens only a bundled recipe's own HTTPS keyUrl.

import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

import { RECIPES } from '../dist/recipes.js';
import { startOwnerUi } from '../dist/ui.js';

const certificate = await readFile(new URL('./fixtures/localhost-cert.pem', import.meta.url));
const privateKey = await readFile(new URL('./fixtures/localhost-key.pem', import.meta.url));

function disposable(prefix) {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

function awsEncode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}
function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
function hmac(key, value) {
  return createHmac('sha256', key).update(value).digest();
}
function verifyAwsRequest(req, body, expected) {
  const authorization = req.headers.authorization ?? '';
  const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/([^/]+)\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(authorization);
  if (!match) return false;
  const [, accessKeyId, shortDate, region, service, signedHeaderText, actualSignature] = match;
  if (accessKeyId !== expected.accessKeyId || region !== expected.region || service !== expected.service) return false;
  if (expected.sessionToken !== undefined && req.headers['x-amz-security-token'] !== expected.sessionToken) return false;
  const signedHeaders = signedHeaderText.split(';');
  const canonicalHeaders = signedHeaders
    .map(name => `${name}:${String(req.headers[name]).trim().replace(/\s+/g, ' ')}\n`)
    .join('');
  const url = new URL(req.url, 'https://receiver.invalid');
  const canonicalQuery = [...url.searchParams]
    .map(([n, v]) => [awsEncode(n), awsEncode(v)])
    .sort(([an, av], [bn, bv]) => (an !== bn ? (an < bn ? -1 : 1) : av === bv ? 0 : av < bv ? -1 : 1))
    .map(([n, v]) => `${n}=${v}`)
    .join('&');
  const canonicalRequest = [req.method, url.pathname, canonicalQuery, canonicalHeaders, signedHeaderText, sha256(body)].join('\n');
  const longDate = req.headers['x-amz-date'];
  if (typeof longDate !== 'string' || !longDate.startsWith(shortDate)) return false;
  const scope = `${shortDate}/${region}/${service}/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${longDate}\n${scope}\n${sha256(canonicalRequest)}`;
  const dateKey = hmac(`AWS4${expected.secretAccessKey}`, shortDate);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, service);
  const signingKey = hmac(serviceKey, 'aws4_request');
  return createHmac('sha256', signingKey).update(stringToSign).digest('hex') === actualSignature;
}

function makeCall(port, token, transcript) {
  return (method, path, body) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = { authorization: `Bearer ${token}` };
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.once('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        // parse-env intentionally returns the submitted text's parsed pairs;
        // no other owner response, MCP result or log may contain any value.
        if (path !== '/api/secret/parse-env') transcript.push(text);
        resolve({ status: res.statusCode, json: JSON.parse(text) });
      });
    });
    req.once('error', reject);
    req.end(payload);
  });
}

test('Import .env uses real bundled RECIPES to create working connections, blocks collisions, and opens only bundled key URLs', { timeout: 60_000 }, async t => {
  const transcript = [];
  const root = await mkdtemp(join(tmpdir(), 'blinddrop-env-templates-'));
  let runtime;
  t.after(async () => {
    await runtime?.close();
    await rm(root, { recursive: true, force: true });
  });
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const configDir = join(home, '.config', 'blinddrop');
  const vaultPath = join(configDir, 'work.enc');
  const sessionFilePath = join(configDir, 'session.json');
  const logPath = join(configDir, 'vault.enc.events.jsonl');

  const passphrase = disposable('pass');
  const keys = {
    openai: disposable('sk_openai'),
    anthropic: disposable('sk_anthropic'),
    stripePrimary: disposable('sk_stripe_primary'),
    stripeSecondary: disposable('sk_stripe_secondary'),
    twilioSid: disposable('SK_twilio'),
    twilioSecret: disposable('twilio_secret'),
    postmark: disposable('pm_token'),
    awsId: `AKIA${randomBytes(8).toString('hex').toUpperCase()}`,
    awsSecret: randomBytes(24).toString('base64'),
    awsSession: disposable('aws_sess'),
    modalId: disposable('ak_modal'),
    modalSecret: disposable('as_modal'),
    b2Id: disposable('b2_id'),
    b2Secret: disposable('b2_secret'),
    custom: disposable('custom_val'),
    lowercase: disposable('lower_val'),
    together: disposable('tog_val'),
  };

  const hits = [];
  const receiver = createHttpsServer({ cert: certificate, key: privateKey }, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'https://127.0.0.1');
    let ok = false;
    if (url.pathname === '/openai') {
      ok = req.headers.authorization === `Bearer ${keys.openai}`;
    } else if (url.pathname === '/anthropic') {
      ok = req.headers['x-api-key'] === keys.anthropic;
    } else if (url.pathname === '/stripe') {
      ok = req.headers.authorization === `Basic ${Buffer.from(`${keys.stripePrimary}:`).toString('base64')}`;
    } else if (url.pathname === '/twilio') {
      ok = req.headers.authorization === `Basic ${Buffer.from(`${keys.twilioSid}:${keys.twilioSecret}`).toString('base64')}`;
    } else if (url.pathname === '/aws') {
      ok = verifyAwsRequest(req, body, {
        accessKeyId: keys.awsId,
        secretAccessKey: keys.awsSecret,
        sessionToken: keys.awsSession,
        region: 'us-east-1',
        service: 'sts',
      });
    }
    hits.push({ path: url.pathname, ok });
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => {
    receiver.close();
    receiver.closeAllConnections();
  });
  const receiverOrigin = `https://127.0.0.1:${receiver.address().port}`;

  const openedUrls = [];
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    // Runs against the real default bundled RECIPES (no recipe override).
    runtime = await startOwnerUi({
      configDir,
      sessionPort: 0,
      visitAuthorizationUrl: async url => { openedUrls.push(url); },
    });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }

  const call = makeCall(Number(new URL(runtime.url).port), runtime.token, transcript);

  // 1. Create and unlock the `work` vault.
  assert.equal((await call('POST', '/api/vault/create', { name: 'work', path: vaultPath, passphrase })).status, 200);

  // 2. Partial match (Twilio SID without secret) offers NO half-made connection.
  const partial = await call('POST', '/api/secret/parse-env', {
    vault: 'work',
    text: `TWILIO_API_KEY=${keys.twilioSid}\n`,
  });
  assert.equal(partial.status, 200);
  assert.deepEqual(partial.json.connections, []);

  // 3. Full `.env` parse against real bundled RECIPES: eligible self-contained
  //    recipes match; aliases resolve in preference order; ineligible and
  //    lowercase entries stay unmatched.
  const dotenvText = [
    `OPENAI_API_KEY=${keys.openai}`,
    `openai_api_key=${keys.lowercase}`,
    `ANTHROPIC_API_KEY=${keys.anthropic}`,
    `STRIPE_API_KEY=${keys.stripeSecondary}`,
    `STRIPE_SECRET_KEY=${keys.stripePrimary}`,
    `TWILIO_API_KEY=${keys.twilioSid}`,
    `TWILIO_API_SECRET=${keys.twilioSecret}`,
    `POSTMARK_SERVER_TOKEN=${keys.postmark}`,
    `AWS_ACCESS_KEY_ID=${keys.awsId}`,
    `AWS_SECRET_ACCESS_KEY=${keys.awsSecret}`,
    `AWS_SESSION_TOKEN=${keys.awsSession}`,
    `MODAL_TOKEN_ID=${keys.modalId}`,
    `MODAL_TOKEN_SECRET=${keys.modalSecret}`,
    `B2_APPLICATION_KEY_ID=${keys.b2Id}`,
    `B2_APPLICATION_KEY=${keys.b2Secret}`,
    `CUSTOM_UNMATCHED=${keys.custom}`,
  ].join('\n');

  const parsed = await call('POST', '/api/secret/parse-env', { vault: 'work', text: dotenvText });
  assert.equal(parsed.status, 200);
  const byRecipe = new Map(parsed.json.connections.map(c => [c.recipe, c]));
  assert.deepEqual(
    [...byRecipe.keys()].sort(),
    ['anthropic', 'aws', 'openai', 'postmark', 'stripe', 'twilio'],
    'only self-contained recipes with all required env vars are offered',
  );
  // Stripe prefers STRIPE_SECRET_KEY over STRIPE_API_KEY even when STRIPE_API_KEY appeared first in .env.
  assert.deepEqual(byRecipe.get('stripe').fields, { secret_key: 'STRIPE_SECRET_KEY' });
  assert.deepEqual(byRecipe.get('stripe').variables, ['STRIPE_SECRET_KEY']);
  // AWS captures optional session token alongside both required fields.
  assert.deepEqual(byRecipe.get('aws').fields, {
    aws_access_key_id: 'AWS_ACCESS_KEY_ID',
    aws_secret_access_key: 'AWS_SECRET_ACCESS_KEY',
    aws_session_token: 'AWS_SESSION_TOKEN',
  });
  for (const excluded of ['modal', 'backblaze', 'aws-kms', 'aws-ses', 'tigris', 'github-oauth', 'google', 'dropbox']) {
    assert.equal(byRecipe.has(excluded), false, `${excluded} must not be offered as a ready connection`);
  }

  // 4. Confirm import: 5 ready connections (renaming anthropic -> claude-work),
  //    with Postmark unticked into plain secrets alongside unused alias & unmatched keys.
  const imported = await call('POST', '/api/secret/import-env', {
    vault: 'work',
    secrets: {
      'stripe-api-key': keys.stripeSecondary,
      'postmark-server-token': keys.postmark,
      'custom-unmatched': keys.custom,
      'lowercase-openai': keys.lowercase,
    },
    connections: [
      { recipe: 'openai', name: 'openai', values: { api_key: keys.openai } },
      { recipe: 'anthropic', name: 'claude-work', values: { api_key: keys.anthropic } },
      { recipe: 'stripe', name: 'stripe', values: { secret_key: keys.stripePrimary } },
      { recipe: 'twilio', name: 'twilio', values: { username: keys.twilioSid, password: keys.twilioSecret } },
      {
        recipe: 'aws',
        name: 'aws',
        values: {
          aws_access_key_id: keys.awsId,
          aws_secret_access_key: keys.awsSecret,
          aws_session_token: keys.awsSession,
        },
      },
    ],
  });
  assert.equal(imported.status, 200);

  const listed = await call('GET', '/api/list');
  assert.equal(listed.status, 200);
  const secretsByName = new Map(listed.json.vaults[0].secrets.map(s => [s.name, s]));
  const connsByName = new Map(listed.json.connections.map(c => [c.name, c]));

  assert.equal(secretsByName.size, 9, '5 bundle secrets + 4 plain secrets, no duplicates');
  assert.equal(connsByName.size, 5);

  assert.equal(secretsByName.get('openai').type, 'openai');
  assert.deepEqual(secretsByName.get('openai').fields, [
    { id: 'api_key', label: 'API key', masked: true, multiline: false, set: true },
  ]);
  assert.deepEqual(secretsByName.get('openai').usedBy, ['openai']);
  assert.equal(connsByName.get('openai').origin, 'https://api.openai.com');
  assert.equal(connsByName.get('openai').definition.recipe, 'openai');
  assert.equal(connsByName.get('openai').definition.allowPrivate, false);
  assert.equal(connsByName.get('openai').inSession, true);

  assert.equal(secretsByName.get('claude-work').type, 'anthropic');
  assert.deepEqual(secretsByName.get('claude-work').usedBy, ['claude-work']);
  assert.equal(connsByName.get('claude-work').definition.recipe, 'anthropic');
  assert.equal(connsByName.get('claude-work').origin, 'https://api.anthropic.com');

  assert.equal(secretsByName.get('stripe').type, 'stripe');
  assert.equal(secretsByName.get('twilio').type, 'twilio');
  assert.equal(secretsByName.get('aws').type, 'aws');
  assert.deepEqual(
    secretsByName.get('aws').fields.map(f => f.id).sort(),
    ['aws_access_key_id', 'aws_secret_access_key', 'aws_session_token'],
  );

  for (const plainName of ['stripe-api-key', 'postmark-server-token', 'custom-unmatched', 'lowercase-openai']) {
    const s = secretsByName.get(plainName);
    assert.equal(s.type, 'api-key');
    assert.deepEqual(s.fields.map(f => f.id), ['token']);
    assert.deepEqual(s.usedBy, []);
  }

  // 5. Prove every imported connection's auth & secret fields work over real
  //    HTTPS via MCP by keeping each `definition.auth` untouched and aiming
  //    only its origin at our local disposable receiver.
  for (const connName of ['openai', 'claude-work', 'stripe', 'twilio', 'aws']) {
    const original = connsByName.get(connName).definition;
    const redirected = await call('POST', '/api/connection/import', {
      vault: 'work',
      name: connName,
      definition: { ...original, origin: receiverOrigin, allowPrivate: true },
    });
    assert.equal(redirected.status, 200);
  }

  const session = JSON.parse(readFileSync(sessionFilePath, 'utf8'));
  const client = new Client({ name: 'env-import-verifier', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(session.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${session.token}` } },
  }));
  t.after(() => client.close());

  const calls = [
    { connection: 'openai', path: '/openai' },
    { connection: 'claude-work', path: '/anthropic' },
    { connection: 'stripe', path: '/stripe' },
    { connection: 'twilio', path: '/twilio' },
    { connection: 'aws', method: 'POST', path: '/aws', body: 'Action=GetCallerIdentity&Version=2011-06-15' },
  ];
  for (const args of calls) {
    const result = await client.callTool({ name: 'execute_http', arguments: args });
    transcript.push(JSON.stringify(result.structuredContent ?? result));
    assert.equal(result.isError, undefined, `${args.connection} failed: ${JSON.stringify(result)}`);
    assert.equal(result.structuredContent.status, 200, `${args.connection} did not authenticate`);
  }
  assert.deepEqual(hits, [
    { path: '/openai', ok: true },
    { path: '/anthropic', ok: true },
    { path: '/stripe', ok: true },
    { path: '/twilio', ok: true },
    { path: '/aws', ok: true },
  ]);

  // 6. Collisions fail atomically before any write:
  //    (a) Existing connection name collision leaves `openai` untouched and writes no sibling entry.
  const connCollision = await call('POST', '/api/secret/import-env', {
    vault: 'work',
    secrets: { 'should-not-exist': disposable('nope') },
    connections: [
      { recipe: 'together', name: 'together', values: { api_key: keys.together } },
      { recipe: 'openai', name: 'openai', values: { api_key: disposable('wrong_openai') } },
    ],
  });
  assert.equal(connCollision.status, 400);

  //    (b) Existing secret name collision leaves `custom-unmatched` untouched.
  const secretCollision = await call('POST', '/api/secret/import-env', {
    vault: 'work',
    secrets: {},
    connections: [
      { recipe: 'together', name: 'custom-unmatched', values: { api_key: keys.together } },
    ],
  });
  assert.equal(secretCollision.status, 400);

  //    (c) Same-batch collision between connection name and plain secret name.
  const batchCollision = await call('POST', '/api/secret/import-env', {
    vault: 'work',
    secrets: { together: disposable('clash') },
    connections: [
      { recipe: 'together', name: 'together', values: { api_key: keys.together } },
    ],
  });
  assert.equal(batchCollision.status, 400);

  const afterCollisions = await call('GET', '/api/list');
  const afterSecrets = new Map(afterCollisions.json.vaults[0].secrets.map(s => [s.name, s]));
  const afterConns = new Map(afterCollisions.json.connections.map(c => [c.name, c]));
  assert.equal(afterSecrets.has('should-not-exist'), false);
  assert.equal(afterSecrets.has('together'), false);
  assert.equal(afterConns.has('together'), false);
  assert.equal(afterConns.has('custom-unmatched'), false);
  assert.equal(afterSecrets.get('custom-unmatched').type, 'api-key');

  const stillOriginal = await client.callTool({ name: 'execute_http', arguments: { connection: 'openai', path: '/openai' } });
  transcript.push(JSON.stringify(stillOriginal.structuredContent ?? stillOriginal));
  assert.equal(stillOriginal.structuredContent.status, 200, 'existing openai connection kept its original key');

  // 7. `/api/recipes/open-key-url` opens only bundled HTTPS key URLs (including fragment URLs like AWS IAM).
  assert.equal((await call('POST', '/api/recipes/open-key-url', { id: 'openai' })).status, 200);
  assert.equal((await call('POST', '/api/recipes/open-key-url', { id: 'aws' })).status, 200);
  assert.equal((await call('POST', '/api/recipes/open-key-url', { id: 'custom' })).status, 400);
  assert.equal((await call('POST', '/api/recipes/open-key-url', { id: 'not-a-recipe' })).status, 400);
  assert.deepEqual(openedUrls, [
    'https://platform.openai.com/api-keys',
    'https://console.aws.amazon.com/iam/home#/security_credentials',
  ]);

  // 8. Locking the vault rejects import-env before any write.
  assert.equal((await call('POST', '/api/vault/lock', { name: 'work' })).status, 200);
  const lockedImport = await call('POST', '/api/secret/import-env', {
    vault: 'work',
    secrets: {},
    connections: [{ recipe: 'together', name: 'together', values: { api_key: keys.together } }],
  });
  assert.equal(lockedImport.status, 403);
  assert.equal(lockedImport.json.error.code, 'ACCESS_DENIED');

  // 9. No disposable key or passphrase leaked into responses or Activity log.
  const log = existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  const allOutput = `${transcript.join('')}${log}`;
  for (const secret of [passphrase, ...Object.values(keys)]) {
    assert.equal(allOutput.includes(secret), false, 'credential material leaked into owner or agent output');
  }
});

test('Import .env wires prefixed-header bindings (Discord, PagerDuty) into working HTTPS requests', { timeout: 60_000 }, async t => {
  const transcript = [];
  const root = await mkdtemp(join(tmpdir(), 'blinddrop-env-bindings-'));
  let runtime;
  t.after(async () => {
    await runtime?.close();
    await rm(root, { recursive: true, force: true });
  });
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const configDir = join(home, '.config', 'blinddrop');
  const vaultPath = join(configDir, 'work.enc');
  const sessionFilePath = join(configDir, 'session.json');

  const passphrase = disposable('pass');
  const discordToken = disposable('discord');
  const pagerdutyKey = disposable('pagerduty');
  const discordTest = RECIPES.find(r => r.id === 'discord').usage.example;
  const pagerdutyTest = RECIPES.find(r => r.id === 'pagerduty').usage.example;

  const hits = [];
  const receiver = createHttpsServer({ cert: certificate, key: privateKey }, (req, res) => {
    const url = new URL(req.url, 'https://127.0.0.1');
    let ok = false;
    if (url.pathname === discordTest.path) ok = req.headers.authorization === `Bot ${discordToken}`;
    else if (url.pathname === pagerdutyTest.path) ok = req.headers.authorization === `Token token=${pagerdutyKey}`;
    hits.push({ path: url.pathname, ok });
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => {
    receiver.close();
    receiver.closeAllConnections();
  });
  const receiverOrigin = `https://127.0.0.1:${receiver.address().port}`;

  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    // Runs against the real default bundled RECIPES (no recipe override).
    runtime = await startOwnerUi({ configDir, sessionPort: 0 });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }

  const call = makeCall(Number(new URL(runtime.url).port), runtime.token, transcript);
  assert.equal((await call('POST', '/api/vault/create', { name: 'work', path: vaultPath, passphrase })).status, 200);

  const parsed = await call('POST', '/api/secret/parse-env', {
    vault: 'work',
    text: `DISCORD_TOKEN=${discordToken}\nPAGERDUTY_TOKEN=${pagerdutyKey}\n`,
  });
  assert.equal(parsed.status, 200);
  assert.deepEqual(parsed.json.connections.map(c => c.recipe).sort(), ['discord', 'pagerduty']);

  const imported = await call('POST', '/api/secret/import-env', {
    vault: 'work',
    secrets: {},
    connections: [
      { recipe: 'discord', name: 'discord', values: { bot_token: discordToken } },
      { recipe: 'pagerduty', name: 'pagerduty', values: { api_key: pagerdutyKey } },
    ],
  });
  assert.equal(imported.status, 200);

  const listed = await call('GET', '/api/list');
  for (const name of ['discord', 'pagerduty']) {
    const def = listed.json.connections.find(c => c.name === name).definition;
    assert.equal(
      (await call('POST', '/api/connection/import', {
        vault: 'work',
        name,
        definition: { ...def, origin: receiverOrigin, allowPrivate: true },
      })).status,
      200,
    );
  }

  const session = JSON.parse(readFileSync(sessionFilePath, 'utf8'));
  const client = new Client({ name: 'env-bindings-verifier', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(session.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${session.token}` } },
  }));
  t.after(() => client.close());

  for (const [connection, example] of [['discord', discordTest], ['pagerduty', pagerdutyTest]]) {
    const res = await client.callTool({ name: 'execute_http', arguments: { ...example, connection } });
    assert.equal(res.isError, undefined);
    assert.equal(res.structuredContent.status, 200);
  }
  assert.deepEqual(hits, [
    { path: discordTest.path, ok: true },
    { path: pagerdutyTest.path, ok: true },
  ]);
});
