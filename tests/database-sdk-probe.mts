import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

import lodash from 'lodash';

const { isObject } = lodash;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);

    return resolved.url.startsWith('file:') && resolved.url.endsWith('.ts')
      ? { ...resolved, format: 'commonjs' }
      : resolved;
  },
});

const isDatabaseModule = (
  value: unknown,
): value is typeof import('../lib/DatabaseClient') =>
  isObject(value) &&
  'checkedDatabaseResult' in value &&
  typeof value.checkedDatabaseResult === 'function' &&
  'createDatabaseClient' in value &&
  typeof value.createDatabaseClient === 'function' &&
  'compatibleDatabase' in value &&
  typeof value.compatibleDatabase === 'function';

const namespace = await import('../lib/DatabaseClient.ts');
const databaseModule = 'default' in namespace ? namespace.default : namespace;
if (!isDatabaseModule(databaseModule))
  throw new TypeError('Invalid database module');

const { checkedDatabaseResult, createDatabaseClient } = databaseModule;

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
  const result = checkedDatabaseResult(
    await database
      .from('bitable_records')
      .select('record_id,fields,metadata', { count: 'exact' })
      .eq('table_id', 'table')
      .eq('file_token', 'base')
      .eq('deleted', false)
      .or('and(search->>owner.eq."alice",or(search->>owner.ilike."%bob%"))')
      .order('record_id', { ascending: true })
      .range(5, 9),
  );
  assert.deepEqual(result.data, []);
  assert.equal(result.count, 0);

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

  const history = await database.from('edit_history').upsert(
    [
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
    ],
    {
      onConflict: 'appId,tenantKey,eventId,eventIndex',
      ignoreDuplicates: true,
    },
  );
  checkedDatabaseResult(history);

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
      checkedDatabaseResult(await database.from('bitable_records').select('*')),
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

process.exit(0);
