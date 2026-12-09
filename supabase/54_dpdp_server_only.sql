-- Preserve privacy records and close direct access by browser roles.
-- The authenticated Privacy API uses the server's service role.
begin;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'privacy_notices', 'privacy_acknowledgements', 'data_processing_records',
    'privacy_requests', 'retention_policies', 'deletion_jobs',
    'privacy_incidents', 'privacy_audit_events'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('drop policy if exists %I on public.%I', table_name || '_all', table_name);
    execute format('drop policy if exists privacy_server_only on public.%I', table_name);
    execute format(
      'create policy privacy_server_only on public.%I as restrictive for all to anon, authenticated using (false) with check (false)',
      table_name
    );
    execute format('revoke all on table public.%I from public, anon, authenticated', table_name);
    execute format('grant select, insert, update, delete on table public.%I to service_role', table_name);
  end loop;
end $$;

commit;
