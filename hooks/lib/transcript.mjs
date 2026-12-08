import { readFileSync } from 'node:fs';

const ASK_TOOL_RE = /^(ask_question|ask_user|request_user_input|notify_user)$/i;
const WAIT_MARKER_RE = /\[QA:WAIT_USER\]/i;
const DISPUTE_RE = /\[QA:DISPUTE\s+([A-Za-z0-9_-]+)\]\s*([^\n]+)/gi;
const QUESTION_HINT_RE = /(请确认|确认一下|你选|选哪|哪个方案|哪种|要不要|是否需要|是否要|你更倾向|你希望|可以吗|行吗|好吗|告诉我|which option|should i|would you like|do you want|please confirm|let me know)/i;
export const HANDOFF_LINK_MARKER = 'sidecar://agy-codex-qa/codex_qa/';
const HANDOFF_LINK_RE = /\[[^\]\n]+\]\(sidecar:\/\/agy-codex-qa\/codex_qa\/\)/;
const HANDOFF_PHRASE_RE = /(?:已(?:再次)?移交给|移交给)\s*\*?\*?Codex\*?\*?\s*(?:做|进行)?(?:验收|复验)/i;
const PURE_HANDOFF_LINE_RE = /^(?:>\s*|[-*]\s*)?⏳?\s*(?:(?:开发功能|问题修复|修复)已完成[，,]\s*)?(?:已(?:再次)?移交给|移交给)\s*\*?\*?Codex\*?\*?\s*(?:做|进行)?(?:验收|复验)(?:[（(][^）)\n]{1,120}[）)])?\s*[，,·]\s*\[[^\]\n]+\]\(sidecar:\/\/agy-codex-qa\/codex_qa\/\)\s*[。.]?$/;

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

/**
 * Return the newest substantive planner response in the current user turn,
 * skipping only a standalone 1-line forced handoff echo so Codex still receives
 * Gemini's actual summary without crossing earlier turn boundaries.
 */
export function lastSubstantivePlannerResponse(entries) {
  let lastUserLine = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].step?.type === 'USER_INPUT') {
      lastUserLine = entries[i].line;
      break;
    }
  }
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
  const tail = stripTrailingStatusBlocks(text).slice(-400);
  if (!tail) return false;
  const endsWithQuestion = /[?？]\s*(\*\*)?\s*$/.test(tail) || /[?？][^\n]{0,40}$/.test(tail);
  return endsWithQuestion && QUESTION_HINT_RE.test(tail);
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
