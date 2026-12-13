import { isPlainObject, isString } from 'lodash';
import { createKoaRouter, withKoaRouter } from 'next-ssr-middleware';

import { getBitableFieldNames } from '../../../lib/BitableFieldNames';
import {
  BitableHistory,
  handleBitableRecordChanged,
} from '../../../lib/BitableHistory';
import {
  type BitableRecordChangedEvent,
  BitableSynchronizer,
  createLarkRecordReader,
} from '../../../lib/BitableSync';
import { createDatabaseClient } from '../../../lib/DatabaseClient';
import { lark, LarkEventEmitter } from '../../../lib/Lark';
import type { BitableSchema } from '../../../shared/BitableSchema';
import { isNonEmptyString, logFailure } from '../../../shared/utility';

export const config = { api: { bodyParser: false } };

export interface VerifiedBitableEvent extends BitableRecordChangedEvent {
  schema: '2.0';
  header: {
    event_id: string;
    event_type: 'drive.file.bitable_record_changed_v1';
    app_id: string;
    tenant_key: string;
    create_time: string;
    token: string;
  };
  event: BitableRecordChangedEvent['event'] & { file_type: 'bitable' };
}

class EventError extends Error {
  constructor(readonly status: number) {
    super('Lark event rejected');
  }
}

function tablesOf(value: unknown): BitableSchema {
  if (!Array.isArray(value) || !value.length) throw new EventError(503);

  const tables = value.map((table: unknown) => {
    if (
      !isPlainObject(table) ||
      !isNonEmptyString(table.id) ||
      !isNonEmptyString(table.fileToken) ||
      !isPlainObject(table.fields)
    )
      throw new EventError(503);

    const fields: Record<string, string> = {};

    for (const [name, field] of Object.entries(table.fields)) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) || !isNonEmptyString(field))
        throw new EventError(503);

      Object.defineProperty(fields, name, { value: field, enumerable: true });
    }

    return { id: table.id, fileToken: table.fileToken, fields };
  });

  if (new Set(tables.map(table => table.id)).size !== tables.length)
    throw new EventError(503);

  return tables;
}

function parseEvent(
  payload: Record<string, unknown>,
  tables: BitableSchema,
): VerifiedBitableEvent {
  const { header, event } = payload;
  if (
    payload.schema !== '2.0' ||
    !isPlainObject(header) ||
    !isPlainObject(event)
  )
    throw new EventError(403);

  const { event_id, app_id, tenant_key, create_time, token } = header;
  const { file_token, table_id, revision, action_list } = event;
  const validHeader =
    isNonEmptyString(event_id) &&
    isNonEmptyString(app_id) &&
    isNonEmptyString(tenant_key) &&
    isString(create_time) &&
    isString(token);
  const validTarget =
    isNonEmptyString(file_token) &&
    isNonEmptyString(table_id) &&
    typeof revision === 'number' &&
    Array.isArray(action_list);
  if (!validHeader || !validTarget) throw new EventError(400);

  const invalidType =
    header.event_type !== 'drive.file.bitable_record_changed_v1' ||
    event.file_type !== 'bitable';
  const invalidRevision = !Number.isSafeInteger(revision) || revision < 1;
  if (invalidType || invalidRevision) throw new EventError(400);

  const matches = tables.filter(
    ({ id, fileToken }) => id === table_id && fileToken === file_token,
  );
  if (matches.length !== 1) throw new EventError(403);

  const actions: BitableRecordChangedEvent['event']['action_list'] = [];

  for (const action of action_list) {
    if (
      !isPlainObject(action) ||
      (action.action !== 'record_added' &&
        action.action !== 'record_edited' &&
        action.action !== 'record_deleted') ||
      !isNonEmptyString(action.record_id)
    )
      throw new EventError(400);

    actions.push({
      ...action,
      action: action.action,
      record_id: action.record_id,
    });
  }

  return {
    ...payload,
    schema: '2.0',
    header: {
      ...header,
      event_id,
      event_type: 'drive.file.bitable_record_changed_v1',
      app_id,
      tenant_key,
      create_time,
      token,
    },
    event: {
      ...event,
      file_type: 'bitable',
      file_token,
      table_id,
      revision,
      action_list: actions,
    },
  };
}

function configuredTables() {
  const { BITABLE_DATABASE_CONFIG } = process.env;
  if (!BITABLE_DATABASE_CONFIG) throw new EventError(503);

  const configuration: unknown = JSON.parse(BITABLE_DATABASE_CONFIG);
  if (!isPlainObject(configuration)) throw new EventError(503);

  return tablesOf(configuration.tables);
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

router.post('/', async context => {
  context.set('Cache-Control', 'no-store');

  const verificationToken = process.env.LARK_EVENT_VERIFICATION_TOKEN;
  let tables: BitableSchema;
  try {
    if (!isNonEmptyString(verificationToken)) throw new EventError(503);
    tables = configuredTables();
    createDatabaseClient();
  } catch (error) {
    logFailure('Lark event configuration failed:', error);
    context.status = 503;
    context.body = { message: 'Event receiver unavailable' };

    return;
  }

  if (!context.is('application/json')) {
    context.status = 415;
    context.body = { message: 'Invalid event delivery' };

    return;
  }
  const payload: unknown = Reflect.get(context.request, 'body');
  if (!isPlainObject(payload)) {
    context.status = 400;
    context.body = { message: 'Invalid event delivery' };

    return;
  }

  const challenge = payload.type === 'url_verification';
  const { header } = payload;
  const token = challenge
    ? payload.token
    : isPlainObject(header) && header.token;
  if (
    token !== verificationToken ||
    (challenge && !isNonEmptyString(payload.challenge))
  ) {
    context.status = 403;
    context.body = { message: 'Invalid event delivery' };

    return;
  }

  let event: VerifiedBitableEvent | undefined;
  if (!challenge) {
    try {
      event = parseEvent(payload, tables);
    } catch (error) {
      context.status = error instanceof EventError ? error.status : 400;
      context.body = { message: 'Invalid event delivery' };

      return;
    }
  }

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
    context.status = previous.pending ? 503 : 200;
    context.body = previous.pending
      ? { message: 'Event processing in progress' }
      : {};

    return;
  }
  if (deliveryKey && deliveries.size >= 10000) {
    context.status = 503;
    context.body = { message: 'Event receiver busy' };

    return;
  }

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
    if (deliveryKey)
      deliveries.set(deliveryKey, {
        expires: Date.now() + 5 * 60 * 1000,
        pending: false,
      });

    context.body = challenge ? { challenge: payload.challenge } : {};
  } catch (error) {
    if (deliveryKey) deliveries.delete(deliveryKey);

    logFailure('Lark event processing failed:', error);
    context.status = 503;
    context.body = { message: 'Event processing failed' };
  }
});

export default withKoaRouter(router);
