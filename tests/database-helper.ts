import { createClient } from '@supabase/supabase-js';

import { compatibleDatabase } from '../lib/DatabaseClient';

export function createTestDatabase(fetcher: typeof fetch) {
  return compatibleDatabase(
    createClient('https://test.invalid', 'secret', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) =>
          fetcher(new URL(String(input)), {
            ...init,
            headers: new Headers(init?.headers),
          }),
      },
    }),
  );
}
