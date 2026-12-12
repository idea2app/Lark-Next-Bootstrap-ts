import type { TableCellValue } from 'mobx-lark';

import type {
  BitableSchema,
  BitableTableDefinition,
} from '../shared/BitableSchema';
import type {
  DatabasePrincipal,
  DatabaseQuery,
  DatabaseRecord,
} from '../shared/Database';
import {
  checkedDatabaseResult,
  createDatabaseClient,
  type DatabaseClient,
} from './DatabaseClient';

export type DatabaseScope =
  | { all: true; equal?: never }
  | { all?: never; equal: Readonly<Record<string, string>> };

export type QueryAuthorizer = (
  principal: DatabasePrincipal,
  table: BitableTableDefinition,
) => DatabaseScope | null | Promise<DatabaseScope | null>;

export interface DatabaseAccess {
  database: DatabaseClient;
  schema: BitableSchema;
  principal: DatabasePrincipal;
  authorize: QueryAuthorizer;
}

interface ConfiguredGrant {
  principalId: string;
  tableId: string;
  scope: DatabaseScope;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isStringMap(value: unknown): value is Record<string, string> {
  return (
    isObject(value) &&
    Object.values(value).every(item => typeof item === 'string' && !!item)
  );
}

/**
 * Claims MUST be verified by the caller. The optional JSON configuration
 * explicitly lists tables and per-principal grants; absence means disabled.
 */
export function createConfiguredDatabaseAccess(
  claims: Readonly<Record<string, unknown>>,
): DatabaseAccess | null {
  const config = process.env.BITABLE_DATABASE_CONFIG;
  if (!config) return null;
  const data: unknown = JSON.parse(config);
  if (
    !isObject(data) ||
    !Array.isArray(data.tables) ||
    !Array.isArray(data.grants)
  )
    throw new Error('Invalid database configuration');
  const schema: BitableTableDefinition[] = data.tables.map((table: unknown) => {
    if (
      !isObject(table) ||
      typeof table.id !== 'string' ||
      !table.id ||
      typeof table.fileToken !== 'string' ||
      !table.fileToken ||
      !isStringMap(table.fields) ||
      Object.entries(table.fields).some(
        ([key, value]) =>
          !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) ||
          key === 'id' ||
          typeof value !== 'string' ||
          !value,
      )
    )
      throw new Error('Invalid database table configuration');

    return {
      id: table.id,
      fileToken: table.fileToken,
      fields: table.fields,
    };
  });
  if (new Set(schema.map(table => table.id)).size !== schema.length)
    throw new Error('Duplicate database table');
  const grants: ConfiguredGrant[] = data.grants.map((grant: unknown) => {
    if (
      !isObject(grant) ||
      typeof grant.principalId !== 'string' ||
      !grant.principalId ||
      typeof grant.tableId !== 'string' ||
      !schema.some(table => table.id === grant.tableId) ||
      !isObject(grant.scope)
    )
      throw new Error('Invalid database grant');
    const { scope } = grant;
    if (scope.all === true && Object.keys(scope).length === 1)
      return {
        principalId: grant.principalId,
        tableId: grant.tableId,
        scope: { all: true },
      };
    if (
      Object.keys(scope).length !== 1 ||
      !isStringMap(scope.equal) ||
      !Object.keys(scope.equal).length ||
      Object.entries(scope.equal).some(
        ([key, value]) =>
          (key !== 'id' &&
            !Object.hasOwn(
              schema.find(table => table.id === grant.tableId)!.fields,
              key,
            )) ||
          typeof value !== 'string' ||
          !value,
      )
    )
      throw new Error('Invalid database grant');

    return {
      principalId: grant.principalId,
      tableId: grant.tableId,
      scope: { equal: scope.equal },
    };
  });
  const id = typeof claims.sub === 'string' ? claims.sub : claims.id;
  if (typeof id !== 'string' || !id) return null;

  return {
    database: createDatabaseClient(),
    schema,
    principal: { id, claims },
    authorize: (principal, table) => {
      const matches = grants.filter(
        grant =>
          grant.principalId === principal.id && grant.tableId === table.id,
      );

      return matches.length === 1 ? matches[0].scope : null;
    },
  };
}

export class DatabaseError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface StoredRecord {
  record_id: string;
  fields: Record<string, TableCellValue>;
  metadata: Omit<DatabaseRecord, 'id' | 'record_id' | 'fields'>;
}

function entries(value: unknown): [string, unknown][] {
  if (value === undefined) return [];
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new DatabaseError('Invalid query object', 400);

  return Object.entries(value);
}

function scalar(value: unknown): string {
  if (
    typeof value !== 'string' &&
    typeof value !== 'number' &&
    typeof value !== 'boolean'
  )
    throw new DatabaseError('Invalid filter value', 400);
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new DatabaseError('Invalid filter value', 400);

  return String(value);
}

function column(field: string, table: BitableTableDefinition) {
  if (field === 'id') return 'record_id';
  if (
    !Object.hasOwn(table.fields, field) ||
    !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(field)
  )
    throw new DatabaseError('Unknown database field', 400);

  return `search->>${field}`;
}

const like = (value: string) => `%${value.replace(/[\\%_*]/g, '\\$&')}%`;
const quoted = (value: string) => `"${value.replace(/[\\"]/g, '\\$&')}"`;

function recordOf(row: StoredRecord): DatabaseRecord {
  if (!row || typeof row.record_id !== 'string' || !row.fields || !row.metadata)
    throw new Error('Invalid database record');

  return {
    ...row.metadata,
    id: row.record_id,
    record_id: row.record_id,
    fields: row.fields,
  };
}

async function prepare(tableId: string, access: DatabaseAccess) {
  const matches = access.schema.filter(table => table.id === tableId);
  if (matches.length !== 1)
    throw new DatabaseError('Unknown database table', 404);
  const [table] = matches;
  if (!table.fileToken || !access.principal?.id)
    throw new DatabaseError('Database access denied', 403);
  const scope = await access.authorize(access.principal, table);
  if (!scope) throw new DatabaseError('Database access denied', 403);
  let predicates: string[] = [];
  if (scope.all !== true) {
    const conditions = entries(scope.equal);
    if (!conditions.length)
      throw new DatabaseError('Database access denied', 403);
    predicates = conditions.map(([field, value]) => {
      if (
        typeof value !== 'string' ||
        !value ||
        Array.from(value).some(character => {
          const code = character.charCodeAt(0);

          return code < 32 || code === 127;
        })
      )
        throw new DatabaseError('Invalid authorization scope', 403);

      return `${column(field, table)}.eq.${quoted(value)}`;
    });
  }

  return { table, predicates };
}

export async function queryBitableDatabase(
  tableId: string,
  query: DatabaseQuery,
  access: DatabaseAccess,
) {
  const { table, predicates } = await prepare(tableId, access);
  const { page = 1, size = 10, filter = {}, sort = {} } = query;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 100 ||
    !Number.isSafeInteger(page * size - 1)
  )
    throw new DatabaseError('Invalid pagination', 400);
  if (entries(filter).some(([key]) => !['all', 'any', 'equal'].includes(key)))
    throw new DatabaseError('Invalid filter', 400);
  let request = access.database
    .from('bitable_records')
    .select('record_id,fields,metadata', { count: 'exact' })
    .eq('table_id', table.id)
    .eq('file_token', table.fileToken)
    .eq('deleted', false);
  for (const [field, value] of entries(filter.all))
    for (const item of Array.isArray(value) ? value : [value])
      request = request.ilike(column(field, table), like(scalar(item)));
  for (const [field, value] of entries(filter.equal))
    for (const item of Array.isArray(value) ? value : [value])
      request = request.eq(column(field, table), scalar(item));
  const alternatives = entries(filter.any).flatMap(([field, value]) =>
    (Array.isArray(value) ? value : [value]).map(
      item => `${column(field, table)}.ilike.${quoted(like(scalar(item)))}`,
    ),
  );
  if (predicates.length)
    request = request.or(
      `and(${[...predicates, ...(alternatives.length ? [`or(${alternatives.join(',')})`] : [])].join(',')})`,
    );
  else if (alternatives.length) request = request.or(alternatives.join(','));
  for (const [field, direction] of entries(sort)) {
    if (direction !== 'ASC' && direction !== 'DESC')
      throw new DatabaseError('Invalid sort direction', 400);
    request = request.order(column(field, table), {
      ascending: direction === 'ASC',
    });
  }
  const offset = (page - 1) * size;
  const { data, count } = checkedDatabaseResult(
    await request
      .order('record_id', { ascending: true })
      .range(offset, offset + size - 1),
  );
  if (!Array.isArray(data) || count === null || !Number.isSafeInteger(count))
    throw new Error('Invalid database query result');

  return {
    pageData: (data as StoredRecord[]).map(recordOf),
    totalCount: count,
  };
}

export async function queryBitableRecord(
  tableId: string,
  id: string,
  access: DatabaseAccess,
) {
  if (!id) throw new DatabaseError('Invalid record ID', 400);
  const { table, predicates } = await prepare(tableId, access);
  let request = access.database
    .from('bitable_records')
    .select('record_id,fields,metadata')
    .eq('table_id', table.id)
    .eq('file_token', table.fileToken)
    .eq('deleted', false)
    .eq('record_id', id);
  if (predicates.length) request = request.or(`and(${predicates.join(',')})`);
  const { data } = checkedDatabaseResult(await request.limit(1));
  if (!Array.isArray(data) || data.length > 1)
    throw new Error('Invalid database query result');

  return data.length ? recordOf(data[0] as StoredRecord) : null;
}
