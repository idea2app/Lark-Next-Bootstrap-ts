import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Context, HTTPClient } from 'koajax';

import { ServerDatabase } from '../lib/ServerDatabase';
import { DatabaseTable } from '../models/Database';
import type { DatabaseQuery, DatabaseRecord } from '../shared/Database';

interface ExampleRecord {
  id: string;
  name: string;
}

class ExampleModel extends DatabaseTable<ExampleRecord>() {
  client = new HTTPClient();

  constructor() {
    super('example-base', 'example-table');
  }
}

const record: DatabaseRecord = {
  id: 'record-1',
  record_id: 'record-1',
  created_time: 1,
  created_by: {
    id: 'user',
    name: 'User',
    en_name: 'User',
    email: '',
    enterprise_email: '',
    avatar_url: '',
  },
  fields: { name: 'Example' },
};

test('server model reads through the supplied query layer and retains the Lark endpoint', async () => {
  const calls: { table: string; query?: DatabaseQuery; id?: string }[] = [];
  const ServerModel = ServerDatabase<ExampleRecord>()(ExampleModel, {
    async list(table, query) {
      calls.push({ table, query });

      return { pageData: [record], totalCount: 1 };
    },
    async get(table, id) {
      calls.push({ table, id });

      return record;
    },
  });
  const model = new ServerModel();
  let write: { method?: string; path: string; body?: unknown } | undefined;

  model.client.use(({ request, response }: Context) => {
    write = {
      method: request.method,
      path: String(request.path),
      body: request.body,
    };
    response.status = 200;
    response.body = { code: 0, data: { record } };
  });

  const list = await model.getList({ name: 'Example' }, 1, 10);
  const item = await model.getOne('record-1');
  await model.updateOne({ name: 'Updated' }, 'record-1');

  assert.equal(list[0].name, 'Example');
  assert.equal(item.id, 'record-1');
  assert.equal(
    model.baseURI,
    'bitable/v1/apps/example-base/tables/example-table/records',
  );
  assert.deepEqual(write, {
    method: 'PUT',
    path: 'bitable/v1/apps/example-base/tables/example-table/records/record-1',
    body: { fields: { name: 'Updated' } },
  });
  assert.deepEqual(calls, [
    {
      table: 'example-table',
      query: {
        filter: { all: { name: 'Example' } },
        sort: {},
        page: 1,
        size: 10,
      },
    },
    { table: 'example-table', id: 'record-1' },
  ]);
});
