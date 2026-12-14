import assert from 'node:assert/strict';
import { test } from 'node:test';

import jwt from 'jsonwebtoken';
import { isString } from 'lodash';

import {
  BitableHistory,
  handleBitableRecordChanged,
} from '../lib/BitableHistory';
import type {
  BitableRecordChangedAction,
  VerifiedBitableRecordChangedEvent,
} from '../lib/BitableSync';
import editHistoryHandler from '../pages/api/Lark/bitable/edit-history';
import type { EditHistoryAction, NewEditHistory } from '../shared/EditHistory';
import { createTestDatabase } from './database-helper';
import { apiRequest, nextResponse, response } from './helpers';

const { sign } = jwt;

function event(): VerifiedBitableRecordChangedEvent {
  return {
    header: {
      event_id: 'event-1',
      event_type: 'drive.file.bitable_record_changed_v1',
      app_id: 'app',
      tenant_key: 'tenant',
      create_time: '1700000000000',
    },
    event: {
      file_type: 'bitable',
      file_token: 'base',
      table_id: 'table',
      revision: 1,
      action_list: [
        {
          action: 'record_edited',
          record_id: 'record',
          before_value: [{ field_id: 'f', field_value: '"old"' }],
          after_value: [{ field_id: 'f', field_value: '"new"' }],
        },
        {
          action: 'record_deleted',
          record_id: 'other',
          before_value: [{ field_id: 'f', field_value: '"deleted"' }],
        },
      ] as BitableRecordChangedAction[],
    },
  };
}

test('verified event batches are idempotent and preserve event indexes', async () => {
  const rows = new Map<string, NewEditHistory>();
  const database = createTestDatabase(async (url, options) => {
    assert.ok(url instanceof URL);
    assert.ok(options);
    assert.ok(options.headers instanceof Headers);
    assert.ok(isString(options.body));
    assert.equal(
      url.searchParams.get('on_conflict'),
      'appId,tenantKey,eventId,eventIndex',
    );
    const prefer = options.headers.get('Prefer');
    assert.ok(prefer);
    assert.match(prefer, /resolution=ignore-duplicates/);
    for (const row of JSON.parse(options.body) as NewEditHistory[]) {
      const key = [row.appId, row.tenantKey, row.eventId, row.eventIndex].join(
        ':',
      );
      if (!rows.has(key)) rows.set(key, row);
    }

    return new Response(null, { status: 204 });
  });
  const history = new BitableHistory(database);
  const insert = (entries: NewEditHistory[]) => history.insert(entries);

  await handleBitableRecordChanged(event(), insert);
  await handleBitableRecordChanged(event(), insert);
  assert.equal(rows.size, 2);
  assert.deepEqual(
    [...rows.values()].map(row => row.eventIndex),
    [0, 1],
  );
  assert.equal([...rows.values()][0].beforeFields[0].field_value, 'old');
  const invalid = event();
  invalid.header.event_id = 'invalid-event';
  invalid.event.action_list![1].record_id = '';
  await handleBitableRecordChanged(invalid, insert);
  assert.equal(rows.size, 3);
  assert.equal(rows.has('app:tenant:invalid-event:0'), true);
  assert.equal(rows.has('app:tenant:invalid-event:1'), false);
});

test('history filters and pagination propagate database failures', async () => {
  let url: URL | undefined;
  let fail = false;
  const history = new BitableHistory(
    createTestDatabase(async input => {
      assert.ok(input instanceof URL);
      url = input;
      if (fail) return Response.json({ message: 'denied' }, { status: 403 });

      return Response.json([], { headers: { 'Content-Range': '*/0' } });
    }),
  );
  const query = {
    fileToken: 'base',
    tableId: 'table',
    recordId: 'record',
    action: 'record_edited' as const,
    createdAfter: 123,
    pageIndex: 2,
    pageSize: 5,
  };
  assert.deepEqual(await history.query(query), { pageData: [], totalCount: 0 });
  assert.equal(url?.searchParams.get('action'), 'eq.record_edited');
  assert.equal(url?.searchParams.get('createdAt'), 'gt.123');
  assert.equal(url?.searchParams.get('offset'), '5');
  assert.equal(url?.searchParams.get('limit'), '5');

  await history.query({ ...query, pageIndex: 1, pageSize: 101 });
  assert.equal(url?.searchParams.get('offset'), '0');
  assert.equal(url?.searchParams.get('limit'), '101');
  fail = true;
  await assert.rejects(history.query(query), /denied/);
});

test('database validates history filters passed through by BitableHistory', async () => {
  let url: URL | undefined;
  const history = new BitableHistory(
    createTestDatabase(async input => {
      assert.ok(input instanceof URL);
      url = input;

      return Response.json({ message: 'invalid action' }, { status: 400 });
    }),
  );
  await assert.rejects(
    history.query({
      fileToken: 'base',
      tableId: 'table',
      recordId: 'record',
      action: 'invalid' as EditHistoryAction,
    }),
    /invalid action/,
  );
  assert.equal(url?.searchParams.get('action'), 'eq.invalid');
});

test('Lark JSON values are compared by field ID and only changes are stored', async () => {
  const payload = event();
  payload.event.action_list![0].before_value = [
    { field_id: 'same', field_value: '{"a":1,"b":[2,3]}' },
    { field_id: 'modified', field_value: '[{"text":"old"}]' },
    { field_id: 'removed', field_value: 'null' },
  ];
  payload.event.action_list![0].after_value = [
    { field_id: 'same', field_value: '{ "b": [2,3], "a": 1 }' },
    { field_id: 'modified', field_value: '[{"text":"new"}]' },
    { field_id: 'added', field_value: 'null' },
  ];
  let written: NewEditHistory[] = [];
  const count = await handleBitableRecordChanged(
    payload,
    async entries => {
      written = entries;
    },
    async (fileToken, tableId) => {
      assert.equal(fileToken, 'base');
      assert.equal(tableId, 'table');

      return new Map([
        ['modified', 'Title'],
        ['removed', 'Removed'],
        ['added', 'Added'],
      ]);
    },
  );
  assert.equal(count, 2);
  assert.deepEqual(written[0].beforeFields, [
    {
      field_id: 'modified',
      field_name: 'Title',
      field_value: [{ text: 'old' }],
    },
    { field_id: 'removed', field_name: 'Removed', field_value: null },
  ]);
  assert.deepEqual(written[0].afterFields, [
    {
      field_id: 'modified',
      field_name: 'Title',
      field_value: [{ text: 'new' }],
    },
    { field_id: 'added', field_name: 'Added', field_value: null },
  ]);
});

test('unchanged actions are skipped without changing later event indexes', async () => {
  const payload = event();
  payload.event.action_list![0].before_value = [
    { field_id: 'same', field_value: '{"a":1,"b":2}' },
  ];
  payload.event.action_list![0].after_value = [
    { field_id: 'same', field_value: '{"b":2,"a":1}' },
  ];
  let written: NewEditHistory[] = [];
  assert.equal(
    await handleBitableRecordChanged(payload, async entries => {
      written = entries;
    }),
    1,
  );
  assert.deepEqual(
    written.map(entry => entry.eventIndex),
    [1],
  );

  payload.event.action_list!.pop();
  assert.equal(
    await handleBitableRecordChanged(
      payload,
      async () => assert.fail('Unexpected write'),
      async () => assert.fail('Unexpected field lookup'),
    ),
    0,
  );
});

test('empty record additions and deletions remain in the audit history', async () => {
  const payload = event();
  payload.event.action_list = [
    { action: 'record_added', record_id: 'added' },
    { action: 'record_edited', record_id: 'unchanged' },
    { action: 'record_deleted', record_id: 'deleted' },
  ];
  let written: NewEditHistory[] = [];
  assert.equal(
    await handleBitableRecordChanged(
      payload,
      async entries => {
        written = entries;
      },
      async () => assert.fail('Unexpected field lookup'),
    ),
    2,
  );
  assert.deepEqual(
    written.map(({ eventIndex, action, beforeFields, afterFields }) => ({
      eventIndex,
      action,
      beforeFields,
      afterFields,
    })),
    [
      {
        eventIndex: 0,
        action: 'record_added',
        beforeFields: [],
        afterFields: [],
      },
      {
        eventIndex: 2,
        action: 'record_deleted',
        beforeFields: [],
        afterFields: [],
      },
    ],
  );
});

test('invalid field JSON and name lookup errors do not write partial batches', async () => {
  const payload = event();
  payload.event.action_list![1].before_value![0].field_value = '{invalid';
  await assert.rejects(
    () =>
      handleBitableRecordChanged(payload, async () =>
        assert.fail('Unexpected write'),
      ),
    SyntaxError,
  );
  await assert.rejects(
    () =>
      handleBitableRecordChanged(
        event(),
        async () => assert.fail('Unexpected write'),
        async () => {
          throw new Error('lookup failed');
        },
      ),
    /lookup failed/,
  );
});

test('duplicate event fields are skipped instead of failing the batch', async () => {
  const payload = event();
  payload.event.action_list![0].before_value = [
    { field_id: 'duplicate', field_value: '"first"' },
    { field_id: 'duplicate', field_value: '"ignored"' },
  ];
  payload.event.action_list![0].after_value = [
    { field_id: 'duplicate', field_value: '"changed"' },
    { field_id: 'duplicate', field_value: '"ignored"' },
  ];
  let written: NewEditHistory[] = [];

  await handleBitableRecordChanged(payload, async entries => {
    written = entries;
  });
  assert.deepEqual(written[0].beforeFields, [
    { field_id: 'duplicate', field_value: 'first' },
  ]);
  assert.deepEqual(written[0].afterFields, [
    { field_id: 'duplicate', field_value: 'changed' },
  ]);
});

test('history rejects missing configuration and invalid authentication', async () => {
  const oldSecret = process.env.JWT_SECRET;
  const oldConfig = process.env.BITABLE_DATABASE_CONFIG;
  process.env.JWT_SECRET = 'test-secret';
  delete process.env.BITABLE_DATABASE_CONFIG;
  try {
    const request = apiRequest({
      method: 'GET',
      url: '/api/Lark/bitable/edit-history?tableId=table&recordId=record',
      headers: {
        authorization: `Bearer ${sign({ sub: 'user' }, 'test-secret')}`,
      },
      cookies: {},
      query: { tableId: 'table', recordId: 'record' },
    });
    const denied = response();
    await editHistoryHandler(request, nextResponse(denied));
    assert.equal(denied.statusCode, 403);
    request.headers.authorization = `Bearer ${sign({ sub: 'user' }, 'wrong')}`;
    request.headers.cookie = `token=${sign({ sub: 'user' }, 'test-secret')}`;
    const cookieFirst = response();
    await editHistoryHandler(request, nextResponse(cookieFirst));
    assert.equal(cookieFirst.statusCode, 403);
    delete request.headers.cookie;
    const invalid = response();
    await editHistoryHandler(request, nextResponse(invalid));
    assert.equal(invalid.statusCode, 401);
  } finally {
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
    if (oldConfig === undefined) delete process.env.BITABLE_DATABASE_CONFIG;
    else process.env.BITABLE_DATABASE_CONFIG = oldConfig;
  }
});

test('history checks the exact authorized base and record before querying', async () => {
  const keys = [
    'JWT_SECRET',
    'BITABLE_DATABASE_CONFIG',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'DATABASE_PROVIDER',
  ];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  process.env.JWT_SECRET = 'test-secret';
  process.env.SUPABASE_URL = 'https://history-test.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  process.env.DATABASE_PROVIDER = 'supabase';
  process.env.BITABLE_DATABASE_CONFIG = JSON.stringify({
    tables: [{ id: 'table', fileToken: 'base', fields: {} }],
    grants: [
      {
        principalId: 'user',
        tableId: 'table',
        scope: { equal: { id: 'allowed' } },
      },
    ],
  });
  const calls: URL[] = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.pathname.endsWith('/bitable_records')) {
      assert.equal(url.searchParams.get('file_token'), 'eq.base');
      const ids = url.searchParams.getAll('record_id');
      const scope = url.searchParams.get('or');

      return Response.json(
        scope === '(and(record_id.eq."allowed"))' &&
          ids.includes('eq.allowed') &&
          ids.every(id => id === 'eq.allowed')
          ? [{ record_id: 'allowed', fields: {}, metadata: {} }]
          : [],
      );
    }
    assert.equal(url.searchParams.get('fileToken'), 'eq.base');
    assert.equal(url.searchParams.get('recordId'), 'eq.allowed');
    assert.equal(
      url.searchParams.get('order'),
      'createdAt.desc,eventId.desc,eventIndex.desc,id.desc',
    );

    return Response.json([], { headers: { 'Content-Range': '*/0' } });
  };
  const request = apiRequest({
    method: 'GET',
    url: '/api/Lark/bitable/edit-history?tableId=table&recordId=other',
    headers: {
      authorization: `Bearer ${sign({ sub: 'user' }, 'test-secret')}`,
    },
    cookies: {},
    query: { tableId: 'table', recordId: 'other' },
  });
  try {
    const denied = response();
    await editHistoryHandler(request, nextResponse(denied));
    assert.equal(denied.statusCode, 404);
    assert.equal(calls.length, 1);
    request.url =
      '/api/Lark/bitable/edit-history?tableId=table&recordId=allowed';
    const allowed = response();
    await editHistoryHandler(request, nextResponse(allowed));
    assert.equal(allowed.statusCode, 200);
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys)
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
  }
});
