-- Install with a privileged SQL connection. Grant table access and function
-- execution only to the backend service role; deny all client-facing roles.
-- A backend role without BYPASSRLS also needs an explicit RLS policy:
-- create policy bitable_backend on public.bitable_records
--   to backend_role using (true) with check (true);
-- grant select, insert, update on public.bitable_records to backend_role;
-- grant execute on function public.sync_bitable_record(text, text, text, bigint,
--   boolean, jsonb, jsonb, jsonb) to backend_role;
-- Replace backend_role with the actual private role. Also revoke any existing
-- direct grants from anonymous/authenticated roles in your deployment.
create table if not exists public.bitable_records (
  file_token text not null,
  table_id text not null,
  record_id text not null,
  version bigint not null check (version > 0),
  deleted boolean not null,
  fields jsonb not null,
  search jsonb not null,
  metadata jsonb not null,
  primary key (file_token, table_id, record_id)
);

alter table public.bitable_records enable row level security;
revoke all on public.bitable_records from public;

create or replace function public.sync_bitable_record(
  p_file_token text,
  p_table_id text,
  p_record_id text,
  p_version bigint,
  p_deleted boolean,
  p_fields jsonb,
  p_search jsonb,
  p_metadata jsonb
) returns void
language sql
security invoker
set search_path = pg_catalog, public
as $$
  insert into public.bitable_records (
    file_token, table_id, record_id, version, deleted, fields, search, metadata
  ) values (
    p_file_token, p_table_id, p_record_id, p_version, p_deleted,
    p_fields, p_search, p_metadata
  )
  on conflict (file_token, table_id, record_id) do update set
    version = excluded.version,
    deleted = excluded.deleted,
    fields = excluded.fields,
    search = excluded.search,
    metadata = excluded.metadata
  where bitable_records.version < excluded.version;
$$;

revoke all on function public.sync_bitable_record(text, text, text, bigint, boolean, jsonb, jsonb, jsonb) from public;
