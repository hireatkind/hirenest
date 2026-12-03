-- Keep candidate creation atomic while moving match calculation into short,
-- independently committed calls. Other candidate changes keep their existing
-- synchronous matching behaviour.
create or replace function private.trg_candidate_matches()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('hirenest.defer_candidate_matches', true) is distinct from 'on' then
    perform private.recompute_for_candidate(new.id);
  end if;
  return null;
end;
$$;

create or replace function public.create_candidate_for_bulk(p_candidate jsonb, p_employment jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  perform set_config('hirenest.defer_candidate_matches', 'on', true);
  result := public.create_candidate_with_employment(p_candidate, p_employment);
  perform set_config('hirenest.defer_candidate_matches', 'off', true);
  return result;
end;
$$;
revoke all on function public.create_candidate_for_bulk(jsonb,jsonb) from public, anon;
grant execute on function public.create_candidate_for_bulk(jsonb,jsonb) to authenticated;

-- Return true when one open requirement was calculated, false when done.
-- Only the owner or an internal recruiter can advance a candidate's matches.
create or replace function public.recompute_next_candidate_match_for_import(p_candidate_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_requirement_id uuid;
begin
  if auth.uid() is null or not coalesce(private.can_manage_candidate(p_candidate_id), false) then
    raise exception 'FORBIDDEN: candidate access denied' using errcode = '42501';
  end if;

  select r.id into v_requirement_id
    from public.requirements r
   where r.status = 'open'
     and not exists (
       select 1 from public.candidate_matches m
        where m.requirement_id = r.id and m.candidate_id = p_candidate_id
     )
   order by r.created_at, r.id
   limit 1;

  if v_requirement_id is null then
    return false;
  end if;

  perform private.upsert_match(v_requirement_id, p_candidate_id);
  return true;
end;
$$;
revoke all on function public.recompute_next_candidate_match_for_import(uuid) from public, anon;
grant execute on function public.recompute_next_candidate_match_for_import(uuid) to authenticated;
