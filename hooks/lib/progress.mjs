import { saveActiveTask } from '../../sidecars/codex_qa/store.mjs';
import { clockStr, oneLine } from './util.mjs';

const MAX_LOGS = 60;

/** Live task state written to ~/.codex-qa-hub/active_task.json for the Aux Pane. */
export class Progress {
  constructor({ taskId, projectId, projectName, title, round, maxRounds }) {
    this.task = {
      id: taskId,
      projectId,
      projectName,
      title,
      round,
      maxRounds,
      status: 'running',
      progress: 6,
      startedAt: Date.now(),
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
    this.items = 0;
    this.flush(true);
  }

  step(key, patch) {
    const s = this.task.steps.find((x) => x.key === key);
    if (s) Object.assign(s, patch);
  }

  log(text) {
    this.task.logs.push(`${clockStr()}  ${oneLine(text, 140)}`);
    if (this.task.logs.length > MAX_LOGS) this.task.logs.splice(0, this.task.logs.length - MAX_LOGS);
  }

  set(progress) {
    this.task.progress = Math.max(this.task.progress, Math.min(99, progress));
  }

  flush(force = false) {
    const now = Date.now();
    if (!force && now - this.lastFlush < 400) return;
    this.lastFlush = now;
    try { saveActiveTask(this.task); } catch { /* ignore */ }
  }

  /** Translate a Codex --json event into progress + log lines. */
  onCodexEvent(evt) {
    const item = evt.item || {};
    if (evt.type === 'thread.started') {
      this.log(`codex thread ${String(evt.thread_id || '').slice(0, 8)}`);
    } else if (evt.type === 'item.started' && item.type === 'command_execution') {
      this.step('codex', { detail: oneLine(item.command, 60) });
      this.log(`$ ${item.command}`);
    } else if (evt.type === 'item.completed') {
      this.items += 1;
      this.set(30 + Math.min(55, this.items * 4));
      if (item.type === 'command_execution') {
        this.log(`exit ${item.exit_code ?? '?'}  ${oneLine(item.command, 80)}`);
      } else if (item.type === 'file_change') {
        for (const c of item.changes || []) this.log(`${c.kind || 'edit'} ${c.path}`);
      } else if (item.type === 'agent_message' && item.text) {
        this.log(oneLine(item.text, 120));
      }
    } else if (evt.type === 'error' || evt.type === 'turn.failed') {
      this.log(`error: ${evt.message || evt.error?.message || ''}`);
    }
    this.flush();
  }

  done() {
    try { saveActiveTask(null); } catch { /* ignore */ }
  }
}
