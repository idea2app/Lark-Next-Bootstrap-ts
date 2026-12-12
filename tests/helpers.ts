import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

import type { NextApiRequest, NextApiResponse } from 'next';

export function apiRequest(
  properties: Pick<NextApiRequest, 'method' | 'headers' | 'query' | 'cookies'>,
) {
  return Object.assign(new IncomingMessage(new Socket()), {
    body: undefined,
    env: process.env,
    ...properties,
  });
}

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

export function nextResponse(value: ReturnType<typeof response>) {
  return value as NextApiResponse & typeof value;
}
