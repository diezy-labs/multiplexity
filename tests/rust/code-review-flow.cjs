const assert = require('node:assert/strict');
const { createServer } = require('node:http');

const button = label => "[...document.querySelectorAll('button')].find(el => el.getClientRects().length && el.textContent.trim() === " + JSON.stringify(label) + ')';
const text = (value, scope = 'document.body') => scope + '?.innerText.includes(' + JSON.stringify(value) + ')';
const painted = "new Promise(resolve => setTimeout(() => { setTimeout(resolve, 400); requestAnimationFrame(() => requestAnimationFrame(resolve)); }, 200))";

async function waitFor(evaluate, expression, label) {
  const deadline = Date.now() + 15000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression)) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 70));
  }
  throw new Error(label + ' timed out' + (lastError ? ' (' + lastError.message + ')' : ''));
}

async function click(evaluate, expression, label) {
  await waitFor(evaluate, 'Boolean(' + expression + ')', label);
  await evaluate(expression + '.click()');
}

async function loginFixture(evaluate, username) {
  await waitFor(evaluate, text('Create Account'), 'fixture account setup');
  await evaluate('(() => { const apply = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; ' +
    'for (const [name, value] of [[' + JSON.stringify('username') + ',' + JSON.stringify(username) + '],["password","test-password-code-review"]]) {' +
    'const field = document.querySelector("input[name=" + name + "]"); apply.call(field, value); field.dispatchEvent(new Event("input", { bubbles: true })); } })()');
  await evaluate("document.querySelector('button[type=submit]').click()");
  await waitFor(evaluate, "location.pathname === '/' && " + text('Terminal SSH'), 'fixture sign in');
}

async function verifyCodeReview(evaluate, { capture, resize } = {}) {
  const query = value => 'document.querySelector(' + JSON.stringify(value) + ')';
  await click(evaluate, query('nav a[href="/library"]'), 'Library sidebar');
  await click(evaluate, query('a[href="/library?app=code-review"]'), 'Code Review app detail');
  await click(evaluate, button('Try demo').replace("querySelectorAll('button')", "querySelectorAll('a')"), 'Code Review library demo');
  await evaluate("location.assign('/code-review'); true").catch(() => {});
  await waitFor(evaluate, text('Set up GitHub Enterprise'), 'unconfigured state');
  await click(evaluate, button('Try demo'), 'fixture mode toggle');
  await waitFor(evaluate, text('Use UTC dates in release notes') + ' && ' + text('PR Description'), 'fixture summary');
  const queueTrigger = query('.review-open-queue');
  for (const [number, title] of [[18, 'Include release numbers'], [17, 'Use UTC dates']]) {
    if (await evaluate('Boolean(' + queueTrigger + '?.getClientRects().length)')) {
      await click(evaluate, queueTrigger, 'open queue for PR ' + number);
    }
    await click(evaluate, "[...document.querySelectorAll('.review-queue-item')].find(el => el.getClientRects().length && el.textContent.includes(" +
      JSON.stringify('#' + number) + '))', 'select PR ' + number);
    await waitFor(evaluate, text(title, query('.review-title')), 'selected PR ' + number);
  }
  const checks = query('.review-metadata');
  if (!(await evaluate(checks + '.open'))) await click(evaluate, query('.review-metadata summary'), 'checks control');
  await waitFor(evaluate, text('Visual preview') + ' && ' + text('Failed') + ' && ' + text('Pending'), 'visible check outcomes');
  if (capture) {
    await evaluate(painted);
    await capture('summary');
  }

  const changes = query('[role="tab"][data-tab="changes"]');
  const summary = query('[role="tab"][data-tab="summary"]');
  await evaluate(summary + ".dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
  await waitFor(evaluate, "new URLSearchParams(location.search).get('tab') === 'changes' && " + text('Changed files'), 'changes deep link');
  const files = query('[aria-labelledby] .review-file-list');
  await waitFor(evaluate, 'Boolean(' + files + ') && ' + text('src/format-date.ts'), 'file resource');
  const next = "[...document.querySelectorAll('[role=tabpanel]:not([hidden]) button')].find(el => el.textContent.trim() === 'Load more')";
  await click(evaluate, next, 'next file page');
  await click(evaluate, "[...document.querySelectorAll('.review-file-button')].find(el => el.textContent.includes('tests/release-date.test.ts'))", 'file on second page');
  await waitFor(evaluate, text('Patch truncated'), 'truncated patch');
  await click(evaluate, "[...document.querySelectorAll('.review-file-button')].find(el => el.textContent.includes('src/format-date.ts'))", 'preview source file');

  const line5 = query('#review-line-right-5');
  const line6 = query('#review-line-right-6');
  await click(evaluate, line5, 'first context line');
  await evaluate(line6 + ".dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))");
  await click(evaluate, button('Ask AI'), 'Ask AI');
  await waitFor(evaluate, text('New lines 5–6'), 'range chip');
  await click(evaluate, button('Preview evidence'), 'evidence preview');
  const payload = query('pre[aria-label="Redacted payload"]');
  await waitFor(evaluate, 'Boolean(' + payload + ')', 'preview payload');
  const source = await evaluate('JSON.parse(' + payload + '.textContent).source');
  assert.equal(source.headSha, 'd9a302ba81cb0fcf7f548c13d34b92d76ca34710');
  assert.equal(source.path, 'src/format-date.ts');
  assert.equal(source.side, 'right');
  assert.deepEqual(source.lines.map(line => line.line), [5, 6]);
  if (capture) {
    await evaluate(painted);
    await capture('evidence');
  }
  await click(evaluate, button('Cancel'), 'cancel before sending');
  await waitFor(evaluate, text('Canceled.') + ' && !document.querySelector("[aria-label=\\"AI Analysis\\"]")', 'preview cancelled');
  await click(evaluate, button('Preview evidence'), 'reopen preview');
  await click(evaluate, button('Run simulation'), 'start cancellable analysis');
  await click(evaluate, button('Cancel'), 'abort active analysis');
  await waitFor(evaluate, text('Canceled.') + ' && !document.querySelector("[aria-label=\\"AI Analysis\\"]")', 'analysis cancelled');

  await click(evaluate, button('Preview evidence'), 'preview final request');
  await click(evaluate, button('Run simulation'), 'run fixture analysis');
  await waitFor(evaluate, 'Boolean(document.querySelector("[aria-label=\\"AI Analysis\\"]"))', 'fixture analysis result');
  await click(evaluate, button('Save as Artifact'), 'save review artifact');
  const artifact = query('a[href^="/artifacts?name="]');
  await waitFor(evaluate, 'Boolean(' + artifact + ')', 'artifact link');
  const content = await evaluate('fetch("/api/artifacts?name=" + new URL(' + artifact + '.href).searchParams.get("name")).then(r => r.json()).then(v => v.content)');
  assert.ok(content.includes(source.headSha));
  assert.ok(content.includes('src/format-date.ts'));
  await click(evaluate, button('Jump to source lines'), 'jump to evidence');
  await waitFor(evaluate, "document.activeElement?.id === 'review-line-right-5'", 'focus on anchored diff line');

  await evaluate('location.reload(); true').catch(() => {});
  await waitFor(evaluate, "location.pathname === '/code-review' && new URLSearchParams(location.search).get('tab') === 'changes' && " +
    changes + '?.getAttribute("aria-selected") === "true" && Boolean(' + line5 + ')', 'deep link after reload');
  if (resize) {
    await resize(840);
    const queue = query('.review-open-queue');
    await waitFor(evaluate, 'Boolean(' + queue + '?.getClientRects().length)', 'narrow queue trigger');
    await click(evaluate, queue, 'open narrow queue');
    const dialog = query('dialog[open]');
    await waitFor(evaluate, 'Boolean(' + dialog + ')', 'narrow queue dialog');
    await click(evaluate, query('dialog[open] button[aria-label="Close"]'), 'close narrow queue');
    await waitFor(evaluate, 'document.activeElement === ' + queue, 'return queue focus');
    await resize(1440);
  }
  await click(evaluate, query('a[href="/settings?section=integrations&connector=ghes"]'), 'Settings integration link');
  await waitFor(evaluate, text('Enterprise CA') + ' && ' + text('GitHub Enterprise Server'), 'GHES configuration entry');
  await evaluate("location.assign('/code-review?source=bitbucket'); true").catch(() => {});
  await waitFor(evaluate, text('Set up Bitbucket Data Center'), 'Bitbucket configuration state');
  await click(evaluate, query('a[href=\"/settings?section=integrations&connector=bitbucket\"]'), 'Bitbucket Settings integration link');
  await waitFor(evaluate, text('Personal HTTP access token (PAT)') + ' && ' + 'Boolean(' + query('input[placeholder=\"https://git.internal/bitbucket\"]') + ')', 'Bitbucket custom URL and PAT fields');
}


async function verifyLibrary(evaluate, { capture } = {}) {
  const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const sidebar = id => query('aside a[title="' + id + '"]');
  await click(evaluate, sidebar('Library'), 'Library nav');
  await waitFor(evaluate, text('Connect apps and choose') + ' && ' + text('Terminal SSH') + ' && ' + text('Confluent'), 'independent apps');
  if (capture) { await evaluate(painted); await capture('apps'); }
  assert.equal(await evaluate("document.querySelectorAll('nav[aria-label=\"Main navigation\"] a[title=\"Terminal SSH\"]').length"), 1);
  assert.equal(await evaluate('Boolean(' + sidebar('Infrastructure') + ')'), false);
  await click(evaluate, query('a[aria-label="Connect Bamboo"]'), 'connect Bamboo');
  await waitFor(evaluate, 'Boolean(' + query('#enterprise-connector-form') + ')', 'filtered connector form');
  await evaluate("(() => {const apply = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; const inputs = [...document.querySelectorAll('#enterprise-connector-form input')]; for (const [input,value] of [[inputs.find(i=>i.id==='enterprise-connector-label'),'Synthetic Bamboo'],[inputs.find(i=>i.placeholder==='https://host.internal'),'https://bamboo.example.test'],[inputs.find(i=>i.type==='password'),'synthetic-token']]) { apply.call(input,value); input.dispatchEvent(new Event('input',{bubbles:true})); }})()");
  await click(evaluate, button('Save Connector'), 'save Bamboo connection');
  await waitFor(evaluate, text('Synthetic Bamboo') + ' && Boolean(' + query('[role=switch][aria-label="Enable Bamboo"]') + ')', 'stored connection details');
  assert.equal(await evaluate('Boolean(' + sidebar('Bamboo') + ')'), false);
  await click(evaluate, query('[role=switch][aria-label="Enable Bamboo"]'), 'enable app in Library');
  await waitFor(evaluate, 'Boolean(' + sidebar('Bamboo') + ')', 'enabled sidebar entry');
  await click(evaluate, sidebar('Settings'), 'Settings nav');
  await waitFor(evaluate, 'Boolean(' + query('nav[aria-label="Settings sections"] a[href="/settings?section=apps"]') + ')', 'Settings side menu');
  await click(evaluate, query('nav[aria-label="Settings sections"] a[href="/settings?section=apps"]'), 'Settings Apps section');
  await waitFor(evaluate, query('[role=switch][aria-label="Enable Bamboo"]') + '?.getAttribute("aria-checked") === "true"', 'shared toggle in Settings');
  await click(evaluate, query('[role=switch][aria-label="Enable Bamboo"]'), 'disable app in Settings');
  await waitFor(evaluate, '!(' + sidebar('Bamboo') + ')', 'sidebar entry removed');
  await click(evaluate, sidebar('Library'), 'return to Library');
  await click(evaluate, query('a[href="/library?section=skills"]'), 'open Skills');
  await click(evaluate, query('a[href="/library?section=skills&skill=explain"]'), 'open built-in skill');
  await waitFor(evaluate, text('Briefly explain the logs or errors'), 'read skill');
  if (capture) { await evaluate(painted); await capture('skill'); }
  await click(evaluate, query('[role=switch][aria-label="Enable skill explain"]'), 'deactivate skill');
  await waitFor(evaluate, text('Disabled'), 'disabled skill');
  await click(evaluate, button('Edit'), 'edit skill');
  await evaluate("(() => { const area=document.querySelector('textarea'); const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; setter.call(area,'# Synthetic workflow'); area.dispatchEvent(new Event('input',{bubbles:true})); })()");
  await click(evaluate, button('Save'), 'save skill edit');
  await waitFor(evaluate, text('Synthetic workflow'), 'updated skill');
  await click(evaluate, button('Delete'), 'open skill deletion confirmation');
  await waitFor(evaluate, 'Boolean(document.querySelector("dialog[open]"))', 'skill deletion confirmation');
  await click(evaluate, button('Continue'), 'delete fixture skill');
  await waitFor(evaluate, "location.search === '?section=skills' && !document.querySelector('dialog[open]')", 'skill catalog after deletion');

  await withMcpFixture(evaluate, async () => {
    await evaluate("location.assign('/library?app=mcp'); true").catch(() => {});
    await waitFor(evaluate, text('Smoke MCP') + ' && Boolean(' + button('Inspect / Run Tool') + ')', 'Library renders the probed MCP tool');
    await click(evaluate, button('Inspect / Run Tool'), 'open read-only MCP runner');
    await waitFor(evaluate, text('Run MCP Tool: smoke_inspect'), 'MCP runner opens');
    await click(evaluate, button('Cancel'), 'close MCP runner without running');
  });
}

async function verifyWorkBoard(evaluate) {
  await click(evaluate, "document.querySelector('nav a[href=\"/library\"]')", 'Library for Work Board');
  await click(evaluate, "document.querySelector('a[href=\"/library?app=work-board\"]')", 'Work Board Library detail');
  await click(evaluate, "document.querySelector('main a[href=\"/board\"]')", 'open Work Board');
  await waitFor(evaluate, "location.pathname === '/board' && !!document.querySelector('section[aria-label=\"Work Board\"]')", 'Work Board page');
  await click(evaluate, button('Create First Board'), 'open create board dialog');
  await waitFor(evaluate, text('Create Work Board', "document.querySelector('dialog[open]')"), 'Work Board dialog');
  await click(evaluate, button('Cancel'), 'close create board dialog');
}

async function withMcpFixture(evaluate, verify) {
  const mcpServer = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const rpc = raw ? JSON.parse(raw) : {};
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'lib-mcp-1' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-11-25' } }));
      } else if (rpc.method === 'notifications/initialized') {
        res.writeHead(202).end();
      } else if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'smoke_inspect', description: 'Inspect service', annotations: { readOnlyHint: true } }] } }));
      } else {
        res.writeHead(400).end('{}');
      }
    });
  });
  await new Promise((resolve, reject) => {
    mcpServer.once('error', reject);
    mcpServer.listen(0, '127.0.0.1', resolve);
  });
  let createdMcpId = '';
  try {
    const mcpUrl = `http://127.0.0.1:${mcpServer.address().port}/mcp`;
    const saved = await evaluate(`fetch('/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'Smoke MCP', transport: 'http', target: ${JSON.stringify(mcpUrl)} }) }).then(r => r.json())`);
    createdMcpId = saved.server?.id || '';
    assert.ok(createdMcpId);
    const probed = await evaluate(`fetch('/api/mcp/' + ${JSON.stringify(createdMcpId)} + '/probe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json())`);
    assert.equal(probed.tools?.[0]?.readOnly, true);
    const apiMcp = await evaluate("fetch('/api/mcp').then(r => r.json())");
    assert.equal(apiMcp.servers?.find(s => s.id === createdMcpId)?.tools?.[0]?.readOnly, true);
    await verify();
  } finally {
    if (createdMcpId) {
      await evaluate(`fetch('/api/mcp/' + ${JSON.stringify(createdMcpId)}, { method: 'DELETE' })`).catch(() => {});
    }
    await new Promise(resolve => {
      mcpServer.close(resolve);
      mcpServer.closeAllConnections();
    });
  }
}

module.exports = { loginFixture, verifyCodeReview, verifyLibrary, verifyWorkBoard, withMcpFixture, waitFor, painted };
