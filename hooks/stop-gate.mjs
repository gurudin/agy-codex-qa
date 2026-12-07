#!/usr/bin/env node
// Antigravity Stop hook: hand the finished work to Codex for QA.
import { runStopGate } from './lib/gate.mjs';
import { cleanupActiveProgress } from './lib/progress.mjs';
import { emit, log, readStdin } from './lib/util.mjs';

const onSignal = (sig) => {
  cleanupActiveProgress();
  log('stop', `terminated by ${sig}`);
  process.exit(0);
};
process.on('SIGTERM', () => onSignal('SIGTERM'));
process.on('SIGINT', () => onSignal('SIGINT'));

const input = await readStdin();
let result = {};
try {
  result = await runStopGate(input);
} catch (err) {
  log('stop', 'crash (fail-open)', { error: String(err?.stack || err) });
  result = {};
}
emit(result);
