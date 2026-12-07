-- Run in Supabase SQL Editor on the HireNest project. No rows are deleted.
-- Reinstalls the deferred-matching import path (migration 44), with explicit
-- authentication and correct restoration of transaction-local state.
-- Requires the existing candidate/employment RPCs from migration 39.
begin;

create or replace function private.trg_candidate_matches()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('hirenest.defer_candidate_matches', true) is distinct from 'on' then
    perform private.recompute_for_candidate(new.id);
  end if;
  return null;
end;
$$;
revoke all on function private.trg_candidate_matches() from public, anon, authenticated;

create or replace function public.create_candidate_for_bulk(p_candidate jsonb, p_employment jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  previous_mode text := current_setting('hirenest.defer_candidate_matches', true);
begin
  if auth.uid() is null then
    raise exception 'Sign in before importing candidates' using errcode = '42501';
  end if;
  perform set_config('hirenest.defer_candidate_matches', 'on', true);
  -- Existing function retains role, duplicate, ownership and employment checks.
  result := public.create_candidate_with_employment(p_candidate, p_employment);
  perform set_config('hirenest.defer_candidate_matches', coalesce(previous_mode, 'off'), true);
  return result;
end;
$$;
revoke all on function public.create_candidate_for_bulk(jsonb,jsonb) from public, anon;
grant execute on function public.create_candidate_for_bulk(jsonb,jsonb) to authenticated;

create or replace function public.recompute_next_candidate_match_for_import(p_candidate_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_requirement_id uuid;
begin
  if auth.uid() is null or not coalesce(private.can_manage_candidate(p_candidate_id), false) then
    raise exception 'FORBIDDEN: candidate access denied' using errcode = '42501';
  end if;
  select r.id into v_requirement_id from public.requirements r
  where r.status = 'open' and not exists (
    select 1 from public.candidate_matches m
    where m.requirement_id = r.id and m.candidate_id = p_candidate_id
  ) order by r.created_at, r.id limit 1;
  if v_requirement_id is null then return false; end if;
  perform private.upsert_match(v_requirement_id, p_candidate_id);
  return true;
end;
$$;
revoke all on function public.recompute_next_candidate_match_for_import(uuid) from public, anon;
grant execute on function public.recompute_next_candidate_match_for_import(uuid) to authenticated;
commit;

-- Verify the wrapper and actual candidate trigger are installed.
select p.proname, pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname='create_candidate_for_bulk')
   or (n.nspname='private' and p.proname='trg_candidate_matches');
select tgname, pg_get_triggerdef(oid) as definition
from pg_trigger where tgrelid='public.candidates'::regclass and not tgisinternal;
