import Koa from 'koa';
import { createKoaRouter, withKoaRouter } from 'next-ssr-middleware';
import { z } from 'zod';

import { verifyJWT } from '../../../../lib/API';
import { BitableHistory } from '../../../../lib/BitableHistory';
import {
  createConfiguredDatabaseAccess,
  queryBitableRecord,
} from '../../../../lib/BitableQuery';
import {
  koaErrorHandler,
  privateNoStore,
  verifyZod,
} from '../../../../lib/Koa';
import { editHistoryFilterSchema } from '../../../../shared/EditHistory';

const queryNumber = z
  .string()
  .transform(Number)
  .pipe(z.number().int())
  .optional();

const querySchema = editHistoryFilterSchema.extend({
  createdAfter: queryNumber,
  pageIndex: queryNumber,
  pageSize: queryNumber,
});

const router = createKoaRouter(import.meta.url);

router.get(
  '/',
  koaErrorHandler,
  privateNoStore,
  verifyJWT,
  verifyZod(
    querySchema,
    context => context.query,
    async (context, filter) => {
      const access = createConfiguredDatabaseAccess(
        context.state.user as Record<string, unknown>,
      );
      if (!access) throw Koa.createHttpError(403, 'Access denied');

      const { tableId, recordId } = filter,
        table = access.schema.find(({ id }) => id === tableId);

      if (!table?.fileToken) return context.throw(404, 'Record not found');

      if (!(await access.authorize(access.principal, table)))
        return context.throw(404, 'Record not found');

      if (!(await queryBitableRecord(tableId, recordId, access)))
        return context.throw(404, 'Record not found');

      const history = new BitableHistory(access.database);

      context.body = await history.query({
        ...filter,
        fileToken: table.fileToken,
      });
    },
  ),
);
export default withKoaRouter(router);
