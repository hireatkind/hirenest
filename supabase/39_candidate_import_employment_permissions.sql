-- Candidate imports must not fail solely because the caller cannot edit
-- restricted employment details. Candidate creation and employment writes
-- remain governed by their existing, separate permission checks.
create or replace function public.create_candidate_with_employment(p_candidate jsonb,p_employment jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; candidate_id uuid;
begin
 result := public.create_candidate(
   p_full_name=>p_candidate->>'p_full_name',p_email=>p_candidate->>'p_email',
   p_phone=>p_candidate->>'p_phone',p_linkedin_url=>p_candidate->>'p_linkedin_url',
   p_current_title=>p_candidate->>'p_current_title',p_location=>p_candidate->>'p_location',
   p_total_experience_years=>nullif(p_candidate->>'p_total_experience_years','')::numeric,
   p_skills=>array(select jsonb_array_elements_text(coalesce(p_candidate->'p_skills','[]'))),
   p_summary=>p_candidate->>'p_summary',p_resume_hash=>p_candidate->>'p_resume_hash');

 if result->>'status'='created' then
   candidate_id := (result->>'candidate_id')::uuid;
   if coalesce(private.can_access_candidate_employment(candidate_id,'edit'),false) then
     perform private.save_candidate_employment(candidate_id,p_employment);
     result := result || jsonb_build_object('employment_saved',true);
   else
     result := result || jsonb_build_object(
       'employment_saved',false,
       'employment_message','Candidate and resume can be saved, but employment details were skipped because your role does not have employment edit access. Ask an administrator to review your permissions.');
   end if;
 end if;
 return result;
end $$;

revoke all on function public.create_candidate_with_employment(jsonb,jsonb) from public,anon;
grant execute on function public.create_candidate_with_employment(jsonb,jsonb) to authenticated;
