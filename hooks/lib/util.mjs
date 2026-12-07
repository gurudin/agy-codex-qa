import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HUB_DIR } from '../../sidecars/codex_qa/store.mjs';

export const LOG_PATH = join(HUB_DIR, 'hook.log');

export function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve({});
    let buf = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { buf += chunk; });
    process.stdin.on('end', () => {
      try { resolve(buf.trim() ? JSON.parse(buf) : {}); } catch { resolve({}); }
    });
    process.stdin.on('error', () => resolve({}));
  });
}

/** Print exactly one JSON object to stdout (the hook result). */
export function emit(result) {
  process.stdout.write(JSON.stringify(result || {}) + '\n');
}

export function log(scope, message, extra) {
  try {
    mkdirSync(HUB_DIR, { recursive: true });
    const line = `${new Date().toISOString()} [${scope}] ${message}${extra ? ' ' + JSON.stringify(extra) : ''}\n`;
    appendFileSync(LOG_PATH, line, 'utf-8');
  } catch {
    // logging must never break the hook
  }
}

export function sha1(text) {
  return createHash('sha1').update(String(text)).digest('hex');
}

export function readJson(filePath, fallback) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

export function writeJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

export function fileExists(p) {
  try { return existsSync(p); } catch { return false; }
}

export function truncate(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n…（已截断，原长 ${s.length} 字符）`;
}

export function oneLine(text, max = 160) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function clockStr(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function displayTime(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
