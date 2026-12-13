export interface EditHistoryField<FieldValue = unknown> {
  field_id: string;
  field_name?: string;
  field_value?: FieldValue;
}

export type EditHistoryAction =
  'record_added' | 'record_edited' | 'record_deleted';

export interface EditHistory<FieldValue = unknown> {
  id: string;
  eventId: string;
  eventIndex: number;
  action: EditHistoryAction;
  appId: string;
  tenantKey: string;
  fileToken: string;
  tableId: string;
  recordId: string;
  revision: number | null;
  operator: Record<string, string> | null;
  beforeFields: EditHistoryField<FieldValue>[];
  afterFields: EditHistoryField<FieldValue>[];
  createdAt: number;
}

export type NewEditHistory<FieldValue = unknown> = Omit<
  EditHistory<FieldValue>,
  'id'
>;

export interface EditHistoryFilter {
  tableId: string;
  recordId: string;
  action?: EditHistoryAction;
  createdAfter?: number;
  pageIndex?: number;
  pageSize?: number;
}
