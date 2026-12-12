import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';

import type { NextApiHandler, NextApiRequest } from 'next';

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
import { CloudBaseClient } from '../../../lib/CloudBase';
import type { BitableSchema } from '../../../shared/BitableSchema';

export const config = { api: { bodyParser: false } };

type ObjectValue = Record<string, unknown>;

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
}

export interface LarkEventOptions {
  encryptKey: string;
  verificationToken: string;
  appId: string;
  tenantKey: string;
  tables: BitableSchema;
  processEvent: (event: VerifiedBitableEvent) => Promise<void>;
}

class EventError extends Error {
  constructor(readonly status: number) {
    super('Lark event rejected');
  }
}

const isObject = (value: unknown): value is ObjectValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function sameSecret(value: unknown, expected: string) {
  return (
    typeof value === 'string' &&
    timingSafeEqual(
      createHash('sha256').update(value).digest(),
      createHash('sha256').update(expected).digest(),
    )
  );
}

function tablesOf(value: unknown): BitableSchema {
  if (!Array.isArray(value) || !value.length) throw new EventError(503);

  const tables = value.map((table: unknown) => {
    if (
      !isObject(table) ||
      !isString(table.id) ||
      !isString(table.fileToken) ||
      !isObject(table.fields)
    )
      throw new EventError(503);

    const fields: Record<string, string> = {};
    for (const [name, field] of Object.entries(table.fields)) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) || !isString(field))
        throw new EventError(503);

      Object.defineProperty(fields, name, { value: field, enumerable: true });
    }

    return { id: table.id, fileToken: table.fileToken, fields };
  });
  if (new Set(tables.map(table => table.id)).size !== tables.length)
    throw new EventError(503);

  return tables;
}

async function readBody(request: NextApiRequest) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 1024 * 1024) throw new EventError(413);

    chunks.push(bytes);
  }

  return Buffer.concat(chunks);
}

function decryptBody(body: Buffer, key: string): ObjectValue {
  const wrapper: unknown = JSON.parse(body.toString('utf8'));
  if (
    !isObject(wrapper) ||
    typeof wrapper.encrypt !== 'string' ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      wrapper.encrypt,
    )
  )
    throw new EventError(400);

  const encrypted = Buffer.from(wrapper.encrypt, 'base64');
  if (encrypted.length < 32 || encrypted.length % 16 !== 0)
    throw new EventError(400);

  const decipher = createDecipheriv(
    'aes-256-cbc',
    createHash('sha256').update(key).digest(),
    encrypted.subarray(0, 16),
  );
  const data: unknown = JSON.parse(
    Buffer.concat([
      decipher.update(encrypted.subarray(16)),
      decipher.final(),
    ]).toString('utf8'),
  );
  if (!isObject(data)) throw new EventError(400);

  return data;
}

function requestSignature(
  request: NextApiRequest,
  body: Buffer,
  encryptKey: string,
): string {
  const timestamp = request.headers['x-lark-request-timestamp'],
    nonce = request.headers['x-lark-request-nonce'],
    signature = request.headers['x-lark-signature'];

  if (
    typeof timestamp !== 'string' ||
    !/^\d{10}$/.test(timestamp) ||
    typeof nonce !== 'string' ||
    !nonce.length ||
    nonce.length > 256 ||
    typeof signature !== 'string' ||
    !/^[a-fA-F0-9]{64}$/.test(signature) ||
    Math.abs(Date.now() - Number(timestamp) * 1000) > 5 * 60 * 1000
  )
    throw new EventError(401);

  const expected = createHash('sha256')
    .update(timestamp + nonce + encryptKey)
    .update(body)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex')))
    throw new EventError(401);

  return expected.toString('hex');
}

function verifyEvent(
  payload: ObjectValue,
  options: LarkEventOptions,
): VerifiedBitableEvent {
  const { header, event } = payload;
  if (
    payload.schema !== '2.0' ||
    !isObject(header) ||
    !isObject(event) ||
    !sameSecret(header.token, options.verificationToken) ||
    header.app_id !== options.appId ||
    header.tenant_key !== options.tenantKey
  )
    throw new EventError(403);
  if (
    !isString(header.event_id) ||
    header.event_type !== 'drive.file.bitable_record_changed_v1' ||
    typeof header.create_time !== 'string' ||
    !/^\d+$/.test(header.create_time) ||
    !Number.isSafeInteger(Number(header.create_time)) ||
    Number(header.create_time) < 1 ||
    Number(header.create_time) > 8640000000000000 ||
    event.file_type !== 'bitable' ||
    !isString(event.file_token) ||
    !isString(event.table_id) ||
    typeof event.revision !== 'number' ||
    !Number.isSafeInteger(event.revision) ||
    event.revision < 1 ||
    !Array.isArray(event.action_list)
  )
    throw new EventError(400);
  if (
    options.tables.filter(
      table =>
        table.id === event.table_id && table.fileToken === event.file_token,
    ).length !== 1
  )
    throw new EventError(403);

  const actions: BitableRecordChangedEvent['event']['action_list'] = [];
  for (const action of event.action_list) {
    if (
      !isObject(action) ||
      (action.action !== 'record_added' &&
        action.action !== 'record_edited' &&
        action.action !== 'record_deleted') ||
      !isString(action.record_id)
    )
      throw new EventError(400);

    for (const fields of [action.before_value, action.after_value]) {
      if (fields === undefined) continue;
      if (!Array.isArray(fields)) throw new EventError(400);
      const ids = new Set<string>();
      for (const field of fields) {
        if (
          !isObject(field) ||
          !isString(field.field_id) ||
          ids.has(field.field_id) ||
          ('field_value' in field && typeof field.field_value !== 'string') ||
          ('field_name' in field && typeof field.field_name !== 'string')
        )
          throw new EventError(400);

        ids.add(field.field_id);
        if (typeof field.field_value === 'string')
          JSON.parse(field.field_value);
      }
    }
    actions.push({
      ...action,
      action: action.action,
      record_id: action.record_id,
    });
  }
  if (
    event.operator_id !== undefined &&
    (!isObject(event.operator_id) ||
      Object.values(event.operator_id).some(value => !isString(value)))
  )
    throw new EventError(400);

  return {
    ...payload,
    schema: '2.0',
    header: {
      ...header,
      event_id: header.event_id,
      event_type: 'drive.file.bitable_record_changed_v1',
      app_id: options.appId,
      tenant_key: options.tenantKey,
      create_time: header.create_time,
      token: options.verificationToken,
    },
    event: {
      ...event,
      file_token: event.file_token,
      table_id: event.table_id,
      revision: event.revision,
      action_list: actions,
    },
  };
}

/**
 * Secure Encrypt Key mode only. URL verification is exempt from request
 * signatures in the official protocol, but must decrypt and pass token checks.
 * Regular deliveries require signature, token and explicit identity allowlists.
 * Replay state is process-local; storage must remain idempotent across replicas.
 */
export function createLarkEventHandler(
  resolveOptions: () =>
    LarkEventOptions | null | Promise<LarkEventOptions | null>,
): NextApiHandler {
  const deliveries = new Map<string, { expires: number; pending: boolean }>();

  return async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');

      return response.status(405).json({ message: 'Method not allowed' });
    }

    let options: LarkEventOptions | null;
    try {
      options = await resolveOptions();
      if (
        !options ||
        !isString(options.encryptKey) ||
        !isString(options.verificationToken) ||
        !isString(options.appId) ||
        !isString(options.tenantKey) ||
        !options.tables.length
      )
        return response
          .status(503)
          .json({ message: 'Event receiver unavailable' });
    } catch (error) {
      console.error(
        'Lark event configuration failed:',
        error instanceof Error ? error.name : typeof error,
      );

      return response
        .status(503)
        .json({ message: 'Event receiver unavailable' });
    }

    let verified: VerifiedBitableEvent, deliveryKey: string;
    try {
      const contentType = request.headers['content-type'];
      if (
        typeof contentType !== 'string' ||
        !/^application\/json(?:\s*;|$)/i.test(contentType)
      )
        throw new EventError(415);
      const body = await readBody(request);
      // Verify signed raw bytes before decrypting, when the headers are present.
      const hasSignature = request.headers['x-lark-signature'] !== undefined;
      const signature = hasSignature
        ? requestSignature(request, body, options.encryptKey)
        : undefined;
      const payload = decryptBody(body, options.encryptKey);
      if (payload.type === 'url_verification') {
        if (
          !sameSecret(payload.token, options.verificationToken) ||
          !isString(payload.challenge) ||
          (payload.app_id !== undefined && payload.app_id !== options.appId) ||
          (payload.tenant_key !== undefined &&
            payload.tenant_key !== options.tenantKey)
        )
          throw new EventError(403);

        return response.status(200).json({ challenge: payload.challenge });
      }
      if (!signature) throw new EventError(401);
      verified = verifyEvent(payload, options);
      deliveryKey = createHash('sha256')
        .update(
          JSON.stringify([
            options.appId,
            options.tenantKey,
            verified.header.event_id,
          ]),
        )
        .digest('hex');
    } catch (error) {
      const status = error instanceof EventError ? error.status : 400;

      return response
        .status(status)
        .json({ message: 'Invalid event delivery' });
    }

    const now = Date.now();
    for (const [key, value] of deliveries)
      if (!value.pending && value.expires < now) deliveries.delete(key);
    const previous = deliveries.get(deliveryKey);
    if (previous)
      return previous.pending
        ? response.status(503).json({ message: 'Event processing in progress' })
        : response.status(200).json({});
    if (deliveries.size >= 10000)
      return response.status(503).json({ message: 'Event receiver busy' });

    deliveries.set(deliveryKey, {
      expires: now + 5 * 60 * 1000,
      pending: true,
    });
    try {
      await options.processEvent(verified);
      deliveries.set(deliveryKey, {
        expires: Date.now() + 5 * 60 * 1000,
        pending: false,
      });

      return response.status(200).json({});
    } catch (error) {
      deliveries.delete(deliveryKey);
      console.error(
        'Lark event processing failed:',
        error instanceof Error ? error.name : typeof error,
      );

      return response.status(503).json({ message: 'Event processing failed' });
    }
  };
}

/**
 * LARK_EVENT_CONFIG: {"appId":"...","tenantKey":"..."}.
 * Also set LARK_EVENT_ENCRYPT_KEY, LARK_EVENT_VERIFICATION_TOKEN,
 * CLOUDBASE_ENV_ID, CLOUDBASE_API_KEY and BITABLE_DATABASE_CONFIG.tables.
 * Configure the same Encrypt Key in Lark; no plaintext-only fallback exists.
 */
async function configuredOptions(): Promise<LarkEventOptions | null> {
  const {
    LARK_EVENT_CONFIG,
    LARK_EVENT_ENCRYPT_KEY,
    LARK_EVENT_VERIFICATION_TOKEN,
    BITABLE_DATABASE_CONFIG,
    CLOUDBASE_ENV_ID,
    CLOUDBASE_API_KEY,
  } = process.env;
  if (
    !LARK_EVENT_CONFIG ||
    !LARK_EVENT_ENCRYPT_KEY ||
    !LARK_EVENT_VERIFICATION_TOKEN ||
    !BITABLE_DATABASE_CONFIG ||
    !CLOUDBASE_ENV_ID ||
    !CLOUDBASE_API_KEY
  )
    return null;

  const identity: unknown = JSON.parse(LARK_EVENT_CONFIG),
    databaseConfig: unknown = JSON.parse(BITABLE_DATABASE_CONFIG);
  if (
    !isObject(identity) ||
    !isString(identity.appId) ||
    !isString(identity.tenantKey) ||
    !isObject(databaseConfig)
  )
    throw new EventError(503);
  const tables = tablesOf(databaseConfig.tables),
    database = new CloudBaseClient({
      envId: CLOUDBASE_ENV_ID,
      apiKey: CLOUDBASE_API_KEY,
    });

  return {
    encryptKey: LARK_EVENT_ENCRYPT_KEY,
    verificationToken: LARK_EVENT_VERIFICATION_TOKEN,
    appId: identity.appId,
    tenantKey: identity.tenantKey,
    tables,
    processEvent: async event => {
      const { lark } = await import('../../../lib/Lark');
      const history = new BitableHistory(database),
        synchronizer = new BitableSynchronizer({
          database,
          schema: tables,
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
  };
}

export default createLarkEventHandler(configuredOptions);
