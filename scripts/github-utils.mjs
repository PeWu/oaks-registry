/**
 * Zero-dependency GitHub URL helpers safe to import in CI jobs without `node_modules`.
 */

export function extractGitHubRepo(repositoryUrl) {
  if (typeof repositoryUrl !== 'string') return null;
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git|\/)?$/i.exec(
    repositoryUrl.trim(),
  );
  if (!match) return null;
  return `${match[1]}/${match[2]}`;
}

// Only trusted manifest digests can establish that no comparison is needed.
export async function sourceEvidence(plugin, validation, compare, limit) {
  const unavailable = { status: 'unavailable', complete: false };
  if (!plugin?.sha256 || !plugin.prevSha256 || validation?.sha256 !== plugin.sha256)
    return unavailable;
  if (plugin.prevSha256 === plugin.sha256) return { status: 'unchanged bundle', complete: true };
  const { prevAttestedCommit: oldSha, attestedCommit: newSha } = validation;
  if (
    validation.prevSha256 !== plugin.prevSha256 ||
    ![oldSha, newSha].every((sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/i.test(sha)) ||
    oldSha === newSha
  )
    return unavailable;
  try {
    const diff = await compare(oldSha, newSha);
    if (!diff?.startsWith('diff --git ')) return unavailable;
    if (diff.length > limit)
      return { status: 'truncated', complete: false, diff: diff.slice(0, limit) };
    return { status: 'complete', complete: true, diff };
  } catch {
    return unavailable;
  }
}
