import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isBusinessFile, isTestFile } from '../lib/whitelist.mjs';
import { DEFAULT_TEST_PATTERNS } from '../../sidecars/codex_qa/store.mjs';

const P = DEFAULT_TEST_PATTERNS;

test('recognizes test files across languages and nesting', () => {
  for (const f of [
    'tests/a.py', 'pkg/tests/a.py', 'test/x.js', 'src/__tests__/a.ts', 'spec/a_spec.rb',
    'src/a.test.ts', 'src/a.spec.js', 'x/y_test.go', 'test_a.py', 'a_test.py',
    'src/FooTest.java', 'FooTests.java', 'BarTest.kt', 'BazTests.cs', 'q_test.rs', 'UserTest.php'
  ]) {
    assert.ok(isTestFile(f, P), f);
  }
});

test('treats normal source files as business code', () => {
  for (const f of ['src/app.ts', 'main.go', 'lib/testing.py', 'src/contest.js', 'attest/a.js', 'latest.py']) {
    assert.ok(!isTestFile(f, P), f);
    assert.ok(isBusinessFile(f, P), f);
  }
});

test('docs are neither tests nor business code', () => {
  for (const f of ['README.md', 'docs/guide.html', 'notes.txt']) {
    assert.ok(!isBusinessFile(f, P), f);
  }
});
