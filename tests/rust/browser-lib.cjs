const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execSync } = require('node:child_process');

const BIN_EXT = process.platform === 'win32' ? '.exe' : '';

function resolveWorkspaceRoot() {
  return path.resolve(__dirname, '../..');
}

function resolveMainRepoRoot(root = resolveWorkspaceRoot()) {
  const dotGit = path.join(root, '.git');
  try {
    if (fs.statSync(dotGit).isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8');
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (match) {
        const gitDir = path.resolve(root, match[1].trim());
        const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
        const idx = gitDir.indexOf(marker);
        if (idx !== -1) return gitDir.slice(0, idx);
      }
    }
  } catch {
    // Not a git worktree or unreadable .git pointer; keep root.
  }
  return root;
}

function listCandidateNodeModules(root = resolveWorkspaceRoot()) {
  const dirs = [];
  if (process.env.MULTIPLEXITY_NODE_MODULES) {
    dirs.push(path.resolve(process.env.MULTIPLEXITY_NODE_MODULES));
  }
  dirs.push(path.join(root, 'node_modules'));
  const mainRoot = resolveMainRepoRoot(root);
  if (mainRoot !== root) dirs.push(path.join(mainRoot, 'node_modules'));

  const npxRoot = process.platform === 'win32'
    ? process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx')
    : process.env.HOME && path.join(process.env.HOME, '.npm', '_npx');
  if (npxRoot && fs.existsSync(npxRoot)) {
    try {
      for (const entry of fs.readdirSync(npxRoot)) {
        dirs.push(path.join(npxRoot, entry, 'node_modules'));
      }
    } catch {
      // Ignore unreadable cache dirs.
    }
  }
  return [...new Set(dirs)];
}

function resolvePackage(pkgName, root = resolveWorkspaceRoot()) {
  try {
    return require.resolve(pkgName);
  } catch {
    // Fall through to explicit worktree / parent / npx cache lookup.
  }
  for (const base of listCandidateNodeModules(root)) {
    try {
      return require.resolve(pkgName, { paths: [base] });
    } catch {
      // Continue scanning candidate node_modules directories.
    }
  }
  return null;
}

function requirePackage(pkgName, root = resolveWorkspaceRoot(), hint = '') {
  const resolved = resolvePackage(pkgName, root);
  if (!resolved) {
    throw new Error(
      `Missing Node package "${pkgName}".${hint ? ` ${hint}` : ''} Checked local/main node_modules and MULTIPLEXITY_NODE_MODULES.`
    );
  }
  return require(resolved);
}

function resolveFrontendDir(root = resolveWorkspaceRoot()) {
  const mainRoot = resolveMainRepoRoot(root);
  const candidates = [
    process.env.MULTIPLEXITY_SMOKE_FRONTEND && path.resolve(root, process.env.MULTIPLEXITY_SMOKE_FRONTEND),
    path.join(root, 'dist', 'client'),
    mainRoot !== root ? path.join(mainRoot, 'dist', 'client') : null,
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  throw new Error(
    `Frontend bundle (dist/client/index.html) not found. Checked: ${candidates.join(', ')}. Run "npm run build:web" or set MULTIPLEXITY_SMOKE_FRONTEND.`
  );
}

function resolveServerBinary(root = resolveWorkspaceRoot()) {
  const binName = `multiplexity-server${BIN_EXT}`;
  if (process.env.MULTIPLEXITY_SMOKE_SERVER) {
    const explicit = path.resolve(root, process.env.MULTIPLEXITY_SMOKE_SERVER);
    if (!fs.existsSync(explicit)) {
      throw new Error(`MULTIPLEXITY_SMOKE_SERVER does not exist: ${explicit}`);
    }
    return explicit;
  }
  const mainRoot = resolveMainRepoRoot(root);
  const candidates = [
    process.env.CARGO_TARGET_DIR && path.resolve(root, process.env.CARGO_TARGET_DIR, 'debug', binName),
    path.join(root, 'rust', 'target', 'debug', binName),
    path.join(root, 'rust', 'target', 'agent', 'debug', binName),
    mainRoot !== root ? path.join(mainRoot, 'rust', 'target', 'debug', binName) : null,
    mainRoot !== root ? path.join(mainRoot, 'rust', 'target', 'agent', 'debug', binName) : null,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Rust server binary (${binName}) not found. Checked: ${candidates.join(', ')}. ` +
    `Build with "cargo build --manifest-path rust/Cargo.toml --bin multiplexity-server" ` +
    `(or on Windows when rust/target/debug/multiplexity-server.exe is file-locked, set CARGO_TARGET_DIR=rust/target/agent and MULTIPLEXITY_SMOKE_SERVER).`
  );
}

function cleanupSmokeCredential(dataDir) {
  if (process.platform !== 'win32' || !dataDir) return;
  const resolved = path.resolve(dataDir);
  const tempRoot = path.resolve(os.tmpdir());
  // Only delete Credential Manager entries created for OS-temp smoke directories.
  if (!resolved.toLowerCase().startsWith(tempRoot.toLowerCase() + path.sep)) return;
  try {
    const idPath = path.join(resolved, 'keyring-id');
    if (!fs.existsSync(idPath)) return;
    const identity = fs.readFileSync(idPath, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/i.test(identity)) return;
    execSync(`cmdkey /delete:"${identity}.Multiplexity Rust"`, { windowsHide: true, stdio: 'ignore' });
  } catch {
    // Best-effort cleanup so teardown never masks the primary test outcome.
  }
}

async function startRustServer({ root = resolveWorkspaceRoot(), dataDir, frontendDir, serverBin } = {}) {
  const resolvedFrontend = frontendDir || resolveFrontendDir(root);
  const resolvedBin = serverBin || resolveServerBinary(root);
  const environment = {
    ...process.env,
    PORT: '0',
    MULTIPLEXITY_DATA_DIR: dataDir,
    MULTIPLEXITY_FRONTEND_DIR: resolvedFrontend,
  };
  delete environment.MULTIPLEXITY_PUBLIC_ORIGIN;

  const child = spawn(resolvedBin, [], {
    cwd: root,
    env: environment,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => {
    stderr = (stderr + chunk).slice(-3000);
  });

  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`Rust server startup timed out (${resolvedBin}): ${stderr}`)),
      30000
    );
    let stdout = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
      const match = stdout.match(/Multiplexity Rust: (http:\/\/localhost:\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    child.once('error', error => {
      clearTimeout(timeout);
      const lockHint = process.platform === 'win32' && /EACCES|EBUSY/i.test(error.message)
        ? ' (If multiplexity-server.exe is locked by a running instance, rebuild with CARGO_TARGET_DIR=rust/target/agent and pass MULTIPLEXITY_SMOKE_SERVER.)'
        : '';
      reject(new Error(`Failed to launch ${resolvedBin}: ${error.message}${lockHint}`));
    });
    child.once('exit', code => {
      clearTimeout(timeout);
      reject(new Error(`Rust backend exited with code ${code}: ${stderr}`));
    });
  });

  return {
    origin,
    binary: resolvedBin,
    frontendDir: resolvedFrontend,
    process: child,
    stop: async () => {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          await new Promise(resolve => {
            const timer = setTimeout(() => {
              if (process.platform === 'win32' && child.pid) {
                spawn(
                  path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
                  ['/PID', String(child.pid), '/T', '/F'],
                  { windowsHide: true, stdio: 'ignore' }
                ).once('exit', () => resolve());
              } else {
                try { child.kill('SIGKILL'); } catch {}
                resolve();
              }
            }, 2500);
            child.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
            try {
              child.kill();
            } catch {
              clearTimeout(timer);
              resolve();
            }
          });
        }
      } finally {
        cleanupSmokeCredential(dataDir);
      }
    },
  };
}

function browserLaunchCandidates() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    candidates.push({
      label: `executablePath(${process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH})`,
      options: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, headless: true },
    });
  }
  if (process.env.PLAYWRIGHT_CHANNEL) {
    candidates.push({
      label: `channel(${process.env.PLAYWRIGHT_CHANNEL})`,
      options: { channel: process.env.PLAYWRIGHT_CHANNEL, headless: true },
    });
  }
  candidates.push({ label: 'playwright-chromium', options: { headless: true } });
  candidates.push({ label: 'channel(msedge)', options: { channel: 'msedge', headless: true } });
  candidates.push({ label: 'channel(chrome)', options: { channel: 'chrome', headless: true } });

  if (process.platform === 'win32') {
    for (const exe of [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ]) {
      if (fs.existsSync(exe)) {
        candidates.push({ label: `local(${exe})`, options: { executablePath: exe, headless: true } });
      }
    }
  }
  return candidates;
}

async function launchPlaywrightBrowser(root = resolveWorkspaceRoot()) {
  const pwPath = resolvePackage('playwright', root) || resolvePackage('playwright-core', root);
  if (!pwPath) {
    throw new Error(
      'Playwright is not installed. Run "npm install -D playwright @axe-core/playwright" (or "npm install -D playwright-core axe-core"), or set MULTIPLEXITY_NODE_MODULES.'
    );
  }
  const { chromium } = require(pwPath);
  const failures = [];
  for (const candidate of browserLaunchCandidates()) {
    try {
      const browser = await chromium.launch(candidate.options);
      return { browser, launchedVia: candidate.label, playwrightPath: pwPath };
    } catch (error) {
      failures.push(`${candidate.label}: ${error.message.split('\n')[0]}`);
    }
  }
  throw new Error(
    `Unable to launch Chromium/Edge/Chrome via Playwright (${pwPath}). Attempts:\n- ${failures.join('\n- ')}\n` +
    'Run "npx playwright install chromium" or install Microsoft Edge / Google Chrome, or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.'
  );
}

async function createCdpEvaluator(context, page) {
  const cdp = await context.newCDPSession(page);
  return async expression => {
    const answer = await cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (answer.exceptionDetails) {
      throw new Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
    }
    return answer.result?.value;
  };
}

function resolveAxeAnalyzer(root = resolveWorkspaceRoot()) {
  const axePwPath = resolvePackage('@axe-core/playwright', root);
  if (axePwPath) {
    const mod = require(axePwPath);
    const AxeBuilder = mod.AxeBuilder || mod.default || mod;
    return {
      engine: '@axe-core/playwright',
      analyze: async page =>
        new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze(),
    };
  }
  const axeCorePath = resolvePackage('axe-core', root);
  if (axeCorePath) {
    const axe = require(axeCorePath);
    return {
      engine: 'axe-core',
      analyze: async page => {
        // Inject axe-core into the page via CDP so strict script-src 'self' CSP does not block evaluation.
        const context = page.context();
        const cdp = await context.newCDPSession(page);
        try {
          const check = await cdp.send('Runtime.evaluate', {
            expression: 'typeof window.axe',
            returnByValue: true,
          });
          if (check.result?.value !== 'object') {
            await cdp.send('Runtime.evaluate', {
              expression: axe.source,
              returnByValue: false,
            });
          }
          const run = await cdp.send('Runtime.evaluate', {
            expression: "window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })",
            returnByValue: true,
            awaitPromise: true,
          });
          if (run.exceptionDetails) {
            throw new Error(run.exceptionDetails.exception?.description || run.exceptionDetails.text);
          }
          return run.result?.value;
        } finally {
          await cdp.detach().catch(() => {});
        }
      },
    };
  }
  throw new Error(
    'Neither @axe-core/playwright nor axe-core could be resolved. Install with "npm install -D @axe-core/playwright" or set MULTIPLEXITY_NODE_MODULES.'
  );
}

module.exports = {
  resolveWorkspaceRoot,
  resolveMainRepoRoot,
  resolvePackage,
  requirePackage,
  resolveFrontendDir,
  resolveServerBinary,
  startRustServer,
  cleanupSmokeCredential,
  launchPlaywrightBrowser,
  createCdpEvaluator,
  resolveAxeAnalyzer,
};
