export interface CloudBaseOptions {
  envId: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export interface CloudBaseRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  query?: URLSearchParams;
  headers?: Record<string, string>;
  body?: unknown;
}

export class CloudBaseClient {
  private readonly baseURL: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;

  constructor({ envId, apiKey, fetch: fetcher = fetch }: CloudBaseOptions) {
    if (!/^[a-zA-Z0-9-]+$/.test(envId) || !apiKey)
      throw new TypeError('Invalid CloudBase configuration');
    this.baseURL = `https://${envId}.api.tcloudbasegateway.com/v1/rdb/rest/`;
    this.apiKey = apiKey;
    this.fetcher = fetcher;
  }

  async request<T>(resource: string, options: CloudBaseRequestOptions = {}) {
    if (!/^(?:rpc\/)?[a-zA-Z_][a-zA-Z0-9_]*$/.test(resource))
      throw new TypeError('Invalid CloudBase resource');
    const url = new URL(resource, this.baseURL);
    if (options.query) url.search = options.query.toString();
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${this.apiKey}`);
    if (options.body !== undefined)
      headers.set('Content-Type', 'application/json');
    const response = await this.fetcher(url, {
      method: options.method || 'GET',
      headers,
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    });
    if (!response.ok)
      throw new Error(`CloudBase request failed (${response.status})`);
    const text = await response.text();

    return {
      data: (text ? JSON.parse(text) : null) as T,
      headers: response.headers,
    };
  }
}
