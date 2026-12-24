-- Independent recruiters are provisioned as single-user vendor tenants so the
-- existing candidate ownership, requirement sharing, and submission pipeline
-- remain the enforcement boundary.
begin;

alter table public.organizations
  add column if not exists is_independent_recruiter boolean not null default false;

create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := new.raw_user_meta_data;
  intent text := coalesce(m->>'signup_intent', 'candidate');
  d jsonb := coalesce(m->'onboarding', '{}'::jsonb);
  c uuid;
  previous_match_mode text;
begin
  if intent not in ('candidate', 'client', 'vendor', 'independent_recruiter') then
    intent := 'candidate';
  end if;
  if m->>'onboarding_version' = '1' then
    if pg_column_size(d) > 8192 then raise exception 'Onboarding details are too large'; end if;
    if char_length(btrim(coalesce(m->>'full_name', ''))) < 2
       or char_length(regexp_replace(coalesce(d->>'phone', ''), '\D', '', 'g')) < 7 then
      raise exception 'Name and valid mobile number are required';
    end if;
    if intent = 'candidate' then
      if coalesce(d->>'location', '') = '' or coalesce(d->>'employment_type', '') not in ('FTE', 'C2C', 'C2H') then
        raise exception 'Location and employment type are required';
      end if;
    elsif intent = 'independent_recruiter' then
      if not private.valid_vendor_capabilities(
        array(select jsonb_array_elements_text(coalesce(d->'staffing_capabilities', '[]'::jsonb))),
        array(select jsonb_array_elements_text(coalesce(d->'engagement_models', '[]'::jsonb)))) then
        raise exception 'Select at least one sector and one engagement model';
      end if;
    elsif coalesce(m->>'company_name', '') = '' or coalesce(d->>'designation', '') = ''
       or coalesce(d->>'department', '') = '' or coalesce(d->>'company_location', '') = ''
       or coalesce(d->>'industry', '') = '' then
      raise exception 'Company, designation, department, location and industry are required';
    end if;
  end if;

  insert into public.profiles(id, email, full_name, phone, designation, department, business_role,
    role, status, requested_role, requested_company)
  values(new.id, new.email, coalesce(m->>'full_name', ''), nullif(d->>'phone', ''),
    nullif(d->>'designation', ''), nullif(d->>'department', ''), nullif(d->>'business_role', ''),
    case when intent = 'candidate' then 'candidate'::public.app_role else 'pending'::public.app_role end,
    case when intent = 'candidate' then 'active'::public.user_status else 'pending_approval'::public.user_status end,
    intent, left(m->>'company_name', 200));

  insert into public.registration_details(user_id, details, verification_status)
  values(new.id, d, case when intent = 'candidate' then 'not_required' else 'pending' end);

  if intent = 'candidate' and m->>'onboarding_version' = '1' then
    if not exists(select 1 from public.candidate_contacts where email_normalized = lower(btrim(new.email))
      or (char_length(regexp_replace(coalesce(d->>'phone', ''), '\D', '', 'g')) >= 10
        and phone_normalized = right(regexp_replace(d->>'phone', '\D', '', 'g'), 10))) then
      previous_match_mode := current_setting('hirenest.defer_candidate_matches', true);
      perform set_config('hirenest.defer_candidate_matches', 'on', true);
      insert into public.candidates(user_id, full_name, current_title, location, original_source, created_by)
      values(new.id, m->>'full_name', nullif(d->>'designation', ''), d->>'location', 'direct', new.id)
      returning id into c;
      perform set_config('hirenest.defer_candidate_matches', coalesce(previous_match_mode, 'off'), true);
      insert into public.candidate_contacts(candidate_id, email, phone) values(c, new.email, d->>'phone');
      perform private.save_candidate_employment(c, d);
      update public.registration_details set details = '{}'::jsonb where user_id = new.id;
    end if;
  end if;

  update auth.users set raw_user_meta_data = raw_user_meta_data - 'onboarding'
  where id = new.id and raw_user_meta_data ? 'onboarding';
  return new;
end;
$$;

-- Only a newly approved independent recruiter gets their own isolated vendor
-- tenant. The signup metadata is informational; this trigger uses the HQ-owned
-- profile row created by the trusted auth trigger.
create or replace function private.mark_independent_recruiter_org()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.type = 'vendor' and new.primary_contact_user_id is not null then
    new.is_independent_recruiter := exists(
      select 1 from public.profiles p
      where p.id = new.primary_contact_user_id and p.requested_role = 'independent_recruiter'
    );
  end if;
  return new;
end;
$$;
revoke all on function private.mark_independent_recruiter_org() from public, anon, authenticated;
drop trigger if exists independent_recruiter_org_flag on public.organizations;
create trigger independent_recruiter_org_flag
  before insert or update on public.organizations
  for each row execute function private.mark_independent_recruiter_org();

-- Admin dashboard counts are based on the registration type and the HQ review
-- status that appears in Approvals, not on client-supplied metadata.
create or replace function public.admin_registration_counts()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if not private.is_internal() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select jsonb_object_agg(kind, jsonb_build_object(
    'registered', registered,
    'verified', verified,
    'pending', pending,
    'rejected', rejected
  )) into result
  from (
    select kind,
      count(*)::integer as registered,
      count(*) filter (where verification_status in ('approved', 'not_required'))::integer as verified,
      count(*) filter (where verification_status = 'pending')::integer as pending,
      count(*) filter (where verification_status = 'rejected')::integer as rejected
    from (
      select case
        when p.requested_role = 'independent_recruiter' then 'independent_recruiters'
        when p.requested_role = 'vendor' then 'vendors'
        when p.requested_role = 'client' then 'clients'
        when p.role = 'candidate' or p.requested_role = 'candidate' then 'direct_candidates'
        else null
      end as kind,
      coalesce(rd.verification_status, case when p.status = 'active' then 'not_required' else 'pending' end) as verification_status
      from public.profiles p
      left join public.registration_details rd on rd.user_id = p.id
    ) registrations
    where kind is not null
    group by kind
  ) counts;
  return coalesce(result, '{}'::jsonb);
end;
$$;
revoke all on function public.admin_registration_counts() from public, anon;
grant execute on function public.admin_registration_counts() to authenticated;

commit;
