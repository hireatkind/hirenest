begin;

-- Grant only the specified hiring actions while the active role remains Vendor.
create or replace function private.vendor_workspace_client_role()
returns public.app_role language sql stable security definer set search_path = '' as $$
  select case
    when p.role in ('client_manager', 'client_member') then p.role
    when private.partner_secondary_role(p) in ('client_manager', 'client_member') then private.partner_secondary_role(p)
    when p.role = 'vendor_admin' then 'client_manager'::public.app_role
    else 'client_member'::public.app_role
  end
  from public.profiles p
  join public.organizations o on o.id = p.org_id
  where p.id = auth.uid() and private.my_role() in ('vendor_admin', 'vendor_recruiter')
    and o.status = 'approved' and o.strategic_partner_enabled;
$$;
revoke all on function private.vendor_workspace_client_role() from public, anon, authenticated;

create or replace function public.publish_client_requirement(p_requirement_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  r public.requirements;
  caller public.profiles;
  s public.account_subscriptions;
  published_at timestamptz := now();
begin
  select * into caller from public.profiles where id=auth.uid();
  if auth.uid() is null or caller.status <> 'active' or caller.org_id is null
     or (private.my_role() is distinct from 'client_manager'
         and private.vendor_workspace_client_role() is distinct from 'client_manager') then
    raise exception 'Only an active client manager can publish requirements' using errcode='42501';
  end if;
  if not exists (select 1 from public.organizations where id=caller.org_id and (type='client' or strategic_partner_enabled) and status='approved') then
    raise exception 'Client organisation must be approved before publishing' using errcode='42501';
  end if;
  select * into s from public.account_subscriptions where account_id=caller.org_id::text;
  if s.account_id is null or s.subscription_status not in ('active','trialing')
     or (s.plan_id='free_trial' and (s.trial_ends_at is null or s.trial_ends_at<=now()))
     or (s.plan_id<>'free_trial' and s.current_period_ends_at is not null and s.current_period_ends_at<=now()) then
    raise exception 'An active subscription or trial is required to publish' using errcode='42501';
  end if;
  select * into r from public.requirements where id=p_requirement_id for update;
  if r.id is null or r.client_org_id<>caller.org_id then
    raise exception 'Requirement access denied' using errcode='42501';
  end if;
  -- Idempotence: repeated publication never restarts vendor SLA timers.
  if r.status='open' then return; end if;
  if r.status not in ('draft','pending_approval') then
    raise exception 'Only draft or pending requirements can be published here';
  end if;
  update public.requirements set status='open',opened_at=published_at,closed_at=null,is_public=true
  where id=r.id;
  insert into public.requirement_vendor_shares(requirement_id,vendor_org_id,shared_by,shared_at,due_at)
  select r.id,o.id,auth.uid(),published_at,published_at+make_interval(hours=>r.submission_sla_hours)
  from public.organizations o where (o.type='vendor' or o.strategic_partner_enabled) and o.status='approved' and o.id<>r.client_org_id
    and private.vendor_capability_allows(r.id,o.id)
  on conflict(requirement_id,vendor_org_id) do nothing;
  -- Existing requirement audit/matching triggers remain responsible for their
  -- respective workflows. Existing candidate and sharing ownership is unchanged.
end;
$$;

create or replace function public.post_vendor_workspace_requirement(p_request_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  org_id uuid := private.my_org();
  candidate_row public.requirements;
  posted public.requirements;
begin
  if org_id is null or private.vendor_workspace_client_role() is distinct from 'client_manager' then
    raise exception 'Client Manager access is required to post requirements.' using errcode = '42501';
  end if;
  if p_request_id is null or jsonb_typeof(p_fields) is distinct from 'object'
    or (p_fields->>'client_org_id') is distinct from org_id::text then
    raise exception 'The requirement must belong to your organisation.' using errcode = '42501';
  end if;

  candidate_row := jsonb_populate_record(null::public.requirements, p_fields);
  if candidate_row.currency is null or array_position(string_to_array(candidate_row.currency, '|'), 'map=1:' || org_id::text) is null
    or (select count(*) from unnest(string_to_array(candidate_row.currency, '|')) as field where field like 'map=%') <> 1
    or candidate_row.currency ~ '[|][[:space:]]*del[[:space:]]*=' then
    raise exception 'The requirement must be mapped to your organisation.';
  end if;

  -- Serialize postings for the same title in the same organisation.
  perform pg_advisory_xact_lock(hashtextextended(org_id::text || ':' || lower(btrim(candidate_row.title)), 0));
  select * into posted from public.requirements where id = p_request_id;
  if found then
    if posted.client_org_id <> org_id or posted.created_by <> auth.uid() or posted.status <> 'open' then
      raise exception 'Requirement access denied.' using errcode = '42501';
    end if;
    return to_jsonb(posted);
  end if;

  select r.* into posted
  from public.requirements r
  where r.client_org_id = org_id and r.status in ('draft', 'pending_approval', 'open')
    and r.currency !~ '[|][[:space:]]*del[[:space:]]*=[[:space:]]*1'
    and (r.currency !~ '[|][[:space:]]*map[[:space:]]*='
      or array_position(string_to_array(r.currency, '|'), 'map=1:' || org_id::text) is not null)
    and lower(btrim(r.title)) = lower(btrim(candidate_row.title))
    and lower(btrim(r.location)) is not distinct from lower(btrim(candidate_row.location))
    and r.work_mode is not distinct from candidate_row.work_mode
    and r.employment_type is not distinct from candidate_row.employment_type
    and r.skills <@ coalesce(candidate_row.skills, '{}') and r.skills @> coalesce(candidate_row.skills, '{}')
    and (r.status = 'open' or r.created_by = auth.uid())
  order by (r.status = 'open') desc, r.created_at, r.id
  limit 1;
  if found and posted.status = 'open' then
    return to_jsonb(posted) || jsonb_build_object('wasDuplicatePrevented', true);
  elsif not found then
    insert into public.requirements (
      id, client_org_id, title, description, skills, min_experience, max_experience, location, work_mode,
      employment_type, openings, vendor_visible_budget, currency, submission_sla_hours, vendor_charge_pct
    ) values (
      p_request_id, org_id, btrim(candidate_row.title), candidate_row.description, coalesce(candidate_row.skills, '{}'),
      candidate_row.min_experience, candidate_row.max_experience, candidate_row.location, candidate_row.work_mode,
      candidate_row.employment_type, candidate_row.openings, candidate_row.vendor_visible_budget, candidate_row.currency,
      candidate_row.submission_sla_hours, case when candidate_row.employment_type = 'full_time' then candidate_row.vendor_charge_pct end
    ) returning * into posted;
  end if;
  perform public.publish_client_requirement(posted.id);
  select * into posted from public.requirements where id = posted.id;
  return to_jsonb(posted);
end;
$$;

drop function if exists public.get_vendor_workspace_hiring(int, int);
create or replace function public.get_vendor_workspace_hiring(
  p_requirements_page int default 1, p_candidates_page int default 1, p_preview_org_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  org_id uuid := private.my_org();
  client_role public.app_role := private.vendor_workspace_client_role();
  requirements jsonb;
  candidates jsonb;
begin
  if p_preview_org_id is not null then
    if private.is_admin() is not true or not exists (
      select 1 from public.organizations o where o.id = p_preview_org_id
        and o.type in ('vendor', 'client') and o.status = 'approved' and o.strategic_partner_enabled
    ) then
      raise exception 'This organisation cannot be previewed.' using errcode = '42501';
    end if;
    org_id := p_preview_org_id;
  elsif org_id is null or client_role is null or client_role not in ('client_manager', 'client_member') then
    raise exception 'Client workspace access is required to view hiring activity.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(item order by item.created_at desc, item.id desc), '[]') into requirements
  from (
    select r.id, r.title, r.status, r.location, r.created_at, r.client_org_id, r.currency, r.vendor_visible_budget, r.vendor_charge_pct, r.employment_type
    from public.requirements r
    where r.client_org_id = org_id and r.currency !~ '[|][[:space:]]*del[[:space:]]*=[[:space:]]*1'
      and (r.currency !~ '[|][[:space:]]*map[[:space:]]*='
        or array_position(string_to_array(r.currency, '|'), 'map=1:' || org_id::text) is not null)
    order by r.created_at desc, r.id desc
    offset (greatest(1, least(coalesce(p_requirements_page, 1), 100000)) - 1) * 25 limit 26
  ) item;
  select coalesce(jsonb_agg(item order by item.shared_with_client_at desc, item.id desc), '[]') into candidates
  from (
    select s.id, r.title as requirement_title, c.full_name as candidate_name, c.current_title,
      c.location, c.total_experience_years, c.skills, c.summary, s.stage, s.shared_with_client_at,
      'own_requirement'::text as direction,
      jsonb_build_object('id', r.id, 'client_org_id', r.client_org_id, 'currency', r.currency,
        'vendor_visible_budget', r.vendor_visible_budget, 'vendor_charge_pct', r.vendor_charge_pct,
        'employment_type', r.employment_type) as requirement_commission
    from public.submissions s
    join public.requirements r on r.id = s.requirement_id
    join public.candidates c on c.id = s.candidate_id
    where r.client_org_id = org_id and r.currency !~ '[|][[:space:]]*del[[:space:]]*=[[:space:]]*1'
      and (r.currency !~ '[|][[:space:]]*map[[:space:]]*='
        or array_position(string_to_array(r.currency, '|'), 'map=1:' || org_id::text) is not null)
      and s.shared_with_client_at is not null and s.is_valid
      and s.stage in ('client_review', 'interviewing', 'offered', 'offer_accepted', 'offer_declined', 'onboarded', 'rejected')
    order by s.shared_with_client_at desc, s.id desc
    offset (greatest(1, least(coalesce(p_candidates_page, 1), 100000)) - 1) * 25 limit 26
  ) item;
  return jsonb_build_object('requirements', requirements, 'candidates', candidates);
end;
$$;

revoke all on function public.post_vendor_workspace_requirement(uuid, jsonb),
  public.get_vendor_workspace_hiring(int, int, uuid) from public, anon;
grant execute on function public.post_vendor_workspace_requirement(uuid, jsonb),
  public.get_vendor_workspace_hiring(int, int, uuid) to authenticated;

commit;
