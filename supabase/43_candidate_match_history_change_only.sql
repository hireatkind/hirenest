-- Snapshot candidate-match history only when the assessment itself changes.
-- calculated_at is deliberately excluded from the comparison: recalculating an
-- identical assessment must not create a new history row.
-- An accepted resume version is also part of the snapshot provenance, so a
-- new accepted resume remains traceable even when its scores happen to match.
--
-- The old timestamp-keyed unique index could suppress a real assessment
-- transition when calculated_at was unchanged. The trigger now provides the
-- deduplication rule, so remove that redundant constraint without touching
-- any existing history rows.

drop index if exists public.candidate_match_history_snapshot_unique;

alter table public.candidate_match_history
  add column if not exists resume_version_id uuid
    references public.candidate_evidence_documents(id) on delete restrict;
alter table public.candidate_match_history
  add column if not exists experience_note text;

create or replace function private.record_candidate_match_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_resume_version_id uuid;
  v_history_matches boolean := false;
begin
  select d.id
    into v_resume_version_id
    from public.candidate_evidence_documents d
   where d.candidate_id = new.candidate_id
     and d.document_kind = 'resume'
     and d.review_status = 'accepted'
   order by d.version_number desc, d.created_at desc
   limit 1;

  if tg_op = 'UPDATE'
     and row(
       old.computed_score,
       old.skill_score,
       old.experience_score,
       old.experience_note,
       old.matched_skills,
       old.unproven_skills,
       old.evidence,
       old.engine_version
     ) is not distinct from row(
       new.computed_score,
       new.skill_score,
       new.experience_score,
       new.experience_note,
       new.matched_skills,
       new.unproven_skills,
       new.evidence,
       new.engine_version
     ) then
    select row(
             h.computed_score,
             h.skill_score,
             h.experience_score,
             h.experience_note,
             h.matched_skills,
             h.unproven_skills,
             h.evidence,
             h.engine_version,
             h.resume_version_id
           ) is not distinct from row(
             new.computed_score,
             new.skill_score,
             new.experience_score,
             new.experience_note,
             new.matched_skills,
             new.unproven_skills,
             new.evidence,
             new.engine_version,
             v_resume_version_id
           )
      into v_history_matches
      from public.candidate_match_history h
     where h.candidate_id = new.candidate_id
       and h.requirement_id = new.requirement_id
     order by h.recorded_at desc, h.id desc
     limit 1;

    if coalesce(v_history_matches, false) then
      return new;
    end if;
  end if;

  insert into public.candidate_match_history(
    candidate_id,
    requirement_id,
    computed_score,
    skill_score,
    experience_score,
    experience_note,
    matched_skills,
    unproven_skills,
    evidence,
    engine_version,
    calculated_at,
    resume_version_id
  ) values (
    new.candidate_id,
    new.requirement_id,
    new.computed_score,
    new.skill_score,
    new.experience_score,
    new.experience_note,
    coalesce(new.matched_skills, '{}'::text[]),
    coalesce(new.unproven_skills, '{}'::text[]),
    coalesce(new.evidence, '{}'::jsonb),
    coalesce(new.engine_version, 'unknown'),
    coalesce(new.calculated_at, now()),
    v_resume_version_id
  );

  return new;
end;
$$;

drop trigger if exists candidate_match_history_snapshot on public.candidate_matches;
create trigger candidate_match_history_snapshot
  after insert or update on public.candidate_matches
  for each row execute function private.record_candidate_match_history();

revoke all on function private.record_candidate_match_history()
  from public, anon, authenticated;
