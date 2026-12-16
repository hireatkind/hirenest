import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { registerVendorTeamRoutes } from '../vendorTeamRoutes.ts';

const uuid = (number) => `00000000-0000-0000-0000-${String(number).padStart(12, '0')}`;
const [agency, otherAgency, admin, actor, sameDomain, mapped, wrongDomain, foreign, staleMapping, newUser] =
  Array.from({ length: 10 }, (_, index) => uuid(index + 1));

test('agency team reads and edits require verified membership, including SQL calls', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema private;
      grant usage on schema auth, private to authenticated;
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('test.user',true),'')::uuid$$;
      create type public.app_role as enum ('admin','recruiter','client_manager','vendor_admin','vendor_recruiter','candidate','pending');
      create type public.user_status as enum ('active','suspended','pending_approval');
      create table public.organizations(id uuid primary key,type text,status text,domain text);
      create table public.profiles (
        id uuid primary key, org_id uuid references organizations, role app_role, status user_status default 'active',
        email text, full_name text, phone text, designation text, department text, business_role text,
        reporting_manager_id uuid, created_at timestamptz default now()
      );
      create table public.staff_members (user_id uuid, department_id uuid, designation text, system_role text, reporting_manager_id uuid);
      create table public.departments(id uuid,name text);
      create table public.event_outbox (id bigint generated always as identity, entity_type text, entity_id uuid,
        event_type text, actor_id uuid, payload jsonb, created_at timestamptz default now());
      create table public.audit_logs (table_name text, record_id uuid,old_data jsonb,new_data jsonb,created_at timestamptz);
      create table public.access_audit_log(actor_id uuid,actor_role text,target_user_id uuid,action text,after jsonb);
      create function private.is_admin() returns boolean language sql security definer
        as $$select exists(select 1 from public.profiles where id=auth.uid() and role='admin')$$;
      create function private.emit_event(text,text,uuid,jsonb) returns void language sql
        as $$insert into public.event_outbox(entity_type,entity_id,event_type,actor_id,payload) values($2,$3,$1,auth.uid(),$4)$$;
      create function private.notify_user(uuid,text,text,text,text) returns void language sql as $$select pg_sleep(0)$$;
      insert into organizations values ('${agency}','vendor','approved','Example.org'),('${otherAgency}','vendor','approved','other.org');
      insert into profiles(id,org_id,role,email,full_name,reporting_manager_id) values
        ('${admin}',null,'admin','hq@hirenest.example','HQ',null),
        ('${actor}','${agency}','vendor_admin','lead@example.org','Agency Admin',null),
        ('${sameDomain}','${agency}','vendor_recruiter','same@EXAMPLE.ORG','Same Domain','${foreign}'),
        ('${mapped}','${agency}','vendor_recruiter','mapped@outside.org','Explicit HQ Mapping',null),
        ('${wrongDomain}','${agency}','vendor_recruiter','wrong@example.org.other.org','Unverified',null),
        ('${foreign}','${otherAgency}','vendor_recruiter','foreign@other.org','Other Agency',null),
        ('${staleMapping}','${agency}','vendor_recruiter','new@outside.org','Stale Mapping',null),
        ('${newUser}',null,'candidate','new@example.org','New Account',null);
      insert into public.event_outbox(entity_type,entity_id,event_type,actor_id,payload,created_at)
      values ('profile','${mapped}','USER_ROLE_UPDATED','${admin}','{"org_id":"${agency}","role":"vendor_recruiter"}',now()-interval '1 day'),
        ('profile','${staleMapping}','USER_ROLE_UPDATED','${admin}','{"org_id":"${agency}","role":"vendor_recruiter"}',now()-interval '1 day');
      insert into public.audit_logs values ('profiles','${staleMapping}','{"email":"old@outside.org"}','{"email":"new@outside.org"}',now());
      alter table profiles enable row level security;
      grant select on profiles to authenticated;
      create policy fixture_permissive on profiles for select to authenticated using(true);
    `);
    const migration = await readFile(new URL('../supabase/53_vendor_team_isolation.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(migration);

    const login = async (id) => {
      await db.exec('reset role');
      await db.query("select set_config('test.user',$1,false)", [id]);
      await db.exec('set role authenticated');
    };

    await login(actor);
    const { rows: [{ team }] } = await db.query('select public.organization_team($1) as team', [agency]);
    assert.deepEqual(new Set(team.map((member) => member.id)), new Set([actor, sameDomain, mapped]));
    assert.equal(team.find((member) => member.id === sameDomain).reporting_manager, null);
    assert.deepEqual(new Set((await db.query('select id from profiles')).rows.map((row) => row.id)), new Set([actor, sameDomain, mapped]));
    await assert.rejects(db.query('select public.organization_team($1)', [otherAgency]), /FORBIDDEN/);
    for (const target of [wrongDomain, foreign, staleMapping]) {
      await assert.rejects(db.query('select public.update_organization_member($1,$2)', [target, { full_name: 'Changed' }]), /FORBIDDEN/);
    }
    await assert.rejects(db.query('select public.update_organization_member($1,$2)', [sameDomain, { reporting_manager_id: wrongDomain }]), /active member/);
    await db.query('select public.update_organization_member($1,$2)', [mapped, { full_name: 'Allowed' }]);
    await assert.rejects(db.query('select public.vendor_team_access_context($1,$2)', [actor, agency]), /permission denied/);

    await login(wrongDomain);
    assert.equal((await db.query('select private.my_org() as org')).rows[0].org, null);
    assert.deepEqual((await db.query('select id from profiles')).rows, [{ id: wrongDomain }]);

    await login(admin);
    await db.query("select public.admin_assign_user($1,'vendor_recruiter',$2,'active')", [wrongDomain, agency]);

    await db.exec('reset role; set role service_role');
    const { rows: [{ scope }] } = await db.query('select public.vendor_team_access_context($1,$2) as scope', [actor, agency]);
    assert.equal(scope.domain, 'example.org');
    assert.deepEqual(new Set(scope.member_ids), new Set([actor, sameDomain, mapped, wrongDomain]));
    const link = async (id, email) => (await db.query(
      "select public.link_new_vendor_team_user($1,$2,$3,$4,'vendor_recruiter',$5) as linked",
      [actor, agency, id, email, { full_name: 'New Account' }],
    )).rows[0].linked;
    assert.equal(await link(foreign, 'foreign@other.org'), false);
    assert.equal(await link(sameDomain, 'same@example.org'), false);
    assert.equal(await link(newUser, 'new@example.org'), true);
    for (const target of [actor, foreign, staleMapping]) {
      const { rows: [{ allowed }] } = await db.query(
        'select public.update_vendor_team_access($1,$2,$3,$4) as allowed', [actor, agency, target, { status: 'suspended' }],
      );
      assert.equal(allowed, false);
    }
    const { rows: [{ allowed }] } = await db.query(
      'select public.update_vendor_team_access($1,$2,$3,$4) as allowed', [actor, agency, mapped, { status: 'suspended' }],
    );
    assert.equal(allowed, true);

    await db.exec('reset role');
    await db.query("update profiles set email='changed@outsider.org' where id=$1", [wrongDomain]);
    await login(actor);
    assert.ok(!(await db.query('select id from profiles')).rows.some(({ id }) => id === wrongDomain));
  } finally {
    await db.close();
  }
});

test('vendor routes reject cross-domain invitations and never send reset URLs to a vendor admin', async () => {
  const handlers = new Map();
  const app = Object.fromEntries(['get', 'post', 'patch'].map((method) => [
    method, (path, handler) => handlers.set(`${method} ${path}`, handler),
  ]));
  let created = 0;
  let freshIdentity = false;
  let emailsSent = 0;
  let patchCalls = 0;
  let agencyDomain = 'example.org';
  let actorRole = 'vendor_admin';
  let alerts = [];
  const database = {
    rpc: async (name, args) => {
      if (name === 'vendor_team_access_context') {
        assert.equal(args.p_actor_id, actor);
        assert.equal(args.p_org_id, agency);
        return { data: { domain: agencyDomain, member_ids: [actor, sameDomain] } };
      }
      if (name === 'link_new_vendor_team_user') {
        assert.equal(args.p_user_id, newUser);
        assert.equal(args.p_org_id, agency);
        assert.equal(args.p_email, 'team@example.org');
        return { data: true };
      }
      patchCalls++;
      return { data: args.p_target_id === sameDomain };
    },
    from: () => {
      const query = { select: () => query, eq: () => query, in: () => query };
      query.maybeSingle = async () => ({ data: { id: sameDomain, email: 'team@example.org', status: 'active' } });
      return query;
    },
    auth: {
      admin: {
        createUser: async () => {
          created++;
          return freshIdentity
            ? { data: { user: { id: newUser } }, error: null }
            : { data: { user: null }, error: { code: 'email_exists' } };
        },
        generateLink: async () => { throw Error('Existing identities must never be adopted'); },
      },
      resetPasswordForEmail: async (email) => {
        assert.equal(email, 'team@example.org');
        emailsSent++;
        return { error: null };
      },
    },
  };
  database.from = new Proxy(database.from, {
    apply(target, self, args) {
      if (args[0] === 'access_audit_log') return { insert: async () => ({ error: null }) };
      if (args[0] === 'organizations') {
        const lookup = {
          select: () => lookup,
          eq: (_key, id) => { assert.equal(id, agency); return lookup; },
          maybeSingle: async () => ({ data: { name: 'Example Agency' } }),
        };
        return lookup;
      }
      if (args[0] === 'notifications') return {
        upsert: async (rows, options) => {
          assert.deepEqual(options, { onConflict: 'id', ignoreDuplicates: true });
          alerts = rows;
          return { error: null };
        },
      };
      if (args[0] === 'profiles') return {
        select(fields) {
          if (fields.includes('organization:')) {
            const filters = [];
            const query = {
              eq: (column, value) => {
                filters.push([column, value]);
                return filters.length === 3 ? Promise.resolve({ data: [{ id: admin }] }) : query;
              },
            };
            return query;
          }
          if (fields === 'email') {
            const query = {
              eq: () => query,
              maybeSingle: async () => ({ data: { email: 'lead@example.org' } }),
            };
            return query;
          }
          return Reflect.apply(target, self, args).select(fields);
        },
      };
      return Reflect.apply(target, self, args);
    },
  });
  registerVendorTeamRoutes(app, {
    authenticate: async (_req, opts) => {
      assert.equal(opts.strict, true);
      return { ok: true, userId: actor, role: actorRole, orgId: agency };
    },
    getAdmin: () => database,
  });
  async function call(key, req) {
    const result = { status: 200 };
    const response = {
      status: (status) => { result.status = status; return response; },
      json: (body) => { result.body = body; return response; },
    };
    await handlers.get(key)(req, response);
    return result;
  }

  const inviteKey = 'post /api/vendor/team';
  const invite = (email) => call(inviteKey, { body: { email, name: 'Team', role: 'vendor_recruiter' } });
  assert.equal((await invite('person@example.org.other.org')).status, 403);
  assert.equal(created, 0);
  assert.equal((await invite('person@example.org')).status, 409);
  assert.equal(created, 1);
  const resendKey = 'post /api/vendor/team/:id/resend-invite';
  assert.equal((await call(resendKey, { params: { id: foreign } })).status, 404);
  assert.equal(emailsSent, 0);
  assert.deepEqual((await call(resendKey, { params: { id: sameDomain } })).body, { ok: true, emailSent: true });
  assert.equal(emailsSent, 1);
  freshIdentity = true;
  assert.deepEqual((await invite('team@example.org')).body, { ok: true, userId: newUser, invited: true, emailSent: true });
  assert.equal(emailsSent, 2);
  assert.equal((await call('patch /api/vendor/team/:id', { params: { id: foreign }, body: {status:'suspended'} })).status, 404);
  assert.equal(patchCalls, 1);

  agencyDomain = null;
  assert.equal((await invite('unverified@example.org')).status, 403);
  const requestKey = 'post /api/vendor/team/invitation-requests';
  const body = { name: 'New Recruiter', email: 'unverified@example.org', role: 'vendor_recruiter', orgId: otherAgency };
  assert.equal((await call(requestKey, { body })).status, 202);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].user_id, admin);
  assert.match(alerts[0].body, /unverified@example.org.*Example Agency/);
  const requestId = alerts[0].id;
  assert.equal((await call(requestKey, { body })).status, 202);
  assert.equal(alerts[0].id, requestId);
  assert.equal(created, 2, 'requests never create accounts');
  assert.equal(emailsSent, 2, 'requests never send an activation email');

  actorRole = 'vendor_recruiter';
  assert.equal((await call(requestKey, { body })).status, 403);
});
