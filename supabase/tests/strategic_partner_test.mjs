import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
const db = new PGlite();
try {
await db.exec(`
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role supabase_auth_admin nologin;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', email_confirmed_at timestamptz, updated_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select, insert, update, delete on storage.objects to authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant execute on function storage.foldername(text) to authenticated;
`);

const root = new URL('../', import.meta.url);
for (const file of readdirSync(root)
  .filter(file => /^\d+_.*\.sql$/.test(file) && !/^(02_|36_|45_)/.test(file) && !file.includes('_seed'))
  .sort()) {
  try {
    await db.exec(readFileSync(new URL(file, root), 'utf8'));
  } catch (error) {
    throw new Error(`Applying ${file}: ${error.message}`);
  }
}

const q = async (sql, params) => (await db.query(sql, params)).rows;
const [admin, partner, vendor, clientOnly, partnerVendorOnly, partnerOrg, vendorOrg, otherClient, targetReq,
  sessionId, otherSession] = Array.from({ length: 11 }, () => crypto.randomUUID());

async function as(user, fn, session = sessionId) {
  await db.exec('reset role');
  await q("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)",
    [user, JSON.stringify({ session_id: session })]);
  await db.exec('set role authenticated');
  try { return await fn(); }
  finally { await db.exec("reset role;select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','{}',false)"); }
}

for (const [id, email] of [[admin,'hq@test.example'], [partner,'lead@partner.example'], [vendor,'team@vendor.example'],
  [clientOnly,'client@partner.example'], [partnerVendorOnly,'recruiter@partner.example']]) {
  await q('insert into auth.users(id,email) values($1,$2)', [id,email]);
}
await q("update profiles set role='admin',status='active',org_id=(select id from organizations where type='internal') where id=$1",[admin]);
await q(`insert into organizations (id,name,type,status,domain,staffing_capabilities,engagement_models) values
  ($1,'Partner','client','approved','partner.example',array['IT'],array['FTE']),
  ($2,'External vendor','vendor','approved','vendor.example',array['IT'],array['FTE']),
  ($3,'External client','client','approved','other.example',array['IT'],array['FTE'])`, [partnerOrg,vendorOrg,otherClient]);
await q("update profiles set role='client_manager',status='active',org_id=$2 where id=$1",[partner,partnerOrg]);
await q("update profiles set role='client_member',status='active',org_id=$2 where id=$1",[clientOnly,partnerOrg]);
await q("update profiles set role='vendor_admin',status='active',org_id=$2 where id=$1",[vendor,vendorOrg]);
const access = async () => (await q('select public.get_partner_workspace_access() as access'))[0].access;
const switchTo = async role => (await q('select public.switch_partner_workspace($1) as access',[role]))[0].access;
const create = async (name, email, phone) => (await q(
  `select public.create_candidate_with_employment($1, '{"employment_type":"FTE","currency":"INR","notice_period":"immediate"}') as candidate`,
  [{p_full_name:name,p_email:email,p_phone:phone,p_current_title:'Data engineer',p_location:'Pune',p_total_experience_years:5,p_skills:['SQL']}],
))[0].candidate.candidate_id;
const submit = async (requirement, candidate) =>
  (await q('select public.submit_candidate($1,$2) as submission', [requirement,candidate]))[0].submission;

await as(clientOnly, async () => {
  await assert.rejects(switchTo('vendor_admin'), /not approved/);
  await assert.rejects(q('select public.admin_set_strategic_partner($1,true)', [partnerOrg]), /admin access required/);
});
await as(admin, async () => {
  await q('select public.admin_set_strategic_partner($1,true)', [partnerOrg]);
  await q("select public.admin_set_partner_member_role($1,$2,'vendor_admin')", [partnerOrg,partner]);
});
await q("update profiles set role='vendor_recruiter',status='active',org_id=$2 where id=$1",[partnerVendorOnly,partnerOrg]);
await as(partnerVendorOnly, async () => {
  assert.equal((await access()).active_role, 'vendor_recruiter');
  await assert.rejects(switchTo('client_manager'), /not approved/);
});
assert.equal((await q('select count(*)::int as count from organizations where id=$1',[partnerOrg]))[0].count, 1);
const partnerReq = await as(partner, async () => {
  const { id } = (await q(`insert into public.requirements(client_org_id,title,description,currency,employment_type)
    values($1,'Data Engineer','Build and maintain SQL data pipelines.',$2,'full_time') returning id`,
    [partnerOrg,`INR|map=1:${partnerOrg}|cat=it`]))[0];
  await q('select public.publish_client_requirement($1)',[id]);
  return id;
});
await as(admin, () => q(`insert into public.requirements(id,client_org_id,title,description,currency,employment_type,created_by)
  values($1,$2,'Database Engineer','Build SQL data pipelines for clients.',$3,'full_time',$4)`,
  [targetReq,otherClient,`INR|map=1:${otherClient}|cat=it`,admin]));
await q("update requirements set status='open',opened_at=now() where id=$1",[targetReq]);

const publicApplicant = crypto.randomUUID();
await q("update requirements set is_public=true where id=$1", [targetReq]);
await q("insert into auth.users (id,email,raw_user_meta_data) values($1,$2,$3)", [
  publicApplicant, 'applicant@test.example',
  { full_name: 'Synthetic Applicant', signup_intent: 'candidate', onboarding_version: '1',
    onboarding: { phone: '9900000010', location: 'Pune', employment_type: 'FTE', currency: 'INR' } },
]);
const [applicant] = await q('select id from candidates where user_id=$1', [publicApplicant]);
assert.ok(applicant);
assert.deepEqual(await q('select id from candidate_matches where candidate_id=$1', [applicant.id]), []);
await as(publicApplicant, async () => {
  const [first] = await q('select public.apply_to_requirement($1) as result', [targetReq]);
  const [retry] = await q('select public.apply_to_requirement($1) as result', [targetReq]);
  assert.equal(first.result.status, 'created');
  assert.equal(retry.result.status, 'duplicate');
});
assert.deepEqual(await q('select requirement_id from candidate_matches where candidate_id=$1', [applicant.id]),
  [{ requirement_id: targetReq }]);
assert.equal(await q("select current_setting('hirenest.defer_candidate_matches', true) as state").then(
  ([row]) => row.state === 'on',
), false);

const [vendorTrial] = await q(`select extract(epoch from (trial_ends_at - trial_started_at))::int as seconds
  from account_subscriptions where account_id=$1`, [vendorOrg]);
assert.equal(vendorTrial.seconds, 14 * 86400);
await q(`update account_subscriptions set trial_started_at=now()-interval '15 days',
  trial_ends_at=now()-interval '1 day', subscription_status='expired' where account_id=$1`, [vendorOrg]);
const sourced = await as(vendor, async () => {
  assert.ok((await q('select id from public.requirements where id=$1',[partnerReq])).length);
  await q('select public.acknowledge_requirement($1)',[partnerReq]);
  const candidate = await create('Vendor Candidate','vendor-candidate@test.example','9900000001');
  const result = await submit(partnerReq,candidate);
  assert.equal(result.status,'created');
  assert.deepEqual(await q('select stage from submissions where id=$1', [result.submission_id]),
    [{ stage: 'recruiter_review' }]);
  return { candidate, submission: result.submission_id };
});

const oldCalculation = '2000-01-01T00:00:00.000Z';
await q(
  'update candidate_matches set calculated_at=$3 where requirement_id=$1 and candidate_id=$2',
  [partnerReq, sourced.candidate, oldCalculation],
);
const calculationTime = async () => new Date((await q(
  'select calculated_at from candidate_matches where requirement_id=$1 and candidate_id=$2',
  [partnerReq, sourced.candidate],
))[0].calculated_at).toISOString();
await as(admin, () => q(`update requirements
  set currency=currency||'|terms=Net45', skills=skills, min_experience=min_experience
  where id=$1`, [partnerReq]));
assert.equal(await calculationTime(), oldCalculation);
await as(admin, () => q("update requirements set skills=array_append(skills,'Python') where id=$1", [partnerReq]));
assert.notEqual(await calculationTime(), oldCalculation);

const clarificationLink = '/vendor/submissions?subId=' + sourced.submission;
await as(admin, async () => {
  await q("select public.request_clarification($1,array['SQL'],'Please confirm recent SQL project evidence.')", [sourced.submission]);
  await assert.rejects(
    q("select public.request_clarification($1,array['SQL'],'Please confirm recent SQL project evidence.')", [sourced.submission]),
    /identical clarification request is already open/,
  );
});
const clarificationAlerts = () => q(
  "select user_id from public.notifications where kind='clarification' and link=$1", [clarificationLink],
);
await as(vendor, async () => assert.deepEqual(await clarificationAlerts(), [{ user_id: vendor }]));
await as(partnerVendorOnly, async () => assert.deepEqual(await clarificationAlerts(), []));


const oldResumePath = sourced.candidate + '/original.pdf';
const newResumePath = sourced.candidate + '/revised.pdf';
await q("update public.candidates set resume_path=$2, resume_hash=repeat('1',64) where id=$1",
  [sourced.candidate, oldResumePath]);
const revisionId = await as(vendor, async () => {
  await q("insert into storage.objects(bucket_id,name) values('resumes',$1)", [newResumePath]);
  const [revision] = await q(`select public.register_candidate_evidence_document(
    $1,$2,null,'resume',$3,'revised.pdf','application/pdf',500,repeat('2',64),
    'vendor_portal',true,'{}'::jsonb
  ) as id`, [sourced.candidate, sourced.submission, newResumePath]);
  assert.deepEqual(await q(
    'select version_number, review_status from public.candidate_evidence_documents where id=$1', [revision.id],
  ), [{ version_number: 2, review_status: 'pending' }]);
  return revision.id;
});
assert.equal((await q('select resume_path from candidates where id=$1', [sourced.candidate]))[0].resume_path, oldResumePath);
await as(admin, () => q("select public.review_candidate_evidence_document($1,'accepted','evidence_uploaded','Revised resume reviewed')", [revisionId]));
assert.equal((await q('select resume_path from candidates where id=$1', [sourced.candidate]))[0].resume_path, newResumePath);

const collaborationId = await as(vendor, async () => {
  const [optionsRow] = await q("select public.vendor_collaboration_options('Vendor Candidate','Data Engineer') as options");
  assert.ok(optionsRow.options.candidates.some(candidate => candidate.id === sourced.candidate));
  assert.ok(optionsRow.options.requirements.some(requirement => requirement.id === partnerReq));
  const [proposal] = await q('select public.propose_vendor_collaboration($1,$2) as id', [sourced.candidate, partnerReq]);
  await assert.rejects(q('select public.propose_vendor_collaboration($1,$2)', [sourced.candidate, partnerReq]), /already exists/);
  return proposal.id;
});
const collaborationAction = (action, reference = null, date = null) => q(
  'select public.update_vendor_collaboration($1,$2,$3,$4)', [collaborationId, action, reference, date],
);
const collaborationProfile = async () => (await q('select public.get_vendor_collaboration_profile($1) as profile', [collaborationId]))[0].profile;
const collaborationResume = async () => (await q('select public.get_vendor_collaboration_resume_path($1) as path', [collaborationId]))[0].path;
await as(partnerVendorOnly, async () => {
  const [row] = await q('select public.list_vendor_collaborations(true) as proposals');
  assert.equal(row.proposals.length, 1);
  assert.equal(row.proposals[0].id, collaborationId);
  assert.equal(row.proposals[0].owned_candidate_name, null);
  for (const privateValue of ['Vendor Candidate', sourced.candidate, newResumePath]) {
    assert.ok(!JSON.stringify(row.proposals).includes(privateValue));
  }
  assert.equal(await collaborationProfile(), null);
  assert.equal(await collaborationResume(), null);
  await collaborationAction('request_access');
  await assert.rejects(collaborationAction('record_consent', 'Unauthorized record', '2026-01-01'), /Candidate owner access required/);
  await assert.rejects(collaborationAction('approve_access'), /Candidate owner access required/);
});
await as(vendor, async () => {
  await assert.rejects(collaborationAction('approve_access'), /Record candidate consent/);
  await assert.rejects(collaborationAction('record_consent'), /date and evidence reference/);
  await collaborationAction('record_consent', 'Written consent reference', '2026-01-01');
});
await as(partnerVendorOnly, async () => {
  assert.equal(await collaborationProfile(), null);
  assert.equal(await collaborationResume(), null);
});
await as(vendor, () => collaborationAction('approve_access'));
await as(partnerVendorOnly, async () => {
  assert.equal((await collaborationProfile()).full_name, 'Vendor Candidate');
  assert.equal(await collaborationResume(), newResumePath);
  assert.deepEqual(await q('select id from candidates where id=$1', [sourced.candidate]), []);
  assert.deepEqual(await q('select name from storage.objects where name=$1', [newResumePath]), []);
});
await as(vendor, () => assert.rejects(
  q('select * from private.vendor_collaborations where id=$1', [collaborationId]), /permission denied/,
));
await as(clientOnly, async () => {
  assert.equal(await collaborationProfile(), null);
  assert.equal(await collaborationResume(), null);
});
const unrelatedOrg = crypto.randomUUID();
const unrelatedVendor = crypto.randomUUID();
await q(`insert into organizations (id,name,type,status,domain,staffing_capabilities,engagement_models)
  values($1,'Unrelated agency','vendor','approved','unrelated.example',array['Non-IT'],array['FTE'])`, [unrelatedOrg]);
await q("insert into auth.users(id,email) values($1,'team@unrelated.example')", [unrelatedVendor]);
await q("update profiles set role='vendor_admin',status='active',org_id=$2 where id=$1", [unrelatedVendor, unrelatedOrg]);
await as(unrelatedVendor, async () => {
  assert.deepEqual((await q('select public.list_vendor_collaborations(true) as proposals'))[0].proposals, []);
  assert.equal(await collaborationProfile(), null);
  assert.equal(await collaborationResume(), null);
  await assert.rejects(collaborationAction('request_access'), /Collaboration unavailable/);
});
await q('update candidates set resume_path=$2, resume_hash=repeat($3,64) where id=$1',
  [sourced.candidate, sourced.candidate + '/new-version.pdf', '3']);
await as(partnerVendorOnly, async () => {
  assert.equal((await collaborationProfile()).resume_available, false);
  assert.equal(await collaborationResume(), null);
});
await q('update candidates set resume_path=$2, resume_hash=repeat($3,64) where id=$1', [sourced.candidate, newResumePath, '2']);
await q(`insert into privacy_acknowledgements (id, subject_ref, action) values ('vendor-collab-withdrawal', $1, 'withdrawn')`,
  ['cand_' + sourced.candidate]);
await as(partnerVendorOnly, async () => {
  assert.equal(await collaborationProfile(), null);
  assert.equal(await collaborationResume(), null);
});
await q("delete from privacy_acknowledgements where id='vendor-collab-withdrawal'");
await as(vendor, () => collaborationAction('close'));
await as(partnerVendorOnly, async () => {
  assert.equal(await collaborationProfile(), null);
  assert.equal(await collaborationResume(), null);
});

const importingRecruiter = crypto.randomUUID();
await q('insert into auth.users(id,email) values($1,$2)', [importingRecruiter, 'importer@test.example']);
await q("update profiles set role='recruiter', status='active', org_id=(select id from organizations where type='internal') where id=$1", [importingRecruiter]);
await q("insert into staff_members(user_id,system_role,extra_restricted_fields) values($1,'recruiter',array['salary'])", [importingRecruiter]);
const otherCandidate = await as(admin, () => create('Other Import', 'other-import@test.example', '9900000013'));
await as(importingRecruiter, async () => {
  const candidate = await create('Recruiter Import', 'recruiter-import@test.example', '9900000012');
  assert.equal((await q("select private.can_access_candidate_employment($1,'edit') as allowed", [candidate]))[0].allowed, false);
  const register = (id, name, authorized = true, kind = 'resume') => q(`select public.register_candidate_evidence_document(
    $1,null,null,$5,$2,$3,'application/pdf',500,repeat('b',64),'recruiter_portal',$4,'{}'::jsonb
  ) as id`, [id, id + '/' + name, name, authorized, kind]);
  for (const [id, name] of [[candidate, 'first.pdf'], [candidate, 'second.pdf'], [otherCandidate, 'other.pdf']]) {
    await q("insert into storage.objects(bucket_id,name) values('resumes',$1)", [id + '/' + name]);
  }
  await assert.rejects(register(otherCandidate, 'other.pdf'), /Candidate evidence upload denied/);
  await assert.rejects(register(candidate, 'first.pdf', false), /Candidate authorization is required/);
  await assert.rejects(register(candidate, 'first.pdf', true, 'supporting'), /Candidate evidence upload denied/);
  await assert.rejects(register(candidate, 'missing.pdf'), /Candidate evidence upload denied/);
  const [resume] = await register(candidate, 'first.pdf');
  assert.deepEqual(await q(
    'select version_number, review_status from public.candidate_evidence_documents where id=$1', [resume.id],
  ), [{ version_number: 1, review_status: 'pending' }]);
  await assert.rejects(register(candidate, 'second.pdf'), /Candidate evidence upload denied/);
});

const [vendorShare] = await q('select id from requirement_vendor_shares where requirement_id=$1 and vendor_org_id=$2',[partnerReq,vendorOrg]);
await db.exec('set role service_role');
assert.equal((await q('select public.vendor_reminder_recipient($1) as email',[vendorShare.id]))[0].email,'team@vendor.example');
await db.exec('reset role');
await as(clientOnly, async () => {
  await assert.rejects(q('select public.vendor_reminder_recipient($1)',[vendorShare.id]), /permission denied/);
});

await as(admin, async () => {
  await q('select public.share_requirement_with_vendors($1,$2,4)',[targetReq,[partnerOrg]]);
});
const partnerCandidate = await as(partner, async () => {
  assert.equal((await switchTo('vendor_admin')).active_role,'vendor_admin');
  assert.equal((await q('select id from public.requirements where id=$1',[partnerReq])).length,0);
  assert.equal((await q('select id from public.requirements where id=$1',[targetReq])).length,1);
  const candidate = await create('Partner Candidate','partner-candidate@test.example','9900000002');
  assert.ok(candidate);
  await assert.rejects(submit(partnerReq,candidate), /not shared|own requirement/);
  assert.equal((await submit(targetReq,candidate)).status,'created');
  return candidate;
});
await as(partner, async () => assert.equal((await access()).active_role,'client_manager'), otherSession);
await as(admin, async () => {
  await assert.rejects(submit(partnerReq,partnerCandidate), /own requirement/);
});
await assert.rejects(q(`insert into submissions(requirement_id,candidate_id,source,submitted_by,stage)
  values($1,$2,'internal',$3,'recruiter_review')`,[partnerReq,partnerCandidate,admin]), /own requirement/);
const hiringActivity = async (previewOrg = null) => (await q(
  'select public.get_vendor_workspace_hiring(p_preview_org_id => $1) as result', [previewOrg],
))[0].result;
const clientCommission = encodeURIComponent(JSON.stringify({
  version: 1, mode: 'percentage', charge: '8.33', vendorPercent: '100', gstPercent: '18', tax: 'exclusive',
}));
const hiringFields = {
  client_org_id: partnerOrg, title: 'Platform Engineer', description: 'Maintain the company platform and systems.',
  skills: ['SQL'], min_experience: 2, max_experience: null, location: 'Pune', work_mode: 'hybrid',
  employment_type: 'full_time', openings: 1, currency: `INR|map=1:${partnerOrg}|cat=it|commercial=${clientCommission}`, submission_sla_hours: 48,
};
const postInWorkspace = async (id, fields = hiringFields) =>
  (await q('select public.post_vendor_workspace_requirement($1,$2) as result', [id, fields]))[0].result;

await as(vendor, async () => {
  await assert.rejects(hiringActivity(), /Client workspace access/);
  await assert.rejects(hiringActivity(partnerOrg), /cannot be previewed/);
  await assert.rejects(postInWorkspace(crypto.randomUUID()), /Client Manager access/);
});
await as(partnerVendorOnly, async () => {
  assert.equal((await access()).secondary_role, null);
  await assert.rejects(hiringActivity(otherClient), /cannot be previewed/);
  assert.deepEqual((await hiringActivity()).candidates, []);
  assert.ok((await hiringActivity()).requirements.some(req => req.id === partnerReq));
  assert.ok(!(await hiringActivity()).requirements.some(req => req.id === targetReq));
  await assert.rejects(postInWorkspace(crypto.randomUUID()), /Client Manager access/);
});
await q("update requirements set currency=currency||'|commercial='||$2 where id=$1", [partnerReq, clientCommission]);
const shareWithClient = () => q(
  "select public.transition_submission($1,'client_review','Approved and submitted to client')",
  [sourced.submission],
);
await as(admin, async () => {
  assert.deepEqual(await q('select stage, shared_with_client_at from submissions where id=$1', [sourced.submission]), [
    { stage: 'recruiter_review', shared_with_client_at: null },
  ]);
  await assert.rejects(shareWithClient(), /Admin Recruiter approval required/);
});
await q('update submission_assessments set reviewed_at=now() where submission_id=$1', [sourced.submission]);
const approveDirect = () => q("select public.approve_submission_direct($1,'Direct internal team approval')", [sourced.submission]);
const approveForSharing = () => q('select public.approve_submission($1)', [sourced.submission]);
await as(vendor, () => assert.rejects(approveDirect(), /Internal recruiter approval required/));
await as(partner, () => assert.rejects(approveDirect(), /Internal recruiter approval required/));
await as(admin, async () => {
  await assert.rejects(approveForSharing(), /Validation interview must be recorded/);
  await assert.rejects(approveDirect(), /Open clarification requests must be resolved/);
});
await q(`update submission_clarifications set status='resolved', resolved_at=now() where submission_id=$1`,
  [sourced.submission]);
await q('update submissions set is_valid=false where id=$1', [sourced.submission]);
await as(admin, () => assert.rejects(approveDirect(), /Invalid submissions cannot be approved/));
await q('update submissions set is_valid=true where id=$1', [sourced.submission]);
await as(admin, async () => {
  await approveDirect();
  await approveDirect();
  await approveForSharing();
  assert.deepEqual(await q(`select stage, validation_state, approved_by, shared_with_client_at
    from submissions where id=$1`, [sourced.submission]), [
    { stage: 'recruiter_review', validation_state: 'approved', approved_by: admin, shared_with_client_at: null },
  ]);
});
assert.deepEqual(await q(`select actor_id, new_data->>'reason' as reason from audit_logs
  where table_name='submissions' and record_id=$1 and action='DIRECT_RECRUITER_APPROVAL'`, [sourced.submission]), [
  { actor_id: admin, reason: 'Direct internal team approval' },
]);
await as(partnerVendorOnly, async () => {
  assert.deepEqual((await hiringActivity()).candidates, []);
  await assert.rejects(shareWithClient(), /FORBIDDEN/);
});
await as(admin, shareWithClient);
await as(vendor, async () => {
  assert.deepEqual(await q('select stage from submissions where id=$1', [sourced.submission]),
    [{ stage: 'client_review' }]);
});
await as(partnerVendorOnly, async () => {
  const visible = (await hiringActivity()).candidates;
  assert.deepEqual(visible.map(candidate => candidate.id), [sourced.submission]);
  assert.equal(visible[0].candidate_name, 'Vendor Candidate');
  assert.equal(visible[0].direction, 'own_requirement');
  assert.ok(visible[0].shared_with_client_at);
  assert.ok(!('email' in visible[0]));
  assert.ok(visible[0].requirement_commission.currency.includes(clientCommission));
  assert.equal((await access()).active_role, 'vendor_recruiter');
});
await as(admin, async () => {
  const preview = await hiringActivity(partnerOrg);
  assert.deepEqual(preview.candidates.map(candidate => candidate.id), [sourced.submission]);
  await assert.rejects(postInWorkspace(crypto.randomUUID()), /Client Manager access/);
  await assert.rejects(hiringActivity(otherClient), /cannot be previewed/);
});
await as(admin, () => q("select public.admin_set_partner_member_role($1,$2,'client_manager')", [partnerOrg, partnerVendorOnly]));
const postedInWorkspace = await as(partnerVendorOnly, async () => {
  const id = crypto.randomUUID();
  await assert.rejects(postInWorkspace(crypto.randomUUID(), { ...hiringFields, client_org_id: otherClient }), /your organisation/);
  await assert.rejects(q('select public.publish_client_requirement($1)', [targetReq]), /access denied/);
  const requirement = await postInWorkspace(id);
  assert.equal(requirement.id, id);
  assert.equal(requirement.client_org_id, partnerOrg);
  assert.equal(requirement.status, 'open');
  assert.equal((await postInWorkspace(id)).id, id);
  assert.equal((await postInWorkspace(crypto.randomUUID())).id, id);
  assert.equal((await access()).active_role, 'vendor_recruiter');
  assert.ok(!(await q('select id from requirements where id=$1', [id])).length);
  assert.equal((await hiringActivity()).requirements.find(req => req.id === id).currency, hiringFields.currency);
  return id;
});
assert.deepEqual(await q('select vendor_org_id from requirement_vendor_shares where requirement_id=$1', [postedInWorkspace]),
  [{ vendor_org_id: vendorOrg }]);
await as(admin, () => q('select public.admin_set_partner_member_role($1,$2,null)', [partnerOrg, partnerVendorOnly]));
await as(partnerVendorOnly, async () => {
  assert.equal((await access()).secondary_role, null);
  assert.deepEqual((await hiringActivity()).candidates.map(candidate => candidate.id), [sourced.submission]);
  await assert.rejects(postInWorkspace(crypto.randomUUID()), /Client Manager access/);
});

await as(partner, async () => {
  assert.equal((await switchTo('client_manager')).active_role,'client_manager');
  assert.equal((await q('select id from submissions where id=$1',[sourced.submission])).length,1);
  assert.equal((await q('select id from candidates where id=$1',[sourced.candidate])).length,1);
  assert.equal((await q('select id from candidates where id=$1',[partnerCandidate])).length,0);
  await assert.rejects(submit(targetReq,partnerCandidate), /FORBIDDEN/);
  await q("select public.transition_submission($1,'rejected','Client decision')",[sourced.submission]);
  assert.equal((await q('select stage from submissions where id=$1',[sourced.submission]))[0].stage,'rejected');
});
assert.ok((await q("select id from audit_logs where table_name in ('submissions','requirements') and record_id in ($1,$2)",
  [partnerReq,sourced.submission])).length >= 2);
await as(partner, async () => {
  await switchTo('vendor_admin');
  const team = (await q('select public.organization_team($1) as members',[partnerOrg]))[0].members;
  assert.deepEqual(new Set(team.map(member => member.id)), new Set([partner,partnerVendorOnly]));
  await assert.rejects(q('select public.organization_team($1)',[vendorOrg]), /FORBIDDEN/);
});
await as(admin, () => q('select public.admin_set_strategic_partner($1,false)',[partnerOrg]));
await as(partner, async () => {
  assert.equal((await access()).active_role,'client_manager');
  await assert.rejects(switchTo('vendor_admin'), /not approved/);
});
await as(partnerVendorOnly, async () => {
  assert.equal((await access()).active_role, null);
  await assert.rejects(hiringActivity(), /Client workspace access/);
});
await q(`update account_subscriptions set trial_started_at=now(), trial_ends_at=now()+interval '14 days',
  subscription_status='trialing' where account_id=$1`, [vendorOrg]);
await as(admin, () => q('select public.admin_set_strategic_partner($1,true)', [vendorOrg]));
await as(vendor, async () => {
  assert.equal((await access()).secondary_role, null);
  const input = { ...hiringFields, title: 'Agency Staffing Lead', client_org_id: vendorOrg, currency: `INR|map=1:${vendorOrg}|cat=it` };
  const posted = await postInWorkspace(crypto.randomUUID(), input);
  assert.equal(posted.client_org_id, vendorOrg);
  assert.equal(posted.status, 'open');
  assert.equal((await access()).active_role, 'vendor_admin');
  assert.deepEqual((await hiringActivity()).candidates, []);
  await assert.rejects(submit(posted.id, sourced.candidate), /not shared|own requirement/);
});
await as(admin, () => q('select public.admin_set_strategic_partner($1,false)', [vendorOrg]));
await as(vendor, async () => {
  await assert.rejects(q("select public.set_requirement_status($1,'on_hold')", [targetReq]), /FORBIDDEN/);
});
await as(admin, async () => {
  await q("select public.set_requirement_status($1,'on_hold')", [targetReq]);
  assert.equal((await q('select status from requirements where id=$1', [targetReq]))[0].status, 'on_hold');
  await q("select public.set_requirement_status($1,'closed')", [targetReq]);
  assert.equal((await q('select status from requirements where id=$1', [targetReq]))[0].status, 'closed');
});
console.log('PASS masked vendor collaboration, consent and owner approval, guarded client sharing, tenant isolation and role switching');
} finally {
  await db.close();
}
