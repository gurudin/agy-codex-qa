import { truncate } from './util.mjs';

const ROLE_RULES = `## 你的角色与硬性边界（违反会被 Hook 自动回滚）
- 你是独立 QA，只负责**编写测试、运行测试、判定 Bug**。业务代码由另一个开发 Agent（Gemini）负责。
- **严禁修改任何业务源码、配置、文档、依赖清单**。你唯一允许新增/修改的文件是命中下方测试白名单的测试文件。任何越界改动都会在你结束后被自动还原。
- **严禁 git commit / git checkout / git reset / git stash** 等改变仓库状态的操作。
- 不需要生成文档文件，验收报告请放在最终 JSON 的 \`reportMarkdown\` 字段里（用中文 Markdown）。`;

const BUG_RULES = `## Bug 判定标准（只有 Bug 会打回开发）
- 算 Bug：测试失败、编译/类型错误、运行时崩溃、行为与用户需求不符、明确的边界缺陷（空值/越界/并发/资源泄漏/安全问题）、漏实现用户明确要求的功能。
- **不算 Bug（只能放进 suggestions）**：命名、代码风格、可读性、函数拆分粒度、设计模式偏好、注释、“以后可能要扩展”等审美或重构意见。
- 每个 Bug 必须有**可复现证据**（失败的测试名 + 关键输出，或明确的代码路径推演），写明期望与实际行为，并给出 \`文件:行号\`。
- 不确定是否是 Bug 时，不要报 Bug。`;

function list(items, fmt) {
  return items.length ? items.map(fmt).join('\n') : '（无）';
}

export function buildRound1Prompt(ctx) {
  const {
    projectName, root, requirements, agentSummary, changes, diff, baseHead,
    testPatterns, testCommand, maxRounds, prevSummary
  } = ctx;
  return `你是项目 \`${projectName}\`（${root}）的专职 QA。开发 Agent 刚完成一次改动，请对这次改动做**首轮验收（第 1/${maxRounds} 轮）**。

${ROLE_RULES}

## 测试文件白名单（只能写这些）
${testPatterns.map((p) => `- \`${p}\``).join('\n')}

${BUG_RULES}

## 首轮任务（测试范围在本轮冻结）
1. 结合用户需求和改动，制定测试计划（testPlan，编号 TC-01、TC-02…）。**范围只覆盖本次需求和改动直接影响的行为**，不要翻历史旧账。这份计划会被冻结，后续复验轮不能再扩大范围。
2. 按项目已有的测试框架和目录习惯，编写或补充测试文件（只放在白名单内）。
3. 运行相关测试${testCommand ? `（项目测试命令：\`${testCommand}\`）` : '（请自行识别项目的测试命令）'}，把执行命令、退出码和摘要写进 testRuns。
4. 输出 Bug（编号 B1、B2…，status 统一填 \`new\`）和非阻断建议（S1、S2…）。
5. verdict：没有 Bug 时为 \`pass\`，否则为 \`fail\`。

## 用户需求
${list(requirements, (r, i) => `${i + 1}. ${truncate(r, 2000)}`)}
${prevSummary ? `\n## 上一个任务的背景（同一会话）\n${truncate(prevSummary, 3000)}\n` : ''}
## 开发 Agent 的完成说明
${truncate(agentSummary || '（无）', 4000)}

## 本次改动的业务文件（基线：${baseHead || '空仓库'}）
${list(changes, (c) => `- [${c.status}] ${c.path}`)}

## 改动 diff（可能被截断，必要时自行用 \`git diff ${baseHead || ''}\` 和读文件查看）
\`\`\`diff
${truncate(diff, 40000)}
\`\`\`

最后只输出符合 JSON Schema 的结果。`;
}

export function buildFollowupPrompt(ctx) {
  const { round, maxRounds, openBugs, disputes, agentSummary, changes, testCommand } = ctx;
  return `开发 Agent 已根据你上一轮的 Bug 单完成修复。现在进行**复验（第 ${round}/${maxRounds} 轮）**。

${ROLE_RULES}

## 复验规则（严格执行）
- **测试范围已冻结**：只复验下面列出的 Bug，并重跑你之前编写的测试做回归。**不要新增测试计划条目，不要扩大范围。**
- 对每个 Bug 给出 status：\`fixed\`（彻底修复）/ \`partial\`（部分修复）/ \`unfixed\`（未修复）/ \`withdrawn\`（确认是测试本身写错或需求理解偏差，撤回）。
- 只有当开发方的修复**本身引入了新的回归问题**时，才允许新增 Bug（status 填 \`new\`）。
- 如果开发方对某条 Bug 提出了异议，请认真判断：确实是你的测试有误，就修正测试并把该 Bug 标为 \`withdrawn\`；仍然认为是 Bug，就保留并在 evidence 里说明理由。
- testPlan 原样返回冻结的计划，并更新每条的 result。
- verdict：没有 \`new/partial/unfixed\` 的 Bug 时为 \`pass\`，否则为 \`fail\`。

${BUG_RULES}

## 待复验的 Bug
${list(openBugs, (b) => `- ${b.id} [${b.severity}] ${b.title}（${b.location || '位置未知'}）`)}

## 开发方提出的异议
${list(disputes, (d) => `- ${d.bugId}：${truncate(d.reason, 1000)}`)}

## 开发 Agent 的修复说明
${truncate(agentSummary || '（无）', 4000)}

## 当前相对任务基线有改动的业务文件
${list(changes, (c) => `- [${c.status}] ${c.path}`)}
${testCommand ? `\n项目测试命令：\`${testCommand}\`\n` : ''}
最后只输出符合 JSON Schema 的结果。`;
}
