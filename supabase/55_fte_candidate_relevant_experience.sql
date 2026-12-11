-- Apply after 47 and 48. Uses the same JSON field as candidate self-service.
begin;

create or replace function public.create_fte_candidate_with_relevant_experience(
  p_candidate jsonb,
  p_employment jsonb,
  p_relevant_experience_years numeric
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  total_experience numeric := nullif(p_candidate->>'p_total_experience_years', '')::numeric;
  notice_days numeric := (p_candidate->>'notice_period_days')::numeric;
  preferred_location text := nullif(btrim(p_candidate->>'preferred_location'), '');
  previous_mode text := current_setting('hirenest.defer_candidate_matches', true);
begin
  if auth.uid() is null then
    raise exception 'Sign in before adding candidates' using errcode = '42501';
  end if;
  if p_employment->>'employment_type' is distinct from 'FTE' then
    raise exception 'Choose FTE to record relevant experience through this form';
  end if;
  if total_experience is null or total_experience not between 0 and 60 then
    raise exception 'Enter total experience between 0 and 60 years';
  end if;
  if p_relevant_experience_years is null or
     p_relevant_experience_years not between 0 and total_experience then
    raise exception 'Relevant experience must be between 0 and total experience';
  end if;

  if notice_days is not null and (notice_days not between 0 and 9007199254740991 or notice_days <> trunc(notice_days)) then
    raise exception 'Enter a nonnegative whole number for notice period days';
  end if;

  -- The existing RPC retains role, duplicate, ownership and employment checks.
  perform set_config('hirenest.defer_candidate_matches', 'on', true);
  result := public.create_candidate_for_bulk(p_candidate, p_employment);
  if result->>'status' = 'created' then
    update public.candidates
      set parsed_data = coalesce(parsed_data, '{}'::jsonb)
        || jsonb_strip_nulls(jsonb_build_object(
          'relevant_experience_years', p_relevant_experience_years,
          'preferred_location', preferred_location,
          'notice_period_days', notice_days
        ))
      where id = (result->>'candidate_id')::uuid;
  end if;
  perform set_config('hirenest.defer_candidate_matches', coalesce(previous_mode, 'off'), true);
  return result;
end;
$$;

revoke all on function public.create_fte_candidate_with_relevant_experience(jsonb, jsonb, numeric)
  from public, anon;
grant execute on function public.create_fte_candidate_with_relevant_experience(jsonb, jsonb, numeric)
  to authenticated;

commit;
