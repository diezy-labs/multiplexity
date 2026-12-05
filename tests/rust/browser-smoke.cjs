const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveWorkspaceRoot,
  startRustServer,
  launchPlaywrightBrowser,
  createCdpEvaluator,
} = require('./browser-lib.cjs');
const { verifyCodeReview, verifyLibrary, verifyWorkBoard, waitFor, painted } = require('./code-review-flow.cjs');
const { verifyAIProviders } = require('./ai-provider-flow.cjs');

async function main() {
  const root = resolveWorkspaceRoot();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'multiplexity-rust-browser-'));
  let server;
  let browser;
  try {
    server = await startRustServer({ root, dataDir: path.join(directory, 'data') });
    const launched = await launchPlaywrightBrowser(root);
    browser = launched.browser;
    console.log(`RUST_BROWSER_ENGINE=${launched.launchedVia}`);

    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();
    const evaluate = await createCdpEvaluator(context, page);
    const errors = [];
    page.on('pageerror', err => errors.push(`pageerror: ${String(err.message || err).slice(0, 300)}`));
    page.on('crash', () => errors.push('Renderer crashed'));
    page.on('console', msg => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text().slice(0, 300)}`);
    });

    await page.goto(`${server.origin}/login`, { waitUntil: 'domcontentloaded' });
    await waitFor(evaluate, "[...document.querySelectorAll('button')].some(b=>b.textContent.includes('Create Account'))", 'create account form');
    await evaluate(`{
      const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      for(const [name,value] of [['username','browserfixture'],['password','browser-test-password']]){
        const input=document.querySelector('input[name="'+name+'"]');setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));
      }
    }`);
    await evaluate("document.querySelector('button[type=submit]').click()");
    await waitFor(evaluate, "location.pathname==='/' && document.body.textContent.includes('Terminal SSH')", 'dashboard home');
    assert.equal(await evaluate("fetch('/api/health').then(r=>r.json()).then(v=>v.backend)"), 'rust');

    await verifyLibrary(evaluate, {
      capture: async name => {
        const output = path.join(root, '.test-artifacts/library');
        fs.mkdirSync(output, { recursive: true });
        await page.screenshot({ path: path.join(output, `${name}.png`) });
      },
    });
    console.log('RUST_BROWSER_LIBRARY_OK');
    await verifyWorkBoard(evaluate);
    console.log('RUST_BROWSER_WORK_BOARD_OK');

    await verifyCodeReview(evaluate, {
      resize: async width => {
        await page.setViewportSize({ width, height: 960 });
      },
      capture: async name => {
        const output = path.join(root, '.test-artifacts/code-review');
        fs.mkdirSync(output, { recursive: true });
        await page.screenshot({ path: path.join(output, `browser-${name}.png`) });
      },
    });
    console.log('RUST_BROWSER_CODE_REVIEW_OK');

    await verifyAIProviders(evaluate, async name => {
      const output = path.join(root, '.test-artifacts/ai-provider');
      fs.mkdirSync(output, { recursive: true });
      await page.screenshot({ path: path.join(output, `${name}.png`) });
    });
    console.log('RUST_BROWSER_AI_PROVIDERS_OK');

    await waitFor(evaluate, "location.pathname==='/chat' && !!document.querySelector('textarea')", 'chat route');
    await page.goto(`${server.origin}/artifacts`, { waitUntil: 'domcontentloaded' });
    await waitFor(evaluate, "location.pathname==='/artifacts' && document.body.textContent.includes('Artifact')", 'artifacts route');
    await evaluate("document.querySelector('a[href=\"/settings\"]').click()");
    await waitFor(evaluate, "location.pathname==='/settings' && document.body.textContent.includes('Account')", 'settings route');
    assert.equal(await evaluate("document.body.textContent.includes('Enable Windows Hello')"), false);
    assert.deepEqual(errors, []);

    await evaluate(painted);
    const migrationOut = path.join(root, '.test-artifacts/rust-migration');
    fs.mkdirSync(migrationOut, { recursive: true });
    await page.screenshot({ path: path.join(migrationOut, 'rust-browser.png') });

    await evaluate("document.querySelector('button[aria-label=\"Sign out\"]').click()");
    await waitFor(evaluate, "location.pathname==='/login' && !!document.querySelector('button[type=submit]')", 'sign out to login');
    console.log('RUST_BROWSER_SMOKE_OK');
  } finally {
    await browser?.close().catch(() => {});
    await server?.stop();
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch(error => {
  console.error(error?.stack || error?.message || String(error));
  process.exitCode = 1;
});
