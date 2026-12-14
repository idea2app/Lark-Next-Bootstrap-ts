import { createKoaRouter, withKoaRouter } from 'next-ssr-middleware';

import { safeAPI, verifyJWT } from '../../../../../lib/API';
import { proxyLarkAll } from '../../../../../lib/Lark';

export const config = { api: { bodyParser: false } };

const router = createKoaRouter(import.meta.url);

router.get(
  '/apps/:appToken/tables/:tableId/records',
  safeAPI,
  (context, next) => {
    const { view_id } = context.query;

    if (typeof view_id !== 'string' || !view_id.trim())
      context.throw(400, 'A view_id is required');

    return next();
  },
  proxyLarkAll,
);

router
  .get('/{*path}', safeAPI, proxyLarkAll)
  .all('/{*path}', safeAPI, verifyJWT, proxyLarkAll);

export default withKoaRouter(router);
