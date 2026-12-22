import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import {
  catalogEntry,
  validateImageBytes,
  duplicatePreviewErrors,
  resolveAndValidateLocalAsset,
} from './lib.mjs';
import { candidateFeed, verifyCapture } from './candidate.mjs';
import { sourceEvidence } from './github-utils.mjs';
import { renderedView } from './render-checks.mjs';

test('both catalog paths serialize true, false and omitted curation', () => {
  for (const curated of [true, false, undefined]) {
    const source = {
      manifest: { id: 'unpublished', bundleUrl: 'https://example.org/plugin.js' },
      curated,
    };
    for (const entry of [catalogEntry(source), candidateFeed(source).plugins[0]]) {
      assert.equal(JSON.parse(JSON.stringify(entry)).curated, curated === true);
    }
  }
});

test('only a fully validated main build can be deployed; review cannot merge', () => {
  const workflow = readFileSync('.github/workflows/validate.yml', 'utf8');
  const [verify, deploy] = workflow.split('\n  deploy:');
  assert.match(verify, /workflow_dispatch:/);
  assert.match(
    verify,
    /--verify-attestations[\s\S]+smoke-test-plugins.mjs --out[\s\S]+pnpm build[\s\S]+upload-pages-artifact/,
  );
  assert.doesNotMatch(verify, /--only|continue-on-error|testedCount/);
  assert.match(deploy, /needs: validate/);
  for (const job of [verify, deploy])
    assert.match(job, /github.event_name != 'pull_request' && github.ref == 'refs\/heads\/main'/);
  assert.match(deploy, /actions\/deploy-pages/);
  assert.doesNotMatch(deploy, /checkout|pnpm build|always\(/);
  assert.doesNotMatch(
    readFileSync('.github/workflows/ai-review.yml', 'utf8'),
    /contents: write|ENABLE_AUTO_MERGE/,
  );
  assert.doesNotMatch(
    readFileSync('scripts/ai-review-pr.mjs', 'utf8'),
    /merge_method|ENABLE_AUTO_MERGE/,
  );
});

test('changed bytes need matching evidence and a complete diff even for low model risk', async () => {
  const plugin = { prevSha256: 'a'.repeat(64), sha256: 'b'.repeat(64) };
  const report = { ...plugin, prevAttestedCommit: 'a'.repeat(40), attestedCommit: 'b'.repeat(40) };
  const compare = async () => 'diff --git a/foo b/foo\n+change';
  for (const [validation, fetchDiff, status] of [
    [{ ...report, prevAttestedCommit: null }, compare, 'unavailable'],
    [{ ...report, prevSha256: null }, compare, 'unavailable'],
    [{ ...report, sha256: 'stale' }, compare, 'unavailable'],
    [report, async () => null, 'unavailable'],
    [
      report,
      async () => {
        throw Error('offline');
      },
      'unavailable',
    ],
    [report, async () => '', 'unavailable'],
    [report, async () => (await compare()) + 'x'.repeat(100), 'truncated'],
    [report, compare, 'complete'],
  ]) {
    const result = await sourceEvidence(plugin, validation, fetchDiff, 50);
    assert.equal(result.status, status);
    assert.equal(result.complete, status === 'complete');
  }
  const unchanged = await sourceEvidence(
    { ...plugin, prevSha256: plugin.sha256 },
    report,
    () => assert.fail(),
    50,
  );
  assert.equal(unchanged.status, 'unchanged bundle');
  assert.ok(unchanged.complete);
});

test('empty and inert views fail readiness; aggregate needs no person or exports', () => {
  const app = {
    clientWidth: 320,
    clientHeight: 200,
    checkVisibility: () => true,
    innerText: '',
    querySelectorAll: () => [],
  };
  const style = { backgroundColor: 'white', color: 'black' };
  const view = runInNewContext(`(${renderedView})`, {
    document: { getElementById: () => app },
    getComputedStyle: () => style,
  });
  assert.equal(view(), false);
  app.innerText = '7 people';
  const light = view();
  assert.ok(light);
  assert.equal(view({ differentPalette: light.palette }), false);
  style.backgroundColor = 'black';
  assert.ok(view({ differentPalette: light.palette }));
  app.innerText = 'Jan Kowalski, father Piotr';
  assert.equal(view({ person: 'Piotr' }), false);
  assert.equal(view({ differentText: app.innerText }), false);
  app.innerText = 'Piotr Kowalski, son Jan';
  assert.ok(view({ person: 'Piotr' }));
  app.clientWidth = 0;
  assert.equal(view(), false);
});

test('candidate capture rejects stale versions, frames and bytes for an unpublished ID', () => {
  const bytes = Buffer.from('new view');
  const manifest = {
    id: 'new-view',
    version: '2',
    bundleUrl: 'https://example.org/2/plugin.js',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const [entry] = candidateFeed({ manifest }).plugins;
  const check = (e = entry, id = entry.id, data = bytes) =>
    verifyCapture(manifest, e, id, manifest.bundleUrl, data);
  check();
  assert.throws(() => check({ ...entry, version: '1' }));
  assert.throws(() => check(entry, 'stale'));
  assert.throws(() => check(entry, entry.id, Buffer.from('old view')));
});

test('remote bytes match local geometry and duplicate-theme checks for both roles', () => {
  for (const [field, role, name] of [
    ['previewImage', 'card', 'preview.png'],
    ['previewIcon', 'icon', 'preview-icon.png'],
  ]) {
    const dir = 'plugins/topola-oaks';
    const url = `./assets/${name}`;
    const local = resolveAndValidateLocalAsset(dir, url, { isPreview: true, expectedAspect: role });
    assert.ok(local.ok, local.error);
    const bytes = readFileSync(`${dir}/${url}`);
    const remote = () =>
      validateImageBytes(bytes, `https://example.org/${name}`, 'image/png', role);
    assert.equal(remote().sha256, local.sha256);
    assert.equal(
      duplicatePreviewErrors(
        new Map([
          [field, local.sha256],
          [field + 'Dark', remote().sha256],
        ]),
      ).length,
      1,
    );
    bytes.writeUInt32BE(600, 16);
    bytes.writeUInt32BE(role === 'card' ? 600 : 300, 20);
    assert.match(remote().error, /aspect ratio/);
    bytes.writeUInt32BE(20, 16);
    assert.match(remote().error, /at least/);
  }
});
