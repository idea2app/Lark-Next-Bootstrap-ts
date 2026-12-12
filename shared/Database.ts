import type { TableRecord, TableRecordFields } from 'mobx-lark';
import type { DataObject } from 'mobx-restful';

export interface DatabaseFilter {
  all?: DataObject;
  any?: DataObject;
  equal?: DataObject;
}

export interface DatabaseQuery {
  filter?: DatabaseFilter;
  sort?: Partial<Record<string, 'ASC' | 'DESC'>>;
  page?: number;
  size?: number;
}

export type DatabaseRecord = TableRecord<TableRecordFields>;

export interface DatabasePrincipal {
  id: string;
  claims?: Readonly<Record<string, unknown>>;
}
