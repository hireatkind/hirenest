begin;

create table if not exists private.submission_information (
  id bigint generated always as identity primary key,
  submission_id uuid not null references public.submissions(id) on delete cascade,
  submitted_at timestamptz not null,
  total_experience_years numeric check (total_experience_years between 0 and 100),
  relevant_experience_years numeric check (relevant_experience_years between 0 and total_experience_years),
  current_location text check (length(btrim(current_location)) between 1 and 200),
  preferred_location text check (length(btrim(preferred_location)) between 1 and 200),
  notes text,
  submitter_name text,
  submitter_organization text
);
create index if not exists submission_information_latest_idx on private.submission_information (submission_id, id desc);
alter table private.submission_information enable row level security;
revoke all on private.submission_information from public, anon, authenticated;

create or replace function private.submit_with_information(
  p_requirement_id uuid,
  p_candidate_id uuid,
  p_notes text,
  p_information jsonb,
  p_direct boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_total numeric;
  v_relevant numeric;
  v_current text;
  v_preferred text;
  v_result jsonb;
  v_previous public.submissions;
begin
  if auth.uid() is null or (
    not p_direct and not (coalesce(private.is_internal(), false) or coalesce(private.is_vendor_user(), false))
  ) then
    raise exception 'Submission access denied' using errcode = '42501';
  end if;
  if jsonb_typeof(p_information->'total_experience_years') is distinct from 'number'
     or jsonb_typeof(p_information->'relevant_experience_years') is distinct from 'number'
     or jsonb_typeof(p_information->'current_location') is distinct from 'string'
     or jsonb_typeof(p_information->'preferred_location') is distinct from 'string' then
    raise exception 'Enter total and relevant experience, current location, and preferred location' using errcode = '22023';
  end if;
  v_total := (p_information->>'total_experience_years')::numeric;
  v_relevant := (p_information->>'relevant_experience_years')::numeric;
  v_current := btrim(p_information->>'current_location');
  v_preferred := btrim(p_information->>'preferred_location');
  if v_total not between 0 and 100 or v_relevant not between 0 and v_total then
    raise exception 'Enter valid experience. Relevant experience cannot exceed total experience' using errcode = '22023';
  end if;
  if length(v_current) not between 1 and 200 or length(v_preferred) not between 1 and 200 then
    raise exception 'Enter current and preferred locations of up to 200 characters each' using errcode = '22023';
  end if;

  -- Keep existing eligibility, ownership, duplicate, notification and pipeline rules.
  if p_direct then
    v_result := public.apply_to_requirement(p_requirement_id);
  else
    -- Use the same requirement lock as submit_candidate when reopening a submission.
    perform 1 from public.requirements where id = p_requirement_id for update;
    select * into v_previous from public.submissions
    where requirement_id = p_requirement_id and candidate_id = p_candidate_id
      and stage in ('rejected', 'withdrawn');
    v_result := public.submit_candidate(p_requirement_id, p_candidate_id, p_notes);
  end if;
  if v_result->>'status' = 'created' then
    if v_previous.id is not null and not exists (
      select 1 from private.submission_information i where i.submission_id = v_previous.id
    ) then
      insert into private.submission_information (submission_id, submitted_at, notes, submitter_name, submitter_organization)
      select v_previous.id, v_previous.created_at, v_previous.notes, coalesce(nullif(btrim(p.full_name), ''), p.email), o.name
      from (values (v_previous.submitted_by)) as original(user_id)
      left join public.profiles p on p.id = original.user_id
      left join public.organizations o on o.id = coalesce(p.org_id, v_previous.vendor_org_id);
    end if;
    insert into private.submission_information (
      submission_id, total_experience_years, relevant_experience_years,
      current_location, preferred_location, notes, submitted_at, submitter_name, submitter_organization
    )
    select s.id, v_total, v_relevant, v_current, v_preferred, p_notes, now(), coalesce(nullif(btrim(p.full_name), ''), p.email), o.name
    from public.submissions s
    left join public.profiles p on p.id = auth.uid()
    left join public.organizations o on o.id = p.org_id
    where s.id = (v_result->>'submission_id')::uuid;
    if not found then
      raise exception 'Could not save the submission information';
    end if;
  end if;
  return v_result;
end;
$$;

revoke all on function private.submit_with_information(uuid, uuid, text, jsonb, boolean) from public, anon, authenticated;

create or replace function public.submit_candidate_with_information(
  p_requirement_id uuid, p_candidate_id uuid, p_notes text, p_information jsonb
) returns jsonb language sql security definer set search_path = '' as $$
  select private.submit_with_information(p_requirement_id, p_candidate_id, p_notes, p_information, false);
$$;

create or replace function public.apply_to_requirement_with_information(
  p_requirement_id uuid, p_information jsonb
) returns jsonb language sql security definer set search_path = '' as $$
  select private.submit_with_information(p_requirement_id, null, null, p_information, true);
$$;

create or replace function public.get_recruiter_submission_information(p_submission_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_information jsonb;
begin
  if auth.uid() is null or not coalesce(private.is_internal(), false) then
    raise exception 'Recruiter access required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'total_experience_years', i.total_experience_years,
    'relevant_experience_years', i.relevant_experience_years,
    'current_location', i.current_location,
    'preferred_location', i.preferred_location,
    'submitter_name', case when i.id is not null then i.submitter_name else coalesce(nullif(btrim(p.full_name), ''), p.email) end,
    'submitter_organization', case when i.id is not null then i.submitter_organization else o.name end,
    'submitted_at', coalesce(i.submitted_at, s.created_at),
    'notes', case when i.id is not null then i.notes else s.notes end
  ) into v_information
  from public.submissions s
  left join lateral (
    select info.* from private.submission_information info
    where info.submission_id = s.id order by info.id desc limit 1
  ) i on true
  left join public.profiles p on p.id = s.submitted_by
  left join public.organizations o on o.id = coalesce(s.vendor_org_id, p.org_id)
  where s.id = p_submission_id;
  return v_information;
end;
$$;

revoke all on function public.submit_candidate_with_information(uuid, uuid, text, jsonb),
  public.apply_to_requirement_with_information(uuid, jsonb),
  public.get_recruiter_submission_information(uuid) from public, anon;
grant execute on function public.submit_candidate_with_information(uuid, uuid, text, jsonb),
  public.apply_to_requirement_with_information(uuid, jsonb),
  public.get_recruiter_submission_information(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
