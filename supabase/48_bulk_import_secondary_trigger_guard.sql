-- Run after 47_bulk_import_timeout_repair.sql in the HireNest SQL Editor.
-- Preserve the secondary matching implementation and its event columns.
-- Only defer this trigger for the controlled bulk-import transaction.
begin;
do $guard$
declare trigger_definition text;
begin
  select pg_get_triggerdef(t.oid, false) into trigger_definition
  from pg_trigger t
  where t.tgrelid = 'public.candidates'::regclass
    and t.tgname = 'trg_recompute_matches_on_candidate' and not t.tgisinternal;
  if trigger_definition is null then
    raise notice 'Secondary matching trigger is absent; nothing to change.';
    return;
  end if;
  if position('hirenest.defer_candidate_matches' in trigger_definition) > 0 then
    raise notice 'Secondary matching trigger already guarded.';
    return;
  end if;
  if position(' WHEN ' in trigger_definition) > 0 then
    raise exception 'Secondary trigger already has a condition. Review its definition before combining conditions.';
  end if;
  if position('FOR EACH ROW EXECUTE' in trigger_definition) = 0 then
    raise exception 'Unexpected secondary trigger definition; no changes made.';
  end if;
  execute 'drop trigger trg_recompute_matches_on_candidate on public.candidates';
  execute replace(trigger_definition, 'FOR EACH ROW EXECUTE',
    'FOR EACH ROW WHEN (current_setting(''hirenest.defer_candidate_matches'', true) IS DISTINCT FROM ''on'') EXECUTE');
end;
$guard$;
commit;
select tgname, pg_get_triggerdef(oid) as definition from pg_trigger
where tgrelid='public.candidates'::regclass
and tgname in ('candidate_matches','trg_recompute_matches_on_candidate');
