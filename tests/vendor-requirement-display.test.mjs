import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesVendorCapabilities } from '../src/lib/vendorRequirementEligibility.ts';
import { classifyRequirement } from '../src/lib/requirementCategory.ts';

const itAgency = { staffing_capabilities: ['IT'], engagement_models: ['C2C', 'C2H'] };

test('approved vendor scope excludes Non-IT, unclassified and unsupported engagement models', () => {
  const nonIt = { title: 'Data Engineering Test', currency: 'INR|cat=non_it', employment_type: 'contract' };
  assert.equal(classifyRequirement(nonIt), 'non_it');
  assert.equal(matchesVendorCapabilities(nonIt, itAgency), false);
  assert.equal(matchesVendorCapabilities({ ...nonIt, currency: 'INR' }, itAgency), false);
  const it = { ...nonIt, currency: 'INR|cat=it|pt=bench' };
  assert.equal(matchesVendorCapabilities(it, itAgency), true);
  assert.equal(matchesVendorCapabilities({ ...it, employment_type: 'contract_to_hire' }, itAgency), true);
  assert.equal(matchesVendorCapabilities({ ...it, employment_type: 'full_time' }, itAgency), false);
  assert.equal(matchesVendorCapabilities(it, {}), false);
  assert.equal(matchesVendorCapabilities(nonIt, { ...itAgency, staffing_capabilities: ['IT', 'Non-IT'] }), true);
});
