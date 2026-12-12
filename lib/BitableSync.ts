import type {
  BitableSchema,
  BitableTableDefinition,
} from '../shared/BitableSchema';
import type { DatabaseRecord } from '../shared/Database';
import type { CloudBaseClient } from './CloudBase';

export interface BitableChange {
  fileToken: string;
  tableId: string;
  recordId: string;
  /** The positive data-table revision carried by the authenticated event. */
  version: number;
  deleted: boolean;
}

export type BitableSourceRecord = Omit<DatabaseRecord, 'id'> & { id?: string };

export interface BitableRecordChangedEvent {
  event: {
    file_token: string;
    table_id: string;
    revision: number;
    action_list: {
      action: 'record_added' | 'record_edited' | 'record_deleted';
      record_id: string;
    }[];
  };
}

export interface BitableSynchronizerOptions {
  database: CloudBaseClient;
  schema: BitableSchema;
  readRecord: (
    table: BitableTableDefinition,
    recordId: string,
  ) => Promise<BitableSourceRecord>;
}

export function createLarkRecordReader(
  lark: Pick<LarkApp, 'getAccessToken' | 'client'>,
): BitableSynchronizerOptions['readRecord'] {
  return async (table, recordId) => {
    await lark.getAccessToken();
    const path = `bitable/v1/apps/${encodeURIComponent(table.fileToken)}/tables/${encodeURIComponent(table.id)}/records/${encodeURIComponent(recordId)}?automatic_fields=true&text_field_as_array=false`;
    const { body } =
      await lark.client.get<TableRecordData<TableRecordFields>>(path);
    if (!body || body.code !== 0 || !body.data?.record)
      throw new Error('Lark record query failed');

    return body.data.record;
  };
}

function validVersion(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

export class BitableSynchronizer {
  constructor(private readonly options: BitableSynchronizerOptions) {}

  /**
   * Only call with authenticated events. The record API does not expose a
   * snapshot revision: event ordering prevents older writes, but cannot prove
   * freshness or authorize access to sensitive data.
   */
  async sync(change: BitableChange) {
    const { database, schema, readRecord } = this.options;
    const matches = schema.filter(
      table =>
        table.id === change.tableId && table.fileToken === change.fileToken,
    );
    if (
      matches.length !== 1 ||
      !change.recordId ||
      !validVersion(change.version)
    )
      throw new TypeError('Invalid or unconfigured Bitable change');
    const [table] = matches;
    let fields: DatabaseRecord['fields'] = {};
    let metadata: Partial<DatabaseRecord> = {};
    if (!change.deleted) {
      const query = new URLSearchParams({
        select: 'version',
        file_token: `eq.${change.fileToken}`,
        table_id: `eq.${change.tableId}`,
        record_id: `eq.${change.recordId}`,
        limit: '1',
      });
      const { data } = await database.request<{ version: number | string }[]>(
        'bitable_records',
        { query },
      );
      if (!Array.isArray(data) || data.length > 1)
        throw new Error('Invalid Bitable synchronization state');
      if (data.length) {
        const previous = Number(data[0].version);
        if (!validVersion(previous))
          throw new Error('Invalid Bitable synchronization state');
        if (previous >= change.version) return;
      }
      const record = await readRecord(table, change.recordId);
      if (
        !record ||
        record.record_id !== change.recordId ||
        (record.id !== undefined && record.id !== change.recordId) ||
        !record.fields
      )
        throw new Error('Invalid Bitable snapshot');
      fields = Object.fromEntries(
        Object.entries(table.fields).map(([key, name]) => [
          key,
          record.fields[name] ?? null,
        ]),
      );
      const { created_by, created_time, last_modified_by, last_modified_time } =
        record;
      metadata = {
        created_by,
        created_time,
        last_modified_by,
        last_modified_time,
      };
    }
    const search = Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [
        key,
        value == null
          ? ''
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value),
      ]),
    );
    await database.request('rpc/sync_bitable_record', {
      method: 'POST',
      body: {
        p_file_token: change.fileToken,
        p_table_id: change.tableId,
        p_record_id: change.recordId,
        p_version: change.version,
        p_deleted: change.deleted,
        p_fields: fields,
        p_search: search,
        p_metadata: metadata,
      },
    });
  }

  /** Verify event authenticity, tenant and app before calling this method. */
  async syncEvent({ event }: BitableRecordChangedEvent) {
    if (!Array.isArray(event?.action_list))
      throw new TypeError('Invalid Bitable event');
    const actions = new Map<
      string,
      BitableRecordChangedEvent['event']['action_list'][number]
    >();
    for (const action of event.action_list) {
      if (
        !['record_added', 'record_edited', 'record_deleted'].includes(
          action.action,
        ) ||
        !action.record_id
      )
        throw new TypeError('Invalid Bitable action');
      actions.set(action.record_id, action);
    }
    for (const action of actions.values()) {
      await this.sync({
        fileToken: event.file_token,
        tableId: event.table_id,
        recordId: action.record_id,
        version: event.revision,
        deleted: action.action === 'record_deleted',
      });
    }
  }
}
import type { LarkApp, TableRecordData, TableRecordFields } from 'mobx-lark';
