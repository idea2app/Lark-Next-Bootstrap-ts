import { type JwtPayload, verify } from 'jsonwebtoken';
import type { NextApiHandler, NextApiRequest } from 'next';

import {
  createConfiguredDatabaseAccess,
  type DatabaseAccess,
  DatabaseError,
  queryBitableDatabase,
  queryBitableRecord,
} from '../../../lib/BitableQuery';
import type { DatabaseQuery } from '../../../shared/Database';

export interface DatabaseHandlerOptions {
  jwtSecret: string;
  createAccess: (
    claims: JwtPayload,
  ) => DatabaseAccess | null | Promise<DatabaseAccess | null>;
}

function tokenOf(request: NextApiRequest) {
  const { authorization } = request.headers;
  if (authorization) return /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];

  return request.cookies.token;
}

function objectParameter(value: unknown) {
  if (value === undefined) return {};
  if (typeof value !== 'string') throw new DatabaseError('Invalid query', 400);
  let result: unknown;
  try {
    result = JSON.parse(value);
  } catch {
    throw new DatabaseError('Invalid query', 400);
  }
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new DatabaseError('Invalid query', 400);

  return result;
}

function queryOf(request: NextApiRequest): DatabaseQuery {
  const filter = objectParameter(request.query.filter);
  const sort = objectParameter(request.query.sort);
  const numeric = (value: string | string[] | undefined) => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
      throw new DatabaseError('Invalid pagination', 400);

    return Number(value);
  };

  return {
    filter,
    sort,
    page: numeric(request.query.page),
    size: numeric(request.query.size),
  };
}

export function createDatabaseHandler({
  jwtSecret,
  createAccess,
}: DatabaseHandlerOptions): NextApiHandler {
  if (!jwtSecret) throw new TypeError('JWT secret is required');

  return async (request, response) => {
    response.setHeader('Cache-Control', 'private, no-store');
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');

      return response.status(405).end();
    }
    let claims: string | JwtPayload;
    try {
      const token = tokenOf(request);
      if (!token) throw new Error('Missing token');
      claims = verify(token, jwtSecret, { algorithms: ['HS256'] });
      if (typeof claims === 'string') throw new Error('Invalid claims');
    } catch {
      return response.status(401).json({ message: 'Authentication required' });
    }
    try {
      const access = await createAccess(claims);
      if (!access)
        return response.status(403).json({ message: 'Access denied' });
      const { slug } = request.query;
      if (
        !Array.isArray(slug) ||
        slug.length < 1 ||
        slug.length > 2 ||
        slug.some(part => !part)
      )
        throw new DatabaseError('Not found', 404);
      if (slug.length === 2) {
        const record = await queryBitableRecord(slug[0], slug[1], access);
        if (!record) throw new DatabaseError('Not found', 404);

        return response.status(200).json(record);
      }

      return response
        .status(200)
        .json(await queryBitableDatabase(slug[0], queryOf(request), access));
    } catch (error) {
      if (error instanceof DatabaseError)
        return response.status(error.status).json({ message: error.message });
      console.error('Database API failed', error);

      return response.status(500).json({ message: 'Database request failed' });
    }
  };
}

const handler: NextApiHandler = (request, response) => {
  const { JWT_SECRET, BITABLE_DATABASE_CONFIG } = process.env;
  if (!JWT_SECRET || !BITABLE_DATABASE_CONFIG) {
    response.setHeader('Cache-Control', 'private, no-store');

    return response
      .status(403)
      .json({ message: 'Database access is not configured' });
  }

  return createDatabaseHandler({
    jwtSecret: JWT_SECRET,
    createAccess: createConfiguredDatabaseAccess,
  })(request, response);
};

export default handler;
