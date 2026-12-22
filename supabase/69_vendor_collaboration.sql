begin;

create table if not exists private.vendor_collaborations (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references public.candidates(id) on delete cascade,
  requirement_id uuid not null references public.requirements(id) on delete cascade,
  candidate_owner_org_id uuid not null references public.organizations(id),
  requirement_owner_org_id uuid not null references public.organizations(id),
  proposed_by uuid not null,
  created_at timestamptz not null default now(),
  access_requested_at timestamptz,
  consent_at timestamptz,
  consent_confirmed_on date,
  consent_reference text,
  approved_at timestamptz,
  approved_resume_path text,
  approved_resume_hash text,
  closed_at timestamptz,
  check (candidate_owner_org_id <> requirement_owner_org_id)
);
alter table private.vendor_collaborations enable row level security;
revoke all on private.vendor_collaborations from public, anon, authenticated;
create unique index if not exists vendor_collaboration_active_pair
  on private.vendor_collaborations(candidate_id, requirement_id, candidate_owner_org_id, requirement_owner_org_id)
  where closed_at is null;
create index if not exists vendor_collaboration_incoming on private.vendor_collaborations(requirement_owner_org_id, created_at desc);
create index if not exists vendor_collaboration_outgoing on private.vendor_collaborations(candidate_owner_org_id, created_at desc);

create or replace function private.vendor_collaboration_requirement(p_requirement uuid, p_candidate_owner uuid, p_requirement_owner uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.requirements r
    join public.organizations receiving on receiving.id = r.client_org_id
    join public.requirement_vendor_shares share on share.requirement_id = r.id
    where r.id = p_requirement and receiving.id = p_requirement_owner
      and receiving.status = 'approved' and receiving.strategic_partner_enabled
      and r.status = 'open' and coalesce(r.currency, '') not like '%|del=1%'
      and share.vendor_org_id = p_candidate_owner and share.revoked_at is null
      and private.vendor_capability_allows(r.id, p_candidate_owner)
  );
$$;

create or replace function private.vendor_collaboration_consent_withdrawn(p_candidate uuid, p_user uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from (
      select distinct on (a.subject_ref) a.action from public.privacy_acknowledgements a
      where a.subject_ref in ('cand_' || p_candidate::text, p_candidate::text, p_user::text, 'user_' || p_user::text)
        and a.action in ('consented', 'withdrawn')
      order by a.subject_ref, a.timestamp desc, (a.action = 'withdrawn') desc, a.id desc
    ) latest where latest.action = 'withdrawn'
  );
$$;

create or replace function private.vendor_collaboration_can_reveal(p private.vendor_collaborations)
returns boolean language sql stable set search_path = '' as $$
  select p.closed_at is null and p.access_requested_at is not null and p.consent_at is not null
    and p.approved_at is not null and exists (
      select 1 from public.candidates c where c.id = p.candidate_id
        and c.owner_vendor_org_id = p.candidate_owner_org_id
        and not private.vendor_collaboration_consent_withdrawn(c.id, c.user_id)
    )
    and private.vendor_collaboration_requirement(p.requirement_id, p.candidate_owner_org_id, p.requirement_owner_org_id);
$$;

create or replace function public.vendor_collaboration_options(p_candidate_search text default '', p_requirement_search text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_org uuid := private.my_org();
begin
  if auth.uid() is null or v_org is null or not private.is_vendor_user() then
    raise exception 'Vendor workspace access required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'candidates', coalesce((select jsonb_agg(to_jsonb(c)) from (
      select id, full_name from public.candidates
      where owner_vendor_org_id = v_org and full_name ilike '%' || left(coalesce(p_candidate_search, ''), 100) || '%'
      order by updated_at desc, id limit 30
    ) c), '[]'::jsonb),
    'requirements', coalesce((select jsonb_agg(to_jsonb(r)) from (
      select req.id, req.title, owner.name as organization from public.requirements req
      join public.requirement_vendor_shares share on share.requirement_id = req.id and share.vendor_org_id = v_org
      join public.organizations owner on owner.id = req.client_org_id
      where owner.id <> v_org and req.title ilike '%' || left(coalesce(p_requirement_search, ''), 100) || '%'
        and private.vendor_collaboration_requirement(req.id, v_org, owner.id)
      order by req.updated_at desc, req.id limit 30
    ) r), '[]'::jsonb)
  );
end;
$$;

create or replace function public.propose_vendor_collaboration(p_candidate_id uuid, p_requirement_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := private.my_org();
  v_receiver uuid;
  v_id uuid;
begin
  if auth.uid() is null or v_org is null or not private.is_vendor_user() then
    raise exception 'Vendor workspace access required' using errcode = '42501';
  end if;
  select client_org_id into v_receiver from public.requirements where id = p_requirement_id;
  if v_receiver is null or v_receiver = v_org
    or not private.vendor_collaboration_requirement(p_requirement_id, v_org, v_receiver)
    or not exists (select 1 from public.candidates c where id = p_candidate_id and owner_vendor_org_id = v_org
      and not private.vendor_collaboration_consent_withdrawn(c.id, c.user_id)) then
    raise exception 'Choose an owned candidate and an eligible requirement shared by another Strategic Partner'
      using errcode = '42501';
  end if;
  insert into private.vendor_collaborations (
    candidate_id, requirement_id, candidate_owner_org_id, requirement_owner_org_id, proposed_by
  ) values (p_candidate_id, p_requirement_id, v_org, v_receiver, auth.uid())
  on conflict (candidate_id, requirement_id, candidate_owner_org_id, requirement_owner_org_id)
    where closed_at is null do nothing
  returning id into v_id;
  if v_id is null then raise exception 'An open collaboration already exists for this candidate and requirement'; end if;
  insert into public.audit_logs (table_name, record_id, action, actor_id, actor_role, new_data)
  values ('vendor_collaborations', v_id, 'PROPOSED', auth.uid(), private.my_role(),
    jsonb_build_object('candidate_owner_org_id', v_org, 'requirement_owner_org_id', v_receiver, 'requirement_id', p_requirement_id));
  return v_id;
end;
$$;

create or replace function public.list_vendor_collaborations(p_incoming boolean, p_page integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_org uuid := private.my_org();
begin
  if auth.uid() is null or v_org is null or not private.is_vendor_user() then
    raise exception 'Vendor workspace access required' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(items) order by items.created_at desc, items.id desc) from (
    select x.id, r.title as requirement_title, partner.name as partner_name, x.created_at,
      case when not p_incoming and c.owner_vendor_org_id = v_org then c.full_name end as owned_candidate_name,
      case when c.owner_vendor_org_id is distinct from x.candidate_owner_org_id
        or private.vendor_collaboration_consent_withdrawn(c.id, c.user_id)
        or c.total_experience_years is null then null
        when c.total_experience_years < 3 then 'Under 3 years'
        when c.total_experience_years < 6 then '3–5 years'
        when c.total_experience_years < 10 then '6–9 years' else '10+ years' end as experience_band,
      x.access_requested_at, x.consent_at, x.approved_at, x.closed_at,
      private.vendor_collaboration_can_reveal(x) as can_reveal
    from private.vendor_collaborations x
    join public.candidates c on c.id = x.candidate_id
    join public.requirements r on r.id = x.requirement_id and r.client_org_id = x.requirement_owner_org_id
    join public.organizations partner on partner.id =
      case when p_incoming then x.candidate_owner_org_id else x.requirement_owner_org_id end
    where case when p_incoming then x.requirement_owner_org_id else x.candidate_owner_org_id end = v_org
    order by x.created_at desc, x.id desc limit 21 offset (greatest(1, least(coalesce(p_page, 1), 10000)) - 1) * 20
  ) items), '[]'::jsonb);
end;
$$;

create or replace function public.update_vendor_collaboration(
  p_id uuid, p_action text, p_consent_reference text default null, p_consent_confirmed_on date default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := private.my_org();
  x private.vendor_collaborations;
  c public.candidates;
begin
  if auth.uid() is null or v_org is null or not private.is_vendor_user() then
    raise exception 'Vendor workspace access required' using errcode = '42501';
  end if;
  select * into x from private.vendor_collaborations where id = p_id
    and v_org in (candidate_owner_org_id, requirement_owner_org_id) for update;
  if not found then raise exception 'Collaboration unavailable' using errcode = '42501'; end if;
  if x.closed_at is not null then
    if p_action = 'close' then return; end if;
    raise exception 'This collaboration is closed';
  end if;
  if p_action = 'close' then
    update private.vendor_collaborations set closed_at = now() where id = x.id;
  else
    select * into c from public.candidates where id = x.candidate_id;
    if c.owner_vendor_org_id is distinct from x.candidate_owner_org_id
      or private.vendor_collaboration_consent_withdrawn(c.id, c.user_id)
      or not private.vendor_collaboration_requirement(x.requirement_id, x.candidate_owner_org_id, x.requirement_owner_org_id) then
      raise exception 'Collaboration is no longer eligible for candidate access' using errcode = '42501';
    end if;
    case p_action
      when 'request_access' then
        if v_org <> x.requirement_owner_org_id then raise exception 'Receiving vendor access required' using errcode = '42501'; end if;
        if x.access_requested_at is not null then return; end if;
        update private.vendor_collaborations set access_requested_at = now() where id = x.id;
      when 'record_consent' then
        if v_org <> x.candidate_owner_org_id then raise exception 'Candidate owner access required' using errcode = '42501'; end if;
        if x.access_requested_at is null or x.approved_at is not null then raise exception 'Candidate consent can be recorded only for a pending access request'; end if;
        if char_length(btrim(coalesce(p_consent_reference, ''))) not between 3 and 500
          or p_consent_confirmed_on is null or p_consent_confirmed_on > current_date then
          raise exception 'Enter the date and evidence reference for the candidate’s consent';
        end if;
        update private.vendor_collaborations set consent_at = now(), consent_confirmed_on = p_consent_confirmed_on,
          consent_reference = btrim(p_consent_reference), approved_resume_path = c.resume_path, approved_resume_hash = c.resume_hash
        where id = x.id;
      when 'approve_access' then
        if v_org <> x.candidate_owner_org_id then raise exception 'Candidate owner access required' using errcode = '42501'; end if;
        if x.access_requested_at is null or x.consent_at is null then raise exception 'Record candidate consent before approving access'; end if;
        if x.approved_at is not null then return; end if;
        update private.vendor_collaborations set approved_at = now() where id = x.id;
      else raise exception 'Unknown collaboration action';
    end case;
  end if;
  insert into public.audit_logs (table_name, record_id, action, actor_id, actor_role, new_data)
  values ('vendor_collaborations', x.id, upper(p_action), auth.uid(), private.my_role(),
    jsonb_build_object('org_id', v_org, 'consent_confirmed_on', case when p_action = 'record_consent' then p_consent_confirmed_on end));
end;
$$;

create or replace function public.get_vendor_collaboration_profile(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'full_name', c.full_name, 'current_title', c.current_title, 'location', c.location,
    'experience_years', c.total_experience_years, 'skills', c.skills,
    'resume_available', x.approved_resume_path is not null and c.resume_path = x.approved_resume_path
      and c.resume_hash is not distinct from x.approved_resume_hash
  )
  from private.vendor_collaborations x join public.candidates c on c.id = x.candidate_id
  where x.id = p_id and auth.uid() is not null and private.is_vendor_user()
    and x.requirement_owner_org_id = private.my_org() and private.vendor_collaboration_can_reveal(x);
$$;

create or replace function public.get_vendor_collaboration_resume_path(p_id uuid)
returns text language sql stable security definer set search_path = '' as $$
  select x.approved_resume_path
  from private.vendor_collaborations x join public.candidates c on c.id = x.candidate_id
  where x.id = p_id and auth.uid() is not null and private.is_vendor_user()
    and x.requirement_owner_org_id = private.my_org() and private.vendor_collaboration_can_reveal(x)
    and c.resume_path = x.approved_resume_path and c.resume_hash is not distinct from x.approved_resume_hash
    and split_part(x.approved_resume_path, '/', 1) = c.id::text;
$$;

revoke all on function private.vendor_collaboration_requirement(uuid, uuid, uuid),
  private.vendor_collaboration_consent_withdrawn(uuid, uuid),
  private.vendor_collaboration_can_reveal(private.vendor_collaborations) from public, anon, authenticated;
revoke all on function public.vendor_collaboration_options(text, text), public.propose_vendor_collaboration(uuid, uuid),
  public.list_vendor_collaborations(boolean, integer), public.update_vendor_collaboration(uuid, text, text, date),
  public.get_vendor_collaboration_profile(uuid), public.get_vendor_collaboration_resume_path(uuid) from public, anon;
grant execute on function public.vendor_collaboration_options(text, text), public.propose_vendor_collaboration(uuid, uuid),
  public.list_vendor_collaborations(boolean, integer), public.update_vendor_collaboration(uuid, text, text, date),
  public.get_vendor_collaboration_profile(uuid), public.get_vendor_collaboration_resume_path(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
