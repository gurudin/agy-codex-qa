import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export function resolveCodexBin(cfg = {}) {
  const explicit = process.env.AGY_CODEX_QA_CODEX_BIN || cfg.codexBin || '';
  if (explicit) return existsSync(explicit) ? explicit : '';
  const dirs = [
    ...String(process.env.PATH || '').split(delimiter),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    join(homedir(), '.npm-global', 'bin'),
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.volta', 'bin')
  ].filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, 'codex');
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

/** Normalize Codex output into the schema shape, tolerating partial/loose JSON. */
export function parseResult(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let obj = null;
  try {
    obj = JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { obj = JSON.parse(raw.slice(start, end + 1)); } catch { obj = null; }
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const arr = (v) => (Array.isArray(v) ? v : []);
  return {
    verdict: obj.verdict === 'pass' ? 'pass' : 'fail',
    summary: String(obj.summary || ''),
    testPlan: arr(obj.testPlan),
    testFiles: arr(obj.testFiles).map(String),
    testRuns: arr(obj.testRuns),
    bugs: arr(obj.bugs).map((b, i) => ({
      id: String(b.id || `B${i + 1}`).toUpperCase(),
      title: String(b.title || ''),
      severity: b.severity || 'major',
      status: b.status || 'new',
      location: String(b.location || ''),
      evidence: String(b.evidence || ''),
      expected: String(b.expected || ''),
      actual: String(b.actual || '')
    })),
    suggestions: arr(obj.suggestions).map((s, i) => ({
      id: String(s.id || `S${i + 1}`),
      category: String(s.category || '建议'),
      content: String(s.content || '')
    })),
    reportMarkdown: String(obj.reportMarkdown || '')
  };
}

/**
 * Run `codex exec` (round 1) or `codex exec resume <thread>` (later rounds).
 * Streams JSONL events to onEvent; resolves with the parsed structured result.
 */
export function runCodex({
  bin,
  root,
  prompt,
  schemaPath,
  outFile,
  resumeId = '',
  sandbox = 'workspace-write',
  model = '',
  timeoutSec = 1500,
  onEvent = () => {}
}) {
  return new Promise((resolve) => {
    const common = [
      '--json',
      '--skip-git-repo-check',
      '-c', `sandbox_mode="${sandbox}"`,
      '--output-schema', schemaPath,
      '-o', outFile,
      ...(model ? ['-m', model] : [])
    ];
    const args = resumeId
      ? ['exec', 'resume', ...common, resumeId, '-']
      : ['exec', ...common, '-C', root, '-'];

    try { rmSync(outFile, { force: true }); } catch { /* ignore */ }

    const isScript = /\.(m|c)?js$/.test(bin);
    const env = {
      ...process.env,
      PATH: [dirname(process.execPath), process.env.PATH || ''].filter(Boolean).join(delimiter)
    };
    let child;
    try {
      child = isScript
        ? spawn(process.execPath, [bin, ...args], { cwd: root, env })
        : spawn(bin, args, { cwd: root, env });
    } catch (err) {
      resolve({ ok: false, error: `无法启动 Codex：${err.message}`, exitCode: -1 });
      return;
    }

    let threadId = resumeId || '';
    let stdoutBuf = '';
    let stderrTail = '';
    let lastError = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, Math.max(10, timeoutSec) * 1000);

    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        let evt;
        try { evt = JSON.parse(line); } catch { continue; }
        if (evt.type === 'thread.started' && evt.thread_id) threadId = evt.thread_id;
        if (evt.session_id && !threadId) threadId = evt.session_id;
        if (evt.type === 'error' && evt.message) lastError = evt.message;
        if (evt.type === 'turn.failed') lastError = evt.error?.message || 'turn failed';
        try { onEvent(evt); } catch { /* UI updates must not break the run */ }
      }
    });
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
    });

    const finish = (exitCode, spawnError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let finalText = '';
      try { finalText = readFileSync(outFile, 'utf-8'); } catch { /* none */ }
      const result = parseResult(finalText);
      if (result && !timedOut) {
        resolve({ ok: true, exitCode, threadId, result, finalText });
        return;
      }
      const reason = spawnError
        || (timedOut ? `Codex 超时（>${timeoutSec}s）` : '')
        || lastError
        || (stderrTail.trim() ? stderrTail.trim().split('\n').slice(-3).join(' | ') : '')
        || `Codex 退出码 ${exitCode}，未返回结构化结果`;
      resolve({ ok: false, exitCode, threadId, error: reason, finalText });
    };

    child.on('error', (err) => finish(-1, `无法启动 Codex：${err.message}`));
    child.on('close', (code) => finish(code ?? -1));

    child.stdin.on('error', () => { /* child may exit early */ });
    child.stdin.end(prompt);
  });
}
