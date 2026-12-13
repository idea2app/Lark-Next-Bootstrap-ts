import cloudbase from '@cloudbase/js-sdk';
import { createClient } from '@supabase/supabase-js';
import lodash from 'lodash';

import { isNonEmptyString } from '../shared/utility.ts';

const { isObject } = lodash;

interface DatabaseResult {
  data: unknown;
  error: { message: string } | null;
  count: number | null;
  status: number;
}

interface DatabaseQuery extends PromiseLike<DatabaseResult> {
  eq(column: string, value: string | number | boolean): DatabaseQuery;
  gt(column: string, value: number): DatabaseQuery;
  ilike(column: string, value: string): DatabaseQuery;
  or(filters: string): DatabaseQuery;
  order(column: string, options: { ascending: boolean }): DatabaseQuery;
  range(from: number, to: number): DatabaseQuery;
  limit(count: number): DatabaseQuery;
}

export interface DatabaseClient {
  from(table: string): {
    select(columns: string, options?: { count: 'exact' }): DatabaseQuery;
    upsert(
      values: object[],
      options: { onConflict: string; ignoreDuplicates: boolean },
    ): PromiseLike<DatabaseResult>;
  };
  rpc(name: string, args: object): PromiseLike<DatabaseResult>;
}

const isDatabaseClient = (client: unknown): client is DatabaseClient =>
  isObject(client) &&
  'from' in client &&
  typeof client.from === 'function' &&
  'rpc' in client &&
  typeof client.rpc === 'function';

export function compatibleDatabase(client: unknown): DatabaseClient {
  if (!isDatabaseClient(client))
    throw new TypeError('Invalid PostgreSQL SDK client');

  // CloudBase's published rdb type describes MySQL rather than its PostgreSQL client.
  return client;
}

export function checkedDatabaseResult(result: DatabaseResult): DatabaseResult {
  if (result.error)
    throw new Error(`PostgreSQL request failed (${result.status})`);

  return result;
}

let cached: { key: string; client: DatabaseClient } | undefined;

/** Server-only: Supabase takes precedence unless a provider is selected. */
export function createDatabaseClient(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DatabaseClient {
  const provider =
    env.DATABASE_PROVIDER ??
    (env.SUPABASE_URL !== undefined ||
    env.SUPABASE_SERVICE_ROLE_KEY !== undefined
      ? 'supabase'
      : 'cloudbase');

  if (provider !== 'supabase' && provider !== 'cloudbase')
    throw new Error('Invalid database provider');

  const url = provider === 'supabase' ? env.SUPABASE_URL : env.CLOUDBASE_ENV_ID;
  const secret =
    provider === 'supabase'
      ? env.SUPABASE_SERVICE_ROLE_KEY
      : env.CLOUDBASE_API_KEY;

  if (!isNonEmptyString(url) || !isNonEmptyString(secret))
    throw new Error(`Missing ${provider} configuration`);

  if (provider === 'cloudbase' && !/^[a-zA-Z0-9-]+$/.test(url))
    throw new Error('Invalid cloudbase configuration');

  const key = JSON.stringify([provider, url, secret]);
  if (key === cached?.key) return cached.client;

  const client =
    provider === 'supabase'
      ? createClient(url, secret, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : cloudbase.init({ env: url, accessKey: secret }).rdb();

  return (cached = { key, client: compatibleDatabase(client) }).client;
}
