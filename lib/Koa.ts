import Koa, { type Context, type Middleware } from 'koa';
import { z } from 'zod';

import { logFailure } from '../shared/utility';
import { DatabaseError } from './BitableQuery';

export const privateNoStore: Middleware = async (context, next) => {
  context.set('Cache-Control', 'private, no-store');
  await next();
};

export const verifyZod =
  <Schema extends z.ZodType>(
    schema: Schema,
    inputOf: (context: Context) => unknown,
    handle: (context: Context, input: z.output<Schema>) => unknown,
  ): Middleware =>
  async context => {
    const { success, data } = schema.safeParse(inputOf(context));

    if (success) await handle(context, data);
    else context.throw(400, 'Invalid request');
  };

export const koaErrorHandler: Middleware = async (context, next) => {
  try {
    await next();
  } catch (error) {
    if (error instanceof DatabaseError) {
      context.status = error.status;
      context.body = { message: error.message };
    } else if (Koa.isHttpError(error)) {
      context.status = error.status;
      context.body = { message: error.message };
    } else {
      logFailure('Koa request failed:', error);
      context.status = 500;
      context.body = { message: 'Internal server error' };
    }
  }
};
