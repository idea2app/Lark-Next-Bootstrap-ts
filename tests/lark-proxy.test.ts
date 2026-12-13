import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requestAPI } from './helpers';

test('Lark proxy routers preserve methods, paths and request bodies', async () => {
  process.env.JWT_SECRET = 'test-secret';
  process.env.NEXT_PUBLIC_LARK_API_HOST = 'https://example.test';

  const { lark } = await import('../lib/Lark');
  const { default: authHandler } =
    await import('../pages/api/Lark/authen/v1/[...slug]');
  const { default: bitableHandler } =
    await import('../pages/api/Lark/bitable/v1/[...slug]');
  const requests: { method: string; path: string; body: unknown }[] = [];

  lark.getAccessToken = async () => 'test-token';
  lark.client.use(({ request, response }) => {
    assert.ok(request.method);
    requests.push({
      method: request.method,
      path: String(request.path),
      body: request.body,
    });
    response.status = 200;
    response.body = { code: 0 };
  });

  const auth = await requestAPI(
    authHandler,
    '/api/Lark/authen/v1/user_info?test=1',
  );
  const bitable = await requestAPI(
    bitableHandler,
    '/api/Lark/bitable/v1/apps/base/tables',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'test' }),
    },
  );

  assert.equal(auth.statusCode, 200);
  assert.equal(bitable.statusCode, 200);
  assert.equal(requests[0].method, 'GET');
  assert.match(requests[0].path, /authen\/v1\/user_info\?test=1/);
  assert.equal(requests[1].method, 'POST');
  assert.match(requests[1].path, /bitable\/v1\/apps\/base\/tables/);
  assert.deepEqual(requests[1].body, { name: 'test' });
});
