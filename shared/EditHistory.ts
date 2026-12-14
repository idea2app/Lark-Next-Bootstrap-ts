import { z } from 'zod';

export const editHistoryActionSchema = z.enum([
  'record_added',
  'record_edited',
  'record_deleted',
]);

export const editHistoryFieldSchema = z.object({
  field_id: z.string(),
  field_name: z.string().optional(),
  field_value: z.unknown().optional(),
});

export const editHistoryEventFieldSchema = editHistoryFieldSchema.extend({
  field_value: z.string().optional(),
});

export const editHistorySchema = z.object({
  id: z.string(),
  eventId: z.string(),
  eventIndex: z.number(),
  action: editHistoryActionSchema,
  appId: z.string(),
  tenantKey: z.string(),
  fileToken: z.string(),
  tableId: z.string(),
  recordId: z.string(),
  revision: z.number().nullable(),
  operator: z.record(z.string(), z.string()).nullable(),
  beforeFields: z.array(editHistoryFieldSchema),
  afterFields: z.array(editHistoryFieldSchema),
  createdAt: z.number(),
});

export const newEditHistorySchema = editHistorySchema.omit({ id: true });

export const editHistoryFilterSchema = z.object({
  tableId: z.string(),
  recordId: z.string(),
  action: editHistoryActionSchema.optional(),
  createdAfter: z.number().optional(),
  pageIndex: z.number().optional(),
  pageSize: z.number().optional(),
});

export const editHistoryQuerySchema = editHistoryFilterSchema.extend({
  fileToken: z.string(),
});

export type EditHistoryAction = z.infer<typeof editHistoryActionSchema>;
export type EditHistoryField = z.infer<typeof editHistoryFieldSchema>;
export type EditHistoryEventField = z.infer<typeof editHistoryEventFieldSchema>;
export type EditHistory = z.infer<typeof editHistorySchema>;
export type NewEditHistory = z.infer<typeof newEditHistorySchema>;
export type EditHistoryFilter = z.infer<typeof editHistoryFilterSchema>;
export type EditHistoryQuery = z.infer<typeof editHistoryQuerySchema>;
