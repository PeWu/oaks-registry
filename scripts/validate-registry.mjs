#!/usr/bin/env node
/**
 * CI & local validator for `oaks-registry/plugins/<id>/`.
 *
 * Checks:
 * 1. Every folder under `plugins/<id>/` contains a valid `manifest.json` matching `<id>`
 *    (plus optional `README.md`) conforming to `@oaksjs/plugin/manifest`.
 * 2. Rejects GitHub Release download URLs (missing CORS headers).
 * 3. Verifies exact SHA-256 and max bundle size (3 MB) of every plugin bundle (`--local` resolves
 *    relative `./bundles/...` on disk; remote mode requires `https://` and asserts `Access-Control-Allow-Origin`).
 * 4. Validates every `previewImage` and `screenshots[].url` (raster format, size caps,
 *    no path traversal outside `plugins/<id>/assets/`, and no inline `data:` URIs in remote mode).
 * 5. Optional `--verify-attestations`: verifies GitHub Artifact Attestations (SLSA Build Provenance)
 *    via `gh attestation verify --repo <owner/repo> --deny-self-hosted-runners --format json`
 *    and records the attested source commit SHA.
 * 6. Optional `--base-ref <git-ref>`: prevents silent `repositoryUrl` hijacking on existing plugins
 *    (unless `ALLOW_REPO_TRANSFER=true`) and flags `networkAccess` changes for manual review.
 * 7. Optional `--out <file>`: writes structured JSON validation report (used by downstream AI review).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_IMAGE_MIMES,
  MAX_BUNDLE_BYTES,
  MAX_PREVIEW_BYTES,
  MAX_SCREENSHOT_BYTES,
  detectImageMime,
  discoverPluginDirs,
  extractGitHubRepo,
  loadPluginSource,
  resolveAndValidateLocalAsset,
} from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registryRoot = path.resolve(__dirname, '..');
const FETCH_TIMEOUT_MS = 15_000;
const FETCH_MAX_ATTEMPTS = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  url,
  { timeoutMs = FETCH_TIMEOUT_MS, maxAttempts = FETCH_MAX_ATTEMPTS } = {},
) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (resp.status >= 500 && resp.status < 600 && attempt < maxAttempts) {
        await resp.body?.cancel().catch(() => {});
        await sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      return resp;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await sleep(500 * 2 ** (attempt - 1));
        continue;
      }
      throw lastError;
    }
  }
  throw lastError;
}

async function readResponseBytesBounded(resp, maxBytes) {
  const contentLengthHeader = resp.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await resp.body?.cancel().catch(() => {});
      return { ok: false, bytesRead: declared };
    }
  }
  if (!resp.body) {
    return { ok: true, bytes: Buffer.alloc(0) };
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, bytesRead: total };
      }
      chunks.push(value);
    }
    return { ok: true, bytes: Buffer.concat(chunks, total) };
  } finally {
    reader.releaseLock();
  }
}

function checkImmutableBundleUrl(bundleUrl) {
  let parsed;
  try {
    parsed = new URL(bundleUrl);
  } catch {
    return `Invalid bundleUrl "${bundleUrl}"`;
  }
  const pathname = parsed.pathname;
  if (/(?:^|\/)latest(?:\/|$)/i.test(pathname)) {
    return `Mutable bundleUrl "${bundleUrl}" is disallowed (contains "/latest/"); pin to an immutable version or commit SHA.`;
  }
  if (/@(?:main|master|latest|head)(?:\/|$)/i.test(pathname)) {
    return `Mutable bundleUrl "${bundleUrl}" is disallowed (uses a mutable branch/tag ref); pin to an immutable version or commit SHA.`;
  }
  if (/\/refs\/heads\//i.test(pathname)) {
    return `Mutable bundleUrl "${bundleUrl}" is disallowed (references a branch via /refs/heads/); pin to an immutable version or commit SHA.`;
  }
  return null;
}

function parseArgs(argv) {
  const args = { local: false, verifyAttestations: false, baseRef: null, out: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--local') args.local = true;
    else if (a === '--verify-attestations') args.verifyAttestations = true;
    else if (a === '--base-ref' && argv[i + 1]) args.baseRef = argv[++i];
    else if (a === '--out' && argv[i + 1]) args.out = argv[++i];
  }
  return args;
}

function normalizeRepoUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return '';
  return url
    .trim()
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function getGitTopLevel(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function readManifestFromGitRef(gitTopLevel, baseRef, manifestPath) {
  if (!gitTopLevel || !baseRef) return null;
  const relPath = path.relative(gitTopLevel, manifestPath).split(path.sep).join('/');
  try {
    const raw = execFileSync('git', ['show', `${baseRef}:${relPath}`], {
      cwd: gitTopLevel,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractCommitFromAttestationJson(rawJson) {
  try {
    const parsed = JSON.parse(rawJson);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      const resolvedDeps =
        item?.verificationResult?.statement?.predicate?.buildDefinition?.resolvedDependencies;
      if (Array.isArray(resolvedDeps)) {
        for (const dep of resolvedDeps) {
          if (typeof dep?.digest?.gitCommit === 'string') return dep.digest.gitCommit;
          if (typeof dep?.digest?.sha1 === 'string') return dep.digest.sha1;
        }
      }
      const certSha = item?.verificationResult?.signature?.certificate?.sourceRepositoryDigest;
      if (typeof certSha === 'string' && certSha.length >= 7) return certSha;
    }
  } catch {
    // ignore parse failure; attestation exit code 0 is authoritative
  }
  return null;
}

function verifyGitHubAttestation(pluginId, bundleBytes, repo) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oaks-attest-'));
  const tmpFile = path.join(tmpDir, `${pluginId}.js`);
  try {
    fs.writeFileSync(tmpFile, bundleBytes);
    const stdout = execFileSync(
      'gh',
      [
        'attestation',
        'verify',
        tmpFile,
        '--repo',
        repo,
        '--deny-self-hosted-runners',
        '--format',
        'json',
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { ok: true, attestedCommit: extractCommitFromAttestationJson(stdout) };
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return {
        ok: false,
        error: 'GitHub CLI (`gh`) is required for --verify-attestations but was not found in PATH',
      };
    }
    const stderr =
      err && typeof err === 'object' && 'stderr' in err ? String(err.stderr || '').trim() : '';
    const msg = stderr || (err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      error: `SLSA provenance verification failed for ${repo}: ${msg}`,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function validateRemoteImage(url, { isPreview }) {
  if (!/^https:\/\//i.test(url)) {
    return `Remote mode requires https:// or local ./assets/... image URL (got "${url}")`;
  }
  let resp;
  try {
    resp = await fetchWithRetry(url);
  } catch (err) {
    return `Error fetching image ${url}: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (!resp.ok) {
    await resp.body?.cancel().catch(() => {});
    return `HTTP ${resp.status} fetching image ${url}`;
  }
  const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(contentType)) {
    await resp.body?.cancel().catch(() => {});
    return `Unsupported image content-type "${contentType}" at ${url} (allowed: ${[...ALLOWED_IMAGE_MIMES].join(', ')})`;
  }
  const limit = isPreview ? MAX_PREVIEW_BYTES : MAX_SCREENSHOT_BYTES;
  let readResult;
  try {
    readResult = await readResponseBytesBounded(resp, limit);
  } catch (err) {
    return `Error reading image ${url}: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (!readResult.ok) {
    return `Remote image ${url} exceeds ${Math.round(limit / 1024)} KB limit`;
  }
  const detectedMime = detectImageMime(readResult.bytes);
  if (!detectedMime) {
    return `Remote image ${url} does not have valid PNG, JPEG, or WebP magic bytes`;
  }
  if (detectedMime !== contentType) {
    return `Remote image ${url} content-type "${contentType}" does not match detected format "${detectedMime}"`;
  }
  return null;
}

const args = parseArgs(process.argv);
const isLocal = args.local;
const allowRepoTransfer = process.env.ALLOW_REPO_TRANSFER === 'true';
const gitTopLevel = args.baseRef ? getGitTopLevel(registryRoot) : null;

const dirs = discoverPluginDirs(registryRoot);
if (dirs.length === 0) {
  console.error('No plugin directories found under plugins/');
  process.exit(1);
}

const seenIds = new Set();
const pluginReports = [];
let failures = 0;

for (const dirName of dirs) {
  const loaded = loadPluginSource(registryRoot, dirName);
  if (!loaded.ok) {
    console.error(`[FAIL] ${dirName}:`, loaded.errors);
    pluginReports.push({ id: dirName, ok: false, errors: loaded.errors });
    failures++;
    continue;
  }

  const { pluginDir, manifestPath, manifest } = loaded;
  if (seenIds.has(manifest.id)) {
    const msg = `Duplicate plugin id "${manifest.id}"`;
    console.error(`[FAIL] ${msg}`);
    pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
    failures++;
    continue;
  }
  seenIds.add(manifest.id);

  // 0. Anti-hijacking & permission-change checks against baseRef (PR validation)
  let prevManifest = null;
  if (args.baseRef) {
    prevManifest = readManifestFromGitRef(gitTopLevel, args.baseRef, manifestPath);
    if (prevManifest) {
      const prevRepo = normalizeRepoUrl(prevManifest.repositoryUrl);
      const nextRepo = normalizeRepoUrl(manifest.repositoryUrl);
      if (prevRepo && prevRepo !== nextRepo && !allowRepoTransfer) {
        const msg =
          `repositoryUrl changed from "${prevManifest.repositoryUrl}" to "${manifest.repositoryUrl ?? ''}". ` +
          'To prevent plugin hijacking, repositoryUrl is immutable on updates unless a maintainer approves with ALLOW_REPO_TRANSFER=true (e.g. `allow-repo-transfer` label).';
        console.error(`[FAIL] ${manifest.id}: ${msg}`);
        pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
        failures++;
        continue;
      }

      const prevNet = JSON.stringify([...(prevManifest.networkAccess ?? [])].sort());
      const nextNet = JSON.stringify([...(manifest.networkAccess ?? [])].sort());
      if (prevNet !== nextNet) {
        console.warn(
          `[WARN] ${manifest.id}: networkAccess changed (${prevNet} -> ${nextNet}) — manual security review required.`,
        );
      }
    }
  }

  // Explicitly reject GitHub Release attachment URLs (lack CORS headers)
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//i.test(manifest.bundleUrl)) {
    const msg =
      'GitHub Release download URLs do not send CORS headers; use commit-pinned jsDelivr or GitHub Pages instead.';
    console.error(`[FAIL] ${manifest.id}: ${msg}`);
    pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
    failures++;
    continue;
  }

  // 1. Validate bundle bytes, size budget & SHA-256
  let bytes;
  if (isLocal && !/^https?:\/\//i.test(manifest.bundleUrl)) {
    const filePath = path.resolve(registryRoot, manifest.bundleUrl);
    if (!fs.existsSync(filePath)) {
      const msg = `Local bundle missing at ${filePath}`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    bytes = fs.readFileSync(filePath);
  } else {
    if (!/^https:\/\//i.test(manifest.bundleUrl)) {
      const msg = `Remote mode requires https:// bundleUrl (got "${manifest.bundleUrl}")`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    const mutabilityErr = checkImmutableBundleUrl(manifest.bundleUrl);
    if (mutabilityErr) {
      console.error(`[FAIL] ${manifest.id}: ${mutabilityErr}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [mutabilityErr] });
      failures++;
      continue;
    }
    let resp;
    try {
      resp = await fetchWithRetry(manifest.bundleUrl);
    } catch (err) {
      const msg = `Error fetching ${manifest.bundleUrl}: ${err instanceof Error ? err.message : String(err)}`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      const msg = `HTTP ${resp.status} fetching ${manifest.bundleUrl}`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    const acao = resp.headers.get('access-control-allow-origin');
    if (!acao || acao.trim() !== '*') {
      await resp.body?.cancel().catch(() => {});
      const msg = `Expected Access-Control-Allow-Origin: * on ${manifest.bundleUrl} (got ${acao ? `"${acao}"` : 'missing'})`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    let readResult;
    try {
      readResult = await readResponseBytesBounded(resp, MAX_BUNDLE_BYTES);
    } catch (err) {
      const msg = `Error reading ${manifest.bundleUrl}: ${err instanceof Error ? err.message : String(err)}`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    if (!readResult.ok) {
      const msg = `Bundle size exceeds ${Math.round(MAX_BUNDLE_BYTES / (1024 * 1024))} MB budget`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    bytes = readResult.bytes;
  }

  if (bytes.byteLength > MAX_BUNDLE_BYTES) {
    const msg = `Bundle size ${bytes.byteLength} bytes exceeds ${Math.round(MAX_BUNDLE_BYTES / (1024 * 1024))} MB budget`;
    console.error(`[FAIL] ${manifest.id}: ${msg}`);
    pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
    failures++;
    continue;
  }

  const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (actualSha !== manifest.sha256) {
    const msg = `SHA-256 mismatch (declared ${manifest.sha256}, actual ${actualSha})`;
    console.error(`[FAIL] ${manifest.id}: ${msg}`);
    pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
    failures++;
    continue;
  }

  // 2. Verify GitHub Artifact Attestation (SLSA Build Provenance)
  let attestationNote = '';
  let attestedCommit = null;
  let prevAttestedCommit = null;
  if (args.verifyAttestations && !isLocal) {
    const repo = extractGitHubRepo(manifest.repositoryUrl);
    if (!repo) {
      const msg = `SLSA provenance verification requires a GitHub repositoryUrl (got "${manifest.repositoryUrl ?? ''}")`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    const check = verifyGitHubAttestation(manifest.id, bytes, repo);
    if (!check.ok) {
      console.error(`[FAIL] ${manifest.id}: ${check.error}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [check.error] });
      failures++;
      continue;
    }
    attestedCommit = check.attestedCommit;
    attestationNote = `, provenance verified (${repo}${attestedCommit ? `@${attestedCommit.slice(0, 7)}` : ''})`;

    // Also resolve previous attested commit when bundle changed (for source-diff AI review)
    const prevRepo = extractGitHubRepo(prevManifest?.repositoryUrl);
    if (
      prevManifest &&
      prevRepo &&
      typeof prevManifest.sha256 === 'string' &&
      prevManifest.bundleUrl &&
      prevManifest.bundleUrl !== manifest.bundleUrl &&
      /^https:\/\//i.test(prevManifest.bundleUrl)
    ) {
      try {
        const prevResp = await fetchWithRetry(prevManifest.bundleUrl);
        if (prevResp.ok) {
          const prevRead = await readResponseBytesBounded(prevResp, MAX_BUNDLE_BYTES);
          if (prevRead.ok) {
            const prevActualSha = crypto.createHash('sha256').update(prevRead.bytes).digest('hex');
            if (prevActualSha === prevManifest.sha256) {
              const prevCheck = verifyGitHubAttestation(
                `${manifest.id}-prev`,
                prevRead.bytes,
                prevRepo,
              );
              if (prevCheck.ok) {
                prevAttestedCommit = prevCheck.attestedCommit;
              }
            }
          }
        }
      } catch {
        // best-effort previous commit lookup for diffing
      }
    }
  }

  // 3. Validate previewImage / dark / icon variants (2:1 card & 1:1 icon) & screenshots
  const assetErrors = [];
  const previewFields = [
    { field: 'previewImage', expectedAspect: 'card' },
    { field: 'previewImageDark', expectedAspect: 'card' },
    { field: 'previewIcon', expectedAspect: 'icon' },
    { field: 'previewIconDark', expectedAspect: 'icon' },
  ];
  const imageChecks = [];
  for (const { field, expectedAspect } of previewFields) {
    if (!manifest[field]) {
      assetErrors.push(
        `Missing required "${field}" thumbnail (expected local ${expectedAspect === 'card' ? '2:1 card, e.g. 640x320' : '1:1 icon, e.g. 160x160'} inside assets/)`,
      );
    } else {
      imageChecks.push({ field, url: manifest[field], isPreview: true, expectedAspect });
    }
  }
  if (Array.isArray(manifest.screenshots)) {
    for (const shot of manifest.screenshots) {
      imageChecks.push({
        field: 'screenshots',
        url: shot.url,
        isPreview: false,
        expectedAspect: null,
      });
    }
  }

  const previewHashes = new Map();
  for (const img of imageChecks) {
    if (img.url.startsWith('data:')) {
      if (!isLocal) {
        assetErrors.push(
          `Inline data: URIs are disallowed in production registry; host raster assets in plugins/${manifest.id}/assets/`,
        );
      }
      continue;
    }
    if (/^https?:\/\//i.test(img.url)) {
      if (!isLocal) {
        const err = await validateRemoteImage(img.url, { isPreview: img.isPreview });
        if (err) assetErrors.push(err);
      }
      continue;
    }
    const check = resolveAndValidateLocalAsset(pluginDir, img.url, {
      isPreview: img.isPreview,
      expectedAspect: img.expectedAspect,
    });
    if (!check.ok) {
      assetErrors.push(check.error);
    } else if (img.isPreview && check.sha256) {
      previewHashes.set(img.field, check.sha256);
    }
  }
  if (
    previewHashes.has('previewImage') &&
    previewHashes.has('previewImageDark') &&
    previewHashes.get('previewImage') === previewHashes.get('previewImageDark')
  ) {
    assetErrors.push(
      'previewImageDark must be a distinct dark-theme capture, not identical to previewImage',
    );
  }
  if (
    previewHashes.has('previewIcon') &&
    previewHashes.has('previewIconDark') &&
    previewHashes.get('previewIcon') === previewHashes.get('previewIconDark')
  ) {
    assetErrors.push(
      'previewIconDark must be a distinct dark-theme capture, not identical to previewIcon',
    );
  }
  if (assetErrors.length > 0) {
    for (const err of assetErrors) console.error(`[FAIL] ${manifest.id}: ${err}`);
    pluginReports.push({ id: manifest.id, ok: false, errors: assetErrors });
    failures++;
    continue;
  }

  pluginReports.push({
    id: manifest.id,
    ok: true,
    bundleBytes: bytes.byteLength,
    sha256: actualSha,
    repositoryUrl: manifest.repositoryUrl ?? null,
    attestedCommit,
    prevAttestedCommit,
    errors: [],
  });
  console.log(`[OK] ${manifest.id} (${bytes.byteLength} bytes, sha256 verified${attestationNote})`);
}

const fullReport = {
  ok: failures === 0,
  validatedCount: dirs.length,
  failures,
  plugins: pluginReports,
};

if (args.out) {
  const outAbs = path.resolve(registryRoot, args.out);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, JSON.stringify(fullReport, null, 2) + '\n');
}

if (failures > 0) {
  console.error(`Registry validation failed with ${failures} error(s).`);
  process.exit(1);
}
console.log(`Registry validation passed (${dirs.length} plugins).`);
