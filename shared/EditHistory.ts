export interface EditHistoryField {
  field_id: string;
  field_name?: string;
  field_value?: unknown;
}

export type EditHistoryAction =
  'record_added' | 'record_edited' | 'record_deleted';

export interface EditHistory {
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
  beforeFields: EditHistoryField[];
  afterFields: EditHistoryField[];
  createdAt: number;
}

export type NewEditHistory = Omit<EditHistory, 'id'>;

export interface EditHistoryFilter {
  tableId: string;
  recordId: string;
  action?: EditHistoryAction;
  createdAfter?: number;
  pageIndex?: number;
  pageSize?: number;
}

export interface EditHistoryPage {
  pageData: EditHistory[];
  totalCount: number;
}
