import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

// Every test uses an isolated hub; never touch the running acceptance task.
const hub = mkdtempSync(join(tmpdir(), 'qa-progress-test-'));
process.env.AGY_CODEX_QA_HOME = hub;
const { Progress } = await import('../lib/progress.mjs');
const { loadActiveTask, saveActiveTask, saveConfig, loadConfig } = await import('../../sidecars/codex_qa/store.mjs');
after(() => rmSync(hub, { recursive: true, force: true }));

function progress() {
  return new Progress({ taskId: 'qa-live', projectId: 'sample', projectName: 'Sample', title: '验收进度', round: 1, maxRounds: 2 });
}
const detail = () => loadActiveTask().steps.find((s) => s.key === 'codex').detail;

test('TC-03 important lifecycle events immediately persist meaningful activity', (t) => {
  const p = progress();
  t.after(() => p.done());
  assert.equal(loadActiveTask().status, 'running');
  assert.ok(loadActiveTask().updatedAt >= loadActiveTask().startedAt);
  const events = [
    [{ type: 'thread.started', thread_id: 'thread-12345678' }, /阅读改动/],
    [{ type: 'turn.started' }, /思考分析/],
    [{ type: 'item.started', item: { type: 'command_execution', command: 'node --test' } }, /node --test/],
    [{ type: 'item.started', item: { type: 'file_change' } }, /编写测试/],
    [{ type: 'item.completed', item: { type: 'file_change', changes: [{ kind: 'add', path: 'tests/sample.test.mjs' }] } }, /tests\/sample/],
    [{ type: 'item.completed', item: { type: 'agent_message', text: '已完成测试，正在核对结果' } }, /核对结果/]
  ];
  for (const [event, expected] of events) {
    p.onCodexEvent(event);
    assert.match(detail(), expected);
  }
  p.onCodexEvent({ type: 'turn.failed', error: { message: 'test transport error' } });
  assert.match(loadActiveTask().logs.at(-1), /test transport error/);
  assert.match(loadActiveTask().lastActivity, /test transport error/);
});

test('TC-03 throttled final event is persisted without a subsequent event', async (t) => {
  const p = progress();
  t.after(() => p.done());
  const before = loadActiveTask().updatedAt;
  p.onCodexEvent({ type: 'item.started', item: { type: 'reasoning' } });
  await delay(475);
  assert.match(detail(), /推理验证/);
  assert.ok(loadActiveTask().updatedAt > before);
  p.onCodexEvent({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test', exit_code: 0 } });
  await delay(475);
  assert.match(loadActiveTask().logs.at(-1), /exit 0.*npm test/);
});

test('TC-03 completed task cancels a trailing write and cannot reappear', async () => {
  const p = progress();
  p.onCodexEvent({ type: 'item.started', item: { type: 'reasoning' } });
  p.done();
  assert.equal(loadActiveTask(), null);
  await delay(475);
  p.onCodexEvent({ type: 'turn.started' });
  p.flush(true);
  assert.equal(loadActiveTask(), null);
});

test('TC-03 log retention and progress remain bounded during long tasks', (t) => {
  const p = progress();
  t.after(() => p.done());
  for (let i = 0; i < 100; i++) {
    p.onCodexEvent({ type: 'item.completed', item: { type: 'agent_message', text: `activity-${i}` } });
  }
  p.set(1);
  p.flush(true);
  const task = loadActiveTask();
  assert.equal(task.logs.length, 80);
  assert.match(task.logs[0], /activity-20$/);
  assert.match(task.logs.at(-1), /activity-99$/);
  assert.ok(task.progress >= 88 && task.progress <= 99);
});

test('TC-04 concurrent readers never observe partial JSON or an idle flash', async (t) => {
  saveConfig({ ...loadConfig(), maxRounds: 3 });
  assert.equal(loadConfig().maxRounds, 3);
  saveActiveTask({ id: 'initial', status: 'running', logs: ['initial'] });
  const moduleUrl = new URL('../../sidecars/codex_qa/store.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { saveActiveTask } from ${JSON.stringify(moduleUrl)};
    for (let i = 0; i < 180; i++) {
      saveActiveTask({id: 'write-' + i, status: 'running', logs: ['中'.repeat(16000)]});
    }
  `], { env: { ...process.env, AGY_CODEX_QA_HOME: hub }, stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let done = false;
  let stderr = '';
  child.stderr.on('data', (s) => { stderr += s; });
  const completion = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => { done = true; resolve(code); });
  });
  let reads = 0;
  let invalid = 0;
  while (!done) {
    const task = loadActiveTask();
    if (!task || task.status !== 'running') invalid++;
    reads++;
    await delay(1);
  }
  assert.equal(await completion, 0, stderr);
  assert.ok(reads > 5, `only ${reads} concurrent reads`);
  assert.equal(invalid, 0, `${invalid}/${reads} reads lost the active task`);
  assert.equal(loadActiveTask().id, 'write-179');
  assert.deepEqual(readdirSync(hub).filter((f) => f.endsWith('.tmp')), []);
  saveActiveTask(null);
});
