import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS = join(HERE, '..');
const FAKE = join(HERE, 'fixtures', 'fake-codex.mjs');

const PASS = {
  verdict: 'pass',
  summary: 'all good',
  testPlan: [{ id: 'TC-01', title: 'add works', result: 'pass' }],
  testFiles: ['tests/app.test.js'],
  testRuns: [{ command: 'npm test', exitCode: 0, summary: '1 passed' }],
  bugs: [],
  suggestions: [],
  reportMarkdown: '# report'
};
const bug = (status) => ({
  id: 'B1', title: 'add returns wrong sum', severity: 'blocker', status,
  location: 'src/app.js:1', evidence: 'expected 3 got 4', expected: '3', actual: '4'
});
const FAIL = { ...PASS, verdict: 'fail', bugs: [bug('new')] };
const FIXED = { ...PASS, bugs: [bug('fixed')] };
const UNFIXED = { ...FAIL, bugs: [bug('unfixed')] };
const WITH_SUGGESTION = { ...PASS, suggestions: [{ id: 'S1', category: '可读性', content: 'rename x' }] };

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();

function setup(runs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-qa-'));
  const repo = join(dir, 'myproj');
  mkdirSync(join(repo, 'src'), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 't@x');
  git(repo, 'config', 'user.name', 'tester');
  writeFileSync(join(repo, 'src', 'app.js'), 'export const add = (a, b) => a + b;\n');
  writeFileSync(join(repo, 'src', 'util.js'), 'export const id = (x) => x;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');

  const hub = join(dir, 'hub');
  const transcript = join(dir, 'transcript.jsonl');
  writeFileSync(transcript, '');
  const scriptPath = join(dir, 'fake.json');
  writeFileSync(scriptPath, JSON.stringify({ runs }));

  const env = {
    ...process.env,
    AGY_CODEX_QA_HOME: hub,
    AGY_CODEX_QA_CODEX_BIN: FAKE,
    FAKE_CODEX_SCRIPT: scriptPath
  };
  const payload = (extra = {}) => ({
    conversationId: 'conv-1',
    workspacePaths: [repo],
    transcriptPath: transcript,
    lastUserInput: '实现加法',
    terminationReason: 'NO_TOOL_CALL',
    ...extra
  });
  const hook = (name, extra) => {
    const res = spawnSync(process.execPath, [join(HOOKS, name)], {
      input: JSON.stringify(payload(extra)),
      env,
      encoding: 'utf-8'
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout.trim().split('\n').pop());
  };
  const say = (content, type = 'PLANNER_RESPONSE') => {
    appendFileSync(transcript, JSON.stringify({ type, content }) + '\n');
  };
  const calls = () => {
    const p = `${scriptPath}.calls.jsonl`;
    return existsSync(p) ? readFileSync(p, 'utf-8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  };
  const stop = (extra) => hook('stop-gate.mjs', extra);
  const baseline = (extra) => hook('pre-invocation.mjs', { hookEventName: 'PreInvocation', ...extra });
  const guard = (toolCall) => hook('guard-tests.mjs', { hookEventName: 'PreToolUse', toolCall });
  const edit = (rel, content) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), content);
  };
  const read = (rel) => readFileSync(join(repo, rel), 'utf-8');
  const task = () => JSON.parse(readFileSync(join(hub, 'projects', 'myproj', 'tasks', 'conv-1.json'), 'utf-8'));
  const setConfig = (patch) => {
    const p = join(hub, 'config.json');
    const cfg = JSON.parse(readFileSync(p, 'utf-8'));
    writeFileSync(p, JSON.stringify(patch(cfg)));
  };
  return { dir, repo, hub, stop, baseline, guard, say, calls, edit, read, task, setConfig };
}

test('allows when there is no workspace', () => {
  const t = setup([{ result: PASS }]);
  assert.deepEqual(t.stop({ workspacePaths: [] }), {});
  assert.equal(t.calls().length, 0);
});

test('allows non-normal terminations without running Codex', () => {
  const t = setup([{ result: PASS }]);
  t.edit('src/app.js', 'changed\n');
  assert.deepEqual(t.stop({ terminationReason: 'USER_CANCELED' }), {});
  assert.equal(t.calls().length, 0);
});

test('allows when no business code changed (docs / tests only)', () => {
  const t = setup([{ result: PASS }]);
  t.edit('README.md', '# hi\n');
  t.edit('tests/app.test.js', 'test\n');
  assert.deepEqual(t.stop(), {});
  assert.equal(t.calls().length, 0);
});

test('passes silently on 0 bugs and archives a report', () => {
  const t = setup([{ result: PASS, writeFiles: { 'tests/app.test.js': 'it()\n' } }]);
  t.edit('src/app.js', 'v2\n');
  t.say('已完成加法实现。');
  assert.deepEqual(t.stop(), {});
  assert.equal(t.task().status, 'passed');
  assert.equal(t.read('tests/app.test.js'), 'it()\n');
  const docs = JSON.parse(readFileSync(join(t.hub, 'projects', 'myproj', 'docs.json'), 'utf-8'));
  assert.equal(docs[0].status, 'passed');
  assert.ok(!existsSync(join(t.hub, 'active_task.json')), 'live task cleared');
  // Next stop for the same user input does nothing.
  assert.deepEqual(t.stop(), {});
  assert.equal(t.calls().length, 1);
});

test('bug -> fix -> resume re-verify -> pass', () => {
  const t = setup([{ result: FAIL, threadId: 'thread-abc' }, { result: FIXED }]);
  t.edit('src/app.js', 'buggy\n');
  const r1 = t.stop();
  assert.equal(r1.decision, 'continue');
  assert.match(r1.reason, /B1/);
  assert.match(r1.reason, /第 1\/2 轮未通过/);
  assert.equal(t.task().status, 'awaiting_fix');

  t.edit('src/app.js', 'fixed\n');
  t.say('已修复 B1。');
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  const calls = t.calls();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].isResume, true);
  assert.ok(calls[1].args.includes('thread-abc'));
  assert.equal(t.task().status, 'passed');
  assert.equal(t.task().bugs.B1.rounds['1'], 'new');
  assert.equal(t.task().bugs.B1.rounds['2'], 'fixed');
});

test('escalates after 2 unresolved rounds and passes disputes to Codex', () => {
  const t = setup([{ result: FAIL }, { result: UNFIXED }]);
  t.edit('src/app.js', 'buggy\n');
  t.stop();
  t.say('我认为测试有误。\n[QA:DISPUTE B1] 需求明确要求返回 4');
  const r2 = t.stop({ continuationActive: true });
  assert.equal(r2.decision, 'continue');
  assert.match(r2.reason, /熔断/);
  assert.match(r2.reason, /不要再修改任何代码/);
  assert.match(t.calls()[1].prompt, /需求明确要求返回 4/);
  assert.equal(t.task().status, 'escalated');
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 2);
});

test('rolls back Codex edits to business code but keeps test files', () => {
  const t = setup([{
    result: PASS,
    writeFiles: { 'src/app.js': 'HACKED\n', 'src/extra.js': 'junk\n', 'tests/app.test.js': 'it()\n' },
    deleteFiles: ['src/util.js']
  }]);
  t.edit('src/app.js', 'gemini version\n');
  t.stop();
  assert.equal(t.read('src/app.js'), 'gemini version\n');
  assert.ok(!existsSync(join(t.repo, 'src', 'extra.js')));
  assert.equal(t.read('src/util.js'), 'export const id = (x) => x;\n');
  assert.equal(t.read('tests/app.test.js'), 'it()\n');
});

test('undoes commits made by Codex', () => {
  const t = setup([{ result: PASS, writeFiles: { 'tests/a.test.js': 'x\n' }, commit: true }]);
  const head = git(t.repo, 'rev-parse', 'HEAD');
  t.edit('src/app.js', 'gemini version\n');
  t.stop();
  assert.equal(git(t.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(t.read('src/app.js'), 'gemini version\n');
  assert.equal(t.read('tests/a.test.js'), 'x\n');
});

test('skips while the agent is asking the user', () => {
  const t = setup([{ result: PASS }]);
  t.edit('src/app.js', 'half done\n');
  t.say('有两个方案：A 用缓存，B 直接查库。你选哪个方案？');
  assert.deepEqual(t.stop(), {});
  t.say('需要你确认后继续 [QA:WAIT_USER]');
  assert.deepEqual(t.stop(), {});
  assert.equal(t.calls().length, 0);
});

test('reports Codex failure once and does not block', () => {
  const t = setup([{ exitCode: 2 }]);
  t.edit('src/app.js', 'v2\n');
  const r = t.stop();
  assert.equal(r.decision, 'continue');
  assert.match(r.reason, /未能执行/);
  assert.equal(t.task().status, 'error');
  assert.deepEqual(t.stop({ continuationActive: true }), {});
});

test('reports suggestions without asking for code changes', () => {
  const t = setup([{ result: WITH_SUGGESTION }]);
  t.edit('src/app.js', 'v2\n');
  const r = t.stop();
  assert.equal(r.decision, 'continue');
  assert.match(r.reason, /不要修改任何代码/);
  assert.match(r.reason, /rename x/);
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  const sugs = JSON.parse(readFileSync(join(t.hub, 'projects', 'myproj', 'suggestions.json'), 'utf-8'));
  assert.ok(sugs.some((s) => s.content === 'rename x' && s.status === 'pending'));
});

test('respects the per-project gate switch', () => {
  const t = setup([{ result: PASS }]);
  t.edit('src/app.js', 'v2\n');
  t.baseline(); // registers the project
  t.setConfig((cfg) => { cfg.projects.myproj.enabled = false; return cfg; });
  assert.deepEqual(t.stop(), {});
  assert.equal(t.calls().length, 0);
});

test('baseline ignores pre-existing dirt but catches committed work', () => {
  const t = setup([{ result: PASS }]);
  t.edit('src/util.js', 'dirty before the turn\n');
  t.baseline();
  assert.deepEqual(t.stop(), {}, 'nothing changed during this turn');
  assert.equal(t.calls().length, 0);

  t.baseline({ lastUserInput: '第二个需求' });
  t.edit('src/app.js', 'v3\n');
  git(t.repo, 'add', 'src/app.js');
  git(t.repo, 'commit', '-qm', 'agent committed its work');
  assert.deepEqual(t.stop({ lastUserInput: '第二个需求' }), {});
  assert.equal(t.calls().length, 1, 'committed change still triggers QA');
  assert.match(t.calls()[0].prompt, /src\/app\.js/);
  assert.doesNotMatch(t.calls()[0].prompt, /\[modified\] src\/util\.js/);
});

test('guard blocks the agent from writing test files', () => {
  const t = setup();
  const deny = t.guard({ name: 'write_file', args: { Path: join(t.repo, 'tests', 'app.test.js') } });
  assert.equal(deny.decision, 'deny');
  assert.deepEqual(t.guard({ name: 'edit_file', args: { Path: join(t.repo, 'src', 'app.js') } }), { decision: 'allow' });
  assert.deepEqual(t.guard({ name: 'view_file', args: { Path: join(t.repo, 'tests', 'app.test.js') } }), { decision: 'allow' });
  assert.equal(t.guard({ name: 'edit_file', args: { TargetFile: 'pkg/foo_test.go' } }).decision, 'deny');
  assert.deepEqual(t.guard({ name: 'write_file', args: { Path: '/tmp/outside-workspace.js' } }), { decision: 'ask' });
  assert.deepEqual(t.guard({ name: 'run_command', args: { CommandLine: 'ls' } }), { decision: 'ask' });
});
