import {
  createServer,
  IncomingMessage,
  type RequestListener,
  ServerResponse,
} from 'node:http';
import { Socket } from 'node:net';

import type { NextApiRequest, NextApiResponse } from 'next';

export const apiRequest = (
  properties: Pick<NextApiRequest, 'method' | 'headers' | 'query' | 'cookies'> &
    Partial<Pick<NextApiRequest, 'url'>>,
) =>
  Object.assign(new IncomingMessage(new Socket()), {
    body: undefined,
    env: process.env,
    ...properties,
  });

export function response() {
  const server = new ServerResponse(new IncomingMessage(new Socket()));

  return Object.assign(server, {
    body: undefined as unknown,
    status(code: number) {
      server.statusCode = code;

      return this;
    },
    json(body: unknown) {
      this.body = body;

      return this;
    },
  });
}

export const nextResponse = (value: ReturnType<typeof response>) =>
  value as NextApiResponse & typeof value;

export async function requestAPI(
  handler: RequestListener,
  path: string,
  options?: RequestInit,
) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No server address');

    const result = await fetch(
      `http://127.0.0.1:${address.port}${path}`,
      options,
    );
    const text = await result.text();

    return {
      statusCode: result.status,
      body:
        text && result.headers.get('content-type')?.includes('application/json')
          ? JSON.parse(text)
          : text || undefined,
      headers: result.headers,
    };
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve())),
    );
  }
}
