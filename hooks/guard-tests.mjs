#!/usr/bin/env node
// Antigravity PreToolUse hook: block the developer agent from editing test files.
import { runTestGuard } from './lib/gate.mjs';
import { emit, log, readStdin } from './lib/util.mjs';

const input = await readStdin();
let result = { decision: 'ask' };
try {
  result = runTestGuard(input);
} catch (err) {
  log('guard', 'crash (fallback ask)', { error: String(err?.stack || err) });
  result = { decision: 'ask' };
}
emit(result);
