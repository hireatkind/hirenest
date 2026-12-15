-- Avoid recomputing matches on open requirements unless a matching field changes.
begin;

create or replace function private.trg_requirement_matches()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'open' then
    return null;
  end if;

  if tg_op = 'UPDATE' then
    if row(old.status, old.skills, old.min_experience, old.max_experience)
      is not distinct from row(new.status, new.skills, new.min_experience, new.max_experience) then
      return null;
    end if;
  end if;

  perform private.recompute_for_requirement(new.id);
  return null;
end;
$$;

commit;
