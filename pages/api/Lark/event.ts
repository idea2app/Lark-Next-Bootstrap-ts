import Koa from 'koa';
import { isPlainObject } from 'lodash';
import { createKoaRouter, withKoaRouter } from 'next-ssr-middleware';

import {
  BitableHistory,
  handleBitableRecordChanged,
} from '../../../lib/BitableHistory';
import {
  BitableSynchronizer,
  createLarkRecordReader,
  type VerifiedBitableRecordChangedEvent,
} from '../../../lib/BitableSync';
import { createDatabaseClient } from '../../../lib/DatabaseClient';
import { koaErrorHandler } from '../../../lib/Koa';
import {
  getBitableFieldNames,
  lark,
  LarkEventEmitter,
} from '../../../lib/Lark';
import type { BitableSchema } from '../../../shared/BitableSchema';
import { isNonEmptyString, logFailure } from '../../../shared/utility';

export const config = { api: { bodyParser: false } };

export interface VerifiedBitableEvent extends VerifiedBitableRecordChangedEvent {
  schema: '2.0';
  header: VerifiedBitableRecordChangedEvent['header'] & { token: string };
}

function tablesOf({ tables }: { tables: unknown }): BitableSchema {
  if (!Array.isArray(tables) || !tables.length)
    throw Koa.createHttpError(503, 'Event receiver unavailable');

  const parsedTables = tables.map((table: unknown) => {
    if (
      !isPlainObject(table) ||
      !isNonEmptyString(table.id) ||
      !isNonEmptyString(table.fileToken) ||
      !isPlainObject(table.fields)
    )
      throw Koa.createHttpError(503, 'Event receiver unavailable');

    const fields: Record<string, string> = {};

    for (const [name, field] of Object.entries(table.fields)) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) || !isNonEmptyString(field))
        throw Koa.createHttpError(503, 'Event receiver unavailable');

      fields[name] = field;
    }

    return { id: table.id, fileToken: table.fileToken, fields };
  });

  if (new Set(parsedTables.map(({ id }) => id)).size !== parsedTables.length)
    throw Koa.createHttpError(503, 'Event receiver unavailable');

  return parsedTables;
}

function parseEvent({
  payload,
  tables,
}: {
  payload: Record<string, unknown>;
  tables: BitableSchema;
}): VerifiedBitableEvent {
  if (!isPlainObject(payload.event))
    throw Koa.createHttpError(400, 'Invalid event delivery');

  const event = payload as unknown as VerifiedBitableEvent;
  if (
    event.schema !== '2.0' ||
    event.header.event_type !== 'drive.file.bitable_record_changed_v1' ||
    event.event.file_type !== 'bitable'
  )
    throw Koa.createHttpError(400, 'Invalid event delivery');

  if (
    !tables.some(
      ({ id, fileToken }) =>
        id === event.event.table_id && fileToken === event.event.file_token,
    )
  )
    throw Koa.createHttpError(403, 'Invalid event delivery');

  return event;
}

function configuredTables() {
  const { BITABLE_DATABASE_CONFIG } = process.env;
  if (!BITABLE_DATABASE_CONFIG)
    throw Koa.createHttpError(503, 'Event receiver unavailable');

  const configuration: unknown = JSON.parse(BITABLE_DATABASE_CONFIG);
  if (!isPlainObject(configuration))
    throw Koa.createHttpError(503, 'Event receiver unavailable');

  return tablesOf({ tables: configuration.tables });
}

const router = createKoaRouter(import.meta.url);
const deliveries = new Map<string, { expires: number; pending: boolean }>();

export const eventEmitter = new LarkEventEmitter<VerifiedBitableEvent>().on({
  header: { event_type: 'drive.file.bitable_record_changed_v1' },
  event: { file_type: 'bitable' },
  handler: async event => {
    const database = createDatabaseClient(),
      history = new BitableHistory(database),
      synchronizer = new BitableSynchronizer({
        database,
        schema: configuredTables(),
        readRecord: createLarkRecordReader(lark),
      });

    await synchronizer.syncEvent(event);
    await lark.getAccessToken();
    await handleBitableRecordChanged(
      event,
      entries => history.insert(entries),
      (fileToken, tableId) =>
        getBitableFieldNames(lark.client, fileToken, tableId),
    );
  },
});

router.post('/', koaErrorHandler, async context => {
  context.set('Cache-Control', 'no-store');

  const verificationToken = process.env.LARK_EVENT_VERIFICATION_TOKEN;
  if (!isNonEmptyString(verificationToken))
    context.throw(503, 'Event receiver unavailable');

  const tables = configuredTables();
  createDatabaseClient();

  if (!context.is('application/json'))
    context.throw(415, 'Invalid event delivery');

  const payload: unknown = Reflect.get(context.request, 'body');
  if (!isPlainObject(payload))
    return context.throw(400, 'Invalid event delivery');

  const challenge = payload.type === 'url_verification';
  const { header } = payload;
  const token = challenge
    ? payload.token
    : isPlainObject(header) && header.token;
  if (
    token !== verificationToken ||
    (challenge && !isNonEmptyString(payload.challenge))
  )
    context.throw(403, 'Invalid event delivery');

  const event = challenge ? undefined : parseEvent({ payload, tables });
  const now = Date.now();

  for (const [key, delivery] of deliveries)
    if (!delivery.pending && delivery.expires < now) deliveries.delete(key);

  const deliveryKey =
    event &&
    JSON.stringify([
      event.header.app_id,
      event.header.tenant_key,
      event.header.event_id,
    ]);
  const previous = deliveryKey && deliveries.get(deliveryKey);
  if (previous) {
    if (previous.pending) context.throw(503, 'Event processing in progress');

    context.body = {};

    return;
  }
  if (deliveryKey && deliveries.size >= 10000)
    context.throw(503, 'Event receiver busy');

  if (deliveryKey)
    deliveries.set(deliveryKey, {
      expires: now + 5 * 60 * 1000,
      pending: true,
    });

  try {
    for (const fileToken of new Set(tables.map(table => table.fileToken)))
      await eventEmitter.subscribeTo(fileToken, 'bitable');
    await eventEmitter.ready();

    if (event) await eventEmitter.emit(event);
  } catch (error) {
    if (deliveryKey) deliveries.delete(deliveryKey);

    logFailure('Lark event processing failed:', error);
    throw Koa.createHttpError(503, 'Event processing failed');
  }

  if (deliveryKey)
    deliveries.set(deliveryKey, {
      expires: Date.now() + 5 * 60 * 1000,
      pending: false,
    });

  context.body = challenge ? { challenge: payload.challenge } : {};
});

export default withKoaRouter(router);
