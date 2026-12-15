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
