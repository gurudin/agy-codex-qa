import { join } from 'node:path';
import { projectDataDir } from '../../sidecars/codex_qa/store.mjs';
import { readJson, sha1, writeJson } from './util.mjs';

export const TERMINAL = new Set(['passed', 'escalated', 'error']);

const safeId = (id) => String(id || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_');

function taskPath(projectId, conversationId) {
  return join(projectDataDir(projectId), 'tasks', `${safeId(conversationId)}.json`);
}

function baselinePath(projectId, conversationId) {
  return join(projectDataDir(projectId), 'tasks', `${safeId(conversationId)}.baseline.json`);
}

export function inputHash(text) {
  return sha1(String(text || '').trim());
}

export function loadTask(projectId, conversationId) {
  return readJson(taskPath(projectId, conversationId), null);
}

export function saveTask(projectId, conversationId, task) {
  task.updatedAt = new Date().toISOString();
  writeJson(taskPath(projectId, conversationId), task);
  return task;
}

export function loadBaseline(projectId, conversationId) {
  return readJson(baselinePath(projectId, conversationId), null);
}

export function saveBaseline(projectId, conversationId, baseline) {
  writeJson(baselinePath(projectId, conversationId), baseline);
  return baseline;
}

/** Blocking = anything not fixed/withdrawn. */
export function isBlocking(bug) {
  return ['new', 'unfixed', 'partial'].includes(bug.status);
}
