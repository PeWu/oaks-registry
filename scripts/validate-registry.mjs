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
  discoverPluginDirs,
  extractGitHubRepo,
  loadPluginSource,
  resolveAndValidateLocalAsset,
} from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registryRoot = path.resolve(__dirname, '..');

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
  const resp = await fetch(url);
  if (!resp.ok) {
    return `HTTP ${resp.status} fetching image ${url}`;
  }
  const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(contentType)) {
    return `Unsupported image content-type "${contentType}" at ${url} (allowed: ${[...ALLOWED_IMAGE_MIMES].join(', ')})`;
  }
  const bytes = Buffer.from(await resp.arrayBuffer());
  const limit = isPreview ? MAX_PREVIEW_BYTES : MAX_SCREENSHOT_BYTES;
  if (bytes.byteLength > limit) {
    return `Remote image ${url} is ${bytes.byteLength} bytes, exceeding ${Math.round(limit / 1024)} KB limit`;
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
    const resp = await fetch(manifest.bundleUrl);
    if (!resp.ok) {
      const msg = `HTTP ${resp.status} fetching ${manifest.bundleUrl}`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    const acao = resp.headers.get('access-control-allow-origin');
    if (!acao) {
      const msg = `Missing Access-Control-Allow-Origin header on ${manifest.bundleUrl}`;
      console.error(`[FAIL] ${manifest.id}: ${msg}`);
      pluginReports.push({ id: manifest.id, ok: false, errors: [msg] });
      failures++;
      continue;
    }
    bytes = Buffer.from(await resp.arrayBuffer());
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
      console.warn(
        `[WARN] ${manifest.id}: skipping GitHub attestation check (repositoryUrl is not a GitHub repo)`,
      );
    } else {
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
      if (
        prevManifest &&
        prevManifest.bundleUrl &&
        prevManifest.bundleUrl !== manifest.bundleUrl &&
        /^https:\/\//i.test(prevManifest.bundleUrl)
      ) {
        try {
          const prevResp = await fetch(prevManifest.bundleUrl);
          if (prevResp.ok) {
            const prevBytes = Buffer.from(await prevResp.arrayBuffer());
            const prevCheck = verifyGitHubAttestation(`${manifest.id}-prev`, prevBytes, repo);
            if (prevCheck.ok) {
              prevAttestedCommit = prevCheck.attestedCommit;
            }
          }
        } catch {
          // best-effort previous commit lookup for diffing
        }
      }
    }
  }

  // 3. Validate previewImage & screenshots
  const imageChecks = [];
  if (manifest.previewImage) {
    imageChecks.push({ url: manifest.previewImage, isPreview: true });
  }
  if (Array.isArray(manifest.screenshots)) {
    for (const shot of manifest.screenshots) {
      imageChecks.push({ url: shot.url, isPreview: false });
    }
  }

  const assetErrors = [];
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
    const check = resolveAndValidateLocalAsset(pluginDir, img.url, { isPreview: img.isPreview });
    if (!check.ok) assetErrors.push(check.error);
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
