import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import type { NextApiHandler, NextApiRequest } from 'next';

import defaultHandler, {
  createLarkEventHandler,
} from '../pages/api/Lark/event';
import { nextResponse, response } from './helpers';

const encryptKey = randomBytes(32).toString('hex');
const token = randomBytes(32).toString('hex');
const settings = {
  encryptKey,
  verificationToken: token,
  appId: 'app',
  tenantKey: 'tenant',
  tables: [{ id: 'table', fileToken: 'base', fields: {} }],
};

function payload() {
  return {
    schema: '2.0',
    header: {
      event_id: 'event',
      event_type: 'drive.file.bitable_record_changed_v1',
      app_id: 'app',
      tenant_key: 'tenant',
      create_time: String(Date.now()),
      token,
    },
    event: {
      file_type: 'bitable',
      file_token: 'base',
      table_id: 'table',
      revision: 1,
      action_list: [
        {
          action: 'record_added',
          record_id: 'record',
          after_value: [{ field_id: 'field', field_value: '"value"' }],
        },
      ],
    },
  };
}

function encrypt(data: unknown) {
  const iv = randomBytes(16);
  const cipher = createCipheriv(
    'aes-256-cbc',
    createHash('sha256').update(encryptKey).digest(),
    iv,
  );

  return JSON.stringify({
    encrypt: Buffer.concat([
      iv,
      cipher.update(JSON.stringify(data)),
      cipher.final(),
    ]).toString('base64'),
  });
}

function request(
  raw: string,
  {
    signed = true,
    timestamp,
    method = 'POST',
  }: { signed?: boolean; timestamp?: string; method?: string } = {},
) {
  const req = Object.assign(Readable.from([Buffer.from(raw)]), {
    method,
    headers: { 'content-type': 'application/json' } as Record<string, string>,
  });
  if (signed) {
    const time = timestamp || String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(16).toString('hex');
    req.headers['x-lark-request-timestamp'] = time;
    req.headers['x-lark-request-nonce'] = nonce;
    req.headers['x-lark-signature'] = createHash('sha256')
      .update(time + nonce + encryptKey)
      .update(raw)
      .digest('hex');
  }

  return req;
}

async function run(handler: NextApiHandler, req: ReturnType<typeof request>) {
  const res = response();
  await handler(req as NextApiRequest, nextResponse(res));

  return res;
}

test('unconfigured production receiver is closed', async () => {
  const previous = process.env.LARK_EVENT_CONFIG;
  delete process.env.LARK_EVENT_CONFIG;
  try {
    const res = await run(defaultHandler, request(encrypt(payload())));
    assert.equal(res.statusCode, 503);
  } finally {
    if (previous !== undefined) process.env.LARK_EVENT_CONFIG = previous;
  }
});

test('official encrypted URL challenge works without signature headers', async () => {
  let calls = 0;
  const handler = createLarkEventHandler(() => ({
    ...settings,
    processEvent: async () => {
      calls++;
    },
  }));
  const challenge = { type: 'url_verification', token, challenge: 'challenge' };
  const res = await run(
    handler,
    request(encrypt(challenge), { signed: false }),
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { challenge: 'challenge' });
  assert.equal(calls, 0);
  const partialHeaders = request(encrypt(challenge), { signed: false });
  partialHeaders.headers['x-lark-request-timestamp'] = String(
    Math.floor(Date.now() / 1000),
  );
  assert.equal((await run(handler, partialHeaders)).statusCode, 200);

  challenge.token = 'invalid';
  const denied = await run(
    handler,
    request(encrypt(challenge), { signed: false }),
  );
  assert.equal(denied.statusCode, 403);
  assert.equal(calls, 0);
});

test('valid signed ciphertext is delivered once and retries are acknowledged', async () => {
  let calls = 0;
  const handler = createLarkEventHandler(() => ({
    ...settings,
    processEvent: async data => {
      calls++;
      assert.equal(data.header.app_id, 'app');
      assert.equal(data.event.file_token, 'base');
      assert.ok('after_value' in data.event.action_list[0]);
      assert.deepEqual(data.event.action_list[0].after_value, [
        { field_id: 'field', field_value: '"value"' },
      ]);
    },
  }));
  const raw = encrypt(payload());
  assert.equal((await run(handler, request(raw))).statusCode, 200);
  assert.equal((await run(handler, request(raw))).statusCode, 200);
  assert.equal(calls, 1);
});

test('a concurrent retry waits for the original delivery to finish', async () => {
  let release: () => void = () => assert.fail('Not initialized');
  let started: () => void = () => assert.fail('Not initialized');
  const pending = new Promise<void>(resolve => (release = resolve));
  const processing = new Promise<void>(resolve => (started = resolve));
  let calls = 0;
  const handler = createLarkEventHandler(() => ({
    ...settings,
    processEvent: async () => {
      calls++;
      started();
      await pending;
    },
  }));
  const raw = encrypt(payload());
  const first = run(handler, request(raw));
  await processing;
  assert.equal((await run(handler, request(raw))).statusCode, 503);
  release();
  assert.equal((await first).statusCode, 200);
  assert.equal((await run(handler, request(raw))).statusCode, 200);
  assert.equal(calls, 1);
});

test('forged, stale, future, unsigned and malformed deliveries never reach handlers', async () => {
  const handler = createLarkEventHandler(() => ({
    ...settings,
    processEvent: async () => assert.fail('Unverified event was dispatched'),
  }));
  const raw = encrypt(payload());
  const forged = request(raw);
  forged.headers['x-lark-signature'] = '0'.repeat(64);
  assert.equal((await run(handler, forged)).statusCode, 401);
  for (const offset of [-301, 301]) {
    const timestamp = String(Math.floor(Date.now() / 1000) + offset);
    assert.equal(
      (await run(handler, request(raw, { timestamp }))).statusCode,
      401,
    );
  }
  assert.equal(
    (await run(handler, request(raw, { signed: false }))).statusCode,
    401,
  );
  assert.equal(
    (await run(handler, request(JSON.stringify(payload())))).statusCode,
    400,
  );
  assert.equal(
    (await run(handler, request('{"encrypt":"not-base64"}'))).statusCode,
    400,
  );
  const damaged = JSON.parse(raw);
  damaged.encrypt = Buffer.alloc(32).toString('base64');
  assert.equal(
    (await run(handler, request(JSON.stringify(damaged)))).statusCode,
    400,
  );
  const alteredBytes = request(raw + ' ');
  const original = request(raw);
  alteredBytes.headers = original.headers;
  assert.equal((await run(handler, alteredBytes)).statusCode, 401);
});

test('wrong identities, bases, tables, tokens and invalid fields are denied before dispatch', async () => {
  const handler = createLarkEventHandler(() => ({
    ...settings,
    processEvent: async () => assert.fail('Unverified event was dispatched'),
  }));
  const mutations: ((data: ReturnType<typeof payload>) => void)[] = [
    data => (data.header.app_id = 'wrong'),
    data => (data.header.tenant_key = 'wrong'),
    data => (data.header.token = 'wrong'),
    data => (data.event.file_token = 'wrong'),
    data => (data.event.table_id = 'wrong'),
  ];
  for (const mutate of mutations) {
    const data = payload();
    mutate(data);
    assert.equal((await run(handler, request(encrypt(data)))).statusCode, 403);
  }
  const invalid = payload();
  invalid.event.action_list[0].after_value[0].field_value = '{invalid';
  assert.equal((await run(handler, request(encrypt(invalid)))).statusCode, 400);
  invalid.event.action_list[0].after_value[0].field_value = '"valid"';
  Object.assign(invalid.event.action_list[0], { action: ['record_added'] });
  assert.equal((await run(handler, request(encrypt(invalid)))).statusCode, 400);
});

test('processing errors are safe retryable failures and do not consume the event', async () => {
  let calls = 0;
  const handler = createLarkEventHandler(() => ({
    ...settings,
    processEvent: async () => {
      calls++;
      if (calls === 1) throw new Error(token);
    },
  }));
  const raw = encrypt(payload());
  const failed = await run(handler, request(raw));
  assert.equal(failed.statusCode, 503);
  assert.deepEqual(failed.body, { message: 'Event processing failed' });
  assert.equal((await run(handler, request(raw))).statusCode, 200);
  assert.equal(calls, 2);
});
