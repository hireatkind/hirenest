import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RequirementCommissionFields } from '../src/components/domain/RequirementCommissionFields.tsx';
import { VendorCommercialSummary } from '../src/components/domain/VendorCommercialSummary.tsx';
import { encodeRequirementMetaToCurrency } from '../src/lib/enterpriseLifecycle.ts';

const render = (props = {}) => renderToStaticMarkup(React.createElement(RequirementCommissionFields, {
  role: 'admin', isEditing: false, currency: 'INR', value: null, onChange() {}, ...props,
}));
const quote = { version: 1, mode: 'percentage', charge: '8.33', vendorPercent: '50', gstPercent: '18', tax: 'inclusive' };

test('commission type is available when creating a requirement as admin, recruiter, or client manager', () => {
  for (const role of ['admin', 'recruiter', 'client_manager']) {
    const html = render({ role });
    assert.match(html, /Commission type/);
    assert.match(html, />Percentage<\/option>/);
    assert.match(html, />Fixed amount<\/option>/);
  }
  assert.equal(render({ role: 'vendor_admin' }), '');
  assert.equal(render({ role: 'client_manager', isEditing: true, value: quote }), '');
});

test('internal percentage split and GST controls render together', () => {
  const html = render({ role: 'recruiter', value: quote });
  assert.match(html, /Total service charge \(%\)/);
  assert.match(html, /Commission GST treatment/);
  assert.match(html, /Vendor: 4\.165% · HireNest: 4\.165%/);
});

test('client fixed fee shows the entered amount to vendors without applying an internal split', () => {
  const value = { ...quote, mode: 'fixed', charge: '8000', vendorPercent: '100' };
  const html = render({ role: 'client_manager', value });
  assert.match(html, /Vendor service fee \(INR\)/);
  assert.doesNotMatch(html, /HireNest|Total service charge/);
  const currency = encodeRequirementMetaToCurrency({ isClientMapped: true, commercial: JSON.stringify(value) });
  const fee = renderToStaticMarkup(React.createElement(VendorCommercialSummary, { requirement: { currency } }));
  assert.match(fee, /INR 8,000 \+ GST \(18%\)/);
});

test('the hiring tracker shows the client-entered percentage and the legacy vendor fee', () => {
  const commercial = JSON.stringify({ ...quote, vendorPercent: '100' });
  const currency = encodeRequirementMetaToCurrency({ isClientMapped: true, commercial });
  const fee = renderToStaticMarkup(React.createElement(VendorCommercialSummary, { requirement: { currency } }));
  assert.match(fee, /8\.33%/);
  assert.doesNotMatch(fee, /4\.165%|HireNest/);
  const legacyFee = renderToStaticMarkup(React.createElement(VendorCommercialSummary, {
    requirement: { currency: 'INR', vendor_charge_pct: 6, employment_type: 'full_time' },
  }));
  assert.match(legacyFee, /6% of CTC/);
});
