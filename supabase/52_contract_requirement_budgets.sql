-- Preserve the client's own contract quote separately from the published vendor budget.
-- This change does not reprice existing requirements.
begin;

create table if not exists public.requirement_contract_quotes (
  requirement_id uuid not null references public.requirements(id) on delete cascade,
  client_org_id uuid not null references public.organizations(id),
  primary key (requirement_id, client_org_id),
  unit text not null check (unit in ('LPM', 'KPM', 'HOURLY')),
  mode text not null check (mode in ('fixed', 'range')),
  minimum numeric(14,2) not null check (minimum > 0),
  maximum numeric(14,2) not null check (maximum >= minimum),
  check (mode <> 'fixed' or minimum = maximum)
);

alter table public.requirement_contract_quotes enable row level security;
revoke all on public.requirement_contract_quotes from public, anon, authenticated;
grant select on public.requirement_contract_quotes to authenticated;

drop policy if exists contract_quote_read on public.requirement_contract_quotes;
create policy contract_quote_read on public.requirement_contract_quotes for select to authenticated
using (
  (select private.is_admin()) or (
    (select private.is_client_user()) and client_org_id = (select private.my_org()) and exists (
      select 1 from public.requirements r
      where r.id = requirement_id and r.client_org_id = requirement_contract_quotes.client_org_id
    )
  )
);

-- Write access is limited to the atomic requirement save. The helper lives
-- in the private schema, outside the Data API.
create or replace function private.write_client_contract_quote(
  p_requirement_id uuid, p_unit text, p_mode text, p_min numeric, p_max numeric
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  org_id uuid := private.my_org();
begin
  if private.my_role() is distinct from 'client_manager' or org_id is null or not exists (
    select 1 from public.requirements
    where id = p_requirement_id and client_org_id = org_id
      and status in ('draft', 'pending_approval', 'open', 'on_hold')
  ) then
    raise exception 'Requirement access denied' using errcode = '42501';
  end if;

  if p_unit is null then
    delete from public.requirement_contract_quotes
    where requirement_id = p_requirement_id and client_org_id = org_id;
  else
    insert into public.requirement_contract_quotes (
      requirement_id, client_org_id, unit, mode, minimum, maximum
    ) values (p_requirement_id, org_id, p_unit, p_mode, p_min, p_max)
    on conflict (requirement_id, client_org_id) do update
    set unit = excluded.unit, mode = excluded.mode, minimum = excluded.minimum, maximum = excluded.maximum;
  end if;
end;
$$;

revoke all on function private.write_client_contract_quote(uuid, text, text, numeric, numeric) from public, anon;
grant execute on function private.write_client_contract_quote(uuid, text, text, numeric, numeric) to authenticated;

create or replace function public.save_client_contract_requirement(
  p_fields jsonb,
  p_quote jsonb,
  p_requirement_id uuid default null
)
returns public.requirements
language plpgsql security invoker set search_path = ''
as $$
declare
  fields public.requirements := pg_catalog.jsonb_populate_record(null::public.requirements, p_fields);
  saved public.requirements;
  org_id uuid := private.my_org();
  quote_unit text := p_quote->>'unit';
  quote_mode text := p_quote->>'mode';
  quote_min numeric(14,2) := p_quote->>'minimum';
  quote_max numeric(14,2) := p_quote->>'maximum';
  deduction numeric;
  range_width numeric;
  visible_min numeric;
  visible_max numeric;
  visible_mode text;
begin
  if private.my_role() is distinct from 'client_manager' or org_id is null then
    raise exception 'Only an active client manager can save a client contract budget' using errcode = '42501';
  end if;

  if p_quote is not null and p_quote <> 'null'::jsonb then
    if fields.employment_type is null or fields.employment_type not in ('contract', 'contract_to_hire')
       or quote_unit is null or quote_unit not in ('LPM', 'KPM', 'HOURLY')
       or split_part(fields.currency, '|', 1) is distinct from 'INR'
       or substring(fields.currency from '\|unit=([^|]+)') is distinct from quote_unit
       or quote_mode is null or quote_mode not in ('fixed', 'range')
       or quote_min is null or quote_max is null or quote_min <= 0 or quote_max < quote_min
       or (quote_mode = 'fixed' and quote_min <> quote_max) then
      raise exception 'Enter a valid contract budget in LPM, KPM or rupees per hour' using errcode = '22023';
    end if;

    deduction := case quote_unit when 'LPM' then 0.20 when 'KPM' then 20 else 200 end;
    range_width := case quote_unit when 'LPM' then 0.40 when 'KPM' then 40 else 0 end;
    visible_max := quote_max - deduction;
    if visible_max <= 0 then
      raise exception 'The maximum budget must exceed %',
        case when quote_unit = 'HOURLY' then '₹200 per hour' else '₹20,000 per month' end
        using errcode = '22023';
    end if;
    visible_min := greatest(0.01, case when quote_mode = 'fixed' then visible_max - range_width
                                    else quote_min - deduction end);
    visible_mode := case when visible_min = visible_max then 'fixed' else 'range' end;

    fields.vendor_visible_budget := visible_max;
    fields.currency := regexp_replace(fields.currency, '\|(mode|min|max)=[^|]*', '', 'g')
      || format('|mode=%s|min=%s|max=%s', visible_mode, visible_min, visible_max);
  end if;

  if p_requirement_id is null then
    insert into public.requirements (
      client_org_id, title, description, skills, min_experience, max_experience, location,
      work_mode, employment_type, openings, vendor_visible_budget, currency, submission_sla_hours, vendor_charge_pct
    ) values (
      org_id, fields.title, fields.description, fields.skills, fields.min_experience, fields.max_experience,
      fields.location, fields.work_mode, fields.employment_type, fields.openings,
      fields.vendor_visible_budget, fields.currency, fields.submission_sla_hours, fields.vendor_charge_pct
    ) returning * into saved;
  else
    update public.requirements set
      title = fields.title, description = fields.description, skills = fields.skills,
      min_experience = fields.min_experience, max_experience = fields.max_experience,
      location = fields.location, work_mode = fields.work_mode, employment_type = fields.employment_type,
      openings = fields.openings, vendor_visible_budget = fields.vendor_visible_budget,
      currency = fields.currency, submission_sla_hours = fields.submission_sla_hours,
      vendor_charge_pct = fields.vendor_charge_pct
    where id = p_requirement_id and client_org_id = org_id
    returning * into saved;
  end if;

  if saved.id is null then
    raise exception 'Requirement access denied' using errcode = '42501';
  end if;

  perform private.write_client_contract_quote(saved.id, quote_unit, quote_mode, quote_min, quote_max);
  return saved;
end;
$$;

revoke all on function public.save_client_contract_requirement(jsonb, jsonb, uuid) from public, anon;
grant execute on function public.save_client_contract_requirement(jsonb, jsonb, uuid) to authenticated;

create or replace function private.requirement_fte_commission_only()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.employment_type is distinct from 'full_time' then
    new.vendor_charge_pct := null;
    new.currency := regexp_replace(new.currency, '\|commercial=[^|]*', '', 'g');
  end if;
  return new;
end;
$$;

drop trigger if exists requirement_fte_commission_only on public.requirements;
create trigger requirement_fte_commission_only before insert or update of employment_type, currency, vendor_charge_pct
on public.requirements for each row execute function private.requirement_fte_commission_only();

commit;
