import { isEqual, isPlainObject, isString } from 'lodash';

import type {
  EditHistory,
  EditHistoryAction,
  EditHistoryField,
  EditHistoryFilter,
  NewEditHistory,
} from '../shared/EditHistory';
import { isNonEmptyString, type Page } from '../shared/utility';
import { checkedDatabaseResult, type DatabaseClient } from './DatabaseClient';

export type EditHistoryQuery = EditHistoryFilter & { fileToken: string };

function requiredString(value: unknown, name: string): string {
  if (!isNonEmptyString(value)) throw new TypeError(`Invalid ${name}`);

  return value;
}

function fieldsOf(value: unknown): EditHistoryField[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError('Invalid event fields');

  const ids = new Set<string>();

  return value.map(field => {
    if (!isPlainObject(field)) throw new TypeError('Invalid event field');

    const field_id = requiredString(field.field_id, 'field ID');

    if (ids.has(field_id)) throw new TypeError('Duplicate event field ID');
    ids.add(field_id);

    if (field.field_name !== undefined && !isString(field.field_name))
      throw new TypeError('Invalid field name');

    if ('field_value' in field && !isString(field.field_value))
      throw new TypeError('Invalid event field value');

    return {
      field_id,
      ...(field.field_name !== undefined && { field_name: field.field_name }),
      ...(isString(field.field_value) && {
        field_value: JSON.parse(field.field_value),
      }),
    };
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

function actionOf(value: unknown): EditHistoryAction {
  if (
    value !== 'record_added' &&
    value !== 'record_edited' &&
    value !== 'record_deleted'
  )
    throw new TypeError('Invalid record action');

  return value;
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
  payload: unknown,
  insert: (entries: NewEditHistory[]) => Promise<void>,
  lookupFieldNames?: (
    fileToken: string,
    tableId: string,
  ) => ReadonlyMap<string, string> | Promise<ReadonlyMap<string, string>>,
): Promise<number> {
  if (
    !isPlainObject(payload) ||
    !isPlainObject(payload.header) ||
    !isPlainObject(payload.event)
  )
    throw new TypeError('Invalid Lark event');

  const { header, event } = payload;

  if (
    header.event_type !== 'drive.file.bitable_record_changed_v1' ||
    event.file_type !== 'bitable'
  )
    throw new TypeError('Invalid Lark event type');

  const eventId = requiredString(header.event_id, 'event ID'),
    appId = requiredString(header.app_id, 'app ID'),
    tenantKey = requiredString(header.tenant_key, 'tenant key'),
    fileToken = requiredString(event.file_token, 'file token'),
    tableId = requiredString(event.table_id, 'table ID'),
    rawTime = requiredString(header.create_time, 'event timestamp'),
    createdAt = Number(rawTime);

  const invalidTimestamp =
    !/^\d+$/.test(rawTime) ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 1 ||
    createdAt > 8640000000000000;

  if (invalidTimestamp) throw new TypeError('Invalid event timestamp');

  const { revision, operator_id: operator } = event;

  if (
    revision !== undefined &&
    (typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 0)
  )
    throw new TypeError('Invalid revision');
  if (
    operator !== undefined &&
    (!isPlainObject(operator) ||
      Object.values(operator).some(value => !isString(value)))
  )
    throw new TypeError('Invalid operator');

  if (!Array.isArray(event.action_list))
    throw new TypeError('Invalid action list');

  const parsedOperator = isPlainObject(operator)
    ? Object.fromEntries(
        Object.entries(operator).map(([key, value]) => [
          key,
          requiredString(value, 'operator ID'),
        ]),
      )
    : null;
  const entries = event.action_list.flatMap(
    (item, eventIndex): NewEditHistory[] => {
      if (!isPlainObject(item)) throw new TypeError('Invalid record action');

      const {
          action: actionValue,
          record_id,
          before_value,
          after_value,
        } = item,
        action = actionOf(actionValue),
        recordId = requiredString(record_id, 'record ID'),
        before = fieldsOf(before_value),
        after = fieldsOf(after_value),
        changed = changedFields(before, after);

      if (!changed.size && action === 'record_edited') return [];

      const entry: NewEditHistory = {
        eventId,
        eventIndex,
        action,
        appId,
        tenantKey,
        fileToken,
        tableId,
        recordId,
        revision: typeof revision === 'number' ? revision : null,
        operator: parsedOperator,
        beforeFields: before.filter(field => changed.has(field.field_id)),
        afterFields: after.filter(field => changed.has(field.field_id)),
        createdAt,
      };

      return [entry];
    },
  );

  if (entries.length) {
    if (
      lookupFieldNames &&
      entries.some(
        entry => entry.beforeFields.length || entry.afterFields.length,
      )
    ) {
      const names = await lookupFieldNames(fileToken, tableId);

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
    if (!entries.length) return;

    const result = await this.database.from('edit_history').upsert(entries, {
      onConflict: 'appId,tenantKey,eventId,eventIndex',
      ignoreDuplicates: true,
    });
    checkedDatabaseResult(result);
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
    const invalidPagination =
      !Number.isSafeInteger(pageIndex) ||
      pageIndex < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      !Number.isSafeInteger(pageIndex * pageSize - 1);

    if (invalidPagination) throw new TypeError('Invalid edit history query');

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
    const result = await query
      .order('createdAt', { ascending: false })
      .order('eventId', { ascending: false })
      .order('eventIndex', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, end);
    const { data, count } = checkedDatabaseResult(result);

    if (!Array.isArray(data) || count === null || !Number.isSafeInteger(count))
      throw new Error('Invalid edit history database response');

    return { pageData: data as EditHistory[], totalCount: count };
  }
}
