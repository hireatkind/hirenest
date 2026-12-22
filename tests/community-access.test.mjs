import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export { getWorkspaceSubscriptionAccess } from './src/lib/enterpriseLifecycle';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
});
const { getWorkspaceSubscriptionAccess } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`
);

const expiry = '2026-12-22T08:00:00Z';
const trial = {
  planId: 'free_trial',
  subscriptionStatus: 'trialing',
  trialEndsAt: expiry,
  currentPeriodEndsAt: null,
};

test('14-day trial keeps its access until the exact expiry time', () => {
  const active = getWorkspaceSubscriptionAccess(trial, '2026-12-08T08:00:00Z');
  assert.equal(active.effectivePlanId, 'free_trial');
  assert.equal(active.daysRemaining, 14);
  assert.equal(getWorkspaceSubscriptionAccess(trial, '2026-12-22T07:59:59Z').effectivePlanId, 'free_trial');
});

test('newly expired and already expired trials both retain Community recruitment access', () => {
  for (const subscriptionStatus of ['trialing', 'expired']) {
    const access = getWorkspaceSubscriptionAccess({ ...trial, subscriptionStatus }, expiry);
    assert.equal(access.effectivePlanId, 'community');
    assert.equal(access.daysRemaining, 0);
    assert.equal(access.entitlements.canSubmitCandidates, true);
    assert.equal(access.entitlements.canScheduleInterviews, true);
    assert.equal(access.entitlements.isReadOnlyRestricted, false);
    assert.equal(access.entitlements.canExportReports, false);
  }
});

test('active paid plans, approved trial extensions and founder access retain current benefits', () => {
  const paid = { ...trial, planId: 'scale', subscriptionStatus: 'active', currentPeriodEndsAt: expiry };
  assert.equal(getWorkspaceSubscriptionAccess(paid, '2026-12-22T07:59:59Z').effectivePlanId, 'scale');
  assert.equal(getWorkspaceSubscriptionAccess(paid, expiry).effectivePlanId, 'community');
  assert.equal(getWorkspaceSubscriptionAccess({ ...trial, subscriptionStatus: 'expired',
    trialEndsAt: '2026-12-23T08:00:00Z' }, expiry).effectivePlanId, 'free_trial');
  assert.equal(getWorkspaceSubscriptionAccess(trial, expiry, true).entitlements.canExportReports, true);
});
