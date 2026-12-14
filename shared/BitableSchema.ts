export interface BitableTableDefinition {
  id: string;
  fileToken: string;
  /** Logical field names mapped to their Lark field names. */
  fields: Readonly<Record<string, string>>;
}

export type BitableSchema = readonly BitableTableDefinition[];

/** Applications must explicitly configure their own tables and fields. */
export const bitableTables: BitableSchema = [];
