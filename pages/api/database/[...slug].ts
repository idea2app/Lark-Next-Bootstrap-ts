import type { Context, Middleware } from 'koa';
import { isPlainObject, isString } from 'lodash';
import type { DataObject } from 'mobx-restful';
import { createKoaRouter, withKoaRouter } from 'next-ssr-middleware';

import { verifyJWT } from '../../../lib/API';
import {
  createConfiguredDatabaseAccess,
  DatabaseError,
  queryBitableDatabase,
  queryBitableRecord,
} from '../../../lib/BitableQuery';
import type { DatabaseQuery } from '../../../shared/Database';

function objectParameter(value: unknown): DataObject {
  if (value === undefined) return {};
  if (!isString(value)) throw new DatabaseError('Invalid query', 400);

  let result: unknown;
  try {
    result = JSON.parse(value);
  } catch {
    throw new DatabaseError('Invalid query', 400);
  }
  if (!isPlainObject(result)) throw new DatabaseError('Invalid query', 400);

  return result;
}

function queryOf({ query }: Context): DatabaseQuery {
  const filter = objectParameter(query.filter);
  const sort = objectParameter(query.sort);

  const numeric = (value: string | string[] | undefined) => {
    if (value === undefined) return undefined;
    if (!isString(value) || !/^[1-9]\d*$/.test(value))
      throw new DatabaseError('Invalid pagination', 400);

    return Number(value);
  };

  return {
    filter,
    sort,
    page: numeric(query.page),
    size: numeric(query.size),
  };
}

const router = createKoaRouter(import.meta.url);

const configureAuthentication: Middleware = async (context, next) => {
  context.set('Cache-Control', 'private, no-store');
  const { JWT_SECRET, BITABLE_DATABASE_CONFIG } = process.env;
  if (!JWT_SECRET || !BITABLE_DATABASE_CONFIG) {
    context.status = 403;
    context.body = { message: 'Database access is not configured' };

    return;
  }

  context.state.secret = JWT_SECRET;
  await next();
};

const handler: Middleware = async context => {
  const identity: unknown = context.state.user;
  if (!isPlainObject(identity)) {
    context.status = 401;
    context.body = { message: 'Authentication required' };

    return;
  }

  try {
    const access = createConfiguredDatabaseAccess(identity);
    if (!access) {
      context.status = 403;
      context.body = { message: 'Access denied' };

      return;
    }

    const { tableId, recordId } = context.params;

    if (recordId) {
      const record = await queryBitableRecord(tableId, recordId, access);
      if (!record) throw new DatabaseError('Not found', 404);
      context.body = record;

      return;
    }
    context.body = await queryBitableDatabase(
      tableId,
      queryOf(context),
      access,
    );
  } catch (error) {
    if (error instanceof DatabaseError) {
      context.status = error.status;
      context.body = { message: error.message };

      return;
    }
    console.error('Database API failed', error);
    context.status = 500;
    context.body = { message: 'Database request failed' };
  }
};

router
  .get('/:tableId', configureAuthentication, verifyJWT, handler)
  .get('/:tableId/:recordId', configureAuthentication, verifyJWT, handler);

export default withKoaRouter(router);
