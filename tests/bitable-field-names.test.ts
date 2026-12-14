import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Context, HTTPClient } from 'koajax';

import { getBitableFieldNames } from '../lib/Lark';

test('field name lookup follows all Lark pagination tokens', async () => {
  const client = new HTTPClient();
  const tokens: (string | null)[] = [];

  client.use(({ request, response }: Context) => {
    const url = new URL(request.path, 'https://example.test/');
    const token = url.searchParams.get('page_token');

    tokens.push(token);
    response.status = 200;
    response.body = {
      code: 0,
      data: token
        ? {
            items: [{ field_id: 'field-2', field_name: 'Second' }],
            has_more: false,
          }
        : {
            items: [
              { field_id: 'field-1', field_name: 'First' },
              { field_id: 'field-1', field_name: 'Duplicate' },
            ],
            has_more: true,
            page_token: 'next',
          },
    };
  });

  const names = await getBitableFieldNames(client, 'base', 'table');

  assert.deepEqual(
    [...names],
    [
      ['field-1', 'First'],
      ['field-2', 'Second'],
    ],
  );
  assert.deepEqual(tokens, [null, 'next']);
});
