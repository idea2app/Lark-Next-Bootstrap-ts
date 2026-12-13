import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { type Context, HTTPClient } from 'koajax';

import { lark, LarkEventEmitter } from '../lib/Lark';
import defaultHandler, { eventEmitter } from '../pages/api/Lark/event';
import { requestAPI } from './helpers';

const token = 'verification-token';
let nextEvent = 0;
const payload = () => ({
  schema: '2.0',
  header: {
    event_id: `event-${++nextEvent}`,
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
});

test('event registrations subscribe once per file and dispatch matching handlers', async () => {
  const calls: string[] = [];
  const handled: string[] = [];
  const client = new HTTPClient();
  client.use(({ request, response }: Context) => {
    calls.push(`${request.method} ${request.path}`);
    response.status = 200;
    response.body =
      request.method === 'GET'
        ? { code: 0, data: { is_subscribe: false } }
        : { code: 0 };
  });
  const emitter = new LarkEventEmitter<ReturnType<typeof payload>>(token, {
    client,
    getAccessToken: async () => 'token',
  });
  emitter.on({
    header: { event_type: 'drive.file.bitable_record_changed_v1' },
    event: { file_token: 'base', file_type: 'bitable', table_id: 'table' },
    handler: () => handled.push('matched'),
  });
  emitter.on({
    event: { file_token: 'base', file_type: 'bitable', table_id: 'other' },
    handler: () => handled.push('other'),
  });

  await emitter.emit(payload());
  assert.deepEqual(handled, ['matched']);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /GET .*get_subscribe\?file_type=bitable/);
  assert.match(calls[1], /POST .*subscribe\?file_type=bitable/);
  const invalid = payload();
  invalid.header.token = 'wrong';
  await assert.rejects(emitter.emit(invalid), /Invalid Lark event token/);
  assert.deepEqual(handled, ['matched']);
});

test('failed file subscriptions can be retried', async () => {
  let attempts = 0;
  const client = new HTTPClient();
  client.use(({ request, response }: Context) => {
    attempts++;
    if (attempts === 1) throw new Error('Subscription failed');

    response.status = 200;
    response.body =
      request.method === 'GET'
        ? { code: 0, data: { is_subscribe: true } }
        : { code: 0 };
  });
  const emitter = new LarkEventEmitter<ReturnType<typeof payload>>(token, {
    client,
    getAccessToken: async () => 'token',
  });
  emitter.on({
    event: { file_token: 'base', file_type: 'bitable' },
    handler: () => undefined,
  });

  await assert.rejects(emitter.ready());
  await emitter.emit(payload());
  assert.equal(attempts, 2);
});

const run = (body: unknown) =>
  requestAPI(defaultHandler, '/api/Lark/event', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

function configure(t: TestContext) {
  const keys = [
    'LARK_EVENT_VERIFICATION_TOKEN',
    'BITABLE_DATABASE_CONFIG',
    'DATABASE_PROVIDER',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const subscribe = eventEmitter.subscribeTo;
  const { emit } = eventEmitter;
  process.env.LARK_EVENT_VERIFICATION_TOKEN = token;
  process.env.BITABLE_DATABASE_CONFIG = JSON.stringify({
    tables: [{ id: 'table', fileToken: 'base', fields: {} }],
  });
  process.env.DATABASE_PROVIDER = 'supabase';
  process.env.SUPABASE_URL = 'https://test.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';
  eventEmitter.subscribeTo = async () => {};
  eventEmitter.emit = async () => {};
  t.after(() => {
    for (const key of keys)
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    eventEmitter.subscribeTo = subscribe;
    eventEmitter.emit = emit;
  });
}

test('unconfigured production receiver is closed', async () => {
  const previous = {
    token: process.env.LARK_EVENT_VERIFICATION_TOKEN,
    config: process.env.BITABLE_DATABASE_CONFIG,
  };
  delete process.env.LARK_EVENT_VERIFICATION_TOKEN;
  delete process.env.BITABLE_DATABASE_CONFIG;
  try {
    const res = await run(payload());
    assert.equal(res.statusCode, 503);
  } finally {
    if (previous.token !== undefined)
      process.env.LARK_EVENT_VERIFICATION_TOKEN = previous.token;
    if (previous.config !== undefined)
      process.env.BITABLE_DATABASE_CONFIG = previous.config;
  }
});

test('URL challenge requires a valid token and triggers file subscriptions', async t => {
  configure(t);
  let subscriptions = 0;
  let calls = 0;
  eventEmitter.subscribeTo = async () => {
    subscriptions++;
  };
  eventEmitter.emit = async () => {
    calls++;
  };
  const challenge = {
    type: 'url_verification',
    token,
    challenge: 'challenge',
  };
  const res = await run(challenge);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { challenge: 'challenge' });
  assert.equal(subscriptions, 1);
  assert.equal(calls, 0);

  challenge.token = 'invalid';
  const denied = await run(challenge);
  assert.equal(denied.statusCode, 403);
  assert.equal(subscriptions, 1);
  assert.equal(calls, 0);
});

test('valid events are dispatched once and retries are acknowledged', async t => {
  configure(t);
  let calls = 0;
  eventEmitter.emit = async data => {
    calls++;
    assert.equal(data.header.app_id, 'app');
    assert.equal(data.event.file_token, 'base');
    assert.ok('after_value' in data.event.action_list[0]);
    assert.deepEqual(data.event.action_list[0].after_value, [
      { field_id: 'field', field_value: '"value"' },
    ]);
    assert.deepEqual(Reflect.get(data.event.action_list[0], 'future_field'), {
      value: 1,
    });
  };
  const body = payload();
  Object.assign(body.event.action_list[0], { future_field: { value: 1 } });
  assert.equal((await run(body)).statusCode, 200);
  assert.equal((await run(body)).statusCode, 200);
  assert.equal(calls, 1);
});

test('a concurrent retry waits for the original delivery to finish', async t => {
  configure(t);
  let release: () => void = () => assert.fail('Not initialized');
  let started: () => void = () => assert.fail('Not initialized');
  const pending = new Promise<void>(resolve => (release = resolve));
  const processing = new Promise<void>(resolve => (started = resolve));
  let calls = 0;
  eventEmitter.emit = async () => {
    calls++;
    started();
    await pending;
  };
  const body = payload();
  const first = run(body);
  await processing;
  assert.equal((await run(body)).statusCode, 503);
  release();
  assert.equal((await first).statusCode, 200);
  assert.equal((await run(body)).statusCode, 200);
  assert.equal(calls, 1);
});

test('invalid tokens, bases, tables and event fields are rejected', async t => {
  configure(t);
  eventEmitter.emit = async () => assert.fail('Invalid event was dispatched');
  const mutations: ((data: ReturnType<typeof payload>) => void)[] = [
    data => (data.header.token = 'wrong'),
    data => (data.event.file_token = 'wrong'),
    data => (data.event.table_id = 'wrong'),
  ];
  for (const mutate of mutations) {
    const data = payload();
    mutate(data);
    assert.equal((await run(data)).statusCode, 403);
  }
  const invalid = payload();
  Object.assign(invalid.event.action_list[0], { action: ['record_added'] });
  assert.equal((await run(invalid)).statusCode, 400);
});

test('processing errors are retryable and do not consume the event', async t => {
  configure(t);
  let calls = 0;
  eventEmitter.emit = async () => {
    calls++;
    if (calls === 1) throw new Error(token);
  };
  const body = payload();
  const failed = await run(body);
  assert.equal(failed.statusCode, 503);
  assert.deepEqual(failed.body, { message: 'Event processing failed' });
  assert.equal((await run(body)).statusCode, 200);
  assert.equal(calls, 2);
});

test('configured receiver subscribes and dispatches to sync and history', async t => {
  const { emit, subscribeTo } = eventEmitter;
  configure(t);
  eventEmitter.emit = emit;
  eventEmitter.subscribeTo = subscribeTo;

  const originalClient = lark.client;
  const originalToken = lark.getAccessToken;
  const originalFetch = globalThis.fetch;
  const subscriptions: string[] = [];
  const databaseRequests: string[] = [];
  lark.client = new HTTPClient();
  lark.client.use(({ request, response }) => {
    subscriptions.push(`${request.method} ${request.path}`);
    response.status = 200;
    response.body =
      request.method === 'GET'
        ? { code: 0, data: { is_subscribe: false } }
        : { code: 0 };
  });
  lark.getAccessToken = async () => 'test-token';
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'test.invalid') return originalFetch(input, init);

    databaseRequests.push(url.pathname);

    return new Response(null, { status: 204 });
  };
  t.after(() => {
    lark.client = originalClient;
    lark.getAccessToken = originalToken;
    globalThis.fetch = originalFetch;
  });

  const body = payload();
  body.event.action_list[0] = {
    action: 'record_deleted',
    record_id: 'record',
    after_value: [],
  };
  const result = await run(body);
  assert.equal(result.statusCode, 200);
  assert.equal(subscriptions.length, 2);
  assert.match(subscriptions[0], /get_subscribe/);
  assert.match(subscriptions[1], /subscribe/);
  assert.ok(
    databaseRequests.some(path => path.endsWith('/rpc/sync_bitable_record')),
  );
  assert.ok(databaseRequests.some(path => path.endsWith('/edit_history')));
});
