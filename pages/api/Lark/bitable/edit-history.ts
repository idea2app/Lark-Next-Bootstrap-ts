import type { Context, Middleware } from 'koa';
import { isPlainObject, isString } from 'lodash';
import { createKoaRouter, withKoaRouter } from 'next-ssr-middleware';

import { verifyJWT } from '../../../../lib/API';
import { BitableHistory } from '../../../../lib/BitableHistory';
import {
  createConfiguredDatabaseAccess,
  DatabaseError,
  queryBitableRecord,
} from '../../../../lib/BitableQuery';
import type { EditHistoryFilter } from '../../../../shared/EditHistory';
import { isNonEmptyString } from '../../../../shared/utility';

function positiveInteger(value: unknown, fallback: number, maximum: number) {
  if (value === undefined) return fallback;
  if (!isString(value) || !/^[1-9]\d*$/.test(value))
    throw new TypeError('Invalid pagination');

  const result = Number(value);
  if (!Number.isSafeInteger(result) || result > maximum)
    throw new TypeError('Invalid pagination');

  return result;
}

function parseFilter({
  tableId,
  recordId,
  action,
  createdAfter,
  pageIndex,
  pageSize,
}: Context['query']): EditHistoryFilter {
  if (!isNonEmptyString(tableId) || !isNonEmptyString(recordId))
    throw new TypeError('tableId and recordId are required');

  if (
    action !== undefined &&
    action !== 'record_added' &&
    action !== 'record_edited' &&
    action !== 'record_deleted'
  )
    throw new TypeError('Invalid action');

  let after: number | undefined;
  if (createdAfter !== undefined) {
    if (!isString(createdAfter) || !/^\d+$/.test(createdAfter))
      throw new TypeError('Invalid createdAfter');

    after = Number(createdAfter);
    if (!Number.isSafeInteger(after))
      throw new TypeError('Invalid createdAfter');
  }

  return {
    tableId,
    recordId,
    ...(action && { action }),
    ...(after !== undefined && { createdAfter: after }),
    pageIndex: positiveInteger(pageIndex, 1, 1000000),
    pageSize: positiveInteger(pageSize, 20, 100),
  };
}

const router = createKoaRouter(import.meta.url);

const configureAuthentication: Middleware = async (context, next) => {
  context.set('Cache-Control', 'no-store');

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    context.status = 503;
    context.body = { message: 'Authentication unavailable' };

    return;
  }

  context.state.secret = secret;
  await next();
};

const handleRequest: Middleware = async context => {
  const identity: unknown = context.state.user;
  if (!isPlainObject(identity)) {
    context.status = 401;
    context.body = { message: 'Invalid authentication' };

    return;
  }

  let filter: EditHistoryFilter;
  try {
    filter = parseFilter(context.query);
  } catch {
    context.status = 400;
    context.body = { message: 'Invalid history query' };

    return;
  }

  try {
    const access = createConfiguredDatabaseAccess(identity);
    if (!access) {
      context.status = 403;
      context.body = { message: 'Access denied' };

      return;
    }

    const { tableId, recordId } = filter,
      matches = access.schema.filter(table => table.id === tableId);
    if (matches.length !== 1 || !matches[0].fileToken) {
      context.status = 404;
      context.body = { message: 'Record not found' };

      return;
    }

    if (!(await queryBitableRecord(tableId, recordId, access))) {
      context.status = 404;
      context.body = { message: 'Record not found' };

      return;
    }

    const history = new BitableHistory(access.database);
    context.status = 200;
    context.body = await history.query({
      ...filter,
      fileToken: matches[0].fileToken,
    });
  } catch (error) {
    if (
      error instanceof DatabaseError &&
      (error.status === 403 || error.status === 404)
    ) {
      context.status = 404;
      context.body = { message: 'Record not found' };

      return;
    }

    console.error('Edit history request failed', error);
    context.status = 500;
    context.body = { message: 'History request failed' };
  }
};

router.get('/', configureAuthentication, verifyJWT, handleRequest);

export default withKoaRouter(router);
