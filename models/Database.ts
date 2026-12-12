import { HTTPClient } from 'koajax';
import { BiDataTable, TableRecord } from 'mobx-lark';
import { DataObject, Filter, toggle } from 'mobx-restful';
import { buildURLData } from 'web-utility';

import type {
  DatabaseFilter,
  DatabaseQuery,
  DatabaseRecord,
} from '../shared/Database';
import { API_Host } from './configuration';

export const databaseClient = new HTTPClient({
  baseURI: `${API_Host}/api/database/`,
  responseType: 'json',
});

export function DatabaseTable<D extends DataObject>() {
  abstract class DatabaseTableModel extends BiDataTable<D>() {
    protected databaseFilter(filter: Filter<D>): DatabaseFilter {
      return { all: filter };
    }

    protected async queryDatabase(query: DatabaseQuery) {
      const params = buildURLData({
        ...query,
        filter: query.filter && JSON.stringify(query.filter),
        sort: query.sort && JSON.stringify(query.sort),
      });
      const { body } = await databaseClient.get<{
        pageData: DatabaseRecord[];
        totalCount: number;
      }>(`${encodeURIComponent(this.tableId)}?${params}`);

      if (!body) throw new Error('Empty database query response');

      return body;
    }

    protected async queryRecord(id: string) {
      const { body } = await databaseClient.get<DatabaseRecord>(
        `${encodeURIComponent(this.tableId)}/${encodeURIComponent(id)}`,
      );

      if (!body) throw new Error('Empty database record response');

      return body;
    }

    @toggle('downloading')
    override async getOne(id: string) {
      const record = await this.queryRecord(id);

      return (this.currentOne = this.normalize(record as TableRecord<D>));
    }

    override loadPage = async (
      pageIndex: number,
      pageSize: number,
      filter: Filter<D>,
    ): Promise<{ pageData: D[]; totalCount: number }> => {
      const { pageData, totalCount } = await this.queryDatabase({
        filter: this.databaseFilter(filter),
        sort: this.sort,
        page: pageIndex,
        size: pageSize,
      });

      return {
        pageData: pageData.map(record =>
          this.normalize(record as TableRecord<D>),
        ),
        totalCount,
      };
    };
  }

  return DatabaseTableModel;
}
