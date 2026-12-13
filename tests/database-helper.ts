import { createClient } from '@supabase/supabase-js';

import { compatibleDatabase } from '../lib/DatabaseClient';

export const createTestDatabase = (fetcher: typeof fetch) =>
  compatibleDatabase(
    createClient('https://test.invalid', 'secret', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) =>
          fetcher(new URL(input + ''), {
            ...init,
            headers: new Headers(init?.headers),
          }),
      },
    }),
  );
