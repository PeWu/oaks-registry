#!/usr/bin/env node
/**
 * Live headless Playwright sandbox smoke test for plugins in `oaks-registry/plugins/<id>/`.
 *
 * Mounts each plugin inside a real `@oaksjs/shell` `PaneSession` (`<iframe sandbox="allow-scripts">`
 * with strict host `frame-src 'none'`) against a 3-generation sample `GedcomDataSource` and asserts:
 * 1. Manifest + SHA-256 verification succeeds via `PluginBundleLoader`.
 * 2. Plugin reaches `ready` within 10s inside `<iframe sandbox="allow-scripts">` (no `allow-same-origin`).
 * 3. Renders visible non-empty DOM/SVG/canvas content inside `#app`.
 * 4. Survives theme/locale/root-person switches (including `rootPersonId: null`) with 0 `fatalError` / `pageerror`.
 * 5. Every format declared in `ready.supportedExports` succeeds (and `print-html` passes `printIsolatedHtml`).
 * 6. Zero unexpected network egress (for `networkAccess: []`, zero requests outside the local harness origin).
 * 7. Clean iframe teardown on `session.destroy()`.
 *
 * Flags:
 *   --local              Serve local `./bundles/...` files from `oaks-registry/`
 *   --only <id1,id2>     Comma-separated plugin IDs to test (defaults to all under `plugins/`)
 *   --out <file>         Write structured JSON report to file
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { chromium } from 'playwright';
import { discoverPluginDirs, loadPluginSource } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registryRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { local: false, only: null, out: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--local') args.local = true;
    else if (a === '--only' && argv[i + 1]) {
      args.only = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--out' && argv[i + 1]) {
      args.out = argv[++i];
    }
  }
  return args;
}

const SMOKE_SHELL_HTML = fs.readFileSync(path.join(__dirname, 'smoke-test-shell.html'), 'utf8');

async function buildHarnessBundle() {
  const result = await esbuild({
    entryPoints: [path.join(__dirname, 'smoke-test-harness.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    loader: { '.ged': 'text' },
  });
  return result.outputFiles[0].text;
}

const args = parseArgs(process.argv);
const allDirs = discoverPluginDirs(registryRoot);
const targetDirs = args.only ? allDirs.filter((d) => args.only.includes(d)) : allDirs;

if (targetDirs.length === 0) {
  console.log('[smoke-test] No matching plugins to smoke-test.');
  if (args.out) {
    const outAbs = path.resolve(registryRoot, args.out);
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, JSON.stringify({ ok: true, plugins: [] }, null, 2) + '\n');
  }
  process.exit(0);
}

const pluginsToTest = [];
for (const dirName of targetDirs) {
  const loaded = loadPluginSource(registryRoot, dirName);
  if (!loaded.ok) {
    console.error(`[smoke-test] Invalid plugin source "${dirName}":`, loaded.errors);
    process.exit(1);
  }
  pluginsToTest.push(loaded.manifest);
}

const harnessJs = await buildHarnessBundle();
const manifestsById = new Map(pluginsToTest.map((m) => [m.id, m]));

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (urlPath === '/' || urlPath === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(SMOKE_SHELL_HTML);
    return;
  }

  if (urlPath === '/harness.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    res.end(harnessJs);
    return;
  }

  const manifestMatch = /^\/manifests\/([^/]+)\.json$/.exec(urlPath);
  if (manifestMatch) {
    const manifest = manifestsById.get(manifestMatch[1]);
    if (!manifest) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(manifest));
    return;
  }

  if (args.local && urlPath.startsWith('/bundles/')) {
    const rel = urlPath.replace(/^\/+/, '');
    const filePath = path.resolve(registryRoot, rel);
    const bundlesRoot = path.resolve(registryRoot, 'bundles');
    if (
      !path.relative(bundlesRoot, filePath).startsWith('..') &&
      fs.existsSync(filePath) &&
      fs.statSync(filePath).isFile()
    ) {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(fs.readFileSync(filePath));
      return;
    }
  }

  res.writeHead(404);
  res.end('Not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const origin = `http://127.0.0.1:${port}`;

const results = [];
let failures = 0;
let browser;

try {
  browser = await chromium.launch();

  for (const manifest of pluginsToTest) {
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 720 } });
    const page = await ctx.newPage();

    const pageErrors = [];
    const cspErrors = [];
    const unexpectedRequests = [];

    const allowedOrigins = new Set([origin, ...manifest.networkAccess]);
    if (/^https?:\/\//i.test(manifest.bundleUrl)) {
      try {
        allowedOrigins.add(new URL(manifest.bundleUrl).origin);
      } catch {
        // handled by loader
      }
    }

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (/content security policy|refused to/i.test(text)) {
          cspErrors.push(text);
        }
      }
    });
    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('blob:') || url.startsWith('data:') || url.startsWith('about:')) return;
      try {
        const reqOrigin = new URL(url).origin;
        if (!allowedOrigins.has(reqOrigin)) {
          unexpectedRequests.push(`${req.method()} ${url}`);
        }
      } catch {
        // ignore unparseable
      }
    });

    const record = {
      id: manifest.id,
      ok: false,
      bootMs: null,
      activeFormat: null,
      exports: [],
      errors: [],
    };

    try {
      await page.goto(origin, { waitUntil: 'domcontentloaded' });

      // Adjust relative bundleUrl for local serving so PluginBundleLoader resolves against /manifests/
      const manifestUrl =
        args.local && !/^https?:\/\//i.test(manifest.bundleUrl)
          ? `${origin}/manifests/${manifest.id}.json`
          : `${origin}/manifests/${manifest.id}.json`;

      if (args.local && !/^https?:\/\//i.test(manifest.bundleUrl)) {
        const normalizedRel = manifest.bundleUrl.replace(/^\.\//, '/');
        manifestsById.set(manifest.id, { ...manifest, bundleUrl: `${origin}${normalizedRel}` });
      }

      const bootInfo = await page.evaluate((u) => window.__runPluginSmoke(u), manifestUrl);
      record.bootMs = bootInfo.bootMs;
      record.activeFormat = bootInfo.activeFormat;

      if (bootInfo.sandboxAttr !== 'allow-scripts') {
        record.errors.push(`Unexpected iframe sandbox="${bootInfo.sandboxAttr}"`);
      }

      // Check rendered content inside the sandboxed plugin iframe
      const iframeLocator = page.locator(`iframe[data-oaks-plugin="${manifest.id}"]`);
      const frameHandle = await iframeLocator.elementHandle();
      const frame = await frameHandle?.contentFrame();
      if (!frame) {
        record.errors.push('Plugin iframe did not mount');
      } else {
        const renderMetrics = await frame.evaluate(() => {
          const app = document.getElementById('app') || document.body;
          const textLen = (app?.innerText || '').trim().length;
          const svgCount = app ? app.querySelectorAll('svg').length : 0;
          const canvasCount = app ? app.querySelectorAll('canvas').length : 0;
          const rect = app ? app.getBoundingClientRect() : { width: 0, height: 0 };
          return { textLen, svgCount, canvasCount, width: rect.width, height: rect.height };
        });
        if (
          renderMetrics.textLen === 0 &&
          renderMetrics.svgCount === 0 &&
          renderMetrics.canvasCount === 0
        ) {
          record.errors.push('Plugin rendered empty #app (no text, SVG, or canvas)');
        }
      }

      const lifecycle = await page.evaluate(() => window.__exerciseLifecycleAndExports());
      record.exports = lifecycle.exportChecks;

      if (lifecycle.remainingIframes !== 0) {
        record.errors.push(
          `Expected 0 iframes after destroy(), found ${lifecycle.remainingIframes}`,
        );
      }
      if (lifecycle.fatalErrors.length > 0) {
        record.errors.push(`Fatal error(s): ${lifecycle.fatalErrors.join('; ')}`);
      }
      if (pageErrors.length > 0) {
        record.errors.push(`Uncaught pageerror(s): ${pageErrors.join('; ')}`);
      }
      if (cspErrors.length > 0) {
        record.errors.push(`CSP error(s): ${cspErrors.join('; ')}`);
      }
      if (unexpectedRequests.length > 0) {
        record.errors.push(`Unexpected egress request(s): ${unexpectedRequests.join('; ')}`);
      }

      record.ok = record.errors.length === 0;
    } catch (err) {
      record.errors.push(err instanceof Error ? err.message : String(err));
      record.ok = false;
    } finally {
      await ctx.close();
    }

    results.push(record);
    if (record.ok) {
      const expList = record.exports.map((e) => e.format).join(', ') || 'none';
      console.log(
        `[SMOKE OK] ${manifest.id}: booted in ${record.bootMs}ms (${record.activeFormat}), exports=[${expList}], 0 errors`,
      );
    } else {
      failures++;
      console.error(`[SMOKE FAIL] ${manifest.id}:`, record.errors);
    }
  }
} finally {
  if (browser) await browser.close();
  server.close();
}

const report = {
  ok: failures === 0,
  testedCount: results.length,
  failures,
  plugins: results,
};

if (args.out) {
  const outAbs = path.resolve(registryRoot, args.out);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, JSON.stringify(report, null, 2) + '\n');
}

if (failures > 0) {
  console.error(`[smoke-test] Failed with ${failures} error(s).`);
  process.exit(1);
}
console.log(`[smoke-test] All ${results.length} plugin(s) passed sandbox smoke tests.`);
