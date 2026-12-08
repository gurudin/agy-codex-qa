import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, registerProject, slugifyProject } from '../../sidecars/codex_qa/store.mjs';
import { resolveCodexBin, runCodex } from './codex.mjs';
import {
  businessChanges, captureBaseline, diffText, enforceBoundary, findGitRepos, headCommit, takeSnapshot
} from './git.mjs';
import { Progress } from './progress.mjs';
import { buildFollowupPrompt, buildRound1Prompt } from './prompts.mjs';
import {
  archive, errorReason, escalateReason, fixReason, handoffForcePrompt, handoffMarkdown, mergeBugs, openBugs, passReason, reportUrl, turnGateHint
} from './report.mjs';
import {
  TERMINAL, inputHash, loadBaseline, loadTask, saveBaseline, saveTask
} from './state.mjs';
import {
  extractDisputes, hasExplicitSkipRequest, hasHandoffNotice, isAskingUser, isFinalPlannerEntry, lastPlannerResponse, lastSubstantivePlannerResponse, lastUserInputLine, lineCount, readTranscript, turnActivity, userInputs
} from './transcript.mjs';
import { log, oneLine } from './util.mjs';
import { isTestFile } from './whitelist.mjs';

const SCHEMA_PATH = fileURLToPath(new URL('../schemas/qa-result.schema.json', import.meta.url));

function skip(reason, extra) {
  log('stop', `allow: ${reason}`, extra);
  return {};
}

function cont(reason) {
  return { decision: 'continue', reason };
}

function resolveProject(input) {
  const workspaces = (input.workspacePaths || []).filter(Boolean);
  if (!workspaces.length) return null;
  const repos = findGitRepos(workspaces);
  if (!repos.length) return null;
  const primaryWs = workspaces[0];
  const isSingleDirect = repos.length === 1 && repos[0].name === '.';
  const projectRoot = isSingleDirect ? repos[0].root : primaryWs;
  const cfg = loadConfig();
  const project = registerProject(basename(projectRoot), projectRoot);
  return { ws: primaryWs, root: projectRoot, repos, cfg, project };
}

function captureWorkspaceBaseline(repos, patterns) {
  if (repos.length === 1 && repos[0].name === '.') {
    const b = captureBaseline(repos[0].root, patterns);
    return { ...b, repos: { '.': b } };
  }
  const repoBaselines = {};
  for (const r of repos) {
    repoBaselines[r.name] = captureBaseline(r.root, patterns);
  }
  return { baseHead: '', dirty: {}, repos: repoBaselines };
}

function defaultWorkspaceBaseline(repos) {
  if (repos.length === 1 && repos[0].name === '.') {
    const b = { baseHead: headCommit(repos[0].root), dirty: {} };
    return { ...b, repos: { '.': b } };
  }
  const repoBaselines = {};
  for (const r of repos) {
    repoBaselines[r.name] = { baseHead: headCommit(r.root), dirty: {} };
  }
  return { baseHead: '', dirty: {}, repos: repoBaselines };
}

function workspaceChanges(repos, baseRepos, fallbackBaseHead, fallbackBaseDirty, patterns) {
  const byRepo = [];
  const all = [];
  for (const r of repos) {
    const rb = baseRepos?.[r.name]
      || (r.name === '.' ? { baseHead: fallbackBaseHead || '', baseBranch: '', dirty: fallbackBaseDirty || {} } : { baseHead: headCommit(r.root), baseBranch: '', dirty: {} });
    const list = businessChanges(r.root, rb.baseHead, rb.dirty, patterns, rb.baseBranch || '');
    if (list.length) {
      byRepo.push({ repo: r, baseHead: rb.baseHead, baseBranch: rb.baseBranch || '', changes: list });
      for (const c of list) {
        all.push({
          ...c,
          repoName: r.name,
          repoRoot: r.root,
          repoRelPath: c.path,
          path: r.name === '.' ? c.path : `${r.name}/${c.path}`
        });
      }
    }
  }
  return { all, byRepo };
}

function summarizeTask(task) {
  const open = openBugs(task);
  return [
    `上一任务需求：${task.requirements.map((r) => oneLine(r, 200)).join('；')}`,
    `结论：${task.status}（R${task.round}/${task.maxRounds}）`,
    task.testPlan?.length ? `冻结测试：${task.testPlan.map((t) => `${t.id} ${t.title}`).join('；')}` : '',
    open.length ? `未解决：${open.map((b) => `${b.id} ${b.title}`).join('；')}` : ''
  ].filter(Boolean).join('\n');
}

function isSameTurn(record, hash, userLine) {
  if (!record || record.inputHash !== hash) return false;
  const savedLine = record.userInputLine || 0;
  if (savedLine > 0 && userLine > 0) return savedLine === userLine;
  return true;
}

function newTask({ conv, hash, userLine, userText, base, cfg, prev, codexRoot, codexRepo }) {
  return {
    taskId: `T${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    conversationId: conv,
    inputHash: hash,
    userInputLine: userLine || 0,
    title: oneLine(userText || '未命名任务', 40),
    requirements: userText ? [userText] : [],
    status: 'new',
    round: 0,
    maxRounds: cfg.maxRounds || 2,
    baseHead: base.baseHead || '',
    baseDirty: base.dirty || {},
    baseRepos: base.repos || null,
    codexRoot: codexRoot || '',
    codexRepo: codexRepo || '',
    threadId: '',
    testPlan: [],
    testFiles: [],
    bugs: {},
    suggestions: [],
    disputes: [],
    transcriptLine: 0,
    prevSummary: prev && prev.status === 'escalated' ? summarizeTask(prev) : '',
    createdAt: new Date().toISOString()
  };
}

// ---------------------------------------------------------------------------
// Stop hook
// ---------------------------------------------------------------------------

export async function runStopGate(input) {
  if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') {
    return skip(`termination ${input.terminationReason}`);
  }
  const ctx = resolveProject(input);
  if (!ctx) return skip('no git workspace', { workspaces: input.workspacePaths || [] });
  const { root, repos, cfg, project } = ctx;
  if (!project.enabled) return skip('gate disabled', { project: project.id });

  const conv = input.conversationId || 'unknown';
  const userText = String(input.lastUserInput || '').trim();
  const entries = readTranscript(input.transcriptPath);
  if (!userText && !userInputs(entries).length) {
    return skip('subagent or empty user turn', { project: project.id, conv });
  }
  if (hasExplicitSkipRequest(userText)) {
    return skip('explicit user skip request', { project: project.id });
  }
  const hash = inputHash(userText);
  const userLine = lastUserInputLine(entries);
  const patterns = cfg.testFilePatterns;
  const latestResp = lastPlannerResponse(entries);
  const lastResp = lastSubstantivePlannerResponse(entries);

  let task = loadTask(project.id, conv);
  const sameTurnTask = isSameTurn(task, hash, userLine);
  if (sameTurnTask && TERMINAL.has(task.status)) {
    return skip(`task ${task.taskId} already ${task.status}`);
  }
  if (cfg.skipWhenAskingUser && (isAskingUser(latestResp) || isAskingUser(lastResp))) {
    return skip('agent is asking the user');
  }

  const isActiveSameTurnTask = Boolean(sameTurnTask && !TERMINAL.has(task.status));
  if (!isActiveSameTurnTask) {
    const activity = turnActivity(entries, {
      workspaces: input.workspacePaths || [],
      testPatterns: patterns,
      cwd: input.cwd || ''
    });
    if (activity.isPureNonAuthoringTurn) {
      return skip('non-authoring turn (git/build/read-only)', { project: project.id });
    }
    const baseline = loadBaseline(project.id, conv);
    const base = isSameTurn(baseline, hash, userLine)
      ? baseline
      : defaultWorkspaceBaseline(repos);
    const { all, byRepo } = workspaceChanges(repos, base.repos, base.baseHead, base.dirty, patterns);
    if (!all.length) return skip('no business code changes', { project: project.id });
    const singleChangedRepo = byRepo.length === 1 ? byRepo[0].repo : null;
    const codexRoot = singleChangedRepo ? singleChangedRepo.root : root;
    const codexRepo = singleChangedRepo ? singleChangedRepo.name : '';
    task = newTask({ conv, hash, userLine, userText, base, cfg, prev: task, codexRoot, codexRepo });
  }

  return runRound({ task, project, root, repos, cfg, patterns, entries, lastResp });
}

async function runRound({ task, project, root, repos, cfg, patterns, entries, lastResp }) {
  const round = task.round + 1;
  const { all, byRepo } = workspaceChanges(repos, task.baseRepos, task.baseHead, task.baseDirty, patterns);
  const codexRoot = task.codexRoot || (byRepo.length === 1 ? byRepo[0].repo.root : root);
  const codexRepo = task.codexRepo || (byRepo.length === 1 ? byRepo[0].repo.name : '');
  const singleScoped = Boolean(codexRepo && codexRepo !== '.' && byRepo.length === 1 && byRepo[0].repo.name === codexRepo);

  const promptChanges = singleScoped
    ? byRepo[0].changes
    : all.map((c) => ({ path: c.path, hash: c.hash, status: c.status }));

  const promptBaseHead = singleScoped
    ? byRepo[0].baseHead
    : (repos.length === 1 && repos[0].name === '.' ? task.baseHead : '');

  const promptDiff = singleScoped
    ? diffText(byRepo[0].repo.root, byRepo[0].baseHead, byRepo[0].changes, byRepo[0].baseBranch)
    : byRepo.map(({ repo, baseHead, baseBranch, changes: list }) => {
      const text = diffText(repo.root, baseHead, list, baseBranch);
      return repo.name === '.' ? text : `# Sub-repository: ${repo.name}\n${text}`;
    }).join('\n\n');

  const disputes = extractDisputes(entries, task.transcriptLine);
  if (disputes.length) {
    const byId = new Map((task.disputes || []).map((d) => [d.bugId, d]));
    for (const d of disputes) byId.set(d.bugId, { ...d, round });
    task.disputes = [...byId.values()];
  }

  const bin = resolveCodexBin(cfg);
  if (!bin) return failTask(task, project, round, '未找到 Codex CLI（请安装 @openai/codex 或在配置中设置 codexBin）');

  const progress = new Progress({
    taskId: task.taskId,
    projectId: project.id,
    projectName: project.name,
    title: task.title,
    round,
    maxRounds: task.maxRounds
  });

  try {
    const snaps = repos.map((repo) => ({ repo, snap: takeSnapshot(repo.root) }));
    const totalDirty = snaps.reduce((sum, s) => sum + Object.keys(s.snap.blobs).length, 0);
    progress.step('snapshot', { status: 'done', rightText: `${totalDirty} 文件` });
    progress.step('baseline', { status: 'active' });
    progress.log(`snapshot saved (${totalDirty} dirty files across ${repos.length} repo${repos.length > 1 ? 's' : ''}) · ${all.length} business changes`);
    progress.set(14);
    progress.flush(true);

    const agentSummary = lastResp?.content || '';
    const useResume = round > 1 && task.threadId;
    const prompt = round === 1
      ? buildRound1Prompt({
        projectName: project.name,
        root: codexRoot,
        requirements: task.requirements,
        agentSummary,
        changes: promptChanges,
        diff: promptDiff,
        baseHead: promptBaseHead,
        testPatterns: patterns,
        testCommand: project.testCommand || '',
        maxRounds: task.maxRounds,
        prevSummary: task.prevSummary
      })
      : buildFollowupPrompt({
        round,
        maxRounds: task.maxRounds,
        openBugs: openBugs(task),
        disputes: task.disputes || [],
        agentSummary,
        changes: promptChanges,
        testCommand: project.testCommand || ''
      });

    progress.step('baseline', {
      status: 'done',
      rightText: round === 1 ? '本轮冻结' : `${task.testPlan.length} 条`
    });
    progress.step('codex', { status: 'active' });
    progress.set(22);
    progress.log(useResume ? `codex resume ${task.threadId.slice(0, 8)}` : `codex exec (${codexRepo && codexRepo !== '.' ? codexRepo : 'new thread'})`);
    progress.flush(true);

    const run = await runCodex({
      bin,
      root: codexRoot,
      prompt,
      schemaPath: SCHEMA_PATH,
      outFile: join(tmpdir(), `codex-qa-${task.taskId}-r${round}.json`),
      resumeId: useResume ? task.threadId : '',
      sandbox: cfg.codexSandbox || 'workspace-write',
      model: cfg.codexModel || '',
      timeoutSec: cfg.codexTimeoutSec || 1500,
      onEvent: (evt) => progress.onCodexEvent(evt)
    });

    progress.step('codex', { status: 'done', detail: '' });
    progress.step('archive', { status: 'active' });
    const guard = { restored: [], deleted: [], headReset: false, testFiles: [], violations: [] };
    for (const { repo, snap } of snaps) {
      const g = enforceBoundary(repo.root, snap, patterns);
      const prefix = repo.name === '.' || repo.root === codexRoot ? '' : `${repo.name}/`;
      guard.restored.push(...g.restored.map((p) => prefix + p));
      guard.deleted.push(...g.deleted.map((p) => prefix + p));
      guard.testFiles.push(...g.testFiles.map((p) => prefix + p));
      guard.violations.push(...g.violations.map((p) => prefix + p));
      if (g.headReset) guard.headReset = true;
    }
    guard.testFiles = [...new Set(guard.testFiles)].sort();
    if (guard.violations.length || guard.headReset) {
      progress.log(`source guard: restored ${guard.violations.length} file(s)${guard.headReset ? ', reset HEAD' : ''}`);
      log('stop', 'boundary violation rolled back', guard);
    } else {
      progress.log('source guard: 0 unexpected edits');
    }
    progress.set(96);
    progress.flush(true);

    if (run.threadId) task.threadId = run.threadId;
    if (!run.ok) return failTask(task, project, round, run.error, guard);

    return decide({ task, project, round, result: run.result, guard, patterns, entries });
  } finally {
    progress.done();
  }
}

function decide({ task, project, round, result, guard, patterns, entries }) {
  task.round = round;
  task.transcriptLine = lineCount(entries);

  if (round === 1 || !task.testPlan.length) {
    task.testPlan = result.testPlan;
  } else {
    const byId = new Map(result.testPlan.map((t) => [t.id, t]));
    task.testPlan = task.testPlan.map((t) => ({ ...t, result: byId.get(t.id)?.result || t.result }));
  }
  const reported = result.testFiles.filter((f) => isTestFile(f, patterns));
  task.testFiles = [...new Set([...(task.testFiles || []), ...guard.testFiles, ...reported])].sort();
  mergeBugs(task, round, result.bugs);
  task.suggestions = result.suggestions;
  task.lastSummary = result.summary;

  const open = openBugs(task);
  let response = {};
  if (open.length && round < task.maxRounds) {
    task.status = 'awaiting_fix';
  } else if (open.length) {
    task.status = 'escalated';
  } else {
    task.status = 'passed';
  }

  const docId = archive(task, project, result, guard);
  const url = reportUrl(project.id, docId);
  if (task.status === 'awaiting_fix') response = cont(fixReason(task, open, url, project.name));
  else if (task.status === 'escalated') response = cont(escalateReason(task, open, task.disputes || [], url));
  else response = cont(passReason(task, url));

  saveTask(project.id, task.conversationId, task);
  log('stop', `round ${round} -> ${task.status}`, { task: task.taskId, open: open.length, suggestions: task.suggestions.length });
  return response;
}

function failTask(task, project, round, message, guard) {
  task.round = round;
  task.status = 'error';
  task.error = message;
  const docId = archive(task, project, null, guard);
  const url = reportUrl(project.id, docId);
  saveTask(project.id, task.conversationId, task);
  log('stop', `round ${round} error`, { task: task.taskId, message });
  return cont(errorReason(task, url));
}

// ---------------------------------------------------------------------------
// PreInvocation hook: capture baseline on turn start & hint enabled gate.
// ---------------------------------------------------------------------------

export function runBaseline(input) {
  const ctx = resolveProject(input);
  if (!ctx || !ctx.project.enabled) return {};
  const conv = input.conversationId || 'unknown';
  const userText = String(input.lastUserInput || '').trim();
  const entries = readTranscript(input.transcriptPath);
  if (!userText && !userInputs(entries).length) return {};
  const hash = inputHash(userText);
  const userLine = lastUserInputLine(entries);
  const existing = loadBaseline(ctx.project.id, conv);
  if (!isSameTurn(existing, hash, userLine)) {
    saveBaseline(ctx.project.id, conv, {
      inputHash: hash,
      userInputLine: userLine,
      ...captureWorkspaceBaseline(ctx.repos, ctx.cfg.testFilePatterns),
      capturedAt: new Date().toISOString()
    });
    log('baseline', 'captured', { project: ctx.project.id, conv, repos: ctx.repos.map((r) => r.name) });
    if (userText && !hasExplicitSkipRequest(userText)) {
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage: turnGateHint(ctx.project.name, ctx.cfg.maxRounds || 2)
            }
          }
        ]
      };
    }
  }
  return {};
}

// ---------------------------------------------------------------------------
// PostInvocation hook: ensure an inline handoff notice is shown before Stop runs Codex.
// ---------------------------------------------------------------------------

export function runPostInvocationNotice(input) {
  const ctx = resolveProject(input);
  if (!ctx || !ctx.project.enabled) return {};
  const entries = readTranscript(input.transcriptPath);
  const userText = String(input.lastUserInput || '').trim();
  if (!userText && !userInputs(entries).length) return {};
  if (hasExplicitSkipRequest(userText)) return {};
  const finalEntry = isFinalPlannerEntry(entries);
  if (!finalEntry) return {};

  const { repos, cfg, project } = ctx;
  const conv = input.conversationId || 'unknown';
  const hash = inputHash(userText);
  const userLine = lastUserInputLine(entries);
  const task = loadTask(project.id, conv);
  const sameTurnTask = isSameTurn(task, hash, userLine);
  if (sameTurnTask && TERMINAL.has(task.status)) return {};
  if (cfg.skipWhenAskingUser && isAskingUser(finalEntry.step)) return {};

  const isFirstRound = !sameTurnTask || TERMINAL.has(task.status);
  let nextRound = 1;
  let maxRounds = cfg.maxRounds || 2;
  let baseline = null;
  if (isFirstRound) {
    const activity = turnActivity(entries, {
      workspaces: input.workspacePaths || [],
      testPatterns: cfg.testFilePatterns,
      cwd: input.cwd || ''
    });
    if (activity.isPureNonAuthoringTurn) return {};
    baseline = loadBaseline(project.id, conv);
    const base = isSameTurn(baseline, hash, userLine)
      ? baseline
      : defaultWorkspaceBaseline(repos);
    const { all } = workspaceChanges(repos, base.repos, base.baseHead, base.dirty, cfg.testFilePatterns);
    if (!all.length) return {};
  } else {
    nextRound = task.round + 1;
    maxRounds = task.maxRounds || maxRounds;
  }

  if (hasHandoffNotice(finalEntry.step.content)) {
    log('handoff', 'notice already present', { project: project.id, round: nextRound, maxRounds });
    return {};
  }

  const promptKey = `${hash}:${userLine}:R${nextRound}`;
  if (isFirstRound) {
    if (baseline?.handoffPrompted === promptKey) {
      log('handoff', 'already prompted', { project: project.id, round: nextRound });
      return {};
    }
    const baseToSave = isSameTurn(baseline, hash, userLine)
      ? { ...baseline, userInputLine: userLine || baseline.userInputLine || 0, handoffPrompted: promptKey }
      : { inputHash: hash, userInputLine: userLine, ...defaultWorkspaceBaseline(repos), handoffPrompted: promptKey, capturedAt: new Date().toISOString() };
    saveBaseline(project.id, conv, baseToSave);
  } else {
    if (task.handoffPrompted === promptKey) {
      log('handoff', 'already prompted', { project: project.id, round: nextRound });
      return {};
    }
    task.handoffPrompted = promptKey;
    saveTask(project.id, conv, task);
  }

  const md = handoffMarkdown(nextRound, maxRounds, project.name);
  log('handoff', 'forcing handoff notice', { project: project.id, round: nextRound, maxRounds });
  return {
    terminationBehavior: 'force_continue',
    injectSteps: [
      {
        systemMessage: {
          systemMessage: handoffForcePrompt(md, nextRound)
        }
      }
    ]
  };
}

// ---------------------------------------------------------------------------
// PreToolUse hook: the developer agent must not write test files.
// ---------------------------------------------------------------------------

const READ_ONLY_TOOL_RE = /^(view|read|list|find|grep|search|glob|codebase|browser|open|fetch)/i;
const PATH_KEY_RE = /(path|file)/i;

export function runTestGuard(input) {
  const call = input.toolCall || {};
  const name = String(call.name || '');
  if (!name || READ_ONLY_TOOL_RE.test(name)) return { decision: 'allow' };
  if (name === 'run_command') return { decision: 'ask' };
  const args = call.args || {};
  const paths = Object.entries(args)
    .filter(([k, v]) => PATH_KEY_RE.test(k) && typeof v === 'string' && v.trim())
    .map(([, v]) => v.trim());
  if (!paths.length) return { decision: 'allow' };

  const cfg = loadConfig();
  const workspaces = input.workspacePaths || [];
  const artifactDir = input.artifactDirectoryPath || '';
  const isInside = (root, target) => {
    if (!root) return false;
    const rel = relative(root, target);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  };

  let outsideAllowed = false;
  for (const p of paths) {
    const abs = isAbsolute(p) ? p : resolve(input.cwd || workspaces[0] || '', p);
    let inWorkspace = false;
    for (const ws of workspaces) {
      if (!isInside(ws, abs)) continue;
      inWorkspace = true;
      const rel = relative(ws, abs);
      const projectId = slugifyProject(basename(ws));
      const project = cfg.projects[projectId];
      const enabled = project ? project.enabled : cfg.newProjectDefaultEnabled;
      if (enabled && isTestFile(rel, cfg.testFilePatterns)) {
        log('guard', 'deny test file write', { tool: name, file: rel });
        return {
          decision: 'deny',
          reason: `【Codex QA】测试文件 \`${rel}\` 由 Codex 负责，开发 Agent 不能修改。若认为测试有误，请在回复中写 \`[QA:DISPUTE <BugID>] 理由\`；如需关闭门禁，请在 B/S 管理台暂停项目 \`${projectId}\`。`
        };
      }
    }
    if (!inWorkspace && !isInside(artifactDir, abs)) {
      outsideAllowed = true;
    }
  }
  return { decision: outsideAllowed ? 'ask' : 'allow' };
}
