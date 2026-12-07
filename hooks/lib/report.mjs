import {
  addProjectDoc,
  addProjectSuggestions,
  loadConfig,
  upsertProjectRun
} from '../../sidecars/codex_qa/store.mjs';
import { displayTime, oneLine } from './util.mjs';
import { isBlocking } from './state.mjs';

const STATUS_TEXT = { new: '新发现', unfixed: '未修复', partial: '部分修复', fixed: '已修复', withdrawn: '已撤回' };

export function reportUrl(projectId, docId) {
  const port = loadConfig().bsPort || 18765;
  return `http://127.0.0.1:${port}/bs?project=${encodeURIComponent(projectId)}&doc=${encodeURIComponent(docId)}`;
}

/** Merge one round's Codex bugs into the task-level bug ledger. */
export function mergeBugs(task, round, bugs) {
  const ledger = task.bugs || {};
  for (const b of bugs) {
    const prev = ledger[b.id] || { id: b.id, rounds: {} };
    ledger[b.id] = {
      ...prev,
      title: b.title || prev.title || '',
      severity: b.severity || prev.severity || 'major',
      location: b.location || prev.location || '',
      evidence: b.evidence || prev.evidence || '',
      expected: b.expected || prev.expected || '',
      actual: b.actual || prev.actual || '',
      status: b.status,
      rounds: { ...prev.rounds, [round]: b.status }
    };
  }
  task.bugs = ledger;
  return Object.values(ledger);
}

export function openBugs(task) {
  return Object.values(task.bugs || {}).filter(isBlocking);
}

/** Task-level bug counts (excludes Codex-withdrawn false positives and non-bug suggestions). */
export function bugStats(task) {
  const valid = Object.values(task.bugs || {}).filter((b) => b.status !== 'withdrawn');
  const fixed = valid.filter((b) => b.status === 'fixed').length;
  const remaining = valid.filter(isBlocking).length;
  return { found: fixed + remaining, fixed, remaining };
}

function guardText(guard) {
  if (!guard) return '未执行';
  const parts = [];
  if (guard.violations.length) parts.push(`拦截并回滚 ${guard.violations.length} 个越界文件（${guard.violations.slice(0, 5).join(', ')}）`);
  if (guard.headReset) parts.push('撤销了 Codex 的 git 提交');
  return parts.length ? parts.join('；') : '0 次越界修改';
}

function docStatus(task) {
  if (task.status === 'passed') return { status: 'passed', statusText: `通过 R${task.round}` };
  if (task.status === 'escalated') return { status: 'escalated', statusText: '待裁决' };
  if (task.status === 'error') return { status: 'escalated', statusText: '执行失败' };
  return { status: 'running', statusText: `R${task.round} 打回` };
}

function buildDoc(task, project, result, guard) {
  const bugs = Object.values(task.bugs || {});
  const roundCols = Array.from({ length: task.round }, (_, i) => i + 1);
  const header = `# ${task.title} · Codex 验收报告

> 项目：\`${project.name}\` · 会话：\`${task.conversationId}\` · 轮次：R${task.round}/${task.maxRounds} · 结论：**${docStatus(task).statusText}**

## 用户需求
${task.requirements.map((r, i) => `${i + 1}. ${oneLine(r, 400)}`).join('\n')}

## 冻结测试基线
${(task.testPlan || []).map((t) => `- [${t.result === 'pass' ? 'x' : ' '}] **${t.id}** ${t.title}${t.result && t.result !== 'pass' ? `（${t.result}）` : ''}`).join('\n') || '（无）'}

## Codex 编写 / 维护的测试文件
${(task.testFiles || []).map((f) => `- \`${f}\``).join('\n') || '（无）'}

## 业务源码边界校验
- ${guardText(guard)}

## Bug 修复程度跟踪
${bugs.length ? `| 编号 | 位置 | 问题 | ${roundCols.map((r) => `R${r}`).join(' | ')} |
| :--- | :--- | :--- | ${roundCols.map(() => ':---:').join(' | ')} |
${bugs.map((b) => `| ${b.id} | \`${b.location || '-'}\` | ${oneLine(b.title, 80)} | ${roundCols.map((r) => STATUS_TEXT[b.rounds[r]] || '-').join(' | ')} |`).join('\n')}` : '无 Bug'}

## 非 Bug 建议（由用户决定是否采纳）
${(task.suggestions || []).map((s, i) => `${i + 1}. [${s.category}] ${s.content}`).join('\n') || '（无）'}
`;
  const body = result?.reportMarkdown ? `\n---\n\n## Codex 原始报告（R${task.round}）\n\n${result.reportMarkdown}\n` : '';
  return header + body;
}

/** Persist the doc, run timeline and suggestions for the B/S hub. */
export function archive(task, project, result, guard) {
  const docId = `qa-${task.taskId}`;
  const { status, statusText } = docStatus(task);
  const bugs = Object.values(task.bugs || {});
  const stats = bugStats(task);
  const sugCount = (task.suggestions || []).length;
  const summary = task.status === 'error'
    ? oneLine(task.error || 'Codex 执行失败', 60)
    : `发现 ${stats.found} · 修复 ${stats.fixed} · 遗留 ${stats.remaining}${sugCount ? ` · 建议 ${sugCount}` : ''}`;

  addProjectDoc(project.id, {
    id: docId,
    title: `${task.title} · 验收报告`,
    status,
    statusText,
    summary,
    conversationTitle: task.title,
    updatedAt: displayTime(),
    type: '验收报告'
  }, buildDoc(task, project, result, guard));

  upsertProjectRun(project.id, {
    id: task.taskId,
    conversationTitle: task.title,
    status: task.status === 'passed' ? 'passed' : task.status === 'awaiting_fix' ? 'running' : 'escalated',
    rounds: task.round,
    maxRounds: task.maxRounds,
    updatedAt: displayTime(),
    docId,
    frozenBaseline: (task.testPlan || []).map((t) => `${t.id} ${t.title}`),
    testFiles: task.testFiles || [],
    sourceGuard: guardText(guard),
    bugs: bugs.map((b) => ({
      id: b.id,
      file: b.location,
      title: b.title,
      r1: b.rounds[1] || '-',
      r2: b.rounds[2] || '-'
    }))
  });

  if (task.status === 'passed' && (task.suggestions || []).length) {
    addProjectSuggestions(project.id, task.suggestions.map((s) => ({
      id: `${task.taskId}-${s.id}`,
      taskId: task.taskId,
      conversationTitle: task.title,
      category: s.category,
      content: s.content,
      status: 'pending'
    })));
  }
  return docId;
}

// ---------------------------------------------------------------------------
// Messages injected back to Gemini via {"decision":"continue","reason":...}
// ---------------------------------------------------------------------------

function bugBlock(b) {
  return [
    `- **${b.id}** [${b.severity}] ${b.title}${b.location ? `（${b.location}）` : ''}${b.status && b.status !== 'new' ? ` — 当前：${STATUS_TEXT[b.status] || b.status}` : ''}`,
    b.evidence ? `  - 证据：${oneLine(b.evidence, 400)}` : '',
    b.expected ? `  - 期望：${oneLine(b.expected, 200)}` : '',
    b.actual ? `  - 实际：${oneLine(b.actual, 200)}` : ''
  ].filter(Boolean).join('\n');
}

export function fixReason(task, bugs, url, projectName = '') {
  const handback = handbackMarkdown(task, bugs, url);
  const nextRound = (task.round || 1) + 1;
  const maxRounds = task.maxRounds || 2;
  const nextHandoff = handoffMarkdown(nextRound, maxRounds, projectName);
  return `【Codex QA · 第 ${task.round}/${maxRounds} 轮未通过】Codex 实测发现以下 Bug，请修复：

${bugs.map(bugBlock).join('\n')}

要求：
1. **先在回复正文播报打回状态**：在开始修复（发出第一批工具调用）的同一条回复正文中，先原样输出下面这一行，让用户在控制台立刻看到 Codex 已将问题打回给你：
   ${handback}
2. 只修复上面列出的问题，不要扩展需求，不要顺手重构。
3. **不要修改任何测试文件**（测试由 Codex 负责）。
4. 如果你确认某条是测试本身写错或需求理解偏差，不要改测试，在回复中单独写一行：\`[QA:DISPUTE B1] 你的理由\`。
5. **修复完成后播报复验交接**：修完后在结束回复末尾原样附上下面这一行，再正常结束回复，Hook 会自动交给 Codex 复验：
   ${nextHandoff}

完整报告：${url}`;
}

/** Fixed markdown feedback card matching the AGY-CODEX-QA feedback rule. */
export function feedbackBlock(task, url = '') {
  const { found, fixed, remaining } = bugStats(task);
  const sugCount = (task.suggestions || []).length;
  if (task.status === 'passed') {
    const sugNote = sugCount ? `（另含建议 \`${sugCount}\` 条）` : '';
    return [
      '### AGY-CODEX-QA 反馈',
      '',
      `* **状态**：✅ Codex 验收通过（\`R${task.round}/${task.maxRounds}\`）`,
      `* **结果**：Codex 发现问题 \`${found}\` 个，修复问题 \`${fixed}\` 个，遗留问题 \`${remaining}\` 个${sugNote}`,
      `* **报告**：${url ? `[查看验收报告](${url})` : '无'}`
    ].join('\n');
  }
  if (task.status === 'escalated') {
    return [
      '### AGY-CODEX-QA 反馈',
      '',
      `* **状态**：⚠️ 已达 \`${task.maxRounds}\` 轮上限熔断，等待人工裁决`,
      `* **结果**：Codex 发现问题 \`${found}\` 个，修复问题 \`${fixed}\` 个，遗留问题 \`${remaining}\` 个`,
      `* **报告**：${url ? `[查看争议与验收报告](${url})` : '无'}`
    ].join('\n');
  }
  return [
    '### AGY-CODEX-QA 反馈',
    '',
    '* **状态**：❌ Codex 未能完成审查（已放行）',
    `* **结果**：未产出有效统计（原因：\`${oneLine(task.error || '未知错误', 120)}\`）`,
    `* **报告**：${url ? `[查看失败记录](${url})` : '无'}`
  ].join('\n');
}

export function escalateReason(task, bugs, disputes, url) {
  const handback = handbackMarkdown(task, bugs, url);
  return `【Codex QA · 已达 ${task.maxRounds} 轮上限，熔断】自动修复已停止。**不要再修改任何代码。**

仍未解决的问题：
${bugs.map(bugBlock).join('\n') || '（无）'}
${disputes.length ? `\n你提出过的异议：\n${disputes.map((d) => `- ${d.bugId}：${oneLine(d.reason, 300)}`).join('\n')}\n` : ''}
请在回复开头原样输出下面这一行交接状态，再简明汇报未解决的问题、你和 Codex 的分歧点（如有）与可选方案，停止等待用户裁决，并在回复末尾原样附上反馈块：

${handback}

${feedbackBlock(task, url)}`;
}

export function passReason(task, url) {
  const suggestions = task.suggestions || [];
  const handback = handbackMarkdown(task, [], url);
  if (suggestions.length) {
    return `【Codex QA · 通过（R${task.round}/${task.maxRounds}）】0 遗留问题。Codex 提出了以下非阻断建议，**不要修改任何代码**，请在回复开头原样输出下面这一行交接状态，再简要转述建议由用户决定是否采纳，并在回复末尾原样附上反馈块：

${handback}

${suggestions.map((s) => `- ${s.id} [${s.category}] ${s.content}`).join('\n')}

${feedbackBlock(task, url)}`;
  }
  return `【Codex QA · 通过（R${task.round}/${task.maxRounds}）】验收通过且无遗留问题。**不要修改任何代码**，请直接向用户原样输出下面这一行交接状态与反馈块以结束本轮：

${handback}

${feedbackBlock(task, url)}`;
}

export function suggestionReason(task, url) {
  return passReason(task, url);
}

export function errorReason(taskOrMessage, url = '') {
  const task = typeof taskOrMessage === 'string'
    ? { status: 'error', error: taskOrMessage }
    : taskOrMessage;
  const message = task.error || '未知错误';
  const handback = handbackMarkdown(task, [], url);
  return `【Codex QA · 未能执行】${oneLine(message, 300)}。本轮改动**未经过** Codex 验收。**不要修改任何代码**，请在回复开头原样输出下面这一行交接状态，用一句话告知用户 QA 未执行及原因，并在回复末尾原样附上反馈块：

${handback}

${feedbackBlock(task, url)}`;
}

/** Inline chat notice shown right before the Stop hook launches Codex. */
export function handoffMarkdown(round, maxRounds, projectName = '') {
  const phase = round > 1
    ? '修复已完成，已再次移交给 **Codex** 做复验'
    : '开发功能已完成，已移交给 **Codex** 做验收';
  const scope = projectName ? `（\`${projectName}\` · \`R${round}/${maxRounds}\`）` : `（\`R${round}/${maxRounds}\`）`;
  return `⏳ ${phase}${scope}，[点击查看进度](sidecar://agy-codex-qa/codex_qa/)`;
}

/** One-time PreInvocation hint injected when a new user turn begins on an enabled project. */
export function turnGateHint(projectName, maxRounds = 2) {
  return `【AGY-CODEX-QA】当前项目 \`${projectName}\` 已开启 Codex QA 门禁（最大 ${maxRounds} 轮）。如果你本轮修改了业务代码并准备结束回复进入 Codex 验收，请在回复末尾原样附上下面这一行交接提示：\n\n${handoffMarkdown(1, maxRounds, projectName)}`;
}

/** PostInvocation fallback prompt when the model forgot to include the handoff line. */
export function handoffForcePrompt(md, round = 1) {
  const stepText = round > 1 ? `第 ${round} 轮复验` : '第 1 轮验收';
  return `【AGY-CODEX-QA 交接播报】本轮业务代码改动即将自动交给 Codex 执行${stepText}，你上一条回复末尾尚未包含交接状态行。请**不要调用任何工具、不要修改任何文件、不要重复前文内容**，仅向用户原样输出下面这一行，然后立即结束回复：\n\n${md}`;
}

/** Inline chat notice shown right after Codex finishes a round and hands control back to Gemini. */
export function handbackMarkdown(task, openList = [], url = '') {
  const { found, fixed, remaining } = bugStats(task);
  const roundTag = task.round ? `\`R${task.round}/${task.maxRounds || 2}\`` : '';
  const roundParen = roundTag ? `（${roundTag}）` : '';
  const link = url ? ` · [查看报告](${url})` : '';

  if (task.status === 'awaiting_fix') {
    const preview = (openList || [])
      .slice(0, 3)
      .map((b) => `\`${b.id}\` ${oneLine(b.title, 48)}`)
      .join('；');
    const more = (openList || []).length > 3 ? ` 等 ${openList.length} 项` : '';
    const detail = preview ? `（${preview}${more}）` : '';
    return `🔴 **Codex 验收未通过${roundParen}**，发现 \`${openList.length || remaining}\` 个问题${detail}，已打回给 **Gemini** 修复${link}`;
  }

  if (task.status === 'escalated') {
    return `⚠️ **Codex 复验仍未收敛${roundParen}**（发现 \`${found}\` · 修复 \`${fixed}\` · 遗留 \`${remaining}\`），已触发熔断，交由 **Gemini** 汇总等待你裁决${link}`;
  }

  if (task.status === 'passed') {
    const sugCount = (task.suggestions || []).length;
    const sugNote = sugCount ? ` · 建议 \`${sugCount}\`` : '';
    return `✅ **Codex 验收通过${roundParen}**（发现 \`${found}\` · 修复 \`${fixed}\` · 遗留 \`${remaining}\`${sugNote}），已交回 **Gemini** 输出最终验收反馈${link}`;
  }

  return `❌ **Codex 未能完成验收${roundParen}**（原因：\`${oneLine(task.error || '未知错误', 80)}\`），已放行并交由 **Gemini** 说明${link}`;
}
