-- Capture feedback alongside extension requests and allow a later update.
alter table public.trial_extension_requests
  add column if not exists feedback_experience text,
  add column if not exists feedback_challenge text,
  add column if not exists feedback_suggestion text,
  add column if not exists feedback_submitted_at timestamptz;

create or replace function public.submit_trial_extension_feedback(
  p_request_id uuid, p_experience text, p_challenge text, p_suggestion text)
returns void language plpgsql security definer set search_path='' as $$
declare v_request public.trial_extension_requests;
begin
  select * into v_request from public.trial_extension_requests where id=p_request_id for update;
  if v_request.id is null or auth.uid() is null or private.my_org() is distinct from v_request.org_id
     or private.my_role() not in ('client_manager','vendor_admin') then
    raise exception 'FORBIDDEN: extension feedback access denied' using errcode='42501';
  end if;
  if char_length(btrim(coalesce(p_experience,'')))<3
     or char_length(btrim(coalesce(p_challenge,'')))<3
     or char_length(btrim(coalesce(p_suggestion,'')))<3 then
    raise exception 'Please complete all three feedback answers';
  end if;
  update public.trial_extension_requests
     set feedback_experience=left(btrim(p_experience),2000),
         feedback_challenge=left(btrim(p_challenge),2000),
         feedback_suggestion=left(btrim(p_suggestion),2000),
         feedback_submitted_at=now()
   where id=p_request_id;
end $$;
revoke all on function public.submit_trial_extension_feedback(uuid,text,text,text) from public,anon;
grant execute on function public.submit_trial_extension_feedback(uuid,text,text,text) to authenticated;

create or replace function public.request_trial_extension_with_feedback(
  p_org_id uuid,p_days integer,p_reason text,p_experience text,p_challenge text,p_suggestion text)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
  v_id:=public.request_trial_extension(p_org_id,p_days,p_reason);
  perform public.submit_trial_extension_feedback(v_id,p_experience,p_challenge,p_suggestion);
  return v_id;
end $$;
revoke all on function public.request_trial_extension_with_feedback(uuid,integer,text,text,text,text) from public,anon;
grant execute on function public.request_trial_extension_with_feedback(uuid,integer,text,text,text,text) to authenticated;
