import { Context, Middleware } from 'koa';
import { HTTPError } from 'koajax';
import { isMatch, isPlainObject, isString } from 'lodash';
import { marked } from 'marked';
import {
  type BiDataQueryOptions,
  BiDataTable,
  createPageStream,
  LarkApp,
  type LarkData,
  normalizeTextArray,
  type TableCellText,
} from 'mobx-lark';
import type { DataObject, RESTClient } from 'mobx-restful';
import { oauth2Signer } from 'next-ssr-middleware';
import { fetch } from 'undici';
import { buildURLData } from 'web-utility';

import { LarkAppMeta } from '../models/configuration';
import { logFailure } from '../shared/utility';

export const lark = new LarkApp(LarkAppMeta);

export async function getBitableFieldNames(
  client: RESTClient,
  fileToken: string,
  tableId: string,
): Promise<ReadonlyMap<string, string>> {
  const fields = createPageStream<Record<'field_id' | 'field_name', string>>(
      client,
      `bitable/v1/apps/${fileToken}/tables/${tableId}/fields`,
      () => {},
    ),
    names = new Map<string, string>();

  for await (const { field_id, field_name } of fields)
    if (field_id && field_name && !names.has(field_id))
      names.set(field_id, field_name);

  return names;
}

export class LarkRecordModel extends BiDataTable<DataObject>() {
  queryOptions: BiDataQueryOptions = {
    automatic_fields: true,
    text_field_as_array: false,
  };
  client = lark.client;
}

export interface LarkEvent<E = unknown> {
  challenge?: string;
  token?: string;
  header?: {
    event_id?: string;
    event_type?: string;
    create_time?: string;
    token?: string;
    tenant_key?: string;
    app_id?: string;
  };
  event?: E;
}

export interface EventRegistration<E extends LarkEvent> {
  header?: Partial<NonNullable<E['header']>>;
  event?: Partial<NonNullable<E['event']>>;
  handler(body: E): unknown | Promise<unknown>;
}

export class LarkEventEmitter<E extends LarkEvent = LarkEvent> {
  private readonly registrations: EventRegistration<E>[] = [];
  private readonly subscribedFiles = new Map<string, Promise<void>>();
  private registered: Promise<void> = Promise.resolve();
  private failed = false;

  constructor(
    private readonly verificationToken:
      string | (() => string | undefined) = () =>
      process.env.LARK_EVENT_VERIFICATION_TOKEN,
    private readonly app: Pick<LarkApp, 'getAccessToken' | 'client'> = lark,
  ) {}

  on(registration: EventRegistration<E>) {
    this.registrations.push(registration);
    this.registered = this.registered.then(() =>
      this.subscribe(registration.event),
    );
    void this.registered.catch(error =>
      logFailure('Failed to subscribe Lark events', error),
    );

    return this;
  }

  static verify(token: unknown, expected?: string) {
    if (!expected || token !== expected)
      throw new Error('Invalid Lark event token');
  }

  subscribeTo(file_token: string, file_type: string) {
    return this.subscribe({ file_token, file_type });
  }

  private async subscribe(event: unknown) {
    if (!isPlainObject(event)) return;

    const { file_token, file_type } = event;
    if (!isString(file_token) || !isString(file_type)) return;

    const existing = this.subscribedFiles.get(file_token);
    if (existing) return existing;

    const subscription = this.subscribeFile(file_token, file_type);
    this.subscribedFiles.set(file_token, subscription);
    try {
      await subscription;
    } catch (error) {
      this.subscribedFiles.delete(file_token);
      throw error;
    }
  }

  private async subscribeFile(fileToken: string, fileType: string) {
    await this.app.getAccessToken();

    const path = `drive/v1/files/${fileToken}`,
      query = buildURLData({
        file_type: fileType,
        ...(fileType === 'folder' && {
          event_type: 'file.created_in_folder_v1',
        }),
      });
    let subscribed = false;

    try {
      const { body } = await this.app.client.get<
        LarkData<{ is_subscribe: boolean }>
      >(`${path}/get_subscribe?${query}`);

      subscribed = !!body?.data?.is_subscribe;
    } catch (error) {
      if (
        !(error instanceof HTTPError) ||
        (error.response.body as LarkData<Record<string, unknown>>)?.code !==
          1069605
      )
        throw error;
    }
    if (!subscribed) await this.app.client.post(`${path}/subscribe?${query}`);
  }

  async ready() {
    if (this.failed) {
      this.failed = false;
      this.registered = Promise.resolve();

      for (const { event } of this.registrations)
        this.registered = this.registered.then(() => this.subscribe(event));
    }
    try {
      await this.registered;
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }

  async emit(body: E) {
    const expected =
      typeof this.verificationToken === 'function'
        ? this.verificationToken()
        : this.verificationToken;
    LarkEventEmitter.verify(body.header?.token, expected);
    await this.ready();

    const matched = this.registrations.filter(
      ({ header, event }) =>
        (!header || isMatch(body, { header })) &&
        (!event || isMatch(body, { event })),
    );
    if (matched.length)
      await Promise.all(matched.map(({ handler }) => handler(body)));
    else console.warn('No matching Lark event handler found');
  }
}

export const normalizeMarkdownArray = (list: TableCellText[]) =>
  normalizeTextArray(list).map(text => marked(text) as string);

export const proxyLark = async <T extends LarkData>({
  method,
  url,
  headers: { host, authorization, ...headers },
  request,
}: Context) => {
  await lark.getAccessToken();

  const path = url!.slice(`/api/Lark/`.length),
    body = Reflect.get(request, 'body');

  // @ts-expect-error Type compatibility issue
  return lark.client.request<T>({ method, path, headers, body });
};

export const proxyLarkAll: Middleware = async context => {
  const { status, body } = await proxyLark(context);

  context.status = status;
  context.body = body;
};

export const larkOauth2 = oauth2Signer({
  signInURL: URI => new LarkApp(LarkAppMeta).getWebSignInURL(URI),
  accessToken: ({ code }) => new LarkApp(LarkAppMeta).getUserAccessToken(code),
  userProfile: accessToken => {
    const { secret, ...option } = LarkAppMeta;

    return new LarkApp({ ...option, accessToken }).getUserMeta();
  },
});

type AttachmentMeta = Record<`${'table' | 'field' | 'record'}Id`, string>;

export async function downloadLarkFile(
  id: string,
  { tableId, fieldId, recordId } = {} as AttachmentMeta,
) {
  const token = await lark.getAccessToken();

  const extra = tableId && {
    bitablePerm: { tableId, attachments: { [fieldId]: { [recordId]: [id] } } },
  };

  return fetch(
    lark.client.baseURI +
      `drive/v1/medias/${id}/download?${buildURLData({ extra })}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
}
