-- Repair the clarification RPC after 37_candidate_evidence_lifecycle.sql.
-- Use the deployed app_role values and preserve existing notification routing.
begin;

create or replace function public.request_clarification(
  p_submission_id uuid,
  p_missing_skills text[],
  p_questions text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  s public.submissions;
  v_candidate uuid;
  v_id uuid;
  v_cycle integer;
  v_candidate_user uuid;
  v_route_vendor uuid;
  v_role public.app_role := private.my_role();
  v_is_vendor boolean := v_role in ('vendor_admin', 'vendor_recruiter');
begin
  if v_role is null or v_role not in ('admin', 'recruiter', 'vendor_admin', 'vendor_recruiter') then
    raise exception 'This role cannot request clarification' using errcode='42501';
  end if;
  select * into s from public.submissions where id=p_submission_id;
  if not found then raise exception 'Submission not found'; end if;
  v_candidate:=s.candidate_id;
  if not coalesce(private.can_access_candidate_employment(v_candidate,'edit'),false) then
    raise exception 'Clarification request denied' using errcode='42501';
  end if;
  if v_is_vendor and (s.vendor_org_id is null or s.vendor_org_id<>private.my_org()) then
    raise exception 'Vendor tenant scope denied' using errcode='42501';
  end if;
  v_route_vendor:=case when v_is_vendor then null else s.vendor_org_id end;
  perform pg_advisory_xact_lock(hashtextextended(p_submission_id::text,0));
  if exists (
    select 1 from public.submission_clarifications c
    where c.submission_id=p_submission_id and c.status='open'
      and array(select lower(trim(x)) from unnest(coalesce(c.missing_skills,'{}')) x order by lower(trim(x)))
          = array(select lower(trim(x)) from unnest(coalesce(p_missing_skills,'{}')) x order by lower(trim(x)))
      and lower(trim(c.questions))=lower(trim(coalesce(p_questions,'')))
  ) then
    raise exception 'An identical clarification request is already open' using errcode='23505';
  end if;
  select coalesce(max(cycle_number),0)+1 into v_cycle
    from public.submission_clarifications where submission_id=p_submission_id;
  insert into public.submission_clarifications(
    submission_id,requested_by,routed_to_vendor_org_id,routed_to_candidate_id,
    missing_skills,questions,requirement_id,requester_org_id,requester_role,cycle_number
  ) values (
    p_submission_id,auth.uid(),v_route_vendor,
    case when v_route_vendor is null then v_candidate end,coalesce(p_missing_skills,'{}'),
    coalesce(nullif(trim(p_questions),''),'Please provide clarification.'),s.requirement_id,
    private.my_org(),v_role,v_cycle
  ) returning id into v_id;
  update public.submissions set validation_state='pending_clarification'
   where id=p_submission_id and validation_state<>'approved';
  if v_route_vendor is not null then
    perform private.notify_org(v_route_vendor,'clarification','Clarification requested',
      'A clarification request is available for an assigned candidate.',
      '/vendor/submissions?subId='||p_submission_id);
  else
    select c.user_id into v_candidate_user from public.candidates c where c.id=v_candidate;
    if v_candidate_user is not null then
      perform private.notify_user(v_candidate_user,'clarification','Clarification requested',
        'A recruiter requested an update to your candidate evidence.','/candidate/profile');
    elsif v_is_vendor then
      perform private.notify_org(private.internal_org(),'clarification','Vendor clarification requested',
        'A vendor recruiter requested candidate evidence follow-up.','/admin/submissions?subId='||p_submission_id);
    end if;
  end if;
  return v_id;
end $$;

revoke all on function public.request_clarification(uuid,text[],text) from public, anon;
grant execute on function public.request_clarification(uuid,text[],text) to authenticated;

commit;
