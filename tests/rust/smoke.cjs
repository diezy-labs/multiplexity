const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createServer } = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  resolveWorkspaceRoot,
  requirePackage,
  startRustServer,
} = require('./browser-lib.cjs');

const { io } = requirePackage('socket.io-client', resolveWorkspaceRoot());

function createHttpClient(origin) {
  let cookies = '';
  const cookieJar = new Map();
  async function call(route, method = 'GET', body, expected = 200) {
    const response = await fetch(origin + route, {
      method,
      headers: {
        Origin: origin,
        ...(cookies ? { Cookie: cookies } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const allowed = Array.isArray(expected) ? expected : [expected];
    if (!allowed.includes(response.status)) {
      const errText = await response.text().catch(() => '');
      assert.fail(`${method} ${route}: expected ${allowed.join('/')} got ${response.status} (${errText})`);
    }
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0];
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      if (/Max-Age=0(?:;|$)/i.test(cookie)) cookieJar.delete(name);
      else cookieJar.set(name, pair.slice(separator + 1));
    }
    cookies = [...cookieJar].map(([name, value]) => `${name}=${value}`).join('; ');
    return response.status === 204 ? null : response.json();
  }
  return { call, getCookies: () => cookies };
}

async function startMockServer(handler) {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
    });
    req.on('end', () => {
      let body = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      handler(req, res, { raw, body });
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

function generateLocalhostCert() {
  const derLen = n => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
  const tlv = (tag, b) => Buffer.concat([Buffer.from([tag]), derLen(b.length), b]);
  const seq = (...a) => tlv(0x30, Buffer.concat(a));
  const set = (...a) => tlv(0x31, Buffer.concat(a));
  const oid = bytes => tlv(0x06, Buffer.from(bytes));
  const utf8 = s => tlv(0x0c, Buffer.from(s));
  const utc = s => tlv(0x17, Buffer.from(s));
  const int = b => (b[0] & 0x80 ? tlv(0x02, Buffer.concat([Buffer.from([0]), b])) : tlv(0x02, b));
  const bitstr = b => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
  const alg = seq(oid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])); // ecdsa-with-SHA256
  const validity = seq(utc('250101000000Z'), utc('350101000000Z'));
  const toPem = der => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

  const caKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const leafKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const caName = seq(set(seq(oid([0x55, 0x04, 0x03]), utf8('Smoke Test CA'))));
  const leafName = seq(set(seq(oid([0x55, 0x04, 0x03]), utf8('127.0.0.1'))));

  // Root CA (CA:TRUE, keyCertSign) + leaf server cert (CA:FALSE, serverAuth, SAN IP:127.0.0.1) for rustls/webpki.
  const caExts = seq(
    seq(oid([0x55, 0x1d, 0x13]), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, seq(Buffer.from([0x01, 0x01, 0xff])))),
    seq(oid([0x55, 0x1d, 0x0f]), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, bitstr(Buffer.from([0x04]))))
  );
  const caTbs = seq(
    tlv(0xa0, int(Buffer.from([2]))),
    int(Buffer.from([1])),
    alg,
    caName,
    validity,
    caName,
    caKeys.publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, caExts)
  );
  const caDer = seq(caTbs, alg, bitstr(crypto.sign('sha256', caTbs, caKeys.privateKey)));

  const leafExts = seq(
    seq(oid([0x55, 0x1d, 0x13]), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, seq())),
    seq(oid([0x55, 0x1d, 0x0f]), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, bitstr(Buffer.from([0x80])))),
    seq(oid([0x55, 0x1d, 0x25]), tlv(0x04, seq(oid([0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01])))),
    seq(oid([0x55, 0x1d, 0x11]), tlv(0x04, seq(tlv(0x87, Buffer.from([127, 0, 0, 1])))))
  );
  const leafTbs = seq(
    tlv(0xa0, int(Buffer.from([2]))),
    int(Buffer.from([2])),
    alg,
    caName,
    validity,
    leafName,
    leafKeys.publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, leafExts)
  );
  const leafDer = seq(leafTbs, alg, bitstr(crypto.sign('sha256', leafTbs, caKeys.privateKey)));
  return {
    ca: toPem(caDer),
    cert: toPem(leafDer),
    key: leafKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

async function startHttpsMockServer(handler) {
  const { ca, cert, key } = generateLocalhostCert();
  const server = https.createServer({ cert, key }, (req, res) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
    });
    req.on('end', () => {
      let body = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      handler(req, res, { raw, body });
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = `https://127.0.0.1:${server.address().port}`;
  return {
    url,
    cert: ca,
    close: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

function seedSecondUser(dataDir, sourceUsername, targetId, targetUsername) {
  const dbPath = path.join(dataDir, 'multiplexity.db');
  const db = new DatabaseSync(dbPath);
  try {
    const row = db
      .prepare('SELECT password_hash FROM users WHERE username = ?')
      .get(sourceUsername);
    assert.ok(row?.password_hash, `Missing seed user ${sourceUsername}`);
    db.prepare(
      'INSERT OR REPLACE INTO users(id, username, password_hash) VALUES(?, ?, ?)'
    ).run(targetId, targetUsername, row.password_hash);
  } finally {
    db.close();
  }
}

async function loginUser(client, username, password) {
  const csrf = await client.call('/api/auth/csrf');
  await client.call('/api/auth/callback/credentials', 'POST', {
    username,
    password,
    csrfToken: csrf.csrfToken,
  });
  assert.equal((await client.call('/api/auth/session')).user.name, username);
}

async function readSse(origin, cookies, headers, needle) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(origin + '/api/notifications/stream', {
      headers: { Origin: origin, Cookie: cookies, Accept: 'text/event-stream', ...headers },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes(needle)) {
      const { value, done } = await reader.read();
      assert.ok(!done, `SSE ended before "${needle}": ${text}`);
      text += decoder.decode(value, { stream: true });
    }
    return text;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function verifyNotificationsStream(origin, clientA, receiptId) {
  const list = await clientA.call('/api/notifications');
  const denied = list.notifications.find(n => n.sourceId === receiptId);
  assert.ok(denied, 'denied receipt should create a notification');
  assert.equal(denied.category, 'guard');
  assert.equal(denied.targetUrl, `/activity?id=${receiptId}`);
  assert.equal(list.unreadCount, 1);
  const replay = await readSse(origin, clientA.getCookies(), { 'Last-Event-ID': '0' }, receiptId);
  assert.ok(replay.includes('event: ready') && replay.includes('event: notification'));
  const unauth = await fetch(origin + '/api/notifications/stream', { headers: { Origin: origin } });
  assert.equal(unauth.status, 401);
  assert.equal((await clientA.call(`/api/notifications/${denied.id}`, 'PATCH', { read: true })).notification.readAt !== null, true);
  assert.equal((await clientA.call('/api/notifications/unread-count')).unreadCount, 0);
}

async function verifyMcpHitlAndPagination(clientA) {
  const mcpCalls = [];
  const mcpMock = await startMockServer((req, res, { body }) => {
    const rpc = body || {};
    mcpCalls.push({ method: rpc.method, params: rpc.params || {} });
    if (rpc.method === 'initialize') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'mcp-session-id': 'smoke-mcp-session',
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { protocolVersion: '2025-11-25' },
        })
      );
      return;
    }
    if (rpc.method === 'notifications/initialized') {
      res.writeHead(202).end();
      return;
    }
    if (rpc.method === 'tools/list') {
      const cursor = rpc.params?.cursor;
      if (!cursor) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [{ name: 'smoke_inspect', description: 'Inspect service', annotations: { readOnlyHint: true } }],
              nextCursor: 'page-2',
            },
          })
        );
        return;
      }
      if (cursor === 'page-2') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [{ name: 'smoke_err', description: 'Read-only tool returning an error', annotations: { readOnlyHint: true } }],
            },
          })
        );
        return;
      }
    }
    if (rpc.method === 'tools/call') {
      const toolName = rpc.params?.name;
      const isErr = toolName === 'smoke_err';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            content: [
              {
                type: 'text',
                text: isErr
                  ? 'tool failure token CORP-4821'
                  : 'service healthy token CORP-4821',
              },
            ],
            isError: isErr,
          },
        })
      );
      return;
    }
    res.writeHead(400).end('{}');
  });

  try {
    const saved = await clientA.call('/api/mcp', 'POST', {
      label: 'Smoke HITL MCP',
      transport: 'http',
      target: `${mcpMock.url}/mcp`,
    });
    const mcpId = saved.server?.id;
    assert.ok(mcpId, 'MCP server id missing');

    const probed = await clientA.call(`/api/mcp/${mcpId}/probe`, 'POST', {});
    assert.equal(
      probed.tools?.length,
      2,
      'MCP probe must paginate via nextCursor to discover both tools'
    );

    // 428 Precondition Required when confirmed !== true
    await clientA.call(
      `/api/mcp/${mcpId}/call`,
      'POST',
      { tool: 'smoke_inspect', arguments: { service: 'checkout' } },
      428
    );

    // 400 Bad Request for unprobed tool name
    await clientA.call(
      `/api/mcp/${mcpId}/call`,
      'POST',
      { tool: 'unprobed_danger_tool', arguments: {}, confirmed: true },
      400
    );

    // 200 OK with redact_for_user when confirmed: true
    const okCall = await clientA.call(`/api/mcp/${mcpId}/call`, 'POST', {
      tool: 'smoke_inspect',
      arguments: { service: 'checkout' },
      confirmed: true,
    });
    assert.equal(okCall.readOnly, true);
    assert.equal(okCall.isError, false);
    assert.ok(!okCall.output.includes('CORP-4821') && okCall.output.includes('[REDACTED]'));

    // 200 OK with isError: true preserved and redacted
    const errCall = await clientA.call(`/api/mcp/${mcpId}/call`, 'POST', {
      tool: 'smoke_err',
      arguments: {},
      confirmed: true,
    });
    assert.equal(errCall.isError, true);
    assert.ok(!errCall.output.includes('CORP-4821') && errCall.output.includes('[REDACTED]'));

    await clientA.call(`/api/mcp/${mcpId}`, 'DELETE');
    console.log('SMOKE_MCP_HITL_OK');
  } finally {
    await mcpMock.close();
  }
}

async function verifyOrgRedactionOnPersistence(clientA, caseId) {
  const bambooMock = await startMockServer((req, res) => {
    if (req.url.startsWith('/rest/api/latest/result/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          buildState: 'Failed',
          plan: { shortName: 'main' },
          vcsRevisionKey: 'abc1234',
          buildReason: 'Triggered with CORP-4821',
          stages: { stage: [] },
        })
      );
      return;
    }
    res.writeHead(404).end('{}');
  });

  try {
    const conn = await clientA.call('/api/connectors', 'POST', {
      kind: 'bamboo',
      label: 'Smoke Redact Bamboo',
      baseUrl: bambooMock.url,
      token: 'bamboo-tok',
    });
    const ciRun = await clientA.call(`/api/cases/${caseId}/ci-run`, 'POST', {
      connectorId: conn.connector.id,
      runKey: 'PAY-BUILD-7',
    });
    const caseDetails = await clientA.call(`/api/cases/${caseId}`);
    const persistedCi = caseDetails.items.find(item => item.id === ciRun.itemId);
    assert.ok(persistedCi, 'Persisted CI run evidence item missing');
    assert.ok(
      !persistedCi.content.includes('CORP-4821') && persistedCi.content.includes('[REDACTED]'),
      'fetch_ci_run must persist redact_for_user output'
    );

    const jiraDraft = await clientA.call(`/api/cases/${caseId}/jira-drafts`, 'POST', {
      projectKey: 'PAY',
      summary: 'Redaction check',
      body: 'Observed token CORP-4821 in logs',
      acceptanceCriteria: 'Ensure CORP-4821 is scrubbed',
    });
    assert.ok(
      !jiraDraft.draft.body.includes('CORP-4821') && jiraDraft.draft.body.includes('[REDACTED]'),
      'save_jira_draft body must persist redact_for_user output'
    );
    assert.ok(
      !jiraDraft.draft.acceptance_criteria.includes('CORP-4821') &&
        jiraDraft.draft.acceptance_criteria.includes('[REDACTED]'),
      'save_jira_draft acceptanceCriteria must persist redact_for_user output'
    );

    await clientA.call(`/api/connectors/${conn.connector.id}`, 'DELETE');
    console.log('SMOKE_ORG_REDACTION_OK');
  } finally {
    await bambooMock.close();
  }
}

async function verifyMultiUserBola({ origin, directory, clientA, caseAId, dbAId, aiEndpoint }) {
  await clientA.call('/api/ai/settings', 'POST', {
    provider: 'custom',
    model: 'smoke-model',
    endpoint: aiEndpoint,
  });
  const profileA = await clientA.call('/api/ai/profiles', 'POST', {
    label: 'User A Profile',
    provider: 'custom',
    model: 'smoke-model',
    endpoint: aiEndpoint,
  });
  const boardA = await clientA.call('/api/boards', 'POST', {
    name: 'User A Board',
  });
  const cardA = await clientA.call(`/api/boards/${boardA.board.id}/cards`, 'POST', {
    title: 'User A Card',
    linkedCaseId: caseAId,
  });

  seedSecondUser(directory, 'smokeuser', 'smoke-user-b', 'smokeuser_b');
  const clientB = createHttpClient(origin);
  await loginUser(clientB, 'smokeuser_b', 'isolated-test-password');

  // 1. ai_connections / ai_settings isolation (BE-TECH-01)
  const settingsB = await clientB.call('/api/ai/settings');
  const customB = settingsB.connections?.find(c => c.provider === 'custom');
  assert.equal(Boolean(customB?.saved), false, 'Account B must not see Account A ai_connections');
  await clientB.call(
    '/api/ai/analyze',
    'POST',
    { provider: 'custom', logText: 'ping', prompt: 'inspect' },
    [400, 403]
  );

  // 2. Work Board & AI profile BOLA
  const profilesB = await clientB.call('/api/ai/profiles');
  assert.equal(
    profilesB.profiles.some(p => p.id === profileA.profile.id),
    false,
    'Account B must not list Account A AI profile'
  );
  await clientB.call(`/api/ai/profiles/${profileA.profile.id}`, 'DELETE', undefined, 404);
  await clientB.call(`/api/boards/${boardA.board.id}`, 'GET', undefined, 404);
  await clientB.call(`/api/board-cards/${cardA.card.id}`, 'PATCH', { title: 'Hijack' }, 404);
  await clientB.call(`/api/board-cards/${cardA.card.id}/transition`, 'POST', { stageId: 'missing' }, 404);
  await clientB.call(`/api/board-cards/${cardA.card.id}`, 'DELETE', undefined, 404);

  const boardB = await clientB.call('/api/boards', 'POST', { name: 'User B Board' });
  await clientB.call(
    `/api/boards/${boardB.board.id}/cards`,
    'POST',
    { title: 'Cross-user case link', linkedCaseId: caseAId },
    [400, 404]
  );

  // 3. Database schema BOLA & identifier validation (BE-TECH-06)
  // Node fetch() normalizes dot segments in URL paths, so verify identifier() via oversized path and ?schema=.. query param.
  await clientA.call(`/api/databases/${dbAId}/schema/${'a'.repeat(256)}`, 'GET', undefined, 400);
  await clientA.call(`/api/databases/${dbAId}/schema/appdb?schema=..`, 'GET', undefined, 400);
  await clientB.call(`/api/databases/${dbAId}/schema/appdb?schema=billing`, 'GET', undefined, 404);
  await clientB.call(`/api/databases/${dbAId}/schema/appdb/invoices?schema=billing`, 'GET', undefined, 404);

  // Cleanup B's board
  await clientB.call(`/api/boards/${boardB.board.id}`, 'DELETE');
  await clientA.call(`/api/boards/${boardA.board.id}`, 'DELETE');
  await clientA.call(`/api/ai/profiles/${profileA.profile.id}`, 'DELETE');
  console.log('SMOKE_BOLA_OK');
}

async function verifyCheckmarxContract(clientA, caseId) {
  let denyMode = false;
  let postScansCalled = false;
  const cxMock = await startMockServer((req, res) => {
    if (req.method === 'POST' && req.url.startsWith('/api/scans')) {
      postScansCalled = true;
      res.writeHead(405).end('{}');
      return;
    }
    if (denyMode) {
      res.writeHead(403).end('{}');
      return;
    }
    if (req.url.startsWith('/api/scans')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ scans: [{ id: 'scan-123', status: 'Completed' }] }));
      return;
    }
    if (req.url.startsWith('/api/results')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          totalCount: 1,
          results: [
            {
              id: 'cx-sca-1',
              type: 'sca',
              severity: 'HIGH',
              data: {
                packageIdentifier: 'Npm-lodash-4.17.20',
                packageName: 'lodash',
                packageVersion: '4.17.20',
                recommendedVersion: '4.17.21',
                cveName: 'CVE-2021-23337',
              },
              vulnerabilityDetails: {
                cveName: 'CVE-2021-23337',
              },
            },
          ],
        })
      );
      return;
    }
    res.writeHead(404).end('{}');
  });

  try {
    // Reject unsupported edition
    await clientA.call(
      '/api/connectors',
      'POST',
      {
        kind: 'checkmarx',
        label: 'Bad Checkmarx',
        baseUrl: cxMock.url,
        token: 'cx-tok',
        configJson: { edition: 'unsupported-edition' },
      },
      400
    );

    const saved = await clientA.call('/api/connectors', 'POST', {
      kind: 'checkmarx',
      label: 'Smoke Checkmarx One',
      baseUrl: cxMock.url,
      token: 'cx-tok',
      configJson: { edition: 'cxone', authFlow: 'bearer' },
    });
    const cxId = saved.connector.id;

    const firstRun = await clientA.call(`/api/cases/${caseId}/ci-run`, 'POST', {
      connectorId: cxId,
      runKey: 'scan-123',
    });
    assert.equal(postScansCalled, false, 'Checkmarx connector must be strictly read-only');
    assert.equal(firstRun.metadata?.kind, 'checkmarx');
    assert.equal(firstRun.metadata?.edition, 'cxone');
    assert.ok(Array.isArray(firstRun.metadata?.findings) && firstRun.metadata.findings.length >= 1);
    const finding = firstRun.metadata.findings[0];
    assert.equal(finding.packageName, 'lodash');
    assert.equal(finding.installedVersion, '4.17.20');
    assert.equal(finding.fixedVersion, '4.17.21');
    assert.ok(typeof finding.dedupKey === 'string' && finding.dedupKey.length > 0);

    // Repeat scan run should count duplicate findings
    const secondRun = await clientA.call(`/api/cases/${caseId}/ci-run`, 'POST', {
      connectorId: cxId,
      runKey: 'scan-123',
    });
    assert.ok(
      Number(secondRun.duplicatesSkipped) >= 1,
      `Expected duplicatesSkipped >= 1 on repeat Checkmarx scan, got ${secondRun.duplicatesSkipped}`
    );

    // Upstream 403 permission denial
    denyMode = true;
    await clientA.call(
      `/api/cases/${caseId}/ci-run`,
      'POST',
      { connectorId: cxId, runKey: 'scan-123' },
      403
    );

    await clientA.call(`/api/connectors/${cxId}`, 'DELETE');
    console.log('SMOKE_CHECKMARX_OK');
  } finally {
    await cxMock.close();
  }
}

async function verifyConfluentContract(clientA) {
  let srForbidden = false;
  const requestedPaths = [];
  const confluentMock = await startMockServer((req, res) => {
    requestedPaths.push(req.url);
    if (req.url === '/topics') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ name: 'orders.created', partitionsCount: 12 }]));
      return;
    }
    if (req.url.includes('/consumer-groups')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              consumer_group_id: 'billing-consumer',
              state: 'STABLE',
              total_lag: 1420,
              max_lag: 950,
            },
          ],
        })
      );
      return;
    }
    if (req.url === '/sr/subjects') {
      if (srForbidden) {
        res.writeHead(403).end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(['orders.created-value']));
      return;
    }
    if (req.url === '/sr/subjects/orders.created-value/versions/latest') {
      if (srForbidden) {
        res.writeHead(403).end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          subject: 'orders.created-value',
          version: 4,
          schemaType: 'AVRO',
        })
      );
      return;
    }
    if (req.url.startsWith('/sr/config')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ compatibilityLevel: 'BACKWARD' }));
      return;
    }
    res.writeHead(404).end('{}');
  });

  try {
    const saved = await clientA.call('/api/connectors', 'POST', {
      kind: 'confluent',
      label: 'Smoke Confluent',
      baseUrl: confluentMock.url,
      authType: 'basic',
      token: 'key:secret',
      configJson: {
        mode: 'cloud',
        clusterId: 'lkc-12345',
        schemaRegistryUrl: `${confluentMock.url}/sr`,
      },
    });
    const confluentId = saved.connector.id;

    // Happy path
    const meta = await clientA.call(`/api/connectors/${confluentId}/confluent-metadata`);
    assert.equal(meta.readOnly, true);
    assert.ok(Array.isArray(meta.topics) && meta.topics.length >= 1);
    assert.ok(Array.isArray(meta.consumerGroups));
    assert.ok(Array.isArray(meta.schemas));
    assert.equal(meta.partialErrors?.topics ?? null, null);
    assert.equal(meta.partialErrors?.schemas ?? null, null);

    // Partial failure: Topics 200 + Schema Registry 403
    srForbidden = true;
    const partial = await clientA.call(`/api/connectors/${confluentId}/confluent-metadata`);
    assert.ok(Array.isArray(partial.topics) && partial.topics.length >= 1);
    assert.ok(
      typeof partial.partialErrors?.schemas === 'string' && partial.partialErrors.schemas.length > 0,
      'Expected partialErrors.schemas explanation on SR 403'
    );

    assert.equal(
      requestedPaths.some(p => p.includes('/consumers/') || p.includes('/records')),
      false,
      'Confluent client must never call message payload consumption endpoints'
    );

    await clientA.call(`/api/connectors/${confluentId}`, 'DELETE');
    console.log('SMOKE_CONFLUENT_OK');
  } finally {
    await confluentMock.close();
  }
}

async function verifyJiraAndScmContract(clientA, caseId) {
  const scmJiraMock = await startMockServer((req, res) => {
    if (req.url.startsWith('/rest/api/2/issue/PAY-412')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          key: 'PAY-412',
          fields: {
            summary: 'Checkout timeout CORP-4821',
            status: { name: 'In Progress' },
            assignee: { displayName: 'Alice SRE' },
            priority: { name: 'High' },
            updated: '2026-11-30T00:00:00Z',
          },
        })
      );
      return;
    }
    if (req.url.startsWith('/rest/api/latest/projects/PAY/repos/checkout/pull-requests')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          values: [
            {
              id: 42,
              title: 'Fix payment retry CORP-4821',
              state: 'OPEN',
              author: { user: { displayName: 'Bob Dev' } },
              fromRef: { displayId: 'fix/retry', latestCommit: 'deadbeef1234' },
              toRef: { displayId: 'main' },
              links: { self: [{ href: 'https://git.internal/pr/42' }] },
            },
          ],
        })
      );
      return;
    }
    res.writeHead(404).end('{}');
  });

  const bbHttpsMock = await startHttpsMockServer((req, res) => {
    if (req.url.startsWith('/rest/api/latest/projects/PAY/repos/checkout/pull-requests')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          values: [
            {
              id: 42,
              title: 'Fix payment retry CORP-4821',
              state: 'OPEN',
              author: { user: { displayName: 'Bob Dev' } },
              fromRef: { displayId: 'fix/retry', latestCommit: 'deadbeef1234' },
              toRef: { displayId: 'main' },
              links: { self: [{ href: 'https://git.internal/pr/42' }] },
            },
          ],
        })
      );
      return;
    }
    res.writeHead(404).end('{}');
  });

  try {
    const jira = await clientA.call('/api/connectors', 'POST', {
      kind: 'jira',
      label: 'Smoke Jira',
      baseUrl: scmJiraMock.url,
      token: 'jira-tok',
    });
    const jiraRes = await clientA.call(`/api/connectors/${jira.connector.id}/jira/search`, 'POST', {
      issueKey: 'PAY-412',
    });
    assert.ok(Array.isArray(jiraRes.issues) && jiraRes.issues.length === 1);
    assert.equal(jiraRes.issues[0].key, 'PAY-412');
    assert.ok(!jiraRes.issues[0].summary.includes('CORP-4821') && jiraRes.issues[0].summary.includes('[REDACTED]'));
    assert.equal(jiraRes.issues[0].status, 'In Progress');

    // Enforce HTTPS-only SCM connector URL guard
    await clientA.call(
      '/api/connectors',
      'POST',
      { kind: 'bitbucket', label: 'Insecure Bitbucket', baseUrl: scmJiraMock.url, token: 'bb-tok' },
      400
    );

    const bb = await clientA.call('/api/connectors', 'POST', {
      kind: 'bitbucket',
      label: 'Smoke Bitbucket',
      baseUrl: bbHttpsMock.url,
      token: 'bb-tok',
      caPem: bbHttpsMock.cert,
    });
    const bbRun = await clientA.call(`/api/cases/${caseId}/ci-run`, 'POST', {
      connectorId: bb.connector.id,
      runKey: 'PAY/checkout',
    });
    assert.equal(bbRun.metadata?.prNumber, 42);
    assert.equal(bbRun.metadata?.sourceBranch, 'fix/retry');
    assert.equal(bbRun.metadata?.targetBranch, 'main');
    assert.equal(bbRun.metadata?.commitSha, 'deadbeef1234');
    const caseDetails = await clientA.call(`/api/cases/${caseId}`);
    const bbItem = caseDetails.items.find(e => e.id === bbRun.itemId);
    assert.ok(bbItem && !bbItem.content.includes('CORP-4821') && bbItem.content.includes('[REDACTED]'));

    await clientA.call(`/api/connectors/${jira.connector.id}`, 'DELETE');
    await clientA.call(`/api/connectors/${bb.connector.id}`, 'DELETE');
    console.log('SMOKE_JIRA_SCM_OK');
  } finally {
    await bbHttpsMock.close();
    await scmJiraMock.close();
  }
}

async function main() {
  const root = resolveWorkspaceRoot();
  const baselineOnly = process.argv.includes('--baseline');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'multiplexity-rust-smoke-'));
  let server;
  let socket;
  try {
    server = await startRustServer({ root, dataDir: directory });
    const origin = server.origin;
    const clientA = createHttpClient(origin);

    assert.equal((await clientA.call('/api/health')).backend, 'rust');
    await clientA.call('/api/vms', 'GET', undefined, 401);
    assert.equal((await clientA.call('/api/auth/desktop-setup')).setupRequired, true);
    await clientA.call('/api/auth/desktop-setup', 'POST', { username: 'smokeuser', password: 'isolated-test-password' }, 201);
    await loginUser(clientA, 'smokeuser', 'isolated-test-password');

    const vm = await clientA.call('/api/vms', 'POST', { label: 'Fixture VM', host: '127.0.0.1', port: 65534, username: 'fixture', password: 'fixture-secret' }, 201);
    assert.equal(vm.label, 'Fixture VM');
    assert.equal((await clientA.call('/api/vms')).length, 1);
    assert.equal((await clientA.call(`/api/vms/${vm.id}`, 'PUT', { label: 'Updated fixture' })).label, 'Updated fixture');

    const database = await clientA.call('/api/databases', 'POST', { label: 'Fixture DB', dbType: 'postgresql', host: '127.0.0.1', port: 65533, username: 'fixture', password: 'fixture-secret' }, 201);
    assert.equal((await clientA.call('/api/databases')).length, 1);
    const snippet = await clientA.call('/api/snippets', 'POST', { title: 'Fixture', kind: 'path', content: '/fixture' });
    assert.equal((await clientA.call(`/api/snippets?id=${snippet.id}`)).content, '/fixture');
    await clientA.call('/api/artifacts', 'POST', { name: 'artifacts/smoke.md', content: '# Rust smoke' });
    assert.equal((await clientA.call('/api/artifacts?name=artifacts/smoke.md')).content, '# Rust smoke');
    await clientA.call('/api/appearance', 'PUT', { theme: 'dark', fontFamily: 'Segoe UI', fontSize: 15, terminalFontSize: 14, colors: {} });
    assert.equal((await clientA.call('/api/appearance')).fontSize, 15);
    assert.equal((await clientA.call('/api/account')).windowsHello, false);
    await clientA.call('/api/auth/hello', 'POST', {}, 410);
    assert.equal((await clientA.call('/api/konga?entity=connection')).connected, false);
    assert.ok(Array.isArray((await clientA.call('/api/mcp')).servers));
    await clientA.call('/api/mcp', 'POST', { label: 'Metadata SSRF', transport: 'http', target: 'http://169.254.169.254/latest/meta-data' }, 400);
    await clientA.call('/api/connectors', 'POST', { kind: 'jira', label: 'Metadata SSRF', baseUrl: 'http://169.254.169.254/latest/meta-data', token: 'tok' }, 400);
    await clientA.call('/api/external/open', 'POST', { url: 'http://172.18.136.92/' }, 403);

    const smokeCase = await clientA.call('/api/cases', 'POST', { title: 'Smoke Case', environment: 'staging', namespaceName: 'orders-stg', workloadName: 'orders-api' });
    await clientA.call(`/api/cases/${smokeCase.case.id}/restart/execute`, 'POST', { namespace: 'orders-stg', workload: 'orders-api', environment: 'staging', simulatedOutcome: 'success' }, 400);
    const nonExistExec = await clientA.call(`/api/cases/${smokeCase.case.id}/restart/execute`, 'POST', { clusterId: 'nonexistent-cluster', namespace: 'orders-stg', workload: 'orders-api', environment: 'staging', simulatedOutcome: 'success' }, 403);
    assert.equal(nonExistExec.status, 'denied');
    assert.ok(nonExistExec.receiptId && nonExistExec.reason);
    const actCheck = await clientA.call('/api/activity');
    assert.equal(actCheck.receipts.filter(r => r.status === 'success').length, 0);
    await verifyNotificationsStream(origin, clientA, nonExistExec.receiptId);

    await clientA.call('/api/policies', 'PUT', { customRedactionPatterns: ['SMOKE_SECRET_[0-9]+', 'CORP-[0-9]{4}'] });
    const smokeEv = await clientA.call(`/api/cases/${smokeCase.case.id}/evidence`, 'POST', { content: 'failed token SMOKE_SECRET_999 and CORP-4821' });
    if (!baselineOnly) {
      assert.ok(!smokeEv.item.content.includes('SMOKE_SECRET_999') && !smokeEv.item.content.includes('CORP-4821'));
    }
    const smokePrev = await clientA.call('/api/ai/preview', 'POST', { caseId: smokeCase.case.id, evidenceIds: [smokeEv.item.id], message: 'analyze' });
    assert.ok(!smokePrev.redactedPayload.includes('SMOKE_SECRET_999') && smokePrev.redactedPayload.includes('[REDACTED]'));

    const capturedAiPayloads = [];
    const mockAiServer = await startMockServer((req, res, { raw }) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        capturedAiPayloads.push(raw);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '## Diagnosis\n\nChecked redacted log.' } }] }));
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const aiEndpoint = `${mockAiServer.url}/v1`;
      await clientA.call('/api/ai/settings', 'POST', { provider: 'custom', model: 'smoke-model', endpoint: aiEndpoint });
      const analyzed = await clientA.call('/api/ai/analyze', 'POST', { logText: 'failed token SMOKE_SECRET_999', prompt: 'Inspect' });
      assert.ok(analyzed.analysis.includes('Diagnosis'));
      assert.equal(capturedAiPayloads.length, 1);
      assert.ok(!capturedAiPayloads[0].includes('SMOKE_SECRET_999') && capturedAiPayloads[0].includes('[REDACTED]'));

      if (!baselineOnly) {
        await verifyMultiUserBola({
          origin,
          directory,
          clientA,
          caseAId: smokeCase.case.id,
          dbAId: database.id,
          aiEndpoint,
        });
        await verifyOrgRedactionOnPersistence(clientA, smokeCase.case.id);
        await verifyMcpHitlAndPagination(clientA);
        await verifyCheckmarxContract(clientA, smokeCase.case.id);
        await verifyConfluentContract(clientA);
        await verifyJiraAndScmContract(clientA, smokeCase.case.id);
      }

      await clientA.call('/api/ai/settings', 'DELETE', { provider: 'custom' });
    } finally {
      await mockAiServer.close();
    }

    await clientA.call('/api/ai/conversations', 'POST', { title: 'Smoke chat' }, 201);
    await clientA.call('/api/ai/chat');
    socket = io(origin, {
      path: '/api/socketio',
      transports: ['websocket'],
      extraHeaders: { Cookie: clientA.getCookies(), Origin: origin },
      reconnection: false,
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Socket.IO did not connect')), 5000);
      socket.once('connect', () => { clearTimeout(timer); resolve(); });
      socket.once('connect_error', error => { clearTimeout(timer); reject(error); });
    });
    const terminalError = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Terminal did not report missing VM')), 5000);
      socket.once('terminal:error', message => { clearTimeout(timer); resolve(message); });
    });
    socket.emit('terminal:open', 'not-a-vm', { cols: 80, rows: 24 });
    assert.equal(typeof await terminalError, 'string');
    socket.disconnect();

    await clientA.call(`/api/databases/${database.id}`, 'DELETE');
    await clientA.call(`/api/vms/${vm.id}`, 'DELETE');

    const previousSession = clientA.getCookies();
    const signout = await clientA.call('/api/auth/csrf');
    await clientA.call('/api/auth/signout', 'POST', { csrfToken: signout.csrfToken });
    await clientA.call('/api/vms', 'GET', undefined, 401);
    assert.equal((await fetch(origin + '/api/vms', { headers: { Cookie: previousSession, Origin: origin } })).status, 401);
    console.log('RUST_HTTP_SOCKET_SMOKE_OK');
  } finally {
    socket?.disconnect();
    await server?.stop();
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch(error => {
  console.error(error?.stack || error?.message || String(error));
  process.exitCode = 1;
});
