-- FTE requirements stay open until a HireNest admin closes them.
-- C2C (contract) and C2H (contract_to_hire) retain SLA auto-close.
-- Run in the HireNest Supabase SQL Editor after 25_sla_close_and_reports.sql.
-- The existing pg_cron schedule continues to call this replaced function.

create or replace function public.close_expired_requirements()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select id, title, submission_sla_hours, status
      from public.requirements
     where status = 'open'
       and employment_type in ('contract', 'contract_to_hire')
       and opened_at is not null
       and opened_at + make_interval(hours => submission_sla_hours) <= now()
     for update skip locked
  loop
    update public.requirements
       set status = 'closed', closed_at = now()
     where id = r.id
       and status = 'open'
       and employment_type in ('contract', 'contract_to_hire');

    if not found then continue; end if;
    perform private.emit_event('REQUIREMENT_STATUS_UPDATED', 'requirement', r.id,
                               jsonb_build_object('from', r.status, 'to', 'closed', 'reason', 'SLA expired (auto-close)'));
    perform private.notify_org(
      private.internal_org(), 'sla_auto_close', 'Requirement auto-closed: ' || r.title,
      '"' || r.title || '" was automatically closed after its ' || r.submission_sla_hours
        || '-hour SLA expired. Re-open it from the requirement page to start a new SLA.',
      '/admin/requirements/' || r.id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke execute on function public.close_expired_requirements() from public, anon, authenticated;

-- The status RPC and any direct authenticated table update both pass through this guard.
-- Service-role scheduled jobs have no auth.uid() and can still close contract rows.
create or replace function private.guard_fte_admin_close()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.employment_type = 'full_time'
       and new.status in ('closed', 'filled')
       and auth.uid() is not null
       and not private.is_admin() then
      raise exception 'FORBIDDEN: only a HireNest admin can close or fill an FTE requirement'
        using errcode = '42501';
    end if;
  elsif (old.employment_type = 'full_time' or new.employment_type = 'full_time')
        and new.status in ('closed', 'filled')
        and new.status is distinct from old.status
        and auth.uid() is not null
        and not private.is_admin() then
      raise exception 'FORBIDDEN: only a HireNest admin can close or fill an FTE requirement'
        using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_fte_admin_close on public.requirements;
create trigger guard_fte_admin_close
  before insert or update on public.requirements
  for each row execute function private.guard_fte_admin_close();
