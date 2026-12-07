import { saveActiveTask } from '../../sidecars/codex_qa/store.mjs';
import { clockStr, oneLine } from './util.mjs';

const MAX_LOGS = 80;
const FLUSH_MIN_INTERVAL_MS = 350;
let activeProgress = null;

export function cleanupActiveProgress() {
  if (activeProgress) activeProgress.done();
}

/** Live task state written to ~/.codex-qa-hub/projects/<project>/active_task.json for the Aux Pane. */
export class Progress {
  constructor({ taskId, projectId, projectName, title, round, maxRounds }) {
    const now = Date.now();
    this.task = {
      id: taskId,
      pid: process.pid,
      projectId,
      projectName,
      title,
      round,
      maxRounds,
      status: 'running',
      progress: 6,
      startedAt: now,
      updatedAt: now,
      lastActivity: '准备业务源码快照…',
      meta: round === 1 ? '首测冻结基线 · 源码只读防护' : `第 ${round} 轮复验 · 仅核验修复度与回归`,
      steps: [
        { key: 'snapshot', label: '锁定业务源码快照', rightText: '', status: 'active' },
        { key: 'baseline', label: round === 1 ? '冻结测试基线' : '载入冻结基线', rightText: '', status: 'pending' },
        { key: 'codex', label: round === 1 ? 'Codex 编写并运行测试' : 'Codex 复验 Bug 修复度', rightText: '', detail: '', status: 'pending' },
        { key: 'archive', label: '越界校验与文档归档', rightText: '', status: 'pending' }
      ],
      logs: []
    };
    this.lastFlush = 0;
    this.flushTimer = null;
    this.closed = false;
    this.items = 0;
    activeProgress = this;
    this.flush(true);
  }

  step(key, patch) {
    const s = this.task.steps.find((x) => x.key === key);
    if (s) Object.assign(s, patch);
  }

  log(text) {
    const clean = oneLine(text, 140);
    this.task.lastActivity = clean;
    this.task.logs.push(`${clockStr()}  ${clean}`);
    if (this.task.logs.length > MAX_LOGS) this.task.logs.splice(0, this.task.logs.length - MAX_LOGS);
  }

  set(progress) {
    this.task.progress = Math.max(this.task.progress, Math.min(99, progress));
  }

  flush(force = false) {
    if (this.closed) return;
    const now = Date.now();
    const elapsed = now - this.lastFlush;
    if (!force && elapsed < FLUSH_MIN_INTERVAL_MS) {
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          this.flush(true);
        }, FLUSH_MIN_INTERVAL_MS - elapsed);
        this.flushTimer.unref();
      }
      return;
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.lastFlush = now;
    this.task.updatedAt = now;
    try { saveActiveTask(this.task, this.task.projectId); } catch { /* ignore */ }
  }

  /** Translate a Codex --json event into progress + log lines. */
  onCodexEvent(evt) {
    const item = evt.item || {};
    let urgent = false;
    if (evt.type === 'thread.started') {
      this.step('codex', { detail: 'Codex 已启动，正在阅读改动与制定测试…' });
      this.log(`codex thread ${String(evt.thread_id || '').slice(0, 8)}`);
      urgent = true;
    } else if (evt.type === 'turn.started') {
      this.step('codex', { detail: 'Codex 正在思考分析中…' });
      this.log('Codex 开始分析需求与代码改动');
      urgent = true;
    } else if (evt.type === 'item.started') {
      if (item.type === 'command_execution') {
        this.step('codex', { detail: `$ ${oneLine(item.command, 60)}` });
        this.log(`$ ${item.command}`);
        urgent = true;
      } else if (item.type === 'reasoning') {
        this.step('codex', { detail: 'Codex 正在推理验证方案…' });
      } else if (item.type === 'file_change') {
        this.step('codex', { detail: 'Codex 正在编写测试文件…' });
        urgent = true;
      }
    } else if (evt.type === 'item.completed') {
      this.items += 1;
      this.set(28 + Math.min(60, this.items * 4));
      if (item.type === 'command_execution') {
        this.log(`exit ${item.exit_code ?? '?'}  ${oneLine(item.command, 80)}`);
      } else if (item.type === 'file_change') {
        for (const c of item.changes || []) {
          this.step('codex', { detail: `${c.kind || 'edit'} ${oneLine(c.path, 55)}` });
          this.log(`${c.kind || 'edit'} ${c.path}`);
        }
        urgent = true;
      } else if (item.type === 'agent_message' && item.text) {
        this.step('codex', { detail: oneLine(item.text, 60) });
        this.log(oneLine(item.text, 120));
        urgent = true;
      } else if (item.type === 'reasoning' && item.text) {
        this.step('codex', { detail: oneLine(item.text, 60) });
      }
    } else if (evt.type === 'error' || evt.type === 'turn.failed') {
      this.log(`error: ${evt.message || evt.error?.message || ''}`);
      urgent = true;
    }
    this.flush(urgent);
  }

  done() {
    this.closed = true;
    if (activeProgress === this) activeProgress = null;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try { saveActiveTask(null, this.task.projectId); } catch { /* ignore */ }
  }
}
