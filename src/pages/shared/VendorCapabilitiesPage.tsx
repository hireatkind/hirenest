import React,{useEffect,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useAuth} from '../../auth/AuthProvider';
import {supabase} from '../../lib/supabase';
import {Button,PageHeader,Input,Select} from '../../components/ui/kit';
export function VendorCapabilitiesPage(){
 const {profile}=useAuth();
 const internal=profile?.role==='admin'||profile?.role==='recruiter';
 const qc=useQueryClient();
 const [orgId,setOrgId]=useState(''),[sectors,setSectors]=useState<string[]>([]),[models,setModels]=useState<string[]>([]),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [requesting,setRequesting]=useState(false);
 const requests=useQuery({
  queryKey:['vendor_capabilities_requests',profile?.id,profile?.org_id],
  enabled:Boolean(profile && (internal || profile.org_id)),
  queryFn:async()=>{
   let query=supabase.from('vendor_capability_requests').select('*').order('created_at',{ascending:false});
   if(!internal) query=query.eq('org_id',profile!.org_id);
   const {data,error}=await query;
   if(error) throw error;
   return data||[];
  },
 });
 const query=useQuery({queryKey:['vendor_capabilities',profile?.id,profile?.org_id],enabled:Boolean(profile),queryFn:async()=>{
  let q=supabase.from('organizations').select('id,name,status,staffing_capabilities,engagement_models').or('type.eq.vendor,strategic_partner_enabled.eq.true').order('name');
  if(!internal)q=q.eq('id',profile!.org_id);
  const {data,error}=await q;if(error)throw error;return data||[];
 }});
 const selected=(query.data||[]).find(o=>o.id===(internal?orgId:profile?.org_id));
 useEffect(()=>{setSectors(selected?.staffing_capabilities||[]);setModels(selected?.engagement_models||[]);setReason('');},[selected]);
 async function save(){
  if(!selected||!sectors.length||!models.length||reason.trim().length<3)return;
  setBusy(true);setMessage('');
  try{const {error}=internal ? await supabase.rpc('internal_update_vendor_capabilities',{p_org_id:selected.id,p_sectors:sectors,p_models:models,p_reason:reason.trim()}) : await supabase.rpc('request_vendor_capabilities',{p_sectors:sectors,p_models:models,p_reason:reason.trim()});if(error)throw error;
   await qc.invalidateQueries({queryKey:['vendor_capabilities']});await qc.invalidateQueries({queryKey:['vendor_capabilities_requests']});setRequesting(false);setMessage(internal?'Approved capabilities saved. Refresh requirements to use these selections.':'Request sent to HireNest. Approved access stays unchanged until internal staff approve it.');
  }catch(e){setMessage(e instanceof Error?e.message:String((e as any)?.message||e));}finally{setBusy(false);}
 }
 const choices=(title:string,options:string[],values:string[],set:(v:string[])=>void)=><fieldset className="space-y-2"><legend className="font-semibold">{title}</legend><div className="flex flex-wrap gap-4">{options.map(v=><label key={v} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" disabled={(!internal&&!requesting)||busy} checked={values.includes(v)} onChange={e=>set(e.target.checked?[...values,v]:values.filter(x=>x!==v))}/>{v}</label>)}</div></fieldset>;
 return <div className="space-y-5"><PageHeader title={internal?'Vendor requirement access':'My requirement preferences'} description="Requirements must match both an approved sector and engagement model, and remain subject to existing sharing and account access."/>
 {query.isLoading&&<p>Loading vendors…</p>}{query.error&&<p role="alert">Could not load capabilities. {String((query.error as any).message)}</p>}
 {internal&&<Select label="Vendor organisation" value={orgId} options={[{value:'',label:'Select vendor…'},...(query.data||[]).map(o=>({value:o.id,label:`${o.name} (${o.status})`}))]} onChange={e=>{setOrgId(e.target.value);setMessage('');}}/>}
 {selected&&<section className="space-y-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5"><h2 className="text-lg font-semibold">{selected.name}</h2>
 {!internal&&<p className="text-sm">Currently approved: {(selected.staffing_capabilities||[]).join(', ')||'No sectors'} · {(selected.engagement_models||[]).join(', ')||'No models'}</p>}
 {choices(requesting?'Requested sectors':'Approved sectors',['IT','Non-IT'],sectors,setSectors)}{choices(requesting?'Requested engagement models':'Approved engagement models',['FTE','C2C','C2H'],models,setModels)}
 {(!sectors.length||!models.length)&&<p role="alert" className="text-sm">Select at least one sector and engagement model. Vendors with missing selections cannot access requirements.</p>}
 {internal||requesting?<><Input label="Reason for change" value={reason} onChange={e=>setReason(e.target.value)} /><Button disabled={busy||!sectors.length||!models.length||reason.trim().length<3} onClick={save}>{busy?'Saving…':internal?'Save approved capabilities':'Send request for approval'}</Button></>:<Button disabled={(requests.data||[]).some(r=>r.status==='pending')} onClick={()=>setRequesting(true)}>Request preference change</Button>}
 </section>}
 {requests.error&&<p role="alert">Could not load preference requests. The admin may need to run SQL 51.</p>}
 {(requests.data||[]).filter(r=>!orgId||r.org_id===orgId).map(r=><section key={r.id} className="rounded-lg border border-[var(--border)] p-4 space-y-2 text-sm">
  <p className="font-semibold">{(query.data||[]).find(o=>o.id===r.org_id)?.name||'Vendor'} · {r.status}</p>
  <p>{r.sectors.join(', ')} · {r.models.join(', ')}</p><p>{r.reason}</p>
  {r.review_reason&&<p>Review: {r.review_reason}</p>}
  {internal&&r.status==='pending'&&<div className="flex flex-wrap gap-2"><Button size="sm" onClick={()=>{setOrgId(r.org_id);setMessage('Select the requested checkboxes above, enter a review reason, then Save approved capabilities.');}}>Review selections</Button>
   <Button size="sm" disabled={busy||orgId!==r.org_id||reason.trim().length<3} onClick={async()=>{setBusy(true);const {error}=await supabase.rpc('reject_vendor_capability_request',{p_request_id:r.id,p_reason:reason.trim()});setMessage(error?error.message:'Request rejected.');setBusy(false);await qc.invalidateQueries({queryKey:['vendor_capabilities_requests']});}}>Reject with entered reason</Button></div>}
 </section>)}
 {message&&<p role="status" className="text-sm">{message}</p>}
 </div>;
}
