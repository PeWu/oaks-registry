import { catalogEntry } from './lib.mjs';
import { createHash } from 'node:crypto';

export function candidateFeed({ manifest, curated }) {
  if (!manifest.bundleUrl.startsWith('https://'))
    throw new Error('Capture requires a published HTTPS bundle');
  return {
    registryVersion: '1',
    updatedAt: new Date().toISOString(),
    plugins: [catalogEntry({ manifest, curated })],
  };
}

export function verifyCapture(expected, entry, frameId, bundleUrl, bytes) {
  if (
    frameId !== expected.id ||
    entry?.id !== expected.id ||
    entry.version !== expected.version ||
    entry.sha256 !== expected.sha256 ||
    bundleUrl !== expected.bundleUrl ||
    createHash('sha256').update(bytes).digest('hex') !== expected.sha256
  ) {
    throw new Error(
      `Candidate mismatch for ${expected.id}@${expected.version}; refusing to overwrite previews`,
    );
  }
}
