import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { defaultVendorBudgetForFixedQuote } from '../src/lib/contractRequirementBudget.ts';
import { encodeRequirementMetaToCurrency, parseRequirementMeta } from '../src/lib/enterpriseLifecycle.ts';
import { formatClientRequirementBudget, formatRequirementBudgetWithSubtitle } from '../src/lib/format.ts';

const clientOrg = '10000000-0000-0000-0000-000000000001';
const otherOrg = '10000000-0000-0000-0000-000000000002';

test('contract quotes are stored privately and the published budget uses the configured deduction', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema private;
      grant usage on schema private to authenticated;
      create function private.my_role() returns text language sql as
        $$select current_setting('test.role', true)$$;
      create function private.my_org() returns uuid language sql as
        $$select nullif(current_setting('test.org', true), '')::uuid$$;
      create function private.is_admin() returns boolean language sql as
        $$select private.my_role() = 'admin'$$;
      create function private.is_client_user() returns boolean language sql as
        $$select private.my_role() in ('client_manager', 'client_member')$$;
      create table public.organizations (id uuid primary key);
      insert into public.organizations values ('${clientOrg}'), ('${otherOrg}');
      create table public.requirements (
        id uuid primary key default gen_random_uuid(), client_org_id uuid not null,
        title text, description text, skills text[], min_experience numeric, max_experience numeric,
        location text, work_mode text, employment_type text, openings integer,
        vendor_visible_budget numeric(14,2), currency text,
        submission_sla_hours integer, vendor_charge_pct numeric, status text not null default 'draft'
      );
      alter table public.requirements enable row level security;
      grant select, insert, update on public.requirements to authenticated;
      create policy readable on public.requirements for select to authenticated using (
        client_org_id = private.my_org() or private.my_role() in ('admin', 'vendor_admin')
      );
      create policy insert_requirement on public.requirements for insert to authenticated
        with check (private.my_role() = 'client_manager' and client_org_id = private.my_org());
      create policy update_requirement on public.requirements for update to authenticated
        using (private.my_role() = 'client_manager' and client_org_id = private.my_org()
               and status in ('draft', 'pending_approval', 'open', 'on_hold'));
      insert into public.requirements (client_org_id, employment_type, vendor_visible_budget, currency)
        values ('${clientOrg}', 'contract', 3, 'INR|unit=LPM|mode=fixed|min=3|max=3');
    `);
    const migration = await readFile(new URL('../supabase/52_contract_requirement_budgets.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(migration);

    async function login(role, org = clientOrg) {
      await db.query("select set_config('test.role', $1, false), set_config('test.org', $2, false)", [role, org]);
      await db.exec('set role authenticated');
    }

    async function save({ unit, mode, minimum, maximum, requirementId = null, employment = 'contract' }) {
      const fields = {
        title: 'Test contract', skills: ['JavaScript'], employment_type: employment,
        vendor_charge_pct: 8.33,
        currency: encodeRequirementMetaToCurrency({
          budgetUnit: unit, budgetTax: 'inclusive', paymentTerms: 'Net45', isClientMapped: true,
          commercial: '{"legacy":true}',
        }),
      };
      const quote = { unit, mode, minimum, maximum };
      const { rows } = await db.query(
        'select * from public.save_client_contract_requirement($1, $2, $3)',
        [JSON.stringify(fields), JSON.stringify(quote), requirementId],
      );
      return rows[0];
    }

    await login('client_manager');
    const monthly = await save({ unit: 'LPM', mode: 'fixed', minimum: 2, maximum: 2 });
    assert.equal(Number(monthly.vendor_visible_budget), 1.8);
    assert.equal(monthly.vendor_charge_pct, null);
    assert.doesNotMatch(monthly.currency, /commercial=/);
    assert.equal(formatRequirementBudgetWithSubtitle(monthly).formatted, '₹1.4–1.8 LPM + GST');
    assert.equal(parseRequirementMeta(monthly).paymentTerms, 'Net45');

    function assertStaffDefaultMatchesPublishedBudget(requirement, unit, actual) {
      const saved = parseRequirementMeta(requirement);
      assert.deepEqual(defaultVendorBudgetForFixedQuote(unit, actual), {
        unit, mode: saved.budgetMode, minimum: saved.budgetMin, maximum: saved.budgetMax,
      });
    }

    assertStaffDefaultMatchesPublishedBudget(monthly, 'LPM', 2);

    const edited = await save({
      unit: 'LPM', mode: 'fixed', minimum: 2, maximum: 2, requirementId: monthly.id,
    });
    assert.equal(edited.currency, monthly.currency);

    const thousands = await save({
      unit: 'KPM', mode: 'fixed', minimum: 200, maximum: 200, employment: 'contract_to_hire',
    });
    assert.deepEqual([parseRequirementMeta(thousands).budgetMin, parseRequirementMeta(thousands).budgetMax], [140, 180]);
    assertStaffDefaultMatchesPublishedBudget(thousands, 'KPM', 200);

    const monthlyRange = await save({ unit: 'LPM', mode: 'range', minimum: 1.65, maximum: 2.1 });
    assert.deepEqual([parseRequirementMeta(monthlyRange).budgetMin, parseRequirementMeta(monthlyRange).budgetMax], [1.45, 1.9]);
    const hourly = await save({ unit: 'HOURLY', mode: 'fixed', minimum: 800, maximum: 800 });
    assert.equal(formatRequirementBudgetWithSubtitle(hourly).formatted, '₹600 / hr + GST');
    assertStaffDefaultMatchesPublishedBudget(hourly, 'HOURLY', 800);
    assert.equal(defaultVendorBudgetForFixedQuote('HOURLY', 150), null);
    const hourlyRange = await save({ unit: 'HOURLY', mode: 'range', minimum: 700, maximum: 800 });
    assert.deepEqual([parseRequirementMeta(hourlyRange).budgetMin, parseRequirementMeta(hourlyRange).budgetMax], [500, 600]);

    await assert.rejects(save({ unit: 'HOURLY', mode: 'fixed', minimum: 150, maximum: 150 }), /must exceed/);
    await assert.rejects(save({ unit: 'LPM', mode: 'fixed', minimum: 2, maximum: 2, employment: 'full_time' }), /valid contract budget/);

    const { rows: [quote] } = await db.query(
      'select unit, mode, minimum::float8, maximum::float8 from public.requirement_contract_quotes where requirement_id = $1',
      [monthly.id],
    );
    assert.deepEqual(quote, { unit: 'LPM', mode: 'fixed', minimum: 2, maximum: 2 });
    const quoteLookup = { data: { [monthly.id]: quote }, isError: false };
    assert.equal(formatClientRequirementBudget(monthly, quoteLookup).formatted, '₹2 LPM + GST');
    const republishedInKpm = { ...thousands, id: monthly.id };
    assert.equal(formatClientRequirementBudget(republishedInKpm, quoteLookup).formatted, '₹2 LPM + GST');
    assert.match(formatRequirementBudgetWithSubtitle(republishedInKpm).formatted, /₹1,40,000/);
    assert.equal(formatClientRequirementBudget(monthly, { isError: false }).formatted, 'Loading budget…');
    assert.equal(formatClientRequirementBudget(monthly, { isError: true }).formatted, 'Budget unavailable');

    await assert.rejects(
      db.query('update public.requirement_contract_quotes set maximum = 3 where requirement_id = $1', [monthly.id]),
      /permission denied/,
    );

    await login('client_manager', otherOrg);
    assert.equal((await db.query('select * from public.requirement_contract_quotes')).rows.length, 0);
    await assert.rejects(save({
      unit: 'LPM', mode: 'fixed', minimum: 3, maximum: 3, requirementId: monthly.id,
    }), /access denied/);

    await login('vendor_admin', otherOrg);
    assert.equal((await db.query('select * from public.requirement_contract_quotes')).rows.length, 0);
    assert.equal(Number((await db.query('select vendor_visible_budget from public.requirements where id = $1', [monthly.id])).rows[0].vendor_visible_budget), 1.8);
    await assert.rejects(save({ unit: 'LPM', mode: 'fixed', minimum: 2, maximum: 2 }), /active client manager/);

    await db.exec('reset role');
    await db.query('update public.requirements set client_org_id = $1 where id = $2', [otherOrg, monthly.id]);
    await login('client_manager', otherOrg);
    assert.equal((await db.query('select * from public.requirement_contract_quotes where requirement_id = $1', [monthly.id])).rows.length, 0);
    const remapped = await save({
      unit: 'LPM', mode: 'fixed', minimum: 3, maximum: 3, requirementId: monthly.id,
    });
    assert.equal(Number(remapped.vendor_visible_budget), 2.8);
    await login('client_manager');
    assert.equal((await db.query('select * from public.requirement_contract_quotes where requirement_id = $1', [monthly.id])).rows.length, 0);
    const { rows: [legacy] } = await db.query(
      'select id, client_org_id, employment_type, currency, vendor_visible_budget from public.requirements where title is null',
    );
    assert.equal(formatClientRequirementBudget(legacy, { data: {}, isError: false }).formatted, '₹3 LPM');
  } finally {
    await db.close();
  }
});
