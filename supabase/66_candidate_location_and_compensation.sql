begin;

alter table public.candidates add column if not exists preferred_location text;

create or replace function public.create_candidate_for_bulk(p_candidate jsonb, p_employment jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  previous_mode text := current_setting('hirenest.defer_candidate_matches', true);
  preferred text := nullif(btrim(p_candidate->>'p_preferred_location'), '');
  requires_details boolean := coalesce(p_candidate ? 'p_preferred_location', false);
  engagement text := p_employment->>'employment_type';
  current_pay text;
  expected_pay text;
begin
  if auth.uid() is null then
    raise exception 'Sign in before importing candidates' using errcode = '42501';
  end if;

  -- New candidate forms supply preferred location. Older RPC callers can
  -- continue saving while the frontend and database are released separately.
  if requires_details then
    if length(btrim(coalesce(p_candidate->>'p_location', ''))) < 2 then
      raise exception 'Current location is required' using errcode = '22023';
    end if;
    if length(coalesce(preferred, '')) < 2 then
      raise exception 'Preferred location is required' using errcode = '22023';
    end if;
    if engagement = 'FTE' then
      current_pay := p_employment->>'current_ctc';
      expected_pay := p_employment->>'expected_ctc';
    elsif engagement in ('C2C', 'C2H') then
      current_pay := p_employment->>'current_rate';
      expected_pay := p_employment->>'expected_rate';
      if coalesce(p_employment->>'rate_period', '') not in ('hour', 'day', 'month', 'year') then
        raise exception 'Choose the contract rate period' using errcode = '22023';
      end if;
    else
      raise exception 'Choose FTE, C2C or C2H' using errcode = '22023';
    end if;
    if coalesce(btrim(current_pay), '') = '' or coalesce(btrim(expected_pay), '') = '' then
      raise exception 'Current and expected compensation are required' using errcode = '22023';
    end if;
    if btrim(current_pay) !~ '^\d+(\.\d{1,2})?$' or btrim(expected_pay) !~ '^\d+(\.\d{1,2})?$' then
      raise exception 'Compensation must be non-negative with up to two decimal places' using errcode = '22023';
    end if;
    if coalesce(p_employment->>'currency', '') !~ '^[A-Z]{3}$' then
      raise exception 'Enter a three-letter currency code' using errcode = '22023';
    end if;
  end if;

  perform set_config('hirenest.defer_candidate_matches', 'on', true);
  result := public.create_candidate_with_employment(p_candidate, p_employment);
  if requires_details and result->>'status' = 'created' then
    if result->>'employment_saved' is distinct from 'true' then
      raise exception 'Candidate employment edit access is required to save compensation' using errcode = '42501';
    end if;
    update public.candidates set preferred_location = preferred
      where id = (result->>'candidate_id')::uuid;
  end if;
  perform set_config('hirenest.defer_candidate_matches', coalesce(previous_mode, 'off'), true);
  return result;
end;
$$;

revoke all on function public.create_candidate_for_bulk(jsonb, jsonb) from public, anon;
grant execute on function public.create_candidate_for_bulk(jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
