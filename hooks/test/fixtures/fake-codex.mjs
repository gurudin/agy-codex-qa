#!/usr/bin/env node
// Fake `codex` CLI for hook tests. Behaviour comes from FAKE_CODEX_SCRIPT:
// { "runs": [ { result, writeFiles, deleteFiles, commit, exitCode, threadId } ] }
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const scriptPath = process.env.FAKE_CODEX_SCRIPT;
const script = JSON.parse(readFileSync(scriptPath, 'utf-8'));
const counterPath = `${scriptPath}.count`;
let count = 0;
try { count = Number(readFileSync(counterPath, 'utf-8')) || 0; } catch { count = 0; }
writeFileSync(counterPath, String(count + 1));
const run = script.runs[Math.min(count, script.runs.length - 1)] || {};

let prompt = '';
try { prompt = readFileSync(0, 'utf-8'); } catch { prompt = ''; }

const outIdx = args.indexOf('-o');
const outFile = outIdx >= 0 ? args[outIdx + 1] : '';
const isResume = args[1] === 'resume';
appendFileSync(`${scriptPath}.calls.jsonl`, JSON.stringify({ args, isResume, prompt }) + '\n');

const emit = (evt) => process.stdout.write(JSON.stringify(evt) + '\n');
if (!isResume) emit({ type: 'thread.started', thread_id: run.threadId || 'thread-fake-1' });
emit({ type: 'item.started', item: { type: 'command_execution', command: 'npm test' } });

const cwd = process.cwd();
for (const [rel, content] of Object.entries(run.writeFiles || {})) {
  const abs = join(cwd, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  emit({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: rel, kind: 'add' }] } });
}
for (const rel of run.deleteFiles || []) rmSync(join(cwd, rel), { force: true });
if (run.commit) {
  execFileSync('git', ['add', '-A'], { cwd });
  execFileSync('git', ['-c', 'user.email=f@x', '-c', 'user.name=fake', 'commit', '-qm', 'codex sneaky commit'], { cwd });
}
emit({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test', exit_code: 0 } });

if (run.exitCode) {
  process.stderr.write('fake codex failure\n');
  process.exit(run.exitCode);
}
if (outFile && run.result) writeFileSync(outFile, JSON.stringify(run.result));
emit({ type: 'turn.completed' });
