import type { DataObject } from 'mobx-restful';
import type { AbstractClass } from 'web-utility';

import type { DatabaseTable } from '../models/Database';
import type { DatabaseQuery, DatabaseRecord } from '../shared/Database';
import {
  type DatabaseAccess,
  DatabaseError,
  queryBitableDatabase,
  queryBitableRecord,
} from './BitableQuery';

export interface ServerDatabaseReader {
  list(
    tableId: string,
    query: DatabaseQuery,
  ): Promise<{ pageData: DatabaseRecord[]; totalCount: number }>;
  get(tableId: string, id: string): Promise<DatabaseRecord>;
}

export function createServerDatabaseReader(
  access: DatabaseAccess,
): ServerDatabaseReader {
  return {
    list: (tableId, query) => queryBitableDatabase(tableId, query, access),
    async get(tableId, id) {
      const record = await queryBitableRecord(tableId, id, access);

      if (!record) throw new DatabaseError('Database record not found', 404);

      return record;
    },
  };
}

type DatabaseModel<D extends DataObject> = InstanceType<
  ReturnType<typeof DatabaseTable<D>>
>;

type DatabaseModelClass<D extends DataObject> = new (
  ...args: ConstructorParameters<AbstractClass<DatabaseModel<D>>>
) => DatabaseModel<D>;

export const ServerDatabase =
  <D extends DataObject>() =>
  <M extends DatabaseModelClass<D>>(Base: M, reader: ServerDatabaseReader) =>
    class extends Base {
      protected override queryDatabase(query: DatabaseQuery) {
        return reader.list(this.tableId, query);
      }

      protected override queryRecord(id: string) {
        return reader.get(this.tableId, id);
      }
    };
