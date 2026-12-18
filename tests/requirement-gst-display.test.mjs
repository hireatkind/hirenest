import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {encodeRequirementMetaToCurrency,parseRequirementMeta,extrasFromMeta} from '../src/lib/enterpriseLifecycle.ts';
import {buildSanitizedWhatsAppMessage} from '../src/lib/requirementSharing.ts';
import {formatRequirementBudgetWithSubtitle,formatCurrency} from '../src/lib/format.ts';
import {VendorCommercialSummary,VendorPaymentTermsCard} from '../src/components/domain/VendorCommercialSummary.tsx';
const commercial=JSON.stringify({version:1,mode:'percentage',charge:'8.33',vendorPercent:'50',gstPercent:'18',tax:'inclusive'});
const requirement=(budgetTax)=>({id:'test',client_org_id:'',vendor_visible_budget:10,employment_type:'full_time',currency:encodeRequirementMetaToCurrency({isClientMapped:false,budgetUnit:'LPA',budgetMode:'fixed',budgetMin:10,budgetMax:10,commercial,budgetTax})});
test('candidate budgets are plain even when old budgets or commissions have a GST setting',()=>{
 for (const tax of [null,'inclusive','exclusive']) {
  const req=requirement(tax);
  assert.equal(formatRequirementBudgetWithSubtitle(req).formatted,'₹10 LPA');
  assert.equal(formatCurrency(10,req.currency),'₹10 LPA');
 }
});
test('commission continues to display its own GST choice',()=>{
 const req=requirement(null);
 const html=renderToStaticMarkup(React.createElement(VendorCommercialSummary,{requirement:req,compact:true}));
 assert.match(html,/Vendor service fee: 4.165%/); assert.match(html,/\+ GST \(18%\)/); assert.doesNotMatch(html,/HireNest|8.33%|Net:|Total:/);
});
test('editing unrelated requirement metadata preserves both tax selections',()=>{
 const meta=parseRequirementMeta(requirement('exclusive'));
 const updated=parseRequirementMeta(encodeRequirementMetaToCurrency({...meta,...extrasFromMeta(meta)}));
 assert.equal(updated.budgetTax,'exclusive'); assert.equal(updated.commercial,commercial);
});
test('status ribbon distinguishes drafts, pending approval and real closures',async()=>{
 const {RequirementRibbon}=await import('../src/components/domain/RequirementRibbon.tsx');
 for (const [status,label] of [['draft','Draft'],['pending_approval','Pending approval'],['closed','Closed'],['filled','Filled']]) {
   const html=renderToStaticMarkup(React.createElement(RequirementRibbon,{requirement:{title:'Data Engineer',status}}));
   assert.match(html,new RegExp(`>${label}<`));
   if(status==='draft'||status==='pending_approval') assert.doesNotMatch(html,/>Closed</);
 }
});

test('key facts show only vendor fee as a right-aligned value',()=>{
 const html=renderToStaticMarkup(React.createElement(VendorCommercialSummary,{requirement:requirement(null),factRow:true}));
 assert.match(html,/<dt[^>]*>Vendor service fee<\/dt>/);
 assert.match(html,/<dd[^>]*text-right[^>]*>4.165%/);
 assert.doesNotMatch(html,/HireNest|8.33%|GST not specified/);
});

test('all budget units omit saved GST labels',()=>{
 for (const budgetUnit of ['LPA','LPM','KPM','HOURLY']) {
  for (const budgetTax of ['inclusive','exclusive']) {
   const req={...requirement(budgetTax),currency:encodeRequirementMetaToCurrency({isClientMapped:false,budgetUnit,budgetMode:'range',budgetMin:12,budgetMax:15,budgetTax})};
   assert.doesNotMatch(formatRequirementBudgetWithSubtitle(req).formatted,/GST/);
   assert.doesNotMatch(formatCurrency(15,req.currency),/GST/);
  }
 }
});

test('vendor shares include the selected locality rule and a plain candidate budget',()=>{
 const req={...requirement('exclusive'),title:'Test requirement',location:'Bangalore',skills:[],
   currency:encodeRequirementMetaToCurrency({isClientMapped:false,budgetUnit:'LPA',budgetMode:'range',
     budgetMin:15,budgetMax:22,budgetTax:'exclusive',localCandidatesOnly:true,commercial})};
 const message=buildSanitizedWhatsAppMessage({requirement:req,audienceType:'vendor',shareUrl:'https://example.com'});
 assert.match(message,/Bangalore/);
 assert.match(message,/Local candidates only/);
 assert.match(message,/₹15–22 LPA/);
 assert.doesNotMatch(message,/GST/);
 const publicMessage=buildSanitizedWhatsAppMessage({requirement:req,audienceType:'direct_candidate',shareUrl:'https://example.com'});
 assert.doesNotMatch(publicMessage,/GST/);
});

test('payment card contains vendor fee and payment terms together, without platform share',()=>{
 const req=requirement(null);
 const meta=parseRequirementMeta(req);
 req.currency=encodeRequirementMetaToCurrency({...meta,...extrasFromMeta(meta),paymentTerms:'Net45'});
 const html=renderToStaticMarkup(React.createElement(VendorPaymentTermsCard,{requirement:req}));
 assert.match(html,/Payment terms &amp; notes/);
 assert.match(html,/4.165%/);
 assert.match(html,/Net45/);
 assert.equal((html.match(/Vendor service fee/g)||[]).length,1);
 assert.doesNotMatch(html,/HireNest|8.33%/);
});
