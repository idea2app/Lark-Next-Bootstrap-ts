import { isEqual } from 'lodash';

import type {
  EditHistoryAction,
  EditHistoryField,
  EditHistoryFilter,
  EditHistoryPage,
  NewEditHistory,
} from '../shared/EditHistory';
import type { CloudBaseClient } from './CloudBase';

type ObjectValue = Record<string, unknown>;

export type EditHistoryQuery = EditHistoryFilter & { fileToken: string };

const objectValue = (value: unknown): value is ObjectValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw new TypeError(`Invalid ${name}`);

  return value;
}

function fieldsOf(value: unknown): EditHistoryField[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError('Invalid event fields');

  const ids = new Set<string>();

  return value.map(field => {
    if (!objectValue(field)) throw new TypeError('Invalid event field');

    const field_id = requiredString(field.field_id, 'field ID');

    if (ids.has(field_id)) throw new TypeError('Duplicate event field ID');
    ids.add(field_id);

    if (field.field_name !== undefined && typeof field.field_name !== 'string')
      throw new TypeError('Invalid field name');
    if ('field_value' in field && typeof field.field_value !== 'string')
      throw new TypeError('Invalid event field value');

    return {
      field_id,
      ...(field.field_name !== undefined && { field_name: field.field_name }),
      ...(typeof field.field_value === 'string' && {
        field_value: JSON.parse(field.field_value) as unknown,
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
 * Call only after authenticating the Lark delivery and checking that its app,
 * tenant and file are allowed. This function does not verify webhook requests.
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
    !objectValue(payload) ||
    !objectValue(payload.header) ||
    !objectValue(payload.event)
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

  if (
    !/^\d+$/.test(rawTime) ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 1 ||
    createdAt > 8640000000000000
  )
    throw new TypeError('Invalid event timestamp');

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
    (!objectValue(operator) ||
      Object.values(operator).some(value => typeof value !== 'string'))
  )
    throw new TypeError('Invalid operator');
  if (!Array.isArray(event.action_list))
    throw new TypeError('Invalid action list');

  const entries = event.action_list.flatMap(
    (item, eventIndex): NewEditHistory[] => {
      if (!objectValue(item)) throw new TypeError('Invalid record action');

      const action = actionOf(item.action),
        recordId = requiredString(item.record_id, 'record ID'),
        before = fieldsOf(item.before_value),
        after = fieldsOf(item.after_value),
        changed = changedFields(before, after);

      if (!changed.size && action === 'record_edited') return [];

      return [
        {
          eventId,
          eventIndex,
          action,
          appId,
          tenantKey,
          fileToken,
          tableId,
          recordId,
          revision: typeof revision === 'number' ? revision : null,
          operator: objectValue(operator)
            ? Object.fromEntries(
                Object.entries(operator).map(([key, value]) => [
                  key,
                  requiredString(value, 'operator ID'),
                ]),
              )
            : null,
          beforeFields: before.filter(field => changed.has(field.field_id)),
          afterFields: after.filter(field => changed.has(field.field_id)),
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
 * Construct with a server-only CloudBaseClient. Never expose its API key to
 * the browser, and do not grant public database API roles access to the table.
 */
export class BitableHistory {
  constructor(private readonly database: CloudBaseClient) {}

  async insert(entries: NewEditHistory[]): Promise<void> {
    if (!entries.length) return;

    await this.database.request('edit_history', {
      method: 'POST',
      query: new URLSearchParams({
        on_conflict: 'appId,tenantKey,eventId,eventIndex',
      }),
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: entries,
    });
  }

  async query({
    fileToken,
    tableId,
    recordId,
    action,
    createdAfter,
    pageIndex = 1,
    pageSize = 20,
  }: EditHistoryQuery): Promise<EditHistoryPage> {
    if (
      !fileToken ||
      !tableId ||
      !recordId ||
      !Number.isSafeInteger(pageIndex) ||
      pageIndex < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100 ||
      !Number.isSafeInteger((pageIndex - 1) * pageSize) ||
      (createdAfter !== undefined &&
        (!Number.isSafeInteger(createdAfter) || createdAfter < 0))
    )
      throw new TypeError('Invalid edit history query');
    if (action !== undefined) actionOf(action);

    const query = new URLSearchParams({
      select: '*',
      fileToken: `eq.${fileToken}`,
      tableId: `eq.${tableId}`,
      recordId: `eq.${recordId}`,
      order: 'createdAt.desc,eventId.desc,eventIndex.desc,id.desc',
      limit: String(pageSize),
      offset: String((pageIndex - 1) * pageSize),
    });

    if (action) query.set('action', `eq.${action}`);
    if (createdAfter !== undefined)
      query.set('createdAt', `gt.${createdAfter}`);

    const { data, headers } = await this.database.request<
      EditHistoryPage['pageData']
    >('edit_history', { query, headers: { Prefer: 'count=exact' } });

    const total = headers.get('content-range')?.match(/\/(\d+)$/)?.[1];
    if (
      !Array.isArray(data) ||
      total === undefined ||
      !Number.isSafeInteger(Number(total))
    )
      throw new Error('Invalid edit history database response');

    return { pageData: data, totalCount: Number(total) };
  }
}
