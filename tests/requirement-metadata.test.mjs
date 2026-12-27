import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdir, unlink } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

const root = process.cwd();
const artifact = path.join(
  root,
  "node_modules/.cache/requirement-metadata-test.mjs",
);
await mkdir(path.dirname(artifact), { recursive: true });
let sequence = 0;
let rows = new Map();
let rejectMetadata = false;
let writes = [];
class Query {
  constructor(table) {
    this.table = table;
    this.operation = "select";
    this.filters = [];
  }
  select() {
    return this;
  }
  insert(payload) {
    this.operation = "insert";
    this.payload = payload;
    return this;
  }
  update(payload) {
    this.operation = "update";
    this.payload = payload;
    return this;
  }
  eq(key, value) {
    this.filters.push([key, value]);
    return this;
  }
  order() {
    return this;
  }
  async execute(single = false) {
    if (this.table !== "requirements")
      throw new Error(`Unexpected table: ${this.table}`);
    if (this.operation !== "select") {
      writes.push(structuredClone(this.payload));
      if (rejectMetadata && this.payload.currency?.includes("|"))
        return {
          data: null,
          error: { code: "23514", message: "Database rejected metadata" },
        };
      const id =
        this.operation === "insert"
          ? `requirement-${++sequence}`
          : this.filters.find(([k]) => k === "id")[1];
      rows.set(id, { ...rows.get(id), ...this.payload, id, status: "open" });
      return { data: structuredClone(rows.get(id)), error: null };
    }
    const found = [...rows.values()].filter((row) =>
      this.filters.every(([k, v]) => row[k] === v),
    );
    return {
      data: single ? structuredClone(found[0]) || null : structuredClone(found),
      error: null,
    };
  }
  abortSignal(signal) {
    assert.equal(signal.aborted, false);
    return this;
  }
  single() {
    return this.execute(true);
  }
  maybeSingle() {
    return this.execute(true);
  }
  then(resolve, reject) {
    return this.execute().then(resolve, reject);
  }
}
globalThis.__requirementsSupabase = {
  from: (table) => new Query(table),
  auth: { getSession: async () => ({ data: { session: null } }) },
  rpc: (name, params) => ({
    abortSignal(signal) {
      assert.equal(name, 'set_requirement_status');
      assert.equal(signal.aborted, false);
      if (params.p_requirement_id === 'confirmed') {
        rows.set('confirmed', { id: 'confirmed', status: params.p_status });
      }
      return Promise.resolve({ error: { code: '57014', message: 'statement timeout' }, status: 504 });
    },
  }),
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url) => ({
  ok: !String(url).endsWith("/update"),
  json: async () => ({
    duplicate: false,
    requirements: [],
    shares: [],
    deleted: [],
  }),
});
await build({
  stdin: {
    contents: `export * from ${JSON.stringify(path.join(root, "src/api/requirements.ts"))};
export * from ${JSON.stringify(path.join(root, "src/lib/enterpriseLifecycle.ts"))};
export {getRequirementBgvChecks} from ${JSON.stringify(path.join(root, "src/lib/bgv.ts"))};
import React from 'react'; import {renderToStaticMarkup} from 'react-dom/server';
import {RequirementRibbon} from ${JSON.stringify(path.join(root, "src/components/domain/RequirementRibbon.tsx"))};
import {LocalCandidatesNotice} from ${JSON.stringify(path.join(root, "src/components/domain/LocalCandidatesNotice.tsx"))};
export const renderLocalCandidatesNotice = requirement => renderToStaticMarkup(React.createElement(LocalCandidatesNotice,{requirement}));
export const renderRibbon = requirement => renderToStaticMarkup(React.createElement(RequirementRibbon,{requirement}));`,
    resolveDir: root,
  },
  outfile: artifact,
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
  jsx: "automatic",
  plugins: [
    {
      name: "isolated-supabase",
      setup(b) {
        b.onResolve({ filter: /lib\/supabase$/ }, () => ({
          path: "supabase",
          namespace: "mock",
        }));
        b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
          contents:
            "export const supabase = globalThis.__requirementsSupabase;",
          loader: "js",
        }));
      },
    },
  ],
});
const api = await import(pathToFileURL(artifact).href);
function input(extra = {}) {
  return {
    client_org_id: "client-1",
    title: `SAP Finance Analyst ${sequence}`,
    description: "An experienced SAP finance analyst is required.",
    skills: ["SAP"],
    min_experience: 3,
    max_experience: 6,
    location: "Remote",
    work_mode: "remote",
    employment_type: "contract",
    openings: 1,
    vendor_visible_budget: 2,
    submission_sla_hours: 48,
    currency: api.encodeRequirementMetaToCurrency({
      baseCurrency: "INR",
      isClientMapped: true,
      mappedClientOrgId: "client-1",
      profileType: "bench",
      hasBgv: true,
      bgvChecks: ["UAN Required"],
      ...extra,
    }),
  };
}
function reset() {
  rows = new Map();
  writes = [];
  rejectMetadata = false;
}
try {
  await test("first create persists Bench and custom BGV in the database, not only browser cache", async () => {
    reset();
    const payload = input();
    const created = await api.createRequirement(payload);
    const stored = rows.get(created.id);
    assert.equal(stored.currency, payload.currency);
    const cold = { ...stored, id: "cold-create" };
    assert.equal(api.parseRequirementMeta(cold).profileType, "bench");
    assert.deepEqual(api.getRequirementBgvChecks(cold), ["UAN Required"]);
    assert.match(api.renderRibbon(cold), />Bench profile</);
    assert.match(api.renderRibbon(cold), />BGV</);
    const fetched = await api.fetchRequirementById(created.id);
    assert.equal(fetched.currency, payload.currency);
  });
  await test("first edit immediately returns and reloads new Bench/BGV settings", async () => {
    reset();
    const created = await api.createRequirement(
      input({ profileType: "market", hasBgv: false, bgvChecks: [] }),
    );
    const payload = input();
    const updated = await api.updateRequirement(created.id, payload);
    const fetched = await api.fetchRequirementById(created.id);
    assert.equal(updated.currency, payload.currency);
    assert.equal(fetched.currency, payload.currency);
    assert.match(api.renderRibbon(fetched), />Bench profile</);
    assert.deepEqual(api.getRequirementBgvChecks(fetched), ["UAN Required"]);
  });
  await test("an hourly commercial edit leaves match fields out of the update", async () => {
    reset();
    const payload = input({ budgetUnit: "HOURLY", budgetMin: 800, budgetMax: 800 });
    const created = await api.createRequirement(payload);
    writes = [];
    await api.updateRequirement(created.id, {
      ...payload,
      vendor_visible_budget: 800,
      currency: api.encodeRequirementMetaToCurrency({
        baseCurrency: "INR", budgetUnit: "HOURLY", budgetMode: "fixed",
        budgetMin: 800, budgetMax: 800, paymentTerms: "Net45 days",
      }),
    });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].vendor_visible_budget, 800);
    assert.match(writes[0].currency, /Net45/);
    for (const field of ["skills", "min_experience", "max_experience"]) {
      assert.equal(Object.hasOwn(writes[0], field), false);
    }

    writes = [];
    await api.updateRequirement(created.id, { ...payload, skills: ["SQL"], min_experience: 5 });
    assert.deepEqual(writes[0].skills, ["SQL"]);
    assert.equal(writes[0].min_experience, 5);
  });
  await test("a timed-out status write is checked before asking the admin to retry", async () => {
    reset();
    rows.set('confirmed', { id: 'confirmed', status: 'open' });
    rows.set('unchanged', { id: 'unchanged', status: 'open' });
    await api.setRequirementStatus({ p_requirement_id: 'confirmed', p_status: 'on_hold' });
    assert.equal(rows.get('confirmed').status, 'on_hold');
    await assert.rejects(
      api.setRequirementStatus({ p_requirement_id: 'unchanged', p_status: 'closed' }),
      /status change timed out/,
    );
    assert.equal(rows.get('unchanged').status, 'open');
  });
  await test("clearing profile type and disabling BGV removes badges on the first save", async () => {
    reset();
    const created = await api.createRequirement(input());
    const updated = await api.updateRequirement(
      created.id,
      input({ profileType: null, hasBgv: false, bgvChecks: [] }),
    );
    const fetched = await api.fetchRequirementById(updated.id);
    assert.doesNotMatch(api.renderRibbon(fetched), />Bench profile</);
    assert.doesNotMatch(api.renderRibbon(fetched), />BGV</);
    assert.deepEqual(api.getRequirementBgvChecks(fetched), []);
  });
  await test("legacy plain-currency records display metadata already available to the edit form", () => {
    reset();
    const id = "legacy-cache";
    const payload = input();
    api.saveRequirementExtendedCache(
      id,
      api.parseRequirementMeta(payload.currency),
    );
    const ribbon = api.renderRibbon({
      id,
      currency: "INR",
      title: "SAP Analyst",
    });
    assert.match(ribbon, />Bench profile</);
    assert.match(ribbon, />BGV</);
  });
  await test("mapping and archival copies preserve custom BGV checks and other requirement extras", () => {
    const currency = api.encodeRequirementMetaToCurrency({
      baseCurrency: "INR",
      isClientMapped: false,
      profileType: "both",
      hasBgv: true,
      bgvChecks: ["UAN Required", "Education Verification"],
      localCandidatesOnly: true,
      unregisteredSource: "Agency",
      unregisteredSourceCode: "HN-SRC-1",
      unregisteredSourceContact: "Representative",
    });
    for (const ids of [[], ['eligibility'], ['sourcing'], ['bench_market'], ['commitment'],
      ['eligibility', 'sourcing', 'commitment'], ['bench_market', 'commitment']]) {
      const stored = api.encodeRequirementMetaToCurrency({ isClientMapped: false, contractNoticeIds: ids });
      const extras = api.extrasFromMeta(api.parseRequirementMeta(stored));
      assert.deepEqual(extras.contractNoticeIds, ids);
      const html = api.renderLocalCandidatesNotice({ currency: stored, location: 'Remote' });
      assert.equal(html.includes('Local candidates only'), false);
      assert.equal(html.includes('Third-party background verification'), ids.includes('eligibility'));
      assert.equal(html.includes('Form 16'), ids.includes('sourcing'));
      assert.equal(html.includes('Commitment and replacement'), ids.includes('commitment'));
      assert.equal(html.includes('Bench + Open Market Candidates Allowed'), ids.includes('bench_market'));
      if (ids.includes('bench_market')) {
        assert.match(html, /New vendor bench conversion is allowed/);
        assert.match(html, /3–6 months/);
        assert.match(html, /Strict contractual penalties/);
        assert.match(html, /Vendors must arrange a suitable replacement/);
        assert.doesNotMatch(html, /bench candidates willing to commit/);
      }
    }
    const original = api.parseRequirementMeta(currency);
    const rebuilt = api.parseRequirementMeta(
      api.encodeRequirementMetaToCurrency({
        baseCurrency: "INR",
        isClientMapped: true,
        mappedClientOrgId: "client-2",
        ...api.extrasFromMeta(original),
      }),
    );
    assert.deepEqual(rebuilt.bgvChecks, original.bgvChecks);
    assert.equal(rebuilt.localCandidatesOnly, true);
    assert.equal(api.parseRequirementMeta("INR").localCandidatesOnly, false);
    const notice = api.renderLocalCandidatesNotice({ currency, location: "Bengaluru" });
    assert.match(notice, /Local candidates only/);
    assert.match(api.renderRibbon({ currency }), /Local candidates only/);
    assert.match(notice, /Bengaluru/);
    assert.match(notice, /client’s approval/);
    assert.equal(api.renderLocalCandidatesNotice({ currency: "INR", location: "Bengaluru" }), "");
    assert.equal(api.parseRequirementMeta(api.encodeRequirementMetaToCurrency({
      isClientMapped: false,
      ...api.extrasFromMeta(rebuilt),
      localCandidatesOnly: false,
    })).localCandidatesOnly, false);
    assert.equal(
      rebuilt.unregisteredSourceCode,
      original.unregisteredSourceCode,
    );
  });
  await test("a rejected metadata write never reports a successful save of plain currency", async () => {
    reset();
    const created = await api.createRequirement(
      input({ profileType: "market", hasBgv: false, bgvChecks: [] }),
    );
    const before = rows.get(created.id).currency;
    writes = [];
    rejectMetadata = true;
    await assert.rejects(() => api.updateRequirement(created.id, input()));
    assert.equal(rows.get(created.id).currency, before);
    assert.ok(writes.every((payload) => payload.currency?.includes("|")));
  });
} finally {
  globalThis.fetch = originalFetch;
  delete globalThis.__requirementsSupabase;
  await unlink(artifact);
}
