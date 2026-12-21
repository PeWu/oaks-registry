#!/usr/bin/env node
/**
 * Compiles `oaks-registry/plugins/<id>/` (manifest.json + README.md + assets/)
 * into a self-contained static directory (`dist/` by default) ready for
 * GitHub Pages / Cloudflare Pages or local shell syncing:
 *
 *   dist/
 *   ├── registry.json
 *   ├── assets/<id>/*
 *   └── bundles/<id>/plugin.js   (only in `--local` dev mode)
 *
 * Flags:
 *   --local        Allow local `./bundles/...` bundleUrl and copy bundles/ into dist/
 *   --out <dir>    Output directory (default: dist)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverPluginDirs, loadPluginSource, resolveAndValidateLocalAsset } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registryRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { local: false, out: 'dist' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--local') args.local = true;
    else if (a === '--out' && argv[i + 1]) args.out = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv);
const outDir = path.resolve(registryRoot, args.out);
const dirs = discoverPluginDirs(registryRoot);
if (dirs.length === 0) {
  console.error('[build-registry] No plugin directories found under plugins/');
  process.exit(1);
}

const loadedPlugins = [];
for (const dirName of dirs) {
  const loaded = loadPluginSource(registryRoot, dirName);
  if (!loaded.ok) {
    console.error(`[build-registry] Validation failed for ${dirName}:`, loaded.errors);
    process.exit(1);
  }
  loadedPlugins.push(loaded);
}

// Prepare fresh dist/
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const compiledEntries = [];
for (const { pluginDir, manifest, curated } of loadedPlugins) {
  const entry = { ...manifest };

  // Copy & rewrite local previewImage / screenshot assets into dist/assets/<id>/
  const copyLocalAsset = (url, isPreview) => {
    if (!url || url.startsWith('data:') || /^https?:\/\//i.test(url)) return url;
    const check = resolveAndValidateLocalAsset(pluginDir, url, { isPreview });
    if (!check.ok) {
      console.error(`[build-registry] ${manifest.id}: ${check.error}`);
      process.exit(1);
    }
    const dest = path.join(outDir, 'assets', manifest.id, check.relInsideAssets);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(check.absPath, dest);
    return `./assets/${manifest.id}/${check.relInsideAssets}`;
  };

  for (const field of ['previewImage', 'previewImageDark', 'previewIcon', 'previewIconDark']) {
    if (entry[field]) {
      entry[field] = copyLocalAsset(entry[field], true);
    }
  }
  if (Array.isArray(entry.screenshots)) {
    entry.screenshots = entry.screenshots.map((shot) => ({
      ...shot,
      url: copyLocalAsset(shot.url, false),
    }));
  }

  // Copy local bundles in `--local` dev mode
  if (!/^https?:\/\//i.test(entry.bundleUrl)) {
    if (!args.local) {
      console.error(
        `[build-registry] ${manifest.id}: relative bundleUrl "${entry.bundleUrl}" requires --local mode (production expects https://).`,
      );
      process.exit(1);
    }
    const srcBundle = path.resolve(registryRoot, entry.bundleUrl);
    if (!fs.existsSync(srcBundle)) {
      console.error(`[build-registry] ${manifest.id}: local bundle missing at ${srcBundle}`);
      process.exit(1);
    }
    const relBundle = path.relative(registryRoot, srcBundle);
    const destBundle = path.join(outDir, relBundle);
    fs.mkdirSync(path.dirname(destBundle), { recursive: true });
    fs.copyFileSync(srcBundle, destBundle);
  }

  if (curated) {
    entry.curated = true;
  }

  compiledEntries.push(entry);
}

// Deterministic ordering: curated first, then id asc
compiledEntries.sort((a, b) => {
  const curDiff = Number(Boolean(b.curated)) - Number(Boolean(a.curated));
  if (curDiff !== 0) return curDiff;
  return a.id.localeCompare(b.id);
});

const registry = {
  registryVersion: '1',
  updatedAt: new Date().toISOString(),
  plugins: compiledEntries,
};

fs.writeFileSync(path.join(outDir, 'registry.json'), JSON.stringify(registry, null, 2) + '\n');
console.log(
  `[build-registry] Built ${compiledEntries.length} plugins into ${path.relative(registryRoot, outDir)}/registry.json`,
);
