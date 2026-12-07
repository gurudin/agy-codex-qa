import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { isBusinessFile, isTestFile } from './whitelist.mjs';

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'build', 'dist', 'out', 'target',
  '.gradle', 'Pods', 'DerivedData', 'vendor', '.venv', 'venv', '__pycache__'
]);

function realpathSafe(p) {
  try { return realpathSync(p); } catch { return p; }
}

/** Git's well-known empty tree, used as the base for repos without commits. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function git(root, args, { input, buffer = false } = {}) {
  return execFileSync('git', args, {
    cwd: root,
    input,
    encoding: buffer ? undefined : 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 128 * 1024 * 1024
  });
}

function tryGit(root, args, opts) {
  try {
    return git(root, args, opts);
  } catch {
    return null;
  }
}

const splitZ = (out) => String(out || '').split('\0').filter(Boolean);
const treeish = (commit) => commit || EMPTY_TREE;

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function gitRoot(dir) {
  if (!dir) return '';
  const out = tryGit(dir, ['rev-parse', '--show-toplevel']);
  return out ? out.trim() : '';
}

/**
 * Discover git repositories for Antigravity workspacePaths.
 * Supports both single-repo workspaces and multi-repo parent folders
 * (e.g. `ai-live/` containing `live_glasses/` and `starflow_ios/`).
 */
export function findGitRepos(workspacePaths = []) {
  const seen = new Set();
  const repos = [];
  const add = (name, root) => {
    const key = realpathSafe(root);
    if (seen.has(key)) return;
    seen.add(key);
    repos.push({ name, root });
  };

  const scanChildren = (baseDir, dir, depth) => {
    if (depth > 2) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
      const child = join(dir, ent.name);
      if (existsSync(join(child, '.git'))) {
        const childRoot = gitRoot(child);
        if (childRoot) {
          const rel = relative(baseDir, childRoot).replace(/\\/g, '/');
          add(rel || basename(childRoot), childRoot);
          continue;
        }
      }
      if (depth < 2) scanChildren(baseDir, child, depth + 1);
    }
  };

  const valid = (workspacePaths || []).filter(Boolean);
  for (const ws of valid) {
    const direct = gitRoot(ws);
    if (direct) {
      add(valid.length === 1 ? '.' : basename(direct), direct);
    } else {
      scanChildren(ws, ws, 1);
    }
  }
  return repos.sort((a, b) => a.name.localeCompare(b.name));
}

export function headCommit(root) {
  const out = tryGit(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  return out ? out.trim() : '';
}

/** Paths that differ between `base` and the working tree, plus untracked files. */
export function changedPaths(root, base) {
  const diff = splitZ(tryGit(root, ['diff', '--name-only', '-z', '--no-renames', treeish(base)]));
  const untracked = splitZ(tryGit(root, ['ls-files', '-o', '--exclude-standard', '-z']));
  return [...new Set([...diff, ...untracked])];
}

/** Map of path -> blob sha for files that exist in the working tree, null for missing files. */
export function hashPaths(root, paths, write = false) {
  const result = {};
  for (const group of chunk(paths, 500)) {
    const present = [];
    for (const p of group) {
      result[p] = null;
      try {
        if (statSync(join(root, p)).isFile()) present.push(p);
      } catch {
        // missing file -> null
      }
    }
    if (!present.length) continue;
    const args = ['hash-object', ...(write ? ['-w'] : []), '--stdin-paths'];
    const out = tryGit(root, args, { input: present.join('\n') + '\n' });
    const hashes = String(out || '').trim().split('\n');
    present.forEach((p, i) => { result[p] = hashes[i] || null; });
  }
  return result;
}

/** Map of path -> blob sha at the given commit (missing paths are omitted). */
export function blobsAt(root, commit, paths) {
  const result = {};
  if (!commit || !paths.length) return result;
  for (const group of chunk(paths, 200)) {
    const out = tryGit(root, ['ls-tree', '-z', '-r', commit, '--', ...group]);
    for (const entry of splitZ(out)) {
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const [, type, sha] = entry.slice(0, tab).split(' ');
      if (type === 'blob') result[entry.slice(tab + 1)] = sha;
    }
  }
  return result;
}

export function readBlob(root, sha) {
  return git(root, ['cat-file', 'blob', sha], { buffer: true });
}

/** Business files that are dirty right now (used as the per-turn baseline). */
export function captureBaseline(root, testPatterns) {
  const head = headCommit(root);
  const paths = changedPaths(root, head).filter((p) => isBusinessFile(p, testPatterns));
  return { baseHead: head, dirty: hashPaths(root, paths, true) };
}

/** Business files whose content changed since the baseline. */
export function businessChanges(root, baseHead, baseDirty = {}, testPatterns = []) {
  const dirty = baseDirty || {};
  const paths = [...new Set([...changedPaths(root, baseHead), ...Object.keys(dirty)])]
    .filter((p) => isBusinessFile(p, testPatterns));
  const now = hashPaths(root, paths, false);
  const baseBlobs = blobsAt(root, baseHead, paths.filter((p) => !(p in dirty)));
  const changed = [];
  for (const p of paths) {
    const original = p in dirty ? dirty[p] : (baseBlobs[p] || null);
    const current = now[p] ?? null;
    if (original === current) continue;
    changed.push({
      path: p,
      hash: current,
      status: !original ? 'added' : !current ? 'deleted' : 'modified'
    });
  }
  return changed.sort((a, b) => a.path.localeCompare(b.path));
}

export function diffText(root, baseHead, changes) {
  const tracked = changes.filter((c) => c.status !== 'added').map((c) => c.path);
  const added = changes.filter((c) => c.status === 'added').map((c) => c.path);
  let text = '';
  if (tracked.length) {
    text += tryGit(root, ['diff', '--no-color', '--no-renames', treeish(baseHead), '--', ...tracked]) || '';
  }
  if (added.length) {
    text += `\n# 新增文件（请直接阅读）：\n${added.map((p) => `+ ${p}`).join('\n')}\n`;
  }
  return text;
}

/** Snapshot every dirty/untracked file into git's object store before Codex runs. */
export function takeSnapshot(root) {
  const head = headCommit(root);
  const paths = changedPaths(root, head);
  return { head, blobs: hashPaths(root, paths, true) };
}

/**
 * After Codex ran: keep whitelisted test-file changes, restore everything else
 * to the snapshot (Gemini's version), undo any commits Codex made.
 */
export function enforceBoundary(root, snap, testPatterns) {
  const result = { restored: [], deleted: [], headReset: false, testFiles: [], violations: [] };
  const nowHead = headCommit(root);
  if (nowHead !== snap.head) {
    if (snap.head) tryGit(root, ['reset', '-q', '--mixed', snap.head]);
    result.headReset = true;
  }
  const candidates = [...new Set([...changedPaths(root, snap.head), ...Object.keys(snap.blobs)])];
  const now = hashPaths(root, candidates, false);
  const headBlobs = blobsAt(root, snap.head, candidates.filter((p) => !(p in snap.blobs)));
  for (const p of candidates) {
    const original = p in snap.blobs ? snap.blobs[p] : (headBlobs[p] || null);
    const current = now[p] ?? null;
    if (original === current) continue;
    if (isTestFile(p, testPatterns)) {
      result.testFiles.push(p);
      continue;
    }
    result.violations.push(p);
    const abs = join(root, p);
    if (original) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, readBlob(root, original));
      result.restored.push(p);
    } else {
      rmSync(abs, { force: true });
      result.deleted.push(p);
    }
  }
  result.testFiles.sort();
  return result;
}
