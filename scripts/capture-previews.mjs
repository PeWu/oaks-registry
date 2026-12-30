#!/usr/bin/env node
/**
 * Captures and crops light and dark preview thumbnails (2:1 card 640x320 and
 * 1:1 icon 160x160) for OAKS registry plugins using a local Topola Studio dist
 * build and Playwright Chromium.
 *
 * Usage:
 *   node scripts/capture-previews.mjs [--only <plugin-id>[,<plugin-id>...]] [--studio-dist <path>]
 */

import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';
import { discoverPluginDirs, loadPluginSource } from './lib.mjs';
import { candidateFeed, verifyCapture } from './candidate.mjs';
import { waitForView } from './render-checks.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY_PLUGINS_DIR = path.resolve(__dirname, '..', 'plugins');

const argv = process.argv.slice(2);
const onlyIdx = argv.indexOf('--only');
const onlySet =
  onlyIdx !== -1 && argv[onlyIdx + 1]
    ? new Set(
        argv[onlyIdx + 1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;
const studioDistIdx = argv.indexOf('--studio-dist');
const STUDIO_DIST_DIR =
  studioDistIdx !== -1 && argv[studioDistIdx + 1]
    ? path.resolve(argv[studioDistIdx + 1])
    : path.resolve(__dirname, '..', '..', 'topola-studio', 'dist');

const PLUGINS = [
  {
    id: 'topola-oaks',
    source: 'demo',
    exp: { pos: '50% 48%', ox: '50%', oy: '48%', s: 2.05 },
    sq: { pos: '50% 48%', ox: '50%', oy: '48%', s: 2.6 },
  },
  {
    id: 'person-info-oaks',
    source: 'preset:curie',
    exp: { pos: '0% 12%', ox: '4%', oy: '12%', s: 1.38 },
    sq: { pos: '0% 10%', ox: '8%', oy: '12%', s: 2.1 },
  },
  {
    id: 'person-list-oaks',
    source: 'preset:curie',
    exp: { pos: '0% 15%', ox: '0%', oy: '12%', s: 1.55 },
    sq: { pos: '0% 18%', ox: '0%', oy: '16%', s: 2.2 },
  },
  {
    id: 'arbre-o-matic-oaks',
    source: 'demo',
    exp: { pos: '42% 68%', ox: '41%', oy: '68%', s: 1.85 },
    sq: { pos: '44% 66%', ox: '44%', oy: '66%', s: 1.9 },
  },
  {
    id: 'fancy-tree-oaks',
    source: 'preset:curie',
    exp: { pos: '50% 50%', ox: '50%', oy: '50%', s: 2.35 },
    sq: { pos: '50% 48%', ox: '50%', oy: '48%', s: 2.0 },
  },
  {
    id: 'donatso-family-chart-oaks',
    source: 'demo',
    exp: { pos: '53% 54%', ox: '53%', oy: '54%', s: 1.85 },
    sq: { pos: '52% 52%', ox: '52%', oy: '52%', s: 2.1 },
  },
  {
    id: 'contextual-family-tree-oaks',
    source: 'demo',
    exp: { pos: '44% 54%', ox: '44%', oy: '54%', s: 1.65 },
    sq: { pos: '49% 78%', ox: '49%', oy: '78%', s: 2.2 },
  },
  {
    id: 'life-line-chart-oaks',
    source: 'demo',
    exp: { pos: '54% 44%', ox: '54%', oy: '44%', s: 1.55 },
    sq: { pos: '60% 48%', ox: '60%', oy: '48%', s: 2.0 },
  },
  {
    id: 'lineage-matrix-oaks',
    source: 'demo',
    exp: { pos: '30% 30%', ox: '30%', oy: '30%', s: 1.65 },
    sq: { pos: '22% 28%', ox: '22%', oy: '28%', s: 2.1 },
  },
  {
    id: 'generational-stats-oaks',
    source: 'demo',
    exp: { pos: '35% 65%', ox: '32%', oy: '62%', s: 1.55 },
    sq: { pos: '42% 50%', ox: '42%', oy: '50%', s: 2.1 },
  },
  {
    id: 'surnames-list-oaks',
    source: 'demo',
    exp: { pos: '50% 60%', ox: '50%', oy: '60%', s: 1.45 },
    sq: { pos: '50% 58%', ox: '50%', oy: '58%', s: 1.45 },
  },
  {
    id: 'descendant-fan-chart-oaks',
    source: 'preset:curie',
    root: 'I3',
    exp: { pos: '50% 50%', ox: '50%', oy: '50%', s: 1.55 },
    sq: { pos: '50% 50%', ox: '50%', oy: '50%', s: 1.55 },
  },
  {
    id: 'relationship-finder-oaks',
    source: 'preset:tudor',
    root: 'I1',
    prepare: async (frame) => {
      const input = frame.locator('.rf-picker-group-b input');
      await input.click();
      await input.fill('Margaret Tudor');
      await frame.locator('.rf-picker-group-b .rf-dropdown-item').first().click();
      await frame
        .locator('g.rf-node[data-person-id="I10"]')
        .waitFor({ state: 'visible', timeout: 5000 });
      await frame.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
    },
    exp: { pos: '50% 68%', ox: '50%', oy: '72%', s: 1.52 },
    sq: { pos: '50% 66%', ox: '50%', oy: '66%', s: 1.52 },
  },
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ged': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

function startStaticServer(rootDir, feeds) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (feeds.has(urlPath)) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(feeds.get(urlPath)));
        return;
      }
      let filePath = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html');
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

async function renderCrop(cropPage, pngBuffer, width, height, crop, bg) {
  const dataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
  await cropPage.setViewportSize({ width, height });
  await cropPage.setContent(`<!DOCTYPE html><html><body style="margin:0;overflow:hidden;background:${bg};width:${width}px;height:${height}px;">
    <img src="${dataUrl}" style="width:100%;height:100%;object-fit:cover;object-position:${crop.pos};transform-origin:${crop.ox} ${crop.oy};transform:scale(${crop.s});display:block;" />
  </body></html>`);
  await cropPage.evaluate(() =>
    Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => {}))),
  );
  return cropPage.screenshot({ type: 'png' });
}

async function captureTheme(browser, origin, p, theme, manifest) {
  const ctx = await browser.newContext({
    viewport: { width: 1200, height: 600 },
    colorScheme: theme,
    deviceScaleFactor: 1,
  });
  await ctx.addInitScript((t) => {
    window.localStorage.setItem('topola-studio:theme:v1', t);
  }, theme);
  const page = await ctx.newPage();
  try {
    const feedUrl = `${origin}/candidate/${p.id}/registry.json`;
    const rootParam = p.root ? `&root=${encodeURIComponent(p.root)}` : '';
    const url = `${origin}/?registry=${encodeURIComponent(feedUrl)}&embed=1&layout=single&panes=${encodeURIComponent(p.id)}&plugin=${encodeURIComponent(p.id)}&source=${p.source}${rootParam}`;
    const [feed, bundle] = await Promise.all([
      page.waitForResponse((r) => r.url().split('?')[0] === feedUrl && r.ok(), { timeout: 20000 }),
      page.waitForResponse((r) => r.url() === manifest.bundleUrl && r.ok(), {
        timeout: argv.includes('--headed') ? 120000 : 20000,
      }),
      page.goto(url, { waitUntil: 'domcontentloaded' }),
    ]);
    const iframe = page.locator(`iframe[data-oaks-plugin="${p.id}"]`);
    await iframe.waitFor({ state: 'visible', timeout: 20_000 });
    await page.addStyleTag({
      content: `[data-testid="embed-overlay"], [data-testid="workspace-loading-overlay"] { display: none !important; }`,
    });
    const frame = await (await iframe.elementHandle()).contentFrame();
    if (!frame) throw new Error('Missing candidate frame');
    verifyCapture(
      manifest,
      (await feed.json()).plugins[0],
      await iframe.getAttribute('data-oaks-plugin'),
      bundle.url(),
      await bundle.body(),
    );
    await waitForView(frame);
    if (p.prepare) await p.prepare(frame);
    await frame.evaluate(() => document.fonts.ready.then(() => undefined));
    return await iframe.screenshot({ type: 'png' });
  } finally {
    await ctx.close();
  }
}

const sourceIdx = argv.indexOf('--source');
const defaultSource = sourceIdx !== -1 && argv[sourceIdx + 1] ? argv[sourceIdx + 1].trim() : 'demo';

const knownById = new Map(PLUGINS.map((p) => [p.id, p]));
const targets = onlySet
  ? [...onlySet].map(
      (id) =>
        knownById.get(id) ?? {
          id,
          source: defaultSource,
          exp: { pos: '50% 48%', ox: '50%', oy: '48%', s: 1.75 },
          sq: { pos: '50% 48%', ox: '50%', oy: '48%', s: 2.1 },
        },
    )
  : PLUGINS;
if (targets.length === 0) {
  console.error('No matching plugins found.');
  process.exit(1);
}

const feeds = new Map();
const registryRoot = path.dirname(REGISTRY_PLUGINS_DIR);
const ids = discoverPluginDirs(registryRoot);
for (const { id } of targets) {
  if (!ids.includes(id)) throw new Error(`Unknown candidate ${id}`);
  const loaded = loadPluginSource(registryRoot, id);
  if (!loaded.ok) throw new Error(loaded.errors.join('; '));
  feeds.set(`/candidate/${id}/registry.json`, candidateFeed(loaded));
}
const { server, origin } = await startStaticServer(STUDIO_DIST_DIR, feeds);
const browser = await chromium.launch({ headless: !argv.includes('--headed') });

try {
  const cropCtx = await browser.newContext({ deviceScaleFactor: 1 });
  const cropPage = await cropCtx.newPage();

  for (const p of targets) {
    const assetsDir = path.join(REGISTRY_PLUGINS_DIR, p.id, 'assets');
    const candidate = feeds.get(`/candidate/${p.id}/registry.json`).plugins[0];
    const lightFull = await captureTheme(browser, origin, p, 'light', candidate);
    const darkFull = await captureTheme(browser, origin, p, 'dark', candidate);

    const lightCard = await renderCrop(cropPage, lightFull, 640, 320, p.exp, '#ffffff');
    const lightIcon = await renderCrop(cropPage, lightFull, 160, 160, p.sq, '#ffffff');
    const darkCard = await renderCrop(cropPage, darkFull, 640, 320, p.exp, '#0f172a');
    const darkIcon = await renderCrop(cropPage, darkFull, 160, 160, p.sq, '#0f172a');

    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'preview.png'), lightCard);
    fs.writeFileSync(path.join(assetsDir, 'preview-icon.png'), lightIcon);
    fs.writeFileSync(path.join(assetsDir, 'preview-dark.png'), darkCard);
    fs.writeFileSync(path.join(assetsDir, 'preview-icon-dark.png'), darkIcon);

    console.log(
      `[OK] ${p.id}: light=${lightCard.length}B, icon=${lightIcon.length}B, dark=${darkCard.length}B, darkIcon=${darkIcon.length}B`,
    );
  }
} finally {
  await browser.close();
  server.close();
}
