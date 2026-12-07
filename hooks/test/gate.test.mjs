import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  bugStats, errorReason, feedbackBlock, mergeBugs, passReason, suggestionReason
} from '../lib/report.mjs';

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

function setup(runs = [], envOverrides = {}) {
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
    FAKE_CODEX_SCRIPT: scriptPath,
    ...envOverrides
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

function archivedDoc(t) {
  const docs = JSON.parse(readFileSync(join(t.hub, 'projects', 'myproj', 'docs.json'), 'utf-8'));
  const doc = docs.find((d) => d.id === `qa-${t.task().taskId}`);
  assert.ok(doc, 'the feedback report is archived');
  return doc;
}

function reportLink(t, port = 18765) {
  return `http://127.0.0.1:${port}/bs?project=myproj&doc=${archivedDoc(t).id}`;
}

function assertFeedback(reason, { status, result, label = '查看验收报告', url }) {
  assert.equal(reason.split('### AGY-CODEX-QA 反馈').length - 1, 1, 'one feedback card');
  const card = reason.slice(reason.indexOf('### AGY-CODEX-QA 反馈'));
  assert.deepEqual(card.split('\n'), [
    '### AGY-CODEX-QA 反馈',
    '',
    `* **状态**：${status}`,
    `* **结果**：${result}`,
    `* **报告**：${url ? `[${label}](${url})` : '无'}`
  ]);
}

test('TC-01 counts each valid bug status and excludes withdrawals and suggestions', () => {
  assert.deepEqual(bugStats({}), { found: 0, fixed: 0, remaining: 0 });
  const task = {
    bugs: {
      B1: { ...bug('new'), severity: 'minor' },
      B2: { ...bug('unfixed'), id: 'B2' },
      B3: { ...bug('partial'), id: 'B3' },
      B4: { ...bug('fixed'), id: 'B4' },
      B5: { ...bug('withdrawn'), id: 'B5' }
    },
    suggestions: WITH_SUGGESTION.suggestions
  };
  const before = structuredClone(task);
  assert.deepEqual(bugStats(task), { found: 4, fixed: 1, remaining: 3 });
  assert.deepEqual(task, before, 'counting must not mutate the task');
});

test('TC-01 task counts follow bug identities across rounds without counting reports twice', () => {
  const task = {};
  mergeBugs(task, 1, [bug('new'), { ...bug('new'), id: 'B2' }]);
  assert.deepEqual(bugStats(task), { found: 2, fixed: 0, remaining: 2 });
  mergeBugs(task, 2, [bug('fixed'), { ...bug('withdrawn'), id: 'B2' }]);
  assert.deepEqual(bugStats(task), { found: 1, fixed: 1, remaining: 0 });
  mergeBugs(task, 3, [{ ...bug('new'), id: 'B3' }]);
  assert.deepEqual(bugStats(task), { found: 2, fixed: 1, remaining: 1 });
});

test('TC-02 feedback without optional collections or a URL retains the exact three-line template', () => {
  assertFeedback(feedbackBlock({ status: 'passed', round: 1, maxRounds: 2 }), {
    status: '✅ Codex 验收通过（`R1/2`）',
    result: 'Codex 发现问题 `0` 个，修复问题 `0` 个，遗留问题 `0` 个'
  });
});

test('TC-06 legacy reason helpers preserve feedback and no-code instructions', () => {
  const task = {
    status: 'passed', round: 3, maxRounds: 5,
    bugs: { B1: bug('fixed'), B2: { ...bug('withdrawn'), id: 'B2' } },
    suggestions: WITH_SUGGESTION.suggestions
  };
  const url = 'http://127.0.0.1:18765/bs?project=sample&doc=qa-test';
  assert.equal(suggestionReason(task, url), passReason(task, url));
  assert.match(passReason(task, url), /不要修改任何代码/);
  assert.match(passReason(task, url), /S1 \[可读性\] rename x/);
  assertFeedback(passReason(task, url), {
    status: '✅ Codex 验收通过（`R3/5`）',
    result: 'Codex 发现问题 `1` 个，修复问题 `1` 个，遗留问题 `0` 个（另含建议 `1` 条）',
    url
  });
  const legacyError = errorReason('first line\nsecond line');
  assert.match(legacyError, /未经过/);
  assert.match(legacyError, /不要修改任何代码/);
  assertFeedback(legacyError, {
    status: '❌ Codex 未能完成审查（已放行）',
    result: '未产出有效统计（原因：`first line second line`）'
  });
  assertFeedback(feedbackBlock({ status: 'error' }), {
    status: '❌ Codex 未能完成审查（已放行）',
    result: '未产出有效统计（原因：`未知错误`）'
  });
});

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

test('TC-02 emits zero-bug feedback once and archives a report', () => {
  const t = setup([{ result: PASS, writeFiles: { 'tests/app.test.js': 'it()\n' } }]);
  t.edit('src/app.js', 'v2\n');
  t.say('已完成加法实现。');
  const r = t.stop();
  assert.equal(r.decision, 'continue');
  assert.match(r.reason, /不要修改任何代码/);
  assertFeedback(r.reason, {
    status: '✅ Codex 验收通过（`R1/2`）',
    result: 'Codex 发现问题 `0` 个，修复问题 `0` 个，遗留问题 `0` 个',
    url: reportLink(t)
  });
  assert.equal(t.task().status, 'passed');
  assert.equal(t.read('tests/app.test.js'), 'it()\n');
  const docs = JSON.parse(readFileSync(join(t.hub, 'projects', 'myproj', 'docs.json'), 'utf-8'));
  assert.equal(docs[0].status, 'passed');
  assert.equal(docs[0].summary, '发现 0 · 修复 0 · 遗留 0');
  assert.ok(!existsSync(join(t.hub, 'active_task.json')), 'live task cleared');
  // Next stop for the same user input does nothing.
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 1);
});

test('bug -> fix -> resume re-verify -> pass', () => {
  const t = setup([{ result: FAIL, threadId: 'thread-abc' }, { result: FIXED }]);
  t.edit('src/app.js', 'buggy\n');
  const r1 = t.stop();
  assert.equal(r1.decision, 'continue');
  assert.match(r1.reason, /B1/);
  assert.match(r1.reason, /第 1\/2 轮未通过/);
  assert.doesNotMatch(r1.reason, /### AGY-CODEX-QA 反馈/, 'round 1 is not a terminal verdict');
  assert.equal(archivedDoc(t).summary, '发现 1 · 修复 0 · 遗留 1');
  assert.equal(t.task().status, 'awaiting_fix');

  t.edit('src/app.js', 'fixed\n');
  t.say('已修复 B1。');
  const r2 = t.stop({ continuationActive: true });
  assert.equal(r2.decision, 'continue');
  assertFeedback(r2.reason, {
    status: '✅ Codex 验收通过（`R2/2`）',
    result: 'Codex 发现问题 `1` 个，修复问题 `1` 个，遗留问题 `0` 个',
    url: reportLink(t)
  });
  assert.equal(archivedDoc(t).summary, '发现 1 · 修复 1 · 遗留 0');
  const calls = t.calls();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].isResume, true);
  assert.ok(calls[1].args.includes('thread-abc'));
  assert.equal(t.task().status, 'passed');
  assert.equal(t.task().bugs.B1.rounds['1'], 'new');
  assert.equal(t.task().bugs.B1.rounds['2'], 'fixed');
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 2);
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
  assert.match(r2.reason, /B1：需求明确要求返回 4/);
  assertFeedback(r2.reason, {
    status: '⚠️ 已达 `2` 轮上限熔断，等待人工裁决',
    result: 'Codex 发现问题 `1` 个，修复问题 `0` 个，遗留问题 `1` 个',
    label: '查看争议与验收报告',
    url: reportLink(t)
  });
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
  assert.match(r.reason, /不要修改任何代码/);
  assertFeedback(r.reason, {
    status: '❌ Codex 未能完成审查（已放行）',
    result: '未产出有效统计（原因：`fake codex failure`）',
    label: '查看失败记录',
    url: reportLink(t)
  });
  assert.equal(archivedDoc(t).statusText, '执行失败');
  assert.equal(archivedDoc(t).summary, 'fake codex failure');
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
  assertFeedback(r.reason, {
    status: '✅ Codex 验收通过（`R1/2`）',
    result: 'Codex 发现问题 `0` 个，修复问题 `0` 个，遗留问题 `0` 个（另含建议 `1` 条）',
    url: reportLink(t)
  });
  assert.equal(archivedDoc(t).summary, '发现 0 · 修复 0 · 遗留 0 · 建议 1');
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  const sugs = JSON.parse(readFileSync(join(t.hub, 'projects', 'myproj', 'suggestions.json'), 'utf-8'));
  assert.ok(sugs.some((s) => s.content === 'rename x' && s.status === 'pending'));
});

test('TC-05 archived summary and feedback exclude a withdrawn false positive after repair', () => {
  const first = { ...FAIL, bugs: [bug('new'), { ...bug('new'), id: 'B2' }] };
  const second = {
    ...WITH_SUGGESTION,
    bugs: [bug('fixed'), { ...bug('withdrawn'), id: 'B2' }]
  };
  const t = setup([{ result: first }, { result: second }]);
  t.edit('src/app.js', 'buggy\n');
  t.stop();
  t.edit('src/app.js', 'fixed\n');
  const r2 = t.stop({ continuationActive: true });
  assert.equal(r2.decision, 'continue');
  assertFeedback(r2.reason, {
    status: '✅ Codex 验收通过（`R2/2`）',
    result: 'Codex 发现问题 `1` 个，修复问题 `1` 个，遗留问题 `0` 个（另含建议 `1` 条）',
    url: reportLink(t)
  });
  assert.equal(archivedDoc(t).summary, '发现 1 · 修复 1 · 遗留 0 · 建议 1');
  assert.equal(t.task().bugs.B2.status, 'withdrawn', 'withdrawals remain auditable');
  const docs = JSON.parse(readFileSync(join(t.hub, 'projects', 'myproj', 'docs.json'), 'utf-8'));
  assert.equal(docs.filter((d) => d.id === archivedDoc(t).id).length, 1, 'one document per task');
  const content = readFileSync(join(t.hub, 'projects', 'myproj', 'docs', `${archivedDoc(t).id}.md`), 'utf-8');
  assert.match(content, /B2.*已撤回/);
  assert.match(content, /TC-01.*add works/);
  assert.deepEqual(t.stop({ continuationActive: true }), {});
});

test('TC-03 escalation counts fixed, partial and unfixed bugs but excludes withdrawals', () => {
  const first = {
    ...FAIL,
    bugs: ['B1', 'B2', 'B3', 'B4'].map((id) => ({ ...bug('new'), id }))
  };
  const second = {
    ...FAIL,
    bugs: [
      bug('fixed'), { ...bug('partial'), id: 'B2' },
      { ...bug('unfixed'), id: 'B3' }, { ...bug('withdrawn'), id: 'B4' }
    ]
  };
  const t = setup([{ result: first }, { result: second }]);
  t.edit('src/app.js', 'buggy\n');
  t.stop();
  const r2 = t.stop({ continuationActive: true });
  assert.equal(r2.decision, 'continue');
  assertFeedback(r2.reason, {
    status: '⚠️ 已达 `2` 轮上限熔断，等待人工裁决',
    result: 'Codex 发现问题 `3` 个，修复问题 `1` 个，遗留问题 `2` 个',
    label: '查看争议与验收报告',
    url: reportLink(t)
  });
  assert.match(r2.reason, /\*\*B2\*\*/);
  assert.match(r2.reason, /\*\*B3\*\*/);
  assert.doesNotMatch(r2.reason, /\*\*B[14]\*\*/, 'only unresolved bugs are sent for arbitration');
  assert.equal(archivedDoc(t).summary, '发现 3 · 修复 1 · 遗留 2');
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 2);
});

test('TC-03 feedback respects a configured one-round limit', () => {
  const t = setup([{ result: FAIL }]);
  t.baseline();
  t.setConfig((cfg) => ({ ...cfg, maxRounds: 1 }));
  t.edit('src/app.js', 'buggy\n');
  const r = t.stop();
  assert.equal(r.decision, 'continue');
  assertFeedback(r.reason, {
    status: '⚠️ 已达 `1` 轮上限熔断，等待人工裁决',
    result: 'Codex 发现问题 `1` 个，修复问题 `0` 个，遗留问题 `1` 个',
    label: '查看争议与验收报告',
    url: reportLink(t)
  });
  assert.equal(t.task().status, 'escalated');
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 1);
});

test('TC-04 missing Codex executable still archives and links failure feedback', () => {
  const t = setup([], { AGY_CODEX_QA_CODEX_BIN: join(tmpdir(), 'codex-qa-nonexistent', 'codex') });
  t.edit('src/app.js', 'v2\n');
  const r = t.stop();
  assert.equal(r.decision, 'continue');
  assert.equal(t.task().status, 'error');
  assertFeedback(r.reason, {
    status: '❌ Codex 未能完成审查（已放行）',
    result: '未产出有效统计（原因：`未找到 Codex CLI（请安装 @openai/codex 或在配置中设置 codexBin）`）',
    label: '查看失败记录',
    url: reportLink(t)
  });
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 0);
});

test('TC-04 absent structured output produces one failure card with an archived report', () => {
  const t = setup([{}]);
  t.edit('src/app.js', 'v2\n');
  const r = t.stop();
  assert.equal(r.decision, 'continue');
  assertFeedback(r.reason, {
    status: '❌ Codex 未能完成审查（已放行）',
    result: '未产出有效统计（原因：`Codex 退出码 0，未返回结构化结果`）',
    label: '查看失败记录',
    url: reportLink(t)
  });
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 1);
});

test('TC-04 round-two failure does not present stale bug counts as valid statistics', () => {
  const t = setup([{ result: FAIL }, { exitCode: 2 }]);
  t.edit('src/app.js', 'buggy\n');
  t.stop();
  const r2 = t.stop({ continuationActive: true });
  assert.equal(r2.decision, 'continue');
  assert.equal(t.task().round, 2);
  assert.equal(t.task().bugs.B1.status, 'new');
  assertFeedback(r2.reason, {
    status: '❌ Codex 未能完成审查（已放行）',
    result: '未产出有效统计（原因：`fake codex failure`）',
    label: '查看失败记录',
    url: reportLink(t)
  });
  assert.doesNotMatch(r2.reason, /Codex 发现问题/);
  assert.deepEqual(t.stop({ continuationActive: true }), {});
  assert.equal(t.calls().length, 2);
});

test('TC-05 feedback report uses the configured dashboard port and persisted document id', () => {
  const t = setup([{ result: PASS }]);
  t.baseline();
  t.setConfig((cfg) => ({ ...cfg, bsPort: 19876 }));
  t.edit('src/app.js', 'v2\n');
  const r = t.stop();
  assert.equal(r.decision, 'continue');
  assertFeedback(r.reason, {
    status: '✅ Codex 验收通过（`R1/2`）',
    result: 'Codex 发现问题 `0` 个，修复问题 `0` 个，遗留问题 `0` 个',
    url: reportLink(t, 19876)
  });
  assert.ok(existsSync(join(t.hub, 'projects', 'myproj', 'docs', `${archivedDoc(t).id}.md`)));
});

test('TC-06 a new task starts fresh statistics after the previous task passes', () => {
  const t = setup([{ result: FAIL }, { result: FIXED }, { result: PASS }]);
  t.edit('src/app.js', 'buggy\n');
  t.stop();
  t.edit('src/app.js', 'fixed\n');
  t.stop({ continuationActive: true });
  const previousTask = t.task();
  t.baseline({ lastUserInput: '第二个独立需求' });
  t.edit('src/app.js', 'new task\n');
  const r = t.stop({ lastUserInput: '第二个独立需求' });
  assert.notEqual(t.task().taskId, previousTask.taskId);
  assert.equal(r.decision, 'continue');
  assertFeedback(r.reason, {
    status: '✅ Codex 验收通过（`R1/2`）',
    result: 'Codex 发现问题 `0` 个，修复问题 `0` 个，遗留问题 `0` 个',
    url: reportLink(t)
  });
  assert.equal(t.calls().length, 3);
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
  assert.equal(t.stop({ lastUserInput: '第二个需求' }).decision, 'continue');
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
