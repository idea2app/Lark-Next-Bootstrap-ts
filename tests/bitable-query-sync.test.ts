import assert from 'node:assert/strict';
import { test } from 'node:test';

import jwt from 'jsonwebtoken';
import Koa from 'koa';
import { type Context, HTTPClient } from 'koajax';
import { isString } from 'lodash';

import { verifyJWT } from '../lib/API';
import {
  createConfiguredDatabaseAccess,
  type DatabaseAccess,
  queryBitableDatabase,
  queryBitableRecord,
} from '../lib/BitableQuery';
import {
  BitableSynchronizer,
  createLarkRecordReader,
} from '../lib/BitableSync';
import { createServerDatabaseReader } from '../lib/ServerDatabase';
import databaseHandler from '../pages/api/database/[...slug]';
import { createTestDatabase } from './database-helper';
import { requestAPI } from './helpers';

const { sign } = jwt;

const schema = [
  { id: 'table1', fileToken: 'base1', fields: { owner: 'Owner' } },
];

test('configuration and authorization fail closed', async () => {
  const previous = process.env.BITABLE_DATABASE_CONFIG;
  delete process.env.BITABLE_DATABASE_CONFIG;
  try {
    assert.equal(createConfiguredDatabaseAccess({ sub: 'alice' }), null);
  } finally {
    if (previous !== undefined) process.env.BITABLE_DATABASE_CONFIG = previous;
  }
  let calls = 0;
  const database = createTestDatabase(async () => {
    calls++;
    throw new Error('unexpected network access');
  });
  const access: DatabaseAccess = {
    database,
    schema,
    principal: { id: 'alice' },
    authorize: () => null,
  };
  await assert.rejects(queryBitableRecord('table1', 'record1', access), {
    status: 403,
  });
  access.authorize = () => ({ equal: {} });
  await assert.rejects(queryBitableDatabase('table1', {}, access), {
    status: 403,
  });
  assert.equal(calls, 0);
});

test('authorized scope remains mandatory for list and single record queries', async () => {
  const calls: { url: URL; options: RequestInit }[] = [];
  const database = createTestDatabase(async (url, options) => {
    assert.ok(url instanceof URL);
    assert.ok(options);
    calls.push({ url, options });

    return new Response('[]', {
      status: 200,
      headers: { 'Content-Range': '*/0' },
    });
  });
  const access = {
    database,
    schema,
    principal: { id: 'alice' },
    authorize: () => ({ equal: { owner: 'alice' } }),
  };
  assert.deepEqual(
    await queryBitableDatabase(
      'table1',
      { filter: { equal: { owner: 'bob' } } },
      access,
    ),
    { pageData: [], totalCount: 0 },
  );
  assert.equal(await queryBitableRecord('table1', 'record1', access), null);
  for (const { url, options } of calls) {
    assert.equal(url.searchParams.get('file_token'), 'eq.base1');
    assert.equal(url.searchParams.get('table_id'), 'eq.table1');
    assert.equal(url.searchParams.get('deleted'), 'eq.false');
    assert.equal(
      url.searchParams.get('or'),
      '(and(search->>owner.eq."alice"))',
    );
    assert.equal(
      new Headers(options.headers).get('Authorization'),
      'Bearer secret',
    );
  }
  assert.deepEqual(calls[0].url.searchParams.getAll('search->>owner'), [
    'eq.bob',
  ]);
  assert.equal(calls[1].url.searchParams.get('record_id'), 'eq.record1');
});

test('authorization remains conjunctive with any filters', async () => {
  let url: URL | undefined;
  const database = createTestDatabase(async input => {
    assert.ok(input instanceof URL);
    url = input;

    return new Response('[]', { headers: { 'Content-Range': '*/0' } });
  });
  await queryBitableDatabase(
    'table1',
    { filter: { any: { owner: ['bob', 'carol'] } } },
    {
      database,
      schema,
      principal: { id: 'alice' },
      authorize: () => ({ equal: { owner: 'alice' } }),
    },
  );
  assert.equal(
    url?.searchParams.get('or'),
    '(and(search->>owner.eq."alice",or(search->>owner.ilike."%bob%",search->>owner.ilike."%carol%")))',
  );
});

test('authorization cannot be replaced by same-field filters and quotes special values', async () => {
  const requests: URL[] = [];
  const owner = 'a,"\\).or(record_id.eq.attacker';
  const database = createTestDatabase(async url => {
    assert.ok(url instanceof URL);
    requests.push(url);

    return new Response('[]', { headers: { 'Content-Range': '*/0' } });
  });
  const access: DatabaseAccess = {
    database,
    schema,
    principal: { id: 'alice' },
    authorize: () => ({ equal: { owner, id: 'record,1' } }),
  };
  await queryBitableDatabase(
    'table1',
    { filter: { equal: { owner: 'attacker', id: 'record2' } } },
    access,
  );
  await queryBitableRecord('table1', 'record2', access);
  for (const request of requests) {
    assert.equal(
      request.searchParams.get('or'),
      '(and(search->>owner.eq."a,\\"\\\\).or(record_id.eq.attacker",record_id.eq."record,1"))',
    );
    assert.equal(request.searchParams.get('record_id'), 'eq.record2');
  }
  assert.equal(requests[0].searchParams.get('search->>owner'), 'eq.attacker');
  assert.equal(requests[1].searchParams.has('search->>owner'), false);
  access.authorize = () => ({ equal: { owner: 'alice\n,record_id.eq.x' } });
  await assert.rejects(queryBitableRecord('table1', 'record2', access), {
    status: 403,
  });
  assert.equal(requests.length, 2);
});

test('configured grants bind a verified principal to one table', async () => {
  const keys = [
    'BITABLE_DATABASE_CONFIG',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'DATABASE_PROVIDER',
  ];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.SUPABASE_URL = 'https://test.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'secret';
  delete process.env.DATABASE_PROVIDER;
  process.env.BITABLE_DATABASE_CONFIG = JSON.stringify({
    tables: schema,
    grants: [
      {
        principalId: 'alice',
        tableId: 'table1',
        scope: { equal: { owner: 'alice' } },
      },
    ],
  });
  try {
    const alice = createConfiguredDatabaseAccess({ sub: 'alice' });
    const bob = createConfiguredDatabaseAccess({ sub: 'bob' });
    assert.ok(alice);
    assert.ok(bob);
    assert.deepEqual(await alice.authorize(alice.principal, schema[0]), {
      equal: { owner: 'alice' },
    });
    assert.equal(await bob.authorize(bob.principal, schema[0]), null);
    assert.equal(createConfiguredDatabaseAccess({}), null);
  } finally {
    for (const key of keys)
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
  }
});

test('database API rejects invalid JWT before resolving access', async () => {
  const secret = process.env.JWT_SECRET;
  const config = process.env.BITABLE_DATABASE_CONFIG;
  process.env.JWT_SECRET = 'server-secret';
  process.env.BITABLE_DATABASE_CONFIG = '{invalid';
  try {
    const result = await requestAPI(databaseHandler, '/api/database/table1', {
      headers: { authorization: `Bearer ${sign({ sub: 'alice' }, 'wrong')}` },
    });
    assert.equal(result.statusCode, 401);
  } finally {
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
    if (config === undefined) delete process.env.BITABLE_DATABASE_CONFIG;
    else process.env.BITABLE_DATABASE_CONFIG = config;
  }
});

test('shared JWT middleware retains its default behavior outside database routes', async () => {
  const app = new Koa();
  app.use(async (context, next) => {
    context.state.secret = 'test-secret';
    await next();
  });
  app.use(verifyJWT);
  app.use(context => {
    context.body = context.state.user;
  });
  const token = sign({ sub: 'alice' }, 'test-secret', { algorithm: 'HS512' });
  const result = await requestAPI(app.callback(), '/', {
    headers: {
      cookie: `token=${token}`,
      authorization: 'Bearer invalid',
    },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.sub, 'alice');
});

test('database Koa routes preserve authorized list and record queries', async () => {
  const keys = [
    'JWT_SECRET',
    'BITABLE_DATABASE_CONFIG',
    'DATABASE_PROVIDER',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  process.env.JWT_SECRET = 'test-secret';
  process.env.BITABLE_DATABASE_CONFIG = JSON.stringify({
    tables: schema,
    grants: [{ principalId: 'alice', tableId: 'table1', scope: { all: true } }],
  });
  process.env.DATABASE_PROVIDER = 'supabase';
  process.env.SUPABASE_URL = 'https://routes.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
  const requests: URL[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'routes.invalid') return originalFetch(input, init);

    requests.push(url);
    const data = url.searchParams.has('record_id')
      ? [{ record_id: 'record', fields: {}, metadata: {} }]
      : [];

    return Response.json(data, { headers: { 'Content-Range': '*/0' } });
  };
  try {
    const headers = {
      authorization: `Bearer ${sign({ sub: 'alice' }, 'test-secret')}`,
    };
    const list = await requestAPI(
      databaseHandler,
      '/api/database/table1?page=2&size=5',
      { headers },
    );
    const record = await requestAPI(
      databaseHandler,
      '/api/database/table1/record',
      { headers },
    );
    assert.equal(list.statusCode, 200);
    assert.deepEqual(list.body, { pageData: [], totalCount: 0 });
    assert.equal(requests[0].searchParams.get('offset'), '5');

    const invalidPage = await requestAPI(
      databaseHandler,
      '/api/database/table1?page=not-a-number',
      { headers },
    );
    assert.equal(invalidPage.statusCode, 400);

    const invalidFilter = await requestAPI(
      databaseHandler,
      '/api/database/table1?filter=%7B%22invalid%22%3A%7B%7D%7D',
      { headers },
    );
    assert.equal(invalidFilter.statusCode, 400);

    const malformedFilter = await requestAPI(
      databaseHandler,
      '/api/database/table1?filter=%7B',
      { headers },
    );
    assert.equal(malformedFilter.statusCode, 400);
    assert.equal(requests.length, 2);
    assert.equal(record.statusCode, 200);
    assert.equal(record.body.id, 'record');
    assert.equal(requests[1].searchParams.get('record_id'), 'eq.record');

    const cookie = `token=${sign({ sub: 'alice' }, 'test-secret')}`;
    const byCookie = await requestAPI(databaseHandler, '/api/database/table1', {
      headers: { cookie },
    });
    assert.equal(byCookie.statusCode, 200);

    const badBearer = await requestAPI(
      databaseHandler,
      '/api/database/table1',
      {
        headers: { cookie, authorization: 'Bearer invalid' },
      },
    );
    assert.equal(badBearer.statusCode, 200);

    const badCookie = await requestAPI(
      databaseHandler,
      '/api/database/table1',
      {
        headers: { ...headers, cookie: 'token=invalid' },
      },
    );
    assert.equal(badCookie.statusCode, 401);

    const wrongAlgorithm = await requestAPI(
      databaseHandler,
      '/api/database/table1',
      {
        headers: {
          authorization: `Bearer ${sign({ sub: 'alice' }, 'test-secret', { algorithm: 'HS512' })}`,
        },
      },
    );
    assert.equal(wrongAlgorithm.statusCode, 200);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys)
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
  }
});

test('ServerDatabase reader binds list and record queries to the same identity', async () => {
  const calls: URL[] = [];
  const row = {
    record_id: 'record1',
    fields: { owner: 'alice' },
    metadata: { created_by: { id: 'alice' }, created_time: 1 },
  };
  const database = createTestDatabase(async url => {
    assert.ok(url instanceof URL);
    const request = url;
    calls.push(request);

    return new Response(JSON.stringify([row]), {
      headers: { 'Content-Range': '0-0/1' },
    });
  });
  const access: DatabaseAccess = {
    database,
    schema,
    principal: { id: 'alice' },
    authorize: principal => ({ equal: { owner: principal.id } }),
  };
  const reader = createServerDatabaseReader(access);
  const list = await reader.list('table1', {});
  const record = await reader.get('table1', 'record1');
  assert.equal(list.pageData[0].record_id, 'record1');
  assert.equal(record.record_id, 'record1');
  assert.equal(list.totalCount, 1);
  assert.equal(calls.length, 2);
  for (const request of calls)
    assert.equal(
      request.searchParams.get('or'),
      '(and(search->>owner.eq."alice"))',
    );
});

interface SyncWrite {
  p_version: number;
  p_deleted: boolean;
  p_fields: Record<string, unknown>;
}

test('sync uses event revisions for duplicate and out-of-order updates and deletes', async () => {
  const writes: SyncWrite[] = [];
  const state: { stored?: SyncWrite } = {};
  const database = createTestDatabase(async (url, options) => {
    assert.ok(url instanceof URL);
    assert.ok(options);
    if (options.method === 'GET') {
      assert.equal(url.pathname, '/rest/v1/bitable_records');

      return new Response(
        JSON.stringify(
          state.stored ? [{ version: state.stored.p_version }] : [],
        ),
      );
    }
    assert.equal(url.pathname, '/rest/v1/rpc/sync_bitable_record');
    assert.ok(isString(options.body));
    const row = JSON.parse(options.body) as SyncWrite;
    writes.push(row);
    // Model the SQL ON CONFLICT version predicate; this is not a PostgreSQL test.
    if (!state.stored || state.stored.p_version < row.p_version)
      state.stored = row;

    return new Response(null, { status: 204 });
  });
  let owner = 'alice';
  let sourceExists = true;
  const synchronizer = new BitableSynchronizer({
    database,
    schema,
    readRecord: async (_table, id) => {
      if (!sourceExists) throw new Error('record deleted');

      return {
        record_id: id,
        created_by: {
          id: 'creator',
          name: 'Creator',
          en_name: 'Creator',
          email: '',
          enterprise_email: '',
          avatar_url: '',
        },
        created_time: 1,
        Owner: owner,
      };
    },
  });
  const change = {
    fileToken: 'base1',
    tableId: 'table1',
    recordId: 'record1',
    version: 9,
    deleted: false,
  };
  await synchronizer.sync(change);
  await synchronizer.sync(change);
  await synchronizer.sync({ ...change, version: 7, deleted: true });
  assert.equal(state.stored?.p_deleted, false);
  await synchronizer.sync({ ...change, version: 10, deleted: true });
  sourceExists = false;
  await synchronizer.sync(change);
  await synchronizer.sync({ ...change, version: 10, deleted: true });
  assert.equal(state.stored?.p_deleted, true);
  assert.equal(state.stored?.p_version, 10);
  owner = 'bob';
  sourceExists = true;
  await synchronizer.sync({ ...change, version: 11 });
  assert.equal(state.stored?.p_deleted, false);
  assert.equal(state.stored?.p_version, 11);
  assert.deepEqual(state.stored?.p_fields, { owner: 'bob' });
  assert.deepEqual(writes[0].p_fields, { owner: 'alice' });
  assert.deepEqual(writes[2].p_fields, {});
});

test('same-revision actions are folded to the final action per record', async () => {
  const writes: SyncWrite[] = [];
  let reads = 0;
  const database = createTestDatabase(async (_url, options) => {
    assert.ok(options);
    assert.ok(isString(options.body));
    writes.push(JSON.parse(options.body) as SyncWrite);

    return new Response(null, { status: 204 });
  });
  const synchronizer = new BitableSynchronizer({
    database,
    schema,
    readRecord: async () => {
      reads++;
      throw new Error('A final deletion must not read the record');
    },
  });
  await synchronizer.syncEvent({
    event: {
      file_token: 'base1',
      table_id: 'table1',
      revision: 12,
      action_list: [
        { record_id: 'record1', action: 'record_edited' },
        { record_id: 'record1', action: 'record_deleted' },
      ],
    },
  });
  assert.equal(reads, 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].p_deleted, true);
  assert.equal(writes[0].p_version, 12);
});

test('standard Lark record reader requests automatic fields and propagates errors', async () => {
  let path: string | undefined;
  let success = true;
  let tokens = 0;
  const client = new HTTPClient();
  client.use(({ request, response }: Context) => {
    path = String(request.path);
    response.status = 200;
    response.body = success
      ? {
          code: 0,
          data: { record: { record_id: 'record1', fields: {} } },
        }
      : { code: 1254043 };
  });
  const reader = createLarkRecordReader({
    async getAccessToken() {
      tokens++;

      return 'token';
    },
    client,
  });
  assert.equal((await reader(schema[0], 'record1')).record_id, 'record1');
  const request = new URL(path!, 'https://lark.test');
  assert.equal(
    request.pathname,
    '/bitable/v1/apps/base1/tables/table1/records/record1',
  );
  assert.equal(request.searchParams.get('automatic_fields'), 'true');
  assert.equal(request.searchParams.get('text_field_as_array'), 'false');
  success = false;
  await assert.rejects(reader(schema[0], 'record1'));
  assert.equal(tokens, 2);
});
