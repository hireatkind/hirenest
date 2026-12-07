import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {encodeRequirementMetaToCurrency,parseRequirementMeta,extrasFromMeta} from '../src/lib/enterpriseLifecycle.ts';
import {formatRequirementBudgetWithSubtitle} from '../src/lib/format.ts';
import {VendorCommercialSummary} from '../src/components/domain/VendorCommercialSummary.tsx';
const commercial=JSON.stringify({version:1,mode:'percentage',charge:'8.33',vendorPercent:'50',gstPercent:'18',tax:'inclusive'});
const requirement=(budgetTax)=>({id:'test',client_org_id:'',vendor_visible_budget:10,employment_type:'full_time',currency:encodeRequirementMetaToCurrency({isClientMapped:false,budgetUnit:'LPA',budgetMode:'fixed',budgetMin:10,budgetMax:10,commercial,budgetTax})});
test('posted budget labels are visible in the main amount',()=>{
 assert.match(formatRequirementBudgetWithSubtitle(requirement('inclusive')).formatted,/Budget includes GST/);
 assert.match(formatRequirementBudgetWithSubtitle(requirement('exclusive')).formatted,/Budget excludes GST/);
});
test('service fee GST does not implicitly set salary budget GST',()=>{
 const req=requirement(null);
 assert.doesNotMatch(formatRequirementBudgetWithSubtitle(req).formatted,/GST/);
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
