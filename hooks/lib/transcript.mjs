import { readFileSync } from 'node:fs';

const ASK_TOOL_RE = /^(ask_question|ask_user|request_user_input|notify_user)$/i;
const WAIT_MARKER_RE = /\[QA:WAIT_USER\]/i;
const DISPUTE_RE = /\[QA:DISPUTE\s+([A-Za-z0-9_-]+)\]\s*([^\n]+)/gi;
const QUESTION_HINT_RE = /(请确认|确认一下|你选|选哪|哪个方案|哪种|要不要|是否需要|是否要|你更倾向|你希望|可以吗|行吗|好吗|告诉我|which option|should i|would you like|do you want|please confirm|let me know)/i;
export const HANDOFF_LINK_MARKER = 'sidecar://agy-codex-qa/codex_qa/';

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

export function hasHandoffNotice(text) {
  return String(text || '').includes(HANDOFF_LINK_MARKER);
}

function isPureHandoffEcho(step) {
  const text = String(step?.content || '').trim();
  if (!text || !hasHandoffNotice(text)) return false;
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && l !== '---');
  return lines.length <= 2 && text.length <= 260;
}

/**
 * Return the newest substantive planner response, skipping a 1-line forced
 * handoff echo so Codex still receives Gemini's actual summary.
 */
export function lastSubstantivePlannerResponse(entries) {
  const list = plannerResponses(entries);
  for (let i = list.length - 1; i >= 0; i--) {
    const step = list[i].step;
    if (!String(step.content || '').trim()) continue;
    if (isPureHandoffEcho(step) && i > 0) continue;
    return step;
  }
  return lastPlannerResponse(entries);
}

/** All user inputs in the transcript (newest last). */
export function userInputs(entries) {
  return entries
    .filter((e) => e.step && e.step.type === 'USER_INPUT')
    .map((e) => String(e.step.content || ''));
}

/**
 * Heuristic: is the agent's final message a question to the user (half-finished
 * work waiting for confirmation)? Explicit marker > ask tool > text heuristic.
 */
export function isAskingUser(step) {
  if (!step) return false;
  const text = String(step.content || '');
  if (WAIT_MARKER_RE.test(text)) return true;
  if (toolCallsOf(step).some((tc) => ASK_TOOL_RE.test(String(tc.name || '')))) return true;
  const tail = text.trim().slice(-400);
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
