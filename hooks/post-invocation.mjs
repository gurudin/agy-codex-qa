#!/usr/bin/env node
// Antigravity PostInvocation hook: render a clickable handoff notice before Stop launches Codex.
import { runPostInvocationNotice } from './lib/gate.mjs';
import { emit, log, readStdin } from './lib/util.mjs';

const input = await readStdin();
let result = {};
try {
  result = runPostInvocationNotice(input);
} catch (err) {
  log('handoff', 'crash (ignored)', { error: String(err?.stack || err) });
  result = {};
}
emit(result);
