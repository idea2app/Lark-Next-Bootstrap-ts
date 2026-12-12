import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('both PostgreSQL SDKs honor provider selection and the shared contract', () => {
  const result = spawnSync(
    process.execPath,
    ['--require', '@swc-node/register', 'tests/database-sdk-probe.ts'],
    { encoding: 'utf8', env: process.env, timeout: 15000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
