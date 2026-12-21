begin;

create or replace function public.approve_submission_direct(
  p_submission_id uuid,
  p_reason text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  s public.submissions;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if auth.uid() is null or not private.is_internal() then
    raise exception 'Internal recruiter approval required' using errcode = '42501';
  end if;
  if char_length(v_reason) not between 1 and 2000 then
    raise exception 'Provide an approval reason of up to 2000 characters';
  end if;

  select * into s from public.submissions where id = p_submission_id for update;
  if not found then raise exception 'Submission not found'; end if;
  if not s.is_valid then raise exception 'Invalid submissions cannot be approved'; end if;
  if s.stage in ('rejected', 'withdrawn') or s.validation_state = 'rejected_by_recruiter' then
    raise exception 'Return the submission to recruiter review before approving it';
  end if;
  if s.validation_state = 'approved' and s.approved_by is not null then return; end if;
  if s.stage not in ('applied', 'recruiter_review') then
    raise exception 'Only submissions awaiting recruiter review can be approved';
  end if;
  if exists (
    select 1 from public.submission_clarifications
    where submission_id = s.id and status in ('open', 'responded')
  ) then
    raise exception 'Open clarification requests must be resolved before approval';
  end if;
  if s.stage = 'applied' then
    perform public.transition_submission(s.id, 'recruiter_review', v_reason);
  end if;

  update public.submissions
  set validation_state = 'approved', approved_by = auth.uid(), approved_at = now()
  where id = s.id;

  insert into public.audit_logs (table_name, record_id, action, actor_id, actor_role, new_data)
  values ('submissions', s.id, 'DIRECT_RECRUITER_APPROVAL', auth.uid(), private.my_role(),
    jsonb_build_object('reason', v_reason, 'validation_state', 'approved'));
end;
$$;

revoke all on function public.approve_submission_direct(uuid, text) from public, anon;
grant execute on function public.approve_submission_direct(uuid, text) to authenticated;

notify pgrst, 'reload schema';
commit;
