import fs from 'node:fs';
import path from 'node:path';
import { validatePluginManifest } from '@oaksjs/plugin/manifest';

export const ALLOWED_IMAGE_EXTS = new Set(['.png', '.webp', '.jpg', '.jpeg']);
export const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/webp', 'image/jpeg']);
export const MAX_PREVIEW_BYTES = 250 * 1024;
export const MAX_SCREENSHOT_BYTES = 500 * 1024;
export const MAX_BUNDLE_BYTES = 3 * 1024 * 1024;

export function discoverPluginDirs(registryRoot) {
  const pluginsRoot = path.join(registryRoot, 'plugins');
  if (!fs.existsSync(pluginsRoot)) return [];
  return fs
    .readdirSync(pluginsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Loads `plugins/<dirName>/manifest.json` + optional `README.md`, verifies folder/id match,
 * and validates the combined manifest against `@oaksjs/plugin/manifest`.
 */
export function loadPluginSource(registryRoot, dirName) {
  const pluginDir = path.join(registryRoot, 'plugins', dirName);
  const manifestPath = path.join(pluginDir, 'manifest.json');
  const readmePath = path.join(pluginDir, 'README.md');
  const errors = [];

  if (!fs.existsSync(manifestPath)) {
    return { ok: false, errors: [`Missing manifest.json in plugins/${dirName}/`] };
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Invalid JSON in plugins/${dirName}/manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [`plugins/${dirName}/manifest.json must be a JSON object`] };
  }

  if (raw.id !== dirName) {
    errors.push(`Folder name "plugins/${dirName}" must match manifest.id "${raw.id ?? ''}"`);
  }

  const { curated, githubStars: _ignoredStars, ...manifestFields } = raw;

  if (curated !== undefined && typeof curated !== 'boolean') {
    errors.push(`"curated" in plugins/${dirName}/manifest.json must be a boolean`);
  }

  const hasReadmeFile = fs.existsSync(readmePath);
  if (hasReadmeFile && manifestFields.readme !== undefined) {
    errors.push(
      `plugins/${dirName}: define readme in README.md OR inline in manifest.json, not both`,
    );
  }
  if (hasReadmeFile) {
    const md = fs.readFileSync(readmePath, 'utf8').trim();
    if (md.length > 0) {
      manifestFields.readme = md;
    }
  }

  // Optional localized README.<locale>.md files -> manifest.locales[locale].readme
  const localizedReadmeFiles = fs
    .readdirSync(pluginDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  for (const fileName of localizedReadmeFiles) {
    const match = /^README\.(.+)\.md$/.exec(fileName);
    if (!match) continue;
    const lang = match[1];
    if (
      manifestFields.locales !== undefined &&
      (!manifestFields.locales ||
        typeof manifestFields.locales !== 'object' ||
        Array.isArray(manifestFields.locales))
    ) {
      continue;
    }
    const existingLocales = manifestFields.locales ?? {};
    const existingEntry = existingLocales[lang];
    if (
      existingEntry !== undefined &&
      (!existingEntry || typeof existingEntry !== 'object' || Array.isArray(existingEntry))
    ) {
      continue;
    }
    if (existingEntry?.readme !== undefined) {
      errors.push(
        `plugins/${dirName}: define ${lang} readme in ${fileName} OR inline in manifest.json locales.${lang}.readme, not both`,
      );
      continue;
    }
    const md = fs.readFileSync(path.join(pluginDir, fileName), 'utf8').trim();
    if (md.length > 0) {
      manifestFields.locales = {
        ...existingLocales,
        [lang]: {
          ...(existingEntry ?? {}),
          readme: md,
        },
      };
    }
  }

  const schemaCheck = validatePluginManifest(manifestFields);
  if (!schemaCheck.valid) {
    errors.push(...schemaCheck.errors);
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    pluginDir,
    manifestPath,
    manifest: manifestFields,
    curated: Boolean(curated),
  };
}

/**
 * Validates that a relative image path points to an existing raster image inside
 * `plugins/<id>/assets/` with no directory traversal and within size limits.
 */
export function resolveAndValidateLocalAsset(pluginDir, relUrl, { isPreview = false } = {}) {
  const assetsRoot = path.resolve(pluginDir, 'assets');
  const resolved = path.resolve(pluginDir, relUrl);
  const relToAssets = path.relative(assetsRoot, resolved);

  if (relToAssets.startsWith('..') || path.isAbsolute(relToAssets) || relToAssets === '') {
    return {
      ok: false,
      error: `Relative asset "${relUrl}" must reside inside plugins/${path.basename(pluginDir)}/assets/`,
    };
  }

  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    return {
      ok: false,
      error: `Asset "${relUrl}" has unsupported extension "${ext}" (allowed: ${[...ALLOWED_IMAGE_EXTS].join(', ')})`,
    };
  }

  if (!fs.existsSync(resolved)) {
    return { ok: false, error: `Local asset missing at ${resolved}` };
  }

  const stat = fs.statSync(resolved);
  const limit = isPreview ? MAX_PREVIEW_BYTES : MAX_SCREENSHOT_BYTES;
  if (stat.size > limit) {
    return {
      ok: false,
      error: `Asset "${relUrl}" is ${stat.size} bytes, exceeding ${Math.round(limit / 1024)} KB limit`,
    };
  }

  return {
    ok: true,
    absPath: resolved,
    relInsideAssets: relToAssets.split(path.sep).join('/'),
    size: stat.size,
  };
}

export { extractGitHubRepo } from './github-utils.mjs';
