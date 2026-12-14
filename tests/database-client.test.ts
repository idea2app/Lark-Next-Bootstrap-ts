import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import { compatibleDatabase } from '../lib/DatabaseClient';

test('database SDK clients may be class instances', () => {
  class Client {
    from() {
      return this;
    }

    rpc() {
      return this;
    }
  }
  const client = new Client();

  assert.equal(compatibleDatabase(client), client);
  assert.throws(() => compatibleDatabase({ from() {} }), TypeError);
});

test('both PostgreSQL SDKs honor provider selection and the shared contract', () => {
  const result = spawnSync(
    process.execPath,
    ['--require', '@swc-node/register', 'tests/database-sdk-probe.mts'],
    {
      encoding: 'utf8',
      env: { ...process.env, SWCRC: '1', SWC_CONFIG_FILE: 'tests/swc.json' },
      timeout: 15000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
