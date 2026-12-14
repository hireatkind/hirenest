-- Enforce at the canonical write, including guarded RPCs and service writes.
begin;
create or replace function private.reject_organisation_self_submission()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  client_org uuid;
  owner_org uuid;
  source_org uuid;
begin
  if tg_op = 'UPDATE' then
    -- Normal pipeline history remains editable. Retrying a rejected or
    -- withdrawn submission re-enters the intake stage and must check again.
    if row(new.requirement_id, new.candidate_id, new.vendor_org_id, new.submitted_by)
       is not distinct from row(old.requirement_id, old.candidate_id, old.vendor_org_id, old.submitted_by)
       and not (old.stage in ('rejected', 'withdrawn')
         and new.shared_with_client_at is null
         and (new.stage = 'recruiter_review' or new.stage_changed_at is distinct from old.stage_changed_at)) then
      return new;
    end if;
  end if;
  select r.client_org_id into client_org from public.requirements r
    where r.id = new.requirement_id for share;
  select c.owner_vendor_org_id, c.source_vendor_org_id into owner_org, source_org
    from public.candidates c where c.id = new.candidate_id for share;
  if client_org in (new.vendor_org_id, owner_org, source_org)
     or exists (select 1 from public.profiles p
                where p.id in (auth.uid(), new.submitted_by) and p.org_id = client_org) then
    raise exception 'Your organisation cannot submit candidates to its own requirement.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.reject_organisation_self_submission() from public, anon, authenticated;
drop trigger if exists reject_organisation_self_submission on public.submissions;
create trigger reject_organisation_self_submission
  before insert or update of requirement_id, candidate_id, vendor_org_id, submitted_by, stage, stage_changed_at
  on public.submissions for each row execute function private.reject_organisation_self_submission();
commit;
