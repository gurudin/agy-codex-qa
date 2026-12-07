#!/usr/bin/env node
// Antigravity PreInvocation hook: capture the repo baseline when a user turn starts.
import { runBaseline } from './lib/gate.mjs';
import { emit, log, readStdin } from './lib/util.mjs';

const input = await readStdin();
let result = {};
try {
  result = runBaseline(input);
} catch (err) {
  log('baseline', 'crash (ignored)', { error: String(err?.stack || err) });
  result = {};
}
emit(result);
