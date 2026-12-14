import type { TableRecord, TableRecordFields } from 'mobx-lark';
import { z } from 'zod';

const databaseFilterValueSchema = z.record(z.string(), z.unknown());

const databaseFilterObjectSchema = z
  .object({
    all: databaseFilterValueSchema.optional(),
    any: databaseFilterValueSchema.optional(),
    equal: databaseFilterValueSchema.optional(),
  })
  .partial()
  .strict();

const databaseSortObjectSchema = z.partialRecord(
  z.string(),
  z.enum(['ASC', 'DESC']),
);

const jsonObjectSchema = z
  .string()
  .optional()
  .transform((value, context) => {
    if (value === undefined) return {};

    try {
      return JSON.parse(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'Invalid query' });

      return z.NEVER;
    }
  })
  .pipe(z.record(z.string(), z.unknown()));

export const databaseFilterSchema = jsonObjectSchema.pipe(
  databaseFilterObjectSchema,
);

export const databaseSortSchema = jsonObjectSchema.pipe(
  databaseSortObjectSchema,
);

export const databaseQuerySchema = z.object({
  filter: databaseFilterObjectSchema.optional(),
  sort: databaseSortObjectSchema.optional(),
  page: z.number().optional(),
  size: z.number().optional(),
});

export type DatabaseFilter = z.infer<typeof databaseFilterObjectSchema>;
export type DatabaseQuery = z.infer<typeof databaseQuerySchema>;

export type DatabaseRecord = TableRecord<TableRecordFields>;

export interface DatabasePrincipal {
  id: string;
  claims?: Readonly<Record<string, unknown>>;
}
