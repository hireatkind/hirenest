-- Let recruiters attach the initial resume to candidates they created without granting access to commercial details.
begin;

create or replace function public.register_candidate_evidence_document(
  p_candidate_id uuid,
  p_submission_id uuid,
  p_clarification_id uuid,
  p_document_kind text,
  p_storage_path text,
  p_file_name text,
  p_mime_type text,
  p_file_size_bytes bigint,
  p_sha256 text,
  p_source_channel text,
  p_candidate_authorized boolean,
  p_parsed_claims jsonb default '{}'::jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_version integer;
  v_org uuid;
  v_role text;
  v_can_edit_employment boolean;
begin
  v_can_edit_employment := coalesce(private.can_access_candidate_employment(p_candidate_id, 'edit'), false);
  if auth.uid() is null or (not v_can_edit_employment and (
    private.my_role() is distinct from 'recruiter'
    or p_document_kind is distinct from 'resume'
    or p_source_channel is distinct from 'recruiter_portal'
    or p_submission_id is not null
    or p_clarification_id is not null
    or not coalesce(private.can_manage_candidate(p_candidate_id), false)
  )) then
    raise exception 'Candidate evidence upload denied' using errcode='42501';
  end if;
  if p_document_kind not in ('resume','supporting') or p_source_channel not in
      ('candidate_portal','vendor_portal','recruiter_portal','admin_portal') then
    raise exception 'Invalid document metadata';
  end if;
  if split_part(p_storage_path,'/',1)<>p_candidate_id::text then
    raise exception 'Storage path must be scoped to this candidate';
  end if;
  if p_candidate_authorized is not true then
    raise exception 'Candidate authorization is required' using errcode='42501';
  end if;
  if p_file_size_bytes <= 0 or p_file_size_bytes > 10485760 then
    raise exception 'File must be between 1 byte and 10 MB';
  end if;
  if lower(p_file_name) !~ '[.](pdf|doc|docx)$' or p_mime_type not in
    ('application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/octet-stream') then
    raise exception 'Unsupported document type';
  end if;
  if p_sha256 !~* '^[a-f0-9]{64}$' then raise exception 'Invalid SHA-256 digest'; end if;
  if p_submission_id is not null and not exists (
    select 1 from public.submissions s where s.id=p_submission_id and s.candidate_id=p_candidate_id
  ) then raise exception 'Submission does not belong to candidate'; end if;
  if p_clarification_id is not null and not exists (
    select 1 from public.submission_clarifications c
    where c.id=p_clarification_id and c.routed_to_candidate_id=p_candidate_id
  ) then raise exception 'Clarification does not belong to candidate'; end if;

  v_org := private.my_org();
  v_role := private.my_role();
  perform pg_advisory_xact_lock(hashtextextended(p_candidate_id::text || ':' || p_document_kind, 0));
  if not v_can_edit_employment and (
    not exists (
      select 1 from public.candidates c
      where c.id = p_candidate_id and c.created_by = auth.uid()
        and nullif(c.resume_path, '') is null
    )
    or exists (
      select 1 from public.candidate_evidence_documents d
      where d.candidate_id = p_candidate_id and d.document_kind = 'resume'
    )
    or not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'resumes' and o.name = p_storage_path
    )
  ) then
    raise exception 'Candidate evidence upload denied' using errcode = '42501';
  end if;
  if p_document_kind='resume' then
    update public.candidate_evidence_documents
       set is_latest_candidate_submitted=false
     where candidate_id=p_candidate_id and document_kind='resume' and is_latest_candidate_submitted;
  end if;
  select coalesce(max(version_number), 0) into v_version
    from public.candidate_evidence_documents
   where candidate_id=p_candidate_id and document_kind=p_document_kind;
  -- Older candidates can have an active resume without a history row.
  if v_version = 0 and p_document_kind = 'resume' and exists (
    select 1 from public.candidates c where c.id = p_candidate_id and nullif(c.resume_path, '') is not null
  ) then
    v_version := 1;
  end if;
  v_version := v_version + 1;
  insert into public.candidate_evidence_documents(
    candidate_id,submission_id,clarification_id,document_kind,version_number,storage_path,file_name,mime_type,
    file_size_bytes,sha256,uploaded_by,uploader_role,uploader_org_id,source_channel,candidate_authorized,
    parsed_claims,is_latest_candidate_submitted
  ) values (
    p_candidate_id,p_submission_id,p_clarification_id,p_document_kind,v_version,p_storage_path,p_file_name,
    p_mime_type,p_file_size_bytes,lower(p_sha256),auth.uid(),v_role,v_org,p_source_channel,
    p_candidate_authorized,coalesce(p_parsed_claims,'{}'::jsonb),p_document_kind='resume'
  ) returning id into v_id;
  return v_id;
end $$;

revoke all on function public.register_candidate_evidence_document(uuid,uuid,uuid,text,text,text,text,bigint,text,text,boolean,jsonb) from public, anon;
grant execute on function public.register_candidate_evidence_document(uuid,uuid,uuid,text,text,text,text,bigint,text,text,boolean,jsonb) to authenticated;

-- Let a recruiter see the initial resume they attached to their own candidate.
drop policy if exists candidate_import_resume_read on public.candidate_evidence_documents;
create policy candidate_import_resume_read on public.candidate_evidence_documents
  for select to authenticated
  using (
    uploaded_by = (select auth.uid())
    and (select private.my_role()) = 'recruiter'
    and document_kind = 'resume'
    and version_number = 1
    and submission_id is null and clarification_id is null
    and private.can_manage_candidate(candidate_id)
    and exists (
      select 1 from public.candidates c
      where c.id = candidate_evidence_documents.candidate_id and c.created_by = (select auth.uid())
    )
  );

commit;
