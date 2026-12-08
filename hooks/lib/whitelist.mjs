/**
 * File classification for the QA gate.
 *
 * - Test files (configurable whitelist): the ONLY files Codex may write, and
 *   files Gemini may NOT write.
 * - Doc files: ignored when deciding whether business code changed.
 * - Everything else is business code: Gemini-only, Codex read-only.
 */

export const DOC_PATTERNS = [
  '*.md',
  '*.mdx',
  '*.txt',
  '*.rst',
  'docs/**',
  'doc/**',
  'LICENSE*',
  'CHANGELOG*'
];

export const NON_BUSINESS_PATTERNS = [
  ...DOC_PATTERNS,
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.editorconfig',
  '.DS_Store',
  '.vscode/**',
  '.idea/**',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'Podfile.lock',
  'Cargo.lock',
  'poetry.lock',
  'uv.lock',
  'composer.lock',
  'Gemfile.lock',
  'flake.lock',
  '*.apk',
  '*.aab',
  '*.ipa',
  '*.log',
  '*.map'
];

const cache = new Map();

/**
 * Convert a glob to a RegExp.
 * - Patterns without "/" match the basename (e.g. "*.test.*").
 * - Patterns with "/" match at any directory boundary (e.g. "tests/**" matches
 *   "tests/a.py" and "pkg/tests/a.py").
 */
export function globToRegex(pattern) {
  if (cache.has(pattern)) return cache.get(pattern);
  const p = String(pattern).trim().replace(/^\.\//, '').replace(/^\/+/, '');
  let src = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        if (p[i + 2] === '/') {
          src += '(?:.*/)?';
          i += 2;
        } else {
          src += '.*';
          i += 1;
        }
      } else {
        src += '[^/]*';
      }
    } else if (c === '?') {
      src += '[^/]';
    } else if ('\\^$+.()|{}[]'.includes(c)) {
      src += '\\' + c;
    } else {
      src += c;
    }
  }
  const re = p.includes('/') ? new RegExp(`(?:^|/)${src}$`) : new RegExp(`^${src}$`);
  const entry = { re, basenameOnly: !p.includes('/') };
  cache.set(pattern, entry);
  return entry;
}

export function normalizeRel(relPath) {
  return String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

export function matchesAny(relPath, patterns = []) {
  const rel = normalizeRel(relPath);
  const base = rel.split('/').pop();
  return patterns.some((pat) => {
    const { re, basenameOnly } = globToRegex(pat);
    return re.test(basenameOnly ? base : rel);
  });
}

export function isTestFile(relPath, patterns) {
  return matchesAny(relPath, patterns);
}

export function isDocFile(relPath) {
  return matchesAny(relPath, DOC_PATTERNS);
}

export function isNonBusinessFile(relPath) {
  return matchesAny(relPath, NON_BUSINESS_PATTERNS);
}

export function isBusinessFile(relPath, testPatterns) {
  return !isTestFile(relPath, testPatterns) && !isNonBusinessFile(relPath);
}
