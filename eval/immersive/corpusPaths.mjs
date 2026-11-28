import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

let cachedMainRepoRoot;

/**
 * Resolve the primary git working tree root (parent of `git rev-parse --git-common-dir`).
 * Works identically on `main` and inside any linked `git worktree`.
 */
export function getMainRepoRoot(cwd = repoRoot) {
  if (cachedMainRepoRoot !== undefined) return cachedMainRepoRoot;
  try {
    const commonDirRaw = execSync('git rev-parse --git-common-dir', {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (commonDirRaw) {
      cachedMainRepoRoot = dirname(resolve(cwd, commonDirRaw));
      return cachedMainRepoRoot;
    }
  } catch {
    // Non-git environment fallback
  }
  cachedMainRepoRoot = cwd;
  return cachedMainRepoRoot;
}

/**
 * Resolve a benchmark corpus PDF across:
 *   1. local `eval/immersive-corpus/` (and direct relative `entry.path`)
 *   2. parent of `git rev-parse --git-common-dir` + `/eval/immersive-corpus/` (and main-tree `entry.path`)
 *   3. `public/samples/attention.pdf` (when resolving attention or matching public/samples)
 */
export function resolveCorpusPdfPath(entryOrRelPath, cwd = repoRoot) {
  const relPath = typeof entryOrRelPath === 'string' ? entryOrRelPath : entryOrRelPath.path;
  const paperId = typeof entryOrRelPath === 'string' ? undefined : entryOrRelPath.id;
  const fileName = basename(relPath);
  const mainRoot = getMainRepoRoot(cwd);

  const candidates = [
    // (1) Local worktree eval/immersive-corpus/ and local relative path
    resolve(cwd, 'eval', 'immersive-corpus', fileName),
    resolve(cwd, relPath),
    // (2) Main repo working tree via git-common-dir parent
    resolve(mainRoot, 'eval', 'immersive-corpus', fileName),
    resolve(mainRoot, relPath),
    // (3) public/samples fallback
    resolve(cwd, 'public', 'samples', fileName),
    resolve(mainRoot, 'public', 'samples', fileName),
  ];

  if (paperId === 'attention' || fileName === 'attention.pdf') {
    candidates.push(
      resolve(cwd, 'public', 'samples', 'attention.pdf'),
      resolve(mainRoot, 'public', 'samples', 'attention.pdf'),
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  throw new Error(
    `Could not resolve corpus PDF "${relPath}". Checked local eval/immersive-corpus/, main git tree (${join(mainRoot, 'eval', 'immersive-corpus')}), and public/samples/.`,
  );
}
