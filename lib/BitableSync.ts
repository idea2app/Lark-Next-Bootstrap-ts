import type { LarkApp, TableCellValue } from 'mobx-lark';

import type {
  BitableSchema,
  BitableTableDefinition,
} from '../shared/BitableSchema';
import type { DatabaseRecord } from '../shared/Database';
import type {
  EditHistoryAction,
  EditHistoryEventField,
} from '../shared/EditHistory';
import type { DatabaseClient } from './DatabaseClient';
import { type LarkEvent, LarkRecordModel } from './Lark';

export interface BitableChange {
  fileToken: string;
  tableId: string;
  recordId: string;
  /** The positive data-table revision carried by the authenticated event. */
  version: number;
  deleted: boolean;
}

export type BitableSourceRecord = Omit<DatabaseRecord, 'fields' | 'id'> & {
  id?: string;
  [field: string]: TableCellValue | undefined;
};

export interface BitableRecordChangedAction {
  action: EditHistoryAction;
  record_id: string;
  before_value?: EditHistoryEventField[];
  after_value?: EditHistoryEventField[];
}

export interface BitableRecordChangedData {
  file_type?: string;
  file_token: string;
  table_id: string;
  revision: number;
  action_list?: BitableRecordChangedAction[];
  operator_id?: Record<string, string>;
}

export interface BitableRecordChangedEvent extends LarkEvent<BitableRecordChangedData> {
  event: BitableRecordChangedData;
}

export interface VerifiedBitableRecordChangedEvent extends BitableRecordChangedEvent {
  header: NonNullable<LarkEvent['header']> & {
    event_id: string;
    event_type: string;
    app_id: string;
    tenant_key: string;
    create_time: string;
  };
  event: BitableRecordChangedData & { file_type: 'bitable' };
}

export interface BitableSynchronizerOptions {
  database: DatabaseClient;
  schema: BitableSchema;
  readRecord: (
    table: BitableTableDefinition,
    recordId: string,
  ) => Promise<BitableSourceRecord>;
}

export const createLarkRecordReader =
  (
    lark: Pick<LarkApp, 'getAccessToken' | 'client'>,
  ): BitableSynchronizerOptions['readRecord'] =>
  async (table, recordId) => {
    await lark.getAccessToken();

    const model = new LarkRecordModel(table.fileToken, table.id);
    model.client = lark.client;

    return model.getOne(recordId) as Promise<BitableSourceRecord>;
  };

const validVersion = (value: number) =>
  Number.isSafeInteger(value) && value > 0;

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
      const { data } = await database
        .from('bitable_records')
        .select('version')
        .eq('file_token', change.fileToken)
        .eq('table_id', change.tableId)
        .eq('record_id', change.recordId)
        .limit(1)
        .throwOnError();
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
        (record.id !== undefined && record.id !== change.recordId)
      )
        throw new Error('Invalid Bitable snapshot');

      fields = Object.fromEntries(
        Object.entries(table.fields).map(([key, name]) => [
          key,
          record[name] ?? null,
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
    await database
      .rpc('sync_bitable_record', {
        p_file_token: change.fileToken,
        p_table_id: change.tableId,
        p_record_id: change.recordId,
        p_version: change.version,
        p_deleted: change.deleted,
        p_fields: fields,
        p_search: search,
        p_metadata: metadata,
      })
      .throwOnError();
  }

  /** Verify the event token and file/table allowlist before calling this method. */
  async syncEvent({
    event: { action_list = [], file_token, table_id, revision },
  }: BitableRecordChangedEvent) {
    const actions = new Map<string, BitableRecordChangedAction>();

    for (const action of action_list)
      if (action.record_id) actions.set(action.record_id, action);

    for (const action of actions.values())
      await this.sync({
        fileToken: file_token,
        tableId: table_id,
        recordId: action.record_id,
        version: revision,
        deleted: action.action === 'record_deleted',
      });
  }
}
