import { ListModel, PageData } from 'mobx-restful';
import { buildURLData } from 'web-utility';

import type { EditHistory, EditHistoryFilter } from '../shared/EditHistory';
import { larkClient } from './Base';

export class EditHistoryModel extends ListModel<
  EditHistory,
  EditHistoryFilter
> {
  client = larkClient;
  baseURI = 'bitable/edit-history';

  async loadPage(
    pageIndex: number,
    pageSize: number,
    filter: EditHistoryFilter,
  ): Promise<PageData<EditHistory>> {
    const { body } = await this.client.get<PageData<EditHistory>>(
      `${this.baseURI}?${buildURLData({ ...filter, pageIndex, pageSize })}`,
    );

    if (!body) throw new Error('The edit history API returned no data');

    return body;
  }
}
