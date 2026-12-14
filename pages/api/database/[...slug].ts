import type { Context } from 'koa';
import { createKoaRouter, withKoaRouter } from 'next-ssr-middleware';
import { z } from 'zod';

import { verifyJWT } from '../../../lib/API';
import {
  createConfiguredDatabaseAccess,
  queryBitableDatabase,
  queryBitableRecord,
} from '../../../lib/BitableQuery';
import { koaErrorHandler, privateNoStore, verifyZod } from '../../../lib/Koa';
import {
  databaseFilterSchema,
  databaseQuerySchema,
  databaseSortSchema,
} from '../../../shared/Database';

const queryNumber = z
  .string()
  .transform(Number)
  .pipe(z.number().int())
  .optional();

const listSchema = databaseQuerySchema.extend({
  tableId: z.string().min(1),
  filter: databaseFilterSchema,
  sort: databaseSortSchema,
  page: queryNumber,
  size: queryNumber,
});

const recordSchema = z.object({
  tableId: z.string().min(1),
  recordId: z.string().min(1),
});

const router = createKoaRouter(import.meta.url);

function accessOf(context: Context) {
  const { user } = context.state,
    access = createConfiguredDatabaseAccess(user);
  if (!access) return context.throw(403, 'Access denied');

  return access;
}

router
  .get(
    '/:tableId',
    koaErrorHandler,
    privateNoStore,
    verifyJWT,
    verifyZod(
      listSchema,
      ({ params, query }) => ({ ...params, ...query }),
      async (context, { tableId, filter, sort, page, size }) => {
        context.body = await queryBitableDatabase(
          tableId,
          { filter, sort, page, size },
          accessOf(context),
        );
      },
    ),
  )
  .get(
    '/:tableId/:recordId',
    koaErrorHandler,
    privateNoStore,
    verifyJWT,
    verifyZod(
      recordSchema,
      ({ params }) => params,
      async (context, { tableId, recordId }) => {
        const record = await queryBitableRecord(
          tableId,
          recordId,
          accessOf(context),
        );
        if (record) context.body = record;
        else context.throw(404, 'Not found');
      },
    ),
  );
export default withKoaRouter(router);
