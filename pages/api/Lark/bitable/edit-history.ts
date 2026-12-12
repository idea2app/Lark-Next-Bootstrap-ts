import { type JwtPayload, verify } from 'jsonwebtoken';
import type { NextApiHandler, NextApiRequest } from 'next';

import { BitableHistory } from '../../../../lib/BitableHistory';
import {
  createConfiguredDatabaseAccess,
  type DatabaseAccess,
  DatabaseError,
  queryBitableRecord,
} from '../../../../lib/BitableQuery';
import type { EditHistoryFilter } from '../../../../shared/EditHistory';

function tokenOf(request: NextApiRequest): string | undefined {
  const { authorization } = request.headers;

  if (authorization !== undefined)
    return /^Bearer ([^\s]+)$/i.exec(authorization)?.[1];

  return request.cookies.token;
}

function positiveInteger(value: unknown, fallback: number, maximum: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
    throw new TypeError('Invalid pagination');

  const result = Number(value);
  if (!Number.isSafeInteger(result) || result > maximum)
    throw new TypeError('Invalid pagination');

  return result;
}

function parseFilter(query: NextApiRequest['query']): EditHistoryFilter {
  const { tableId, recordId, action, createdAfter } = query;

  if (
    typeof tableId !== 'string' ||
    !tableId.trim() ||
    typeof recordId !== 'string' ||
    !recordId.trim()
  )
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
    if (typeof createdAfter !== 'string' || !/^\d+$/.test(createdAfter))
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
    pageIndex: positiveInteger(query.pageIndex, 1, 1000000),
    pageSize: positiveInteger(query.pageSize, 20, 100),
  };
}

/**
 * The resolver receives verified claims and supplies a trusted principal,
 * schema and authorizer. The default uses the configured database policy.
 * Access to a record also grants its history, including previous field values.
 * Default configuration requires JWT_SECRET, CLOUDBASE_ENV_ID,
 * CLOUDBASE_API_KEY and BITABLE_DATABASE_CONFIG with explicit table grants.
 * Record authorization relies on the synchronized database: applications must
 * maintain sufficiently fresh records and authorization data for their policy.
 */
export function createEditHistoryHandler(
  resolveAccess: (
    identity: JwtPayload,
  ) =>
    | DatabaseAccess
    | null
    | Promise<DatabaseAccess | null> = createConfiguredDatabaseAccess,
): NextApiHandler {
  return async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');

    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');

      return response.status(405).json({ message: 'Method not allowed' });
    }

    const secret = process.env.JWT_SECRET;
    if (!secret)
      return response
        .status(503)
        .json({ message: 'Authentication unavailable' });

    const token = tokenOf(request);
    if (!token)
      return response.status(401).json({ message: 'Authentication required' });

    let identity: string | JwtPayload;
    try {
      identity = verify(token, secret, { algorithms: ['HS256'] });
    } catch {
      return response.status(401).json({ message: 'Invalid authentication' });
    }
    if (typeof identity !== 'object' || identity === null)
      return response.status(401).json({ message: 'Invalid authentication' });

    let filter: EditHistoryFilter;
    try {
      filter = parseFilter(request.query);
    } catch {
      return response.status(400).json({ message: 'Invalid history query' });
    }

    try {
      const access = await resolveAccess(identity);
      if (!access)
        return response.status(403).json({ message: 'Access denied' });

      const { tableId, recordId } = filter,
        matches = access.schema.filter(table => table.id === tableId);
      if (matches.length !== 1 || !matches[0].fileToken)
        return response.status(404).json({ message: 'Record not found' });

      if (!(await queryBitableRecord(tableId, recordId, access)))
        return response.status(404).json({ message: 'Record not found' });

      const history = new BitableHistory(access.database);

      return response
        .status(200)
        .json(
          await history.query({ ...filter, fileToken: matches[0].fileToken }),
        );
    } catch (error) {
      if (
        error instanceof DatabaseError &&
        (error.status === 403 || error.status === 404)
      )
        return response.status(404).json({ message: 'Record not found' });

      console.error('Edit history request failed', error);

      return response.status(500).json({ message: 'History request failed' });
    }
  };
}

export default createEditHistoryHandler();
