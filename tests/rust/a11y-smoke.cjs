const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveWorkspaceRoot,
  startRustServer,
  launchPlaywrightBrowser,
  createCdpEvaluator,
  resolveAxeAnalyzer,
} = require('./browser-lib.cjs');
const { waitFor, withMcpFixture } = require('./code-review-flow.cjs');

const VIEWPORTS = [
  { name: 'mobile', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 960 },
];

const THEMES = ['light', 'dark'];

const AUTHENTICATED_ROUTES = [
  '/',
  '/investigate',
  '/chat',
  '/workspace',
  '/library',
  '/library?app=mcp',
  '/code-review?source=fixture&pr=demo%2Frelease-notes%2F17',
  '/board',
  '/activity',
  '/databases',
  '/konga',
  '/openshift',
  '/confluent',
  '/settings',
  '/settings?section=notifications',
];

async function setTheme(evaluate, theme, authenticated) {
  if (authenticated) {
    await evaluate(`fetch('/api/appearance', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: ${JSON.stringify(theme)}, fontFamily: 'Segoe UI', fontSize: 15, terminalFontSize: 14, colors: {} })
    }).then(r => { if (!r.ok) throw new Error('appearance PUT ' + r.status); })`);
  }
  await evaluate(`(() => {
    const theme = ${JSON.stringify(theme)};
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('vm-dashboard-theme', theme);
    localStorage.setItem('manager-appearance', JSON.stringify({ theme, fontFamily: 'Segoe UI', fontSize: 15, terminalFontSize: 14, colors: {} }));
    window.dispatchEvent(new CustomEvent('appearance-updated'));
  })()`);
}

async function waitForRouteSettled(evaluate, route) {
  const expectedPath = route.split('?')[0];
  await waitFor(
    evaluate,
    `location.pathname === ${JSON.stringify(expectedPath)} && !document.querySelector('[role="status"]')?.textContent?.includes('Loading')`,
    `route ${route}`
  );
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}

async function scanRoute({ page, evaluate, analyze, route, theme, viewport, openNotifications = false }) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.goto(`${page.url().split('/').slice(0, 3).join('/')}${route}`, { waitUntil: 'domcontentloaded' });
  await waitForRouteSettled(evaluate, route);
  if (route === '/library?app=mcp') {
    await page.getByRole('button', { name: 'Inspect / Run Tool' }).click();
    await page.getByRole('dialog', { name: 'Run MCP Tool (Read-Only)' }).waitFor();
  }
  if (route.startsWith('/code-review?')) {
    await page.getByRole('heading', { name: /Use UTC dates in release notes/ }).waitFor();
  }
  if (openNotifications) {
    await page.getByRole('button', { name: 'Notification center' }).click();
    await page.getByRole('complementary', { name: 'Notifications panel' }).waitFor();
  }
  await evaluate(`(() => {
    document.documentElement.classList.toggle('dark', ${JSON.stringify(theme === 'dark')});
    for (const anim of document.getAnimations?.() || []) {
      try { if (Number.isFinite(anim.effect?.getComputedTiming?.().endTime)) anim.finish(); } catch {}
    }
  })()`);
  await new Promise(resolve => setTimeout(resolve, 250));

  const overflow = await evaluate(
    '({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })'
  );
  const hasOverflow = overflow.scrollWidth > overflow.innerWidth;

  const axeResult = await analyze(page);
  const violations = (axeResult.violations || []).map(v => ({
    id: v.id,
    impact: v.impact || 'unknown',
    help: v.help,
    helpUrl: v.helpUrl,
    nodeCount: (v.nodes || []).length,
    targets: (v.nodes || []).slice(0, 5).map(n => (n.target || []).join(' ')),
    samples: (v.nodes || []).slice(0, 2).map(n => ({
      target: (n.target || []).join(' '),
      html: (n.html || '').slice(0, 240),
      failureSummary: (n.failureSummary || '').slice(0, 240),
    })),
  }));
  const blocking = violations.filter(v => v.impact === 'critical' || v.impact === 'serious');

  return {
    route: openNotifications ? `${route} (notifications panel open)` : route,
    theme,
    viewport: `${viewport.width}x${viewport.height}`,
    scrollWidth: overflow.scrollWidth,
    innerWidth: overflow.innerWidth,
    hasOverflow,
    violationCount: violations.length,
    blockingCount: blocking.length,
    violations,
  };
}

// Tab and Shift+Tab around an open modal: focus must never leave it (native showModal inerts the page).
async function checkFocusTrap(page, evaluate, label, results) {
  const escaped = [];
  const probe = async direction => {
    for (let step = 0; step < 14; step += 1) {
      await page.keyboard.press(direction);
      // Focus may reach the browser UI (activeElement becomes body); it must never land on inert page content.
      const leaked = await evaluate("(() => { const el = document.activeElement; return Boolean(el && el !== document.body && !document.querySelector('dialog[open]')?.contains(el)); })()");
      if (leaked) escaped.push(`${direction}#${step + 1}`);
    }
  };
  await probe('Tab');
  await probe('Shift+Tab');
  results.push({
    check: `${label}-focus-trap`,
    passed: escaped.length === 0,
    detail: escaped.length ? `focus left the dialog at ${escaped.join(',')}` : '14 Tab and 14 Shift+Tab presses never reached page content outside the dialog',
  });
}

// Keyboard-only close: focus the named button inside the dialog, press Enter, expect focus back on the opener.
// knownIssue marks a defect that is reported in the summary and console but does not fail the gate yet.
async function checkKeyboardCloseRestore(page, evaluate, label, closeName, openerLabel, results, knownIssue) {
  const focusedClose = await evaluate(`(() => {
    const target = [...document.querySelectorAll('dialog[open] button')].find(b => (b.getAttribute('aria-label') || b.textContent).trim() === ${JSON.stringify(closeName)});
    target?.focus();
    return document.activeElement === target;
  })()`);
  await page.keyboard.press('Enter');
  await waitFor(evaluate, "!document.querySelector('dialog[open]')", `${label} close via keyboard`);
  const restored = await evaluate("(document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || '').trim()");
  results.push({
    check: `${label}-keyboard-close-focus-restore`,
    passed: focusedClose && restored === openerLabel,
    detail: `closeButtonFocused=${focusedClose} restored=${restored.slice(0, 60)} expected=${openerLabel}`,
    ...(knownIssue ? { knownIssue } : {}),
  });
}

async function verifyDialogKeyboard(page, evaluate, origin, results) {
  // Dialog: Add provider in Settings.
  await page.goto(`${origin}/settings?section=ai`, { waitUntil: 'domcontentloaded' });
  await waitForRouteSettled(evaluate, '/settings?section=ai');
  const addBtn = "[...document.querySelectorAll('.ai-provider-settings button')].find(b => b.textContent.trim() === 'Add provider')";
  await waitFor(evaluate, `Boolean(${addBtn})`, 'Add provider button');
  await evaluate(`${addBtn}.focus(); ${addBtn}.click();`);
  await waitFor(evaluate, "Boolean(document.querySelector('dialog[open]'))", 'Dialog open');
  await checkFocusTrap(page, evaluate, 'dialog', results);
  await checkKeyboardCloseRestore(page, evaluate, 'dialog', 'Close', 'Add provider', results);

  // ConfirmDialog: delete a snippet from the docked Snippets panel, cancel by keyboard.
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await waitForRouteSettled(evaluate, '/');
  await evaluate(`fetch('/api/snippets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'a11y-fixture', kind: 'path', content: '/tmp/a11y' })
  }).then(r => { if (!r.ok) throw new Error('snippet POST ' + r.status); })`);
  await page.getByRole('button', { name: 'Open Snippets' }).click();
  const deleteLabel = 'Delete a11y-fixture';
  await waitFor(evaluate, `Boolean(document.querySelector('button[aria-label="${deleteLabel}"]'))`, 'snippet row');
  await evaluate(`document.querySelector('button[aria-label="${deleteLabel}"]').focus(); document.querySelector('button[aria-label="${deleteLabel}"]').click();`);
  await waitFor(evaluate, "Boolean(document.querySelector('dialog[open]'))", 'ConfirmDialog open');
  await checkFocusTrap(page, evaluate, 'confirm-dialog', results);
  await checkKeyboardCloseRestore(page, evaluate, 'confirm-dialog', 'Cancel', deleteLabel, results);

  // Conversations popup: opened from the docked Chat panel.
  await page.getByRole('button', { name: 'Open Docked Chat' }).click();
  await page.getByRole('button', { name: 'Conversations', exact: true }).waitFor();
  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Conversations').focus()");
  await page.keyboard.press('Enter');
  await waitFor(evaluate, "Boolean(document.querySelector('dialog[open]'))", 'Conversations popup open');
  await checkFocusTrap(page, evaluate, 'conversations-popup', results);
  await checkKeyboardCloseRestore(page, evaluate, 'conversations-popup', 'Close', 'Conversations', results);
}

async function verifyKeyboardNavigation(page, evaluate, origin) {
  const results = [];
  await page.setViewportSize({ width: 1440, height: 960 });

  // 1. Sidebar navigation keyboard traversal
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await waitForRouteSettled(evaluate, '/');
  await evaluate(`document.querySelector('nav[aria-label="Main navigation"] a')?.focus()`);
  const firstHref = await evaluate(`document.activeElement?.getAttribute('href') || ''`);
  await page.keyboard.press('Tab');
  const secondHref = await evaluate(`document.activeElement?.getAttribute('href') || ''`);
  const sidebarOk = Boolean(firstHref && secondHref && firstHref !== secondHref);
  results.push({
    check: 'sidebar-keyboard-tab',
    passed: sidebarOk,
    detail: `first=${firstHref} second=${secondHref}`,
  });

  // 2. Modal focus trap & focus restore (Add provider dialog in Settings)
  await page.goto(`${origin}/settings?section=ai`, { waitUntil: 'domcontentloaded' });
  await waitForRouteSettled(evaluate, '/settings?section=ai');
  const addBtnSelector = "[...document.querySelectorAll('.ai-provider-settings button')].find(b => b.textContent.trim() === 'Add provider')";
  await waitFor(evaluate, `Boolean(${addBtnSelector})`, 'Add provider button');
  await evaluate(`${addBtnSelector}.focus(); ${addBtnSelector}.click();`);
  await waitFor(evaluate, "Boolean(document.querySelector('dialog[open]'))", 'dialog open');
  const insideDialog = await evaluate("Boolean(document.querySelector('dialog[open]')?.contains(document.activeElement))");
  await page.keyboard.press('Escape');
  await waitFor(evaluate, "!document.querySelector('dialog[open]')", 'dialog close via Escape');
  const restoredText = await evaluate("document.activeElement?.textContent?.trim() || ''");
  const modalOk = insideDialog && restoredText === 'Add provider';
  results.push({
    check: 'modal-focus-and-escape-restore',
    passed: modalOk,
    detail: `insideDialog=${insideDialog} restored=${restoredText}`,
  });

  // 3. Chat composer keyboard focusability (wait until initial loading finishes so textarea is enabled)
  await page.goto(`${origin}/chat`, { waitUntil: 'domcontentloaded' });
  await waitForRouteSettled(evaluate, '/chat');
  await waitFor(evaluate, "Boolean(document.querySelector('textarea:not([disabled])'))", 'enabled chat textarea');
  await evaluate("document.querySelector('textarea:not([disabled])').focus()");
  const focusedTag = await evaluate("document.activeElement?.tagName || ''");
  results.push({
    check: 'chat-composer-keyboard-focus',
    passed: focusedTag === 'TEXTAREA',
    detail: `activeTag=${focusedTag}`,
  });

  await verifyDialogKeyboard(page, evaluate, origin, results);

  // Notification panel is non-modal: Escape closes it and focus returns to the bell.
  await page.goto(`${origin}/activity`, { waitUntil: 'domcontentloaded' });
  await waitForRouteSettled(evaluate, '/activity');
  await page.getByRole('button', { name: 'Notification center' }).click();
  await page.getByRole('complementary', { name: 'Notifications panel' }).waitFor();
  await page.keyboard.press('Escape');
  await waitFor(evaluate, "!document.querySelector('aside[aria-label=\"Notifications panel\"]')", 'notification panel close via Escape');
  const bellFocused = await evaluate("document.activeElement?.getAttribute('aria-label') || ''");
  results.push({
    check: 'notification-panel-escape-focus-restore',
    passed: bellFocused === 'Notification center',
    detail: `restored=${bellFocused}`,
  });

  return results;
}

async function main() {
  const root = resolveWorkspaceRoot();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'multiplexity-rust-a11y-'));
  let server;
  let browser;
  try {
    const axe = resolveAxeAnalyzer(root);
    server = await startRustServer({ root, dataDir: path.join(directory, 'data') });
    const launched = await launchPlaywrightBrowser(root);
    browser = launched.browser;
    console.log(`RUST_A11Y_ENGINE=${axe.engine} BROWSER=${launched.launchedVia}`);

    const pageErrors = [];
    const checks = [];

    // Unauthenticated /login scan across themes and viewports
    const anonContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const anonPage = await anonContext.newPage();
    const anonEval = await createCdpEvaluator(anonContext, anonPage);
    anonPage.on('pageerror', err => pageErrors.push(`/login pageerror: ${String(err.message || err)}`));

    await anonPage.goto(`${server.origin}/login`, { waitUntil: 'domcontentloaded' });
    await waitFor(anonEval, "Boolean(document.querySelector('button[type=submit]'))", 'login form');
    for (const theme of THEMES) {
      await setTheme(anonEval, theme, false);
      for (const viewport of VIEWPORTS) {
        checks.push(await scanRoute({ page: anonPage, evaluate: anonEval, analyze: axe.analyze, route: '/login', theme, viewport }));
      }
    }
    await anonContext.close();

    // Authenticated scan across all primary + Library app routes
    const authContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await authContext.newPage();
    const evaluate = await createCdpEvaluator(authContext, page);
    page.on('pageerror', err => pageErrors.push(`auth pageerror: ${String(err.message || err)}`));

    await page.goto(`${server.origin}/login`, { waitUntil: 'domcontentloaded' });
    await waitFor(evaluate, "[...document.querySelectorAll('button')].some(b => b.textContent.includes('Create Account'))", 'create account');
    await evaluate(`{
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      for (const [name, value] of [['username', 'a11yfixture'], ['password', 'a11y-test-password']]) {
        const input = document.querySelector('input[name="' + name + '"]');
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }`);
    await evaluate("document.querySelector('button[type=submit]').click()");
    await waitFor(evaluate, "location.pathname === '/' && document.body.textContent.includes('Terminal SSH')", 'dashboard login');

    await withMcpFixture(evaluate, async () => {
      for (const theme of THEMES) {
        await setTheme(evaluate, theme, true);
        for (const viewport of VIEWPORTS) {
          for (const route of AUTHENTICATED_ROUTES) {
            checks.push(await scanRoute({ page, evaluate, analyze: axe.analyze, route, theme, viewport }));
          }
          // Open-panel scenario: the fixture has no notifications, so this scans the empty state.
          checks.push(await scanRoute({ page, evaluate, analyze: axe.analyze, route: '/activity', theme, viewport, openNotifications: true }));
        }
      }
    });

    const keyboardChecks = await verifyKeyboardNavigation(page, evaluate, server.origin);
    await authContext.close();

    const criticalCount = checks.reduce((sum, item) => sum + item.violations.filter(v => v.impact === 'critical').length, 0);
    const seriousCount = checks.reduce((sum, item) => sum + item.violations.filter(v => v.impact === 'serious').length, 0);
    const overflowFailures = checks.filter(item => item.hasOverflow);
    const keyboardFailures = keyboardChecks.filter(item => !item.passed && !item.knownIssue);
    const keyboardKnownIssues = keyboardChecks.filter(item => !item.passed && item.knownIssue);
    const blockingFindings = checks.filter(item => item.blockingCount > 0);

    const artifactDir = path.join(root, '.test-artifacts');
    fs.mkdirSync(artifactDir, { recursive: true });
    const summaryPath = path.join(artifactDir, 'a11y-summary.json');
    const report = {
      generatedAt: new Date().toISOString(),
      engine: axe.engine,
      browser: launched.launchedVia,
      totalScans: checks.length,
      criticalCount,
      seriousCount,
      overflowFailureCount: overflowFailures.length,
      keyboardFailureCount: keyboardFailures.length,
      keyboardKnownIssueCount: keyboardKnownIssues.length,
      pageErrorCount: pageErrors.length,
      keyboardChecks,
      overflowFailures: overflowFailures.map(({ route, theme, viewport, scrollWidth, innerWidth }) => ({
        route,
        theme,
        viewport,
        scrollWidth,
        innerWidth,
      })),
      blockingViolations: blockingFindings.map(({ route, theme, viewport, violations }) => ({
        route,
        theme,
        viewport,
        violations: violations.filter(v => v.impact === 'critical' || v.impact === 'serious'),
      })),
      pageErrors,
      checks,
    };
    fs.writeFileSync(summaryPath, JSON.stringify(report, null, 2));
    console.log(`RUST_A11Y_REPORT=${summaryPath}`);
    console.log(
      `RUST_A11Y_STATS scans=${checks.length} critical=${criticalCount} serious=${seriousCount} overflow=${overflowFailures.length} keyboardFail=${keyboardFailures.length} keyboardKnown=${keyboardKnownIssues.length} pageErrors=${pageErrors.length}`
    );

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.equal(criticalCount, 0, `Critical WCAG 2.2 AA violations found (${criticalCount}). See ${summaryPath}`);
    assert.equal(seriousCount, 0, `Serious WCAG 2.2 AA violations found (${seriousCount}). See ${summaryPath}`);
    assert.equal(overflowFailures.length, 0, `Horizontal overflow detected on ${overflowFailures.length} route/viewport combos. See ${summaryPath}`);
    assert.equal(keyboardFailures.length, 0, `Keyboard checks failed: ${JSON.stringify(keyboardFailures)}`);
    console.log('RUST_A11Y_SMOKE_OK');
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
