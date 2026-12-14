import { isEqual } from 'lodash';

import type {
  EditHistory,
  EditHistoryEventField,
  EditHistoryField,
  EditHistoryQuery,
  NewEditHistory,
} from '../shared/EditHistory';
import type { Page } from '../shared/utility';
import type { VerifiedBitableRecordChangedEvent } from './BitableSync';
import type { DatabaseClient } from './DatabaseClient';

function fieldsOf(fields: EditHistoryEventField[] = []) {
  const ids = new Set<string>();

  return fields.flatMap(({ field_id, field_name, field_value }) => {
    if (ids.has(field_id)) return [];
    ids.add(field_id);

    return [
      {
        field_id,
        ...(field_name !== undefined && { field_name }),
        ...(field_value !== undefined && {
          field_value: JSON.parse(field_value),
        }),
      },
    ];
  });
}

function changedFields(before: EditHistoryField[], after: EditHistoryField[]) {
  const beforeValues = new Map(
      before.map(field => [field.field_id, field.field_value]),
    ),
    afterValues = new Map(
      after.map(field => [field.field_id, field.field_value]),
    ),
    ids = new Set([...beforeValues.keys(), ...afterValues.keys()]);

  return new Set(
    [...ids].filter(
      id =>
        beforeValues.has(id) !== afterValues.has(id) ||
        !isEqual(beforeValues.get(id), afterValues.get(id)),
    ),
  );
}

/**
 * Call only after verifying the configured event token and the file/table
 * allowlist. This function does not authenticate webhook requests.
 * The writer must atomically insert the batch, ignoring duplicate
 * (appId, tenantKey, eventId, eventIndex) keys without overwriting history.
 * With a BitableHistory instance, pass `entries => history.insert(entries)`.
 * Optionally provide a field name lookup for the verified file and table. Its
 * errors propagate and no batch is written unless the lookup succeeds.
 */
export async function handleBitableRecordChanged(
  { header, event }: VerifiedBitableRecordChangedEvent,
  insert: (entries: NewEditHistory[]) => Promise<void>,
  lookupFieldNames?: (
    fileToken: string,
    tableId: string,
  ) => ReadonlyMap<string, string> | Promise<ReadonlyMap<string, string>>,
): Promise<number> {
  const { event_id, app_id, tenant_key, create_time } = header;
  const {
    file_token,
    table_id,
    revision,
    operator_id,
    action_list = [],
  } = event;
  const createdAt = Number(create_time);
  const entries = action_list.flatMap(
    (
      { action, record_id, before_value, after_value },
      eventIndex,
    ): NewEditHistory[] => {
      if (!record_id) return [];

      const before = fieldsOf(before_value),
        after = fieldsOf(after_value),
        changed = changedFields(before, after);

      if (!changed.size && action === 'record_edited') return [];

      return [
        {
          eventId: event_id,
          eventIndex,
          action,
          appId: app_id,
          tenantKey: tenant_key,
          fileToken: file_token,
          tableId: table_id,
          recordId: record_id,
          revision,
          operator: operator_id ?? null,
          beforeFields: before.filter(({ field_id }) => changed.has(field_id)),
          afterFields: after.filter(({ field_id }) => changed.has(field_id)),
          createdAt,
        },
      ];
    },
  );

  if (entries.length) {
    if (
      lookupFieldNames &&
      entries.some(
        entry => entry.beforeFields.length || entry.afterFields.length,
      )
    ) {
      const names = await lookupFieldNames(file_token, table_id);

      for (const entry of entries)
        for (const field of [...entry.beforeFields, ...entry.afterFields]) {
          const name = names.get(field.field_id);

          if (name !== undefined) field.field_name = name;
        }
    }
    await insert(entries);
  }

  return entries.length;
}

/**
 * Construct with a server-only database client. Never expose its API key to
 * the browser, and do not grant public database API roles access to the table.
 */
export class BitableHistory {
  constructor(private readonly database: DatabaseClient) {}

  async insert(entries: NewEditHistory[]): Promise<void> {
    if (entries.length)
      await this.database
        .from('edit_history')
        .upsert(entries, {
          onConflict: 'appId,tenantKey,eventId,eventIndex',
          ignoreDuplicates: true,
        })
        .throwOnError();
  }

  async query({
    fileToken,
    tableId,
    recordId,
    action,
    createdAfter,
    pageIndex = 1,
    pageSize = 20,
  }: EditHistoryQuery): Promise<Page<EditHistory>> {
    let query = this.database
      .from('edit_history')
      .select('*', { count: 'exact' })
      .eq('fileToken', fileToken)
      .eq('tableId', tableId)
      .eq('recordId', recordId);

    if (action) query = query.eq('action', action);
    if (createdAfter !== undefined) query = query.gt('createdAt', createdAfter);

    const offset = (pageIndex - 1) * pageSize,
      end = offset + pageSize - 1;
    const { data, count } = await query
      .order('createdAt', { ascending: false })
      .order('eventId', { ascending: false })
      .order('eventIndex', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, end)
      .throwOnError();

    if (!Array.isArray(data) || count === null || !Number.isSafeInteger(count))
      throw new Error('Invalid edit history database response');

    return { pageData: data as EditHistory[], totalCount: count };
  }
}
