#!/usr/bin/env node
/**
 * Deterministic PR scope & risk-tier classifier for `oaks-registry`.
 *
 * Compares HEAD (or working tree with `--working-tree`) against `--base-ref <git-ref>` and outputs:
 * - Which plugin directories were modified
 * - Whether any files outside `plugins/<id>/` were touched
 * - Whether each touched plugin is brand-new, or changed `repositoryUrl`, `networkAccess`, or `curated`
 * - Risk tier:
 *     Tier 1 = Single existing plugin, offline (`networkAccess: []`), unchanged repositoryUrl/networkAccess/curated,
 *              no non-plugin files touched (eligible for auto-merge if validation + provenance + smoke test + AI pass)
 *     Tier 2 = Always requires human review (with explicit `escalationReasons`)
 *
 * Flags:
 *   --base-ref <ref>      Git base ref to diff against (default: origin/main)
 *   --working-tree        Diff working tree against baseRef instead of baseRef...HEAD
 *   --out <file>          Write JSON report to file
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registryRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { baseRef: 'origin/main', workingTree: false, out: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base-ref' && argv[i + 1]) args.baseRef = argv[++i];
    else if (a === '--working-tree') args.workingTree = true;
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
  return execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function readJsonFromRef(gitTopLevel, ref, gitRelPath) {
  try {
    const raw = execFileSync('git', ['show', `${ref}:${gitRelPath}`], {
      cwd: gitTopLevel,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const args = parseArgs(process.argv);
const gitTopLevel = getGitTopLevel(registryRoot);
const registryPrefix = path.relative(gitTopLevel, registryRoot).split(path.sep).join('/');
const prefixSlash = registryPrefix ? `${registryPrefix}/` : '';

const diffSpec = args.workingTree ? [args.baseRef] : [`${args.baseRef}...HEAD`];
const rawFiles = execFileSync('git', ['diff', '--name-only', ...diffSpec], {
  cwd: gitTopLevel,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
})
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

const changedInRegistry = rawFiles
  .filter((f) => !prefixSlash || f.startsWith(prefixSlash))
  .map((f) => (prefixSlash ? f.slice(prefixSlash.length) : f));

const touchedPluginsSet = new Set();
const nonPluginFiles = [];

for (const rel of changedInRegistry) {
  const match = /^plugins\/([^/]+)\//.exec(rel);
  if (match) {
    touchedPluginsSet.add(match[1]);
  } else {
    nonPluginFiles.push(rel);
  }
}

const touchedPlugins = [...touchedPluginsSet].sort((a, b) => a.localeCompare(b));
const escalationReasons = [];

if (nonPluginFiles.length > 0) {
  escalationReasons.push(`Modifies non-plugin registry file(s): ${nonPluginFiles.join(', ')}`);
}
if (touchedPlugins.length === 0) {
  escalationReasons.push('No plugin directory modified under plugins/<id>/');
} else if (touchedPlugins.length > 1) {
  escalationReasons.push(`Modifies multiple plugins in one PR (${touchedPlugins.join(', ')})`);
}

const pluginDetails = [];
for (const id of touchedPlugins) {
  const manifestAbs = path.join(registryRoot, 'plugins', id, 'manifest.json');
  const manifestGitRel = `${prefixSlash}plugins/${id}/manifest.json`;
  const prev = readJsonFromRef(gitTopLevel, args.baseRef, manifestGitRel);
  const next = fs.existsSync(manifestAbs) ? JSON.parse(fs.readFileSync(manifestAbs, 'utf8')) : null;

  const isNewPlugin = prev === null;
  const isDeletedPlugin = next === null;
  const prevRepo = normalizeRepoUrl(prev?.repositoryUrl);
  const nextRepo = normalizeRepoUrl(next?.repositoryUrl);
  const repoChanged = !isNewPlugin && !isDeletedPlugin && prevRepo !== nextRepo;

  const prevNet = [...(prev?.networkAccess ?? [])].sort();
  const nextNet = [...(next?.networkAccess ?? [])].sort();
  const networkAccessChanged =
    !isNewPlugin && !isDeletedPlugin && JSON.stringify(prevNet) !== JSON.stringify(nextNet);
  const hasNetworkAccess = nextNet.length > 0;
  const curatedChanged =
    !isNewPlugin && !isDeletedPlugin && Boolean(prev?.curated) !== Boolean(next?.curated);
  const bundleChanged =
    !isDeletedPlugin && (prev?.bundleUrl !== next?.bundleUrl || prev?.sha256 !== next?.sha256);

  if (isNewPlugin) escalationReasons.push(`New plugin submission: "${id}"`);
  if (isDeletedPlugin) escalationReasons.push(`Plugin removal: "${id}"`);
  if (repoChanged) {
    escalationReasons.push(
      `Plugin "${id}" changed repositoryUrl (${prev?.repositoryUrl ?? 'none'} -> ${next?.repositoryUrl ?? 'none'})`,
    );
  }
  if (networkAccessChanged) {
    escalationReasons.push(
      `Plugin "${id}" changed networkAccess (${JSON.stringify(prevNet)} -> ${JSON.stringify(nextNet)})`,
    );
  }
  if (hasNetworkAccess) {
    escalationReasons.push(
      `Plugin "${id}" declares networkAccess origins (${JSON.stringify(nextNet)})`,
    );
  }
  if (curatedChanged) {
    escalationReasons.push(
      `Plugin "${id}" changed curated flag (${Boolean(prev?.curated)} -> ${Boolean(next?.curated)})`,
    );
  }

  pluginDetails.push({
    id,
    isNewPlugin,
    isDeletedPlugin,
    repoChanged,
    networkAccessChanged,
    hasNetworkAccess,
    curatedChanged,
    bundleChanged,
    repositoryUrl: next?.repositoryUrl ?? prev?.repositoryUrl ?? null,
    oldVersion: prev?.version ?? null,
    newVersion: next?.version ?? null,
    oldBundleUrl: prev?.bundleUrl ?? null,
    newBundleUrl: next?.bundleUrl ?? null,
    oldSha256: prev?.sha256 ?? null,
    newSha256: next?.sha256 ?? null,
  });
}

const tier = escalationReasons.length === 0 ? 1 : 2;
const report = {
  baseRef: args.baseRef,
  tier,
  autoMergeEligibleByScope: tier === 1,
  escalationReasons,
  touchedPlugins,
  nonPluginFiles,
  plugins: pluginDetails,
};

if (args.out) {
  const outAbs = path.resolve(registryRoot, args.out);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, JSON.stringify(report, null, 2) + '\n');
}

console.log(
  `[check-pr-scope] Tier ${tier} (${tier === 1 ? 'routine update — eligible for auto-merge' : 'human review required'})`,
);
if (touchedPlugins.length > 0) {
  console.log(`[check-pr-scope] Touched plugins: ${touchedPlugins.join(', ')}`);
}
for (const reason of escalationReasons) {
  console.log(`[check-pr-scope] Escalation: ${reason}`);
}
