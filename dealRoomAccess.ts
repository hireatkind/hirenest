import type express from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';

type DealRoomScope = { kind: 'hq' | 'vendor' | 'client'; orgId: string | null };

export async function getDealRoomScope(
  req: Pick<express.Request, 'get' | 'method'>,
  auth: { role: string; orgId: string | null },
  getSupabaseAdmin: () => SupabaseClient | null,
): Promise<DealRoomScope | null> {
  const isHq = auth.role === 'admin' || auth.role === 'recruiter';
  const previewId = req.get('X-HireNest-Preview-Org');
  if (previewId) {
    if (!isHq || req.method !== 'GET' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(previewId)) return null;
    const admin = getSupabaseAdmin();
    if (!admin) return null;
    const { data: org, error } = await admin.from('organizations').select('id, type').eq('id', previewId).maybeSingle();
    if (error || (org?.type !== 'vendor' && org?.type !== 'client')) return null;
    return { kind: org.type, orgId: org.id };
  }
  if (isHq) return { kind: 'hq', orgId: null };
  if (!auth.orgId) return null;
  if (auth.role === 'vendor_admin' || auth.role === 'vendor_recruiter') return { kind: 'vendor', orgId: auth.orgId };
  if (auth.role === 'client_manager' || auth.role === 'client_member') return { kind: 'client', orgId: auth.orgId };
  return null;
}

export async function filterDealRooms(
  rooms: Array<Record<string, unknown>>,
  scope: DealRoomScope,
  getSupabaseAdmin: () => SupabaseClient | null,
): Promise<Array<Record<string, unknown>>> {
  if (scope.kind === 'hq') return rooms;
  const tenantRooms = rooms.filter((room) =>
    (scope.kind === 'vendor' ? room.vendorOrgId : room.clientOrgId) === scope.orgId
  );
  if (!tenantRooms.length) return [];
  const admin = getSupabaseAdmin();
  if (!admin) return [];
  const submissionIds = [...new Set(tenantRooms.map((room) => room.submissionId)
    .filter((id): id is string => typeof id === 'string' && Boolean(id)))];
  const allowed = new Set<string>();
  for (let offset = 0; offset < submissionIds.length; offset += 100) {
    const ids = submissionIds.slice(offset, offset + 100);
    const query = admin.from('submissions').select('id, requirements!inner(client_org_id)')
      .in('id', ids).not('shared_with_client_at', 'is', null);
    const { data, error } = await (scope.kind === 'vendor'
      ? query.eq('vendor_org_id', scope.orgId!)
      : query.eq('requirements.client_org_id', scope.orgId!));
    if (error) return [];
    for (const submission of data ?? []) allowed.add(submission.id);
  }
  return tenantRooms.filter((room) => typeof room.submissionId === 'string' && allowed.has(room.submissionId));
}
