import assert from 'node:assert/strict';

import { BitableHistory } from '../lib/BitableHistory';
import { queryBitableDatabase } from '../lib/BitableQuery';
import {
  checkedDatabaseResult,
  createDatabaseClient,
} from '../lib/DatabaseClient';

const requests: { url: URL; init: RequestInit }[] = [];
let fail = false;

globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname === 'metadata.tencentyun.com')
    return new Response('{}', { status: 404 });
  assert.ok(init);
  requests.push({ url, init });
  if (fail)
    return Response.json({ code: '42501', message: 'denied' }, { status: 403 });

  return new Response('[]', {
    headers: { 'Content-Type': 'application/json', 'Content-Range': '*/0' },
  });
};

async function main() {
  const config = {
    SUPABASE_URL: 'https://supabase.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'supabase-test-key',
    CLOUDBASE_ENV_ID: 'cloudbase-test',
    CLOUDBASE_API_KEY: 'cloudbase-test-key',
  };
  assert.throws(
    () => createDatabaseClient({ ...config, SUPABASE_SERVICE_ROLE_KEY: '' }),
    /Missing supabase/,
  );
  assert.throws(
    () => createDatabaseClient({ ...config, DATABASE_PROVIDER: 'other' }),
    /Invalid database provider/,
  );
  assert.throws(
    () => createDatabaseClient({ ...config, DATABASE_PROVIDER: '' }),
    /Invalid database provider/,
  );
  assert.throws(
    () =>
      createDatabaseClient({
        CLOUDBASE_ENV_ID: config.CLOUDBASE_ENV_ID,
        CLOUDBASE_API_KEY: config.CLOUDBASE_API_KEY,
        SUPABASE_URL: '',
      }),
    /Missing supabase/,
  );
  assert.throws(
    () =>
      createDatabaseClient({
        ...config,
        DATABASE_PROVIDER: 'cloudbase',
        CLOUDBASE_API_KEY: '',
      }),
    /Missing cloudbase/,
  );
  assert.throws(
    () =>
      createDatabaseClient({
        DATABASE_PROVIDER: 'supabase',
        CLOUDBASE_ENV_ID: config.CLOUDBASE_ENV_ID,
        CLOUDBASE_API_KEY: config.CLOUDBASE_API_KEY,
      }),
    /Missing supabase/,
  );

  for (const provider of ['supabase', 'cloudbase'] as const) {
    const database = createDatabaseClient({
      ...config,
      ...(provider === 'cloudbase' && { DATABASE_PROVIDER: 'cloudbase' }),
    });
    const schema = [
      { id: 'table', fileToken: 'base', fields: { owner: 'Owner' } },
    ];
    const result = await queryBitableDatabase(
      'table',
      { page: 2, size: 5, filter: { any: { owner: 'bob' } } },
      {
        database,
        schema,
        principal: { id: 'alice' },
        authorize: () => ({ equal: { owner: 'alice' } }),
      },
    );
    assert.deepEqual(result, { pageData: [], totalCount: 0 });
    const read = requests.at(-1)!;
    assert.equal(
      read.url.hostname,
      provider === 'supabase'
        ? 'supabase.invalid'
        : 'cloudbase-test.api.tcloudbasegateway.com',
    );
    assert.equal(
      new Headers(read.init.headers).get('authorization'),
      `Bearer ${provider === 'supabase' ? config.SUPABASE_SERVICE_ROLE_KEY : config.CLOUDBASE_API_KEY}`,
    );
    assert.equal(read.url.searchParams.get('offset'), '5');
    assert.equal(read.url.searchParams.get('limit'), '5');
    assert.equal(
      read.url.searchParams.get('or'),
      '(and(search->>owner.eq."alice",or(search->>owner.ilike."%bob%")))',
    );
    assert.match(
      new Headers(read.init.headers).get('prefer') || '',
      /count=exact/,
    );

    await new BitableHistory(database).insert([
      {
        eventId: 'event',
        eventIndex: 0,
        action: 'record_deleted',
        appId: 'app',
        tenantKey: 'tenant',
        fileToken: 'base',
        tableId: 'table',
        recordId: 'record',
        revision: 1,
        operator: null,
        beforeFields: [],
        afterFields: [],
        createdAt: 1,
      },
    ]);
    const write = requests.at(-1)!;
    assert.equal(
      write.url.searchParams.get('on_conflict'),
      'appId,tenantKey,eventId,eventIndex',
    );
    assert.match(
      new Headers(write.init.headers).get('prefer') || '',
      /resolution=ignore-duplicates/,
    );
    checkedDatabaseResult(await database.rpc('sync_bitable_record', { p: 1 }));
    assert.match(requests.at(-1)!.url.pathname, /\/rpc\/sync_bitable_record$/);

    fail = true;
    await assert.rejects(
      async () =>
        checkedDatabaseResult(
          await database.from('bitable_records').select('*'),
        ),
      /PostgreSQL request failed \(403\)/,
    );
    fail = false;
  }

  const defaultCloudbase = createDatabaseClient({
    CLOUDBASE_ENV_ID: config.CLOUDBASE_ENV_ID,
    CLOUDBASE_API_KEY: config.CLOUDBASE_API_KEY,
  });
  checkedDatabaseResult(
    await defaultCloudbase.from('bitable_records').select('*'),
  );
  assert.equal(
    requests.at(-1)!.url.hostname,
    'cloudbase-test.api.tcloudbasegateway.com',
  );
}

main().then(
  () => process.exit(0),
  error => {
    console.error(error);
    process.exit(1);
  },
);
