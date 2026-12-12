import { createPageStream } from 'mobx-lark';
import type { RESTClient } from 'mobx-restful';

export async function getBitableFieldNames(
  client: RESTClient,
  fileToken: string,
  tableId: string,
): Promise<ReadonlyMap<string, string>> {
  const fields = createPageStream<{ field_id: string; field_name: string }>(
    client,
    `bitable/v1/apps/${encodeURIComponent(fileToken)}/tables/${encodeURIComponent(tableId)}/fields`,
    () => {},
  );
  const names = new Map<string, string>();

  for await (const { field_id, field_name } of fields) {
    if (!field_id || !field_name) throw new Error('Invalid Bitable field');
    names.set(field_id, field_name);
  }

  return names;
}
