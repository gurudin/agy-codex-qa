import { readFileSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { isBusinessFile } from './whitelist.mjs';

const ASK_TOOL_RE = /^(ask_question|ask_user|request_user_input|notify_user)$/i;
const WAIT_MARKER_RE = /\[QA:WAIT_USER\]/i;
const SKIP_QA_RE = /(?:\[(?:skip|no)[-_ ]?qa\]|\/skip[-_ ]?qa\b|(?:跳过|不用|不要|无需|免去|别走|不走)\s*(?:codex\s*)?(?:qa|验收|审计|审查|复验))/gi;
const SKIP_NEGATION_RE = /(?:(?:不要|别|不能|不可|不得|禁止|切勿|请勿|勿|并非|不是|不准)(?:\s*(?:使用|加|带|走))?|do\s+not|don't|never|not\s+to)\s*$/i;
const DISPUTE_RE = /\[QA:DISPUTE\s+([A-Za-z0-9_-]+)\]\s*([^\n]+)/gi;
const QUESTION_HINT_RE = /(请确认|确认一下|你选|选哪|哪个方案|哪种|要不要|是否需要|是否要|你更倾向|你希望|可以吗|行吗|好吗|告诉我|which option|should i|would you like|do you want|please confirm|let me know)/i;
const CONFIRM_CLOSE_RE = /(?:请确认|确认这|确认上述|确认以上|确认后|回复.{0,12}后|你选|告诉我|是否符合|confirm\b|let me know)/i;
export const HANDOFF_LINK_MARKER = 'sidecar://agy-codex-qa/codex_qa/';
const HANDOFF_LINK_RE = /\[[^\]\n]+\]\(sidecar:\/\/agy-codex-qa\/codex_qa\/\)/;
const HANDOFF_PHRASE_RE = /(?:已(?:再次)?移交给|移交给)\s*\*?\*?Codex\*?\*?\s*(?:做|进行)?(?:验收|复验)/i;
const PURE_HANDOFF_LINE_RE = /^(?:>\s*|[-*]\s*)?⏳?\s*(?:(?:开发功能|问题修复|修复)已完成[，,]\s*)?(?:已(?:再次)?移交给|移交给)\s*\*?\*?Codex\*?\*?\s*(?:做|进行)?(?:验收|复验)(?:[（(][^）)\n]{1,120}[）)])?\s*[，,·]\s*\[[^\]\n]+\]\(sidecar:\/\/agy-codex-qa\/codex_qa\/\)\s*[。.]?$/;

const WRITE_TOOL_RE = /^(?:write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|delete_file)$/i;
const SHELL_TOOL_RE = /^(?:run_command|run_shell_command|bash|exec)$/i;
const SAFE_NOOP_TOOL_RE = /^(?:read_file|view_file|view_file_outline|view_code_item|list_dir|find_by_name|grep_search|search_web|read_url_content|list_plugin_accounts|search_marketplace|manage_task|manage_subagents|ask_question|schedule|send_message|invoke_subagent|define_subagent|browser_.*|command_status|send_command_input|read_terminal)$/i;
const PATH_KEY_RE = /(path|file)/i;

const NON_AUTHORING_GIT_SUBCMDS = new Set([
  'status', 'log', 'show', 'diff', 'branch', 'tag', 'remote', 'rev-parse', 'rev-list',
  'reflog', 'describe', 'ls-files', 'ls-tree', 'cat-file', 'merge-base', 'shortlog',
  'blame', 'fetch', 'pull', 'push', 'checkout', 'switch', 'rebase', 'merge', 'stash',
  'reset', 'restore', 'clean', 'add', 'commit', 'cherry-pick', 'revert', 'submodule', 'config'
]);
const NON_AUTHORING_BINS = new Set([
  'cd', 'ls', 'll', 'pwd', 'cat', 'head', 'tail', 'less', 'wc', 'file', 'stat',
  'which', 'where', 'type', 'echo', 'printf', 'env', 'printenv', 'uname', 'date',
  'whoami', 'id', 'ps', 'pgrep', 'lsof', 'df', 'du', 'find', 'fd', 'rg', 'grep',
  'egrep', 'fgrep', 'ag', 'tree', 'diff', 'cmp', 'shasum', 'sha256sum', 'md5',
  'readlink', 'realpath', 'basename', 'dirname', 'sort', 'uniq', 'cut', 'tr',
  'sed', 'awk', 'true', 'false', 'test', '[', 'jq', 'plutil', 'defaults', 'security',
  'gradlew', 'gradle', 'xcodebuild', 'xcrun', 'pod', 'adb', 'aapt', 'aapt2',
  'apksigner', 'zipalign', 'fastlane', 'mvn', 'make', 'cmake', 'docker', 'kubectl',
  'ssh', 'scp', 'rsync', 'curl', 'gh', 'pytest', 'eslint', 'tsc', 'vitest', 'jest',
  'swift', 'kotlinc', 'javac'
]);
const NON_AUTHORING_SCRIPT_RE = /(?:^|\/)(?:build|package|deploy|install|release|verify|check|test)[-_a-z0-9]*\.sh$/i;

/** Read the agent transcript (JSONL) into an array of { line, step }. */
export function readTranscript(path) {
  if (!path) return [];
  let raw = '';
  try {
    raw = readFileSync(path, 'utf-8');
  } catch {
    return [];
  }
  const out = [];
  raw.split('\n').forEach((text, idx) => {
    if (!text.trim()) return;
    try {
      out.push({ line: idx + 1, step: JSON.parse(text) });
    } catch {
      // ignore malformed lines
    }
  });
  return out;
}

export function lineCount(entries) {
  return entries.length ? entries[entries.length - 1].line : 0;
}

function isPlannerResponse(step) {
  return step && (step.type === 'PLANNER_RESPONSE' || step.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE');
}

function toolCallsOf(step) {
  return step.tool_calls || step.toolCalls || [];
}

export function hasToolCalls(step) {
  return toolCallsOf(step).length > 0;
}

export function plannerResponses(entries, afterLine = 0) {
  return entries.filter((e) => e.line > afterLine && isPlannerResponse(e.step));
}

export function lastPlannerEntry(entries) {
  const list = plannerResponses(entries);
  for (let i = list.length - 1; i >= 0; i--) {
    if (String(list[i].step.content || '').trim() || toolCallsOf(list[i].step).length) return list[i];
  }
  return null;
}

/**
 * True only when the newest transcript step is a model reply with no tool calls
 * (i.e. the agent is about to finish its turn and enter the Stop hook).
 */
export function isFinalPlannerEntry(entries) {
  if (!entries.length) return null;
  const last = entries[entries.length - 1];
  if (!isPlannerResponse(last.step)) return null;
  if (hasToolCalls(last.step)) return null;
  return last;
}

export function lastPlannerResponse(entries) {
  return lastPlannerEntry(entries)?.step || null;
}

function isHandoffNoticeLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return false;
  return HANDOFF_LINK_RE.test(trimmed) && HANDOFF_PHRASE_RE.test(trimmed);
}

export function hasHandoffNotice(text) {
  return String(text || '').split('\n').some(isHandoffNoticeLine);
}

function isPureHandoffEcho(step) {
  if (!step || hasToolCalls(step) || isAskingUser(step)) return false;
  const text = String(step.content || '').trim();
  if (!text) return false;
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !/^[-*_]{3,}$/.test(l));
  return lines.length === 1 && PURE_HANDOFF_LINE_RE.test(lines[0]);
}

/** Line number of the newest USER_INPUT entry in the transcript (0 if none). */
export function lastUserInputLine(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].step?.type === 'USER_INPUT') return entries[i].line;
  }
  return 0;
}

/**
 * Return the newest substantive planner response in the current user turn,
 * skipping only a standalone 1-line forced handoff echo so Codex still receives
 * Gemini's actual summary without crossing earlier turn boundaries.
 */
export function lastSubstantivePlannerResponse(entries) {
  const lastUserLine = lastUserInputLine(entries);
  const list = plannerResponses(entries, lastUserLine);
  let fallback = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const step = list[i].step;
    if (!String(step.content || '').trim()) continue;
    if (!fallback) fallback = step;
    if (isPureHandoffEcho(step)) continue;
    return step;
  }
  return fallback || lastPlannerResponse(entries);
}

/** All user inputs in the transcript (newest last). */
export function userInputs(entries) {
  return entries
    .filter((e) => e.step && e.step.type === 'USER_INPUT')
    .map((e) => String(e.step.content || ''));
}

const TRAILING_FEEDBACK_RE = /\n*(?:^|\n)(?:#{1,4}\s*|\*\*)?(?:AGY-CODEX-QA\s*反馈|Git\s*提交与推送反馈)(?:\*\*)?[ \t]*(?:\n[ \t]*(?:[*+-][^\n]*)?)*$/i;

function stripCodeSpans(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
}

function stripTrailingStatusBlocks(text) {
  let body = String(text || '').trim();
  while (body) {
    const next = body.replace(TRAILING_FEEDBACK_RE, '').trim();
    if (next !== body) {
      body = next;
      continue;
    }
    const lines = body.split('\n');
    const last = lines[lines.length - 1].trim();
    if (isHandoffNoticeLine(last) || /^[-*_]{3,}$/.test(last)) {
      lines.pop();
      body = lines.join('\n').trim();
      continue;
    }
    break;
  }
  return body;
}

/**
 * Heuristic: is the agent's final message a question to the user (half-finished
 * work waiting for confirmation)? Explicit marker > ask tool > text heuristic.
 */
export function isAskingUser(step) {
  if (!step) return false;
  const text = String(step.content || '');
  if (WAIT_MARKER_RE.test(stripCodeSpans(text))) return true;
  if (toolCallsOf(step).some((tc) => ASK_TOOL_RE.test(String(tc.name || '')))) return true;
  const body = stripTrailingStatusBlocks(text);
  const tail = body.slice(-400);
  if (!tail) return false;
  const endsWithQuestion = /[?？]\s*(\*\*)?\s*$/.test(tail) || /[?？][^\n]{0,40}$/.test(tail);
  if (endsWithQuestion && QUESTION_HINT_RE.test(tail)) return true;
  const recent = body.slice(-650);
  const lastLine = recent.split('\n').map((l) => l.trim()).filter(Boolean).pop() || '';
  return /[?？]/.test(recent) && CONFIRM_CLOSE_RE.test(lastLine);
}

/** True when the user explicitly asked to skip QA for this turn (respecting negation). */
export function hasExplicitSkipRequest(userText) {
  const text = String(userText || '');
  for (const m of text.matchAll(SKIP_QA_RE)) {
    const prefix = text.slice(Math.max(0, m.index - 20), m.index);
    if (SKIP_NEGATION_RE.test(prefix)) continue;
    return true;
  }
  return false;
}

function unquoteArg(val) {
  if (typeof val !== 'string') return '';
  const s = val.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // fall through
    }
  }
  return s;
}

function tokenizeSimple(segment) {
  const tokens = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) quote = '';
      else if (ch === '\\' && quote === '"' && i + 1 < segment.length) cur += segment[++i];
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === '\'') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function hasFindWriteFlag(args) {
  return args.some((t) => /^(?:-delete|-exec|-execdir|-ok|-okdir|-fprint0?|-fprintf|-fls|-x|-X|--exec|--exec-batch)$/.test(t));
}

function hasCurlWriteFlag(args) {
  return args.some((t) => (
    /^(?:-o|-O|-J|-D|-c|--output|--remote-name|--remote-name-all|--remote-header-name|--dump-header|--cookie-jar|--trace|--trace-ascii)$/.test(t)
    || /^--(?:output|dump-header|cookie-jar|trace|trace-ascii)=/.test(t)
    || /^-[a-zA-Z]*[oOJDc]/.test(t)
  ));
}

function hasFormatterFixFlag(args) {
  return args.some((t) => /^(?:--fix|--fix-type|--write|-w|-o|--output-file|-u|--updateSnapshot)$/.test(t)
    || /^--(?:fix-type|output-file)=/.test(t));
}

function isNonAuthoringSegment(segment) {
  const trimmed = segment.trim();
  if (!trimmed) return true;
  if (/(?:^|[^0-9&])>>?\s*(?!\/dev\/null\b|&[0-9])/.test(trimmed)) return false;
  if (/<<|\btee\b/.test(trimmed)) return false;
  if (/\b(?:sed|perl)\b[^\n]*\s(?:-[a-zA-Z]*i\b|--in-place\b)/.test(trimmed)) return false;
  if (/\bg?awk\b[^\n]*\s-i\s*inplace\b/.test(trimmed)) return false;

  const tokens = tokenizeSimple(trimmed);
  let i = 0;
  while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || tokens[i] === 'env' || tokens[i] === 'command')) {
    i++;
  }
  if (i >= tokens.length) return true;
  const rawBin = tokens[i];
  const bin = basename(rawBin).toLowerCase();
  const rest = tokens.slice(i + 1);

  if (bin === 'git') {
    let j = 0;
    while (j < rest.length) {
      const t = rest[j];
      if (t === '-C' || t === '-c' || t === '--git-dir' || t === '--work-tree') {
        j += 2;
        continue;
      }
      if (t.startsWith('-')) { j++; continue; }
      return NON_AUTHORING_GIT_SUBCMDS.has(t.toLowerCase());
    }
    return true;
  }
  if (bin === 'find' || bin === 'fd') {
    return !hasFindWriteFlag(rest);
  }
  if (bin === 'curl') {
    return !hasCurlWriteFlag(rest);
  }
  if (bin === 'eslint' || bin === 'prettier') {
    return !hasFormatterFixFlag(rest);
  }
  if (bin === 'node') {
    return rest.length > 0 && /^(--check|--test|-v|--version)$/.test(rest[0]);
  }
  if (bin === 'npm' || bin === 'pnpm' || bin === 'yarn') {
    if (!rest.length) return true;
    if (rest[0] === 'run') {
      return rest.length > 1 && /^(?:test|build|lint|check|typecheck|dev|start|preview|smoke|pack|verify|clean)(?:[:_-].*)?$/i.test(rest[1]);
    }
    return /^(?:test|ls|list|outdated|audit|ci|install|version|--version|-v|check|build|lint|typecheck)$/i.test(rest[0]);
  }
  if (bin === 'npx') {
    return rest.length > 0 && /^(tsc|eslint|vitest|jest|prettier)$/i.test(basename(rest[0])) && !hasFormatterFixFlag(rest.slice(1));
  }
  if (bin === 'go') {
    return rest.length > 0 && /^(test|build|vet|version|env|list)$/i.test(rest[0]);
  }
  if (bin === 'cargo') {
    return rest.length > 0 && /^(test|build|check|clippy|doc)$/i.test(rest[0]);
  }
  if (NON_AUTHORING_BINS.has(bin)) return true;
  if (NON_AUTHORING_SCRIPT_RE.test(rawBin)) return true;
  return false;
}

function splitShellSegments(cmd) {
  const segments = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[++i];
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      cur += ch + cmd[++i];
      continue;
    }
    if (ch === '"' || ch === '\'') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ';' || ch === '\n') {
      segments.push(cur);
      cur = '';
      continue;
    }
    if (ch === '|' || (ch === '&' && cmd[i + 1] === '&')) {
      segments.push(cur);
      cur = '';
      if (cmd[i + 1] === ch) i++;
      continue;
    }
    cur += ch;
  }
  if (cur) segments.push(cur);
  return segments;
}

export function isNonAuthoringShell(commandLine) {
  const cmd = String(commandLine || '').trim();
  if (!cmd) return true;
  if (/\$\(|`/.test(cmd)) return false;
  const segments = splitShellSegments(cmd);
  return segments.length > 0 && segments.every(isNonAuthoringSegment);
}

function isInside(root, target) {
  if (!root || !target) return false;
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Inspect tool calls executed during the current user turn (after the newest
 * USER_INPUT). Used to distinguish pure Git/build/deploy/read-only turns from
 * turns that actually authored business code.
 */
export function turnActivity(entries, { workspaces = [], testPatterns = [], cwd = '' } = {}) {
  let lastUserLine = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].step?.type === 'USER_INPUT') {
      lastUserLine = entries[i].line;
      break;
    }
  }
  const editedBusinessFiles = [];
  let hasToolTrace = false;
  let hasNonAuthoringCommand = false;
  let hasAuthoringCommand = false;

  for (const e of plannerResponses(entries, lastUserLine)) {
    for (const tc of toolCallsOf(e.step)) {
      hasToolTrace = true;
      const name = String(tc.name || '');
      const args = tc.args || {};
      if (WRITE_TOOL_RE.test(name)) {
        const paths = Object.entries(args)
          .filter(([k, v]) => PATH_KEY_RE.test(k) && typeof v === 'string' && v.trim())
          .map(([, v]) => unquoteArg(v))
          .filter(Boolean);
        for (const p of paths) {
          const abs = isAbsolute(p) ? p : resolve(cwd || workspaces[0] || '', p);
          for (const ws of workspaces) {
            if (!isInside(ws, abs)) continue;
            const rel = relative(ws, abs);
            if (isBusinessFile(rel, testPatterns)) editedBusinessFiles.push(rel);
          }
        }
        continue;
      }
      if (SHELL_TOOL_RE.test(name)) {
        const cmd = unquoteArg(args.CommandLine || args.command || args.cmd || '');
        if (isNonAuthoringShell(cmd)) hasNonAuthoringCommand = true;
        else hasAuthoringCommand = true;
        continue;
      }
      if (!SAFE_NOOP_TOOL_RE.test(name)) {
        hasAuthoringCommand = true;
      }
    }
  }

  return {
    hasToolTrace,
    editedBusinessFiles: [...new Set(editedBusinessFiles)],
    hasNonAuthoringCommand,
    hasAuthoringCommand,
    isPureNonAuthoringTurn: hasNonAuthoringCommand && editedBusinessFiles.length === 0 && !hasAuthoringCommand
  };
}

/** `[QA:DISPUTE B2] reason` markers written by the agent after `afterLine`. */
export function extractDisputes(entries, afterLine = 0) {
  const found = new Map();
  for (const e of plannerResponses(entries, afterLine)) {
    const text = String(e.step.content || '');
    for (const m of text.matchAll(DISPUTE_RE)) {
      found.set(m[1].toUpperCase(), m[2].trim());
    }
  }
  return [...found.entries()].map(([bugId, reason]) => ({ bugId, reason }));
}
