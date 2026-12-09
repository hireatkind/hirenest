import type { Request, RequestHandler } from 'express';
import {
  DPDP_ROADMAP_PHASES,
  SUB_PROCESSOR_INVENTORY,
  type PrivacyAcknowledgementRecord,
  type PrivacyDashboardResponse,
  type PrivacyNoticeRecord,
  type PrivacyRequestRecord,
} from './src/lib/dpdpPrivacy';

export interface PrivacyActor {
  userId: string;
  role: string;
  orgId: string | null;
  email?: string | null;
  fullName?: string;
}

export function requirePrivacyAccess(authenticate: (
  request: Request,
  options: { strict: true },
) => Promise<({ ok: true } & PrivacyActor) | { ok: false; status: number; message: string }>): RequestHandler {
  return async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const actor = await authenticate(req, { strict: true });
      if (!actor.ok) {
        res.status(actor.status).json({ error: actor.message });
        return;
      }
      const selfService = (req.method === 'GET' && req.path === '/dashboard')
        || (req.method === 'POST' && ['/requests', '/acknowledgements'].includes(req.path));
      if (actor.role !== 'admin' && (!selfService || actor.role === 'pending')) {
        res.status(403).json({ error: 'HireNest administrator access is required.' });
        return;
      }
      res.locals.privacyActor = actor;
      next();
    } catch {
      res.status(503).json({ error: 'Privacy access could not be verified.' });
    }
  };
}

export function privacyIdentity(actor: PrivacyActor) {
  return {
    tenantId: actor.orgId || 'hirenest_hq',
    userRef: `user_${actor.userId}`,
  };
}

export interface PrivacyScope {
  tenantId: string;
  requesterRef: string;
  subjectRefs: string[];
}

type DashboardCollections = Pick<PrivacyDashboardResponse,
  'processingRecords' | 'retentionPolicies' | 'deletionJobs' | 'incidents' | 'auditEvents'>;

interface DashboardSource {
  listNotices(publishedOnly?: boolean): Promise<PrivacyNoticeRecord[]>;
  listAcknowledgements(scope?: PrivacyScope): Promise<PrivacyAcknowledgementRecord[]>;
  listRequests(scope?: PrivacyScope): Promise<PrivacyRequestRecord[]>;
  listProcessingRecords(): Promise<DashboardCollections['processingRecords']>;
  listRetentionPolicies(): Promise<DashboardCollections['retentionPolicies']>;
  listDeletionJobs(): Promise<DashboardCollections['deletionJobs']>;
  listIncidents(): Promise<DashboardCollections['incidents']>;
  listAuditEvents(): Promise<DashboardCollections['auditEvents']>;
}

export function privacyRequestForOwner(request: PrivacyRequestRecord): PrivacyRequestRecord {
  return { ...request, notes: '', decision: null, assignedTo: 'HireNest Privacy Desk' };
}

export async function readPrivacyDashboard(
  source: DashboardSource,
  scope?: PrivacyScope,
): Promise<PrivacyDashboardResponse> {
  const common = Promise.all([
    source.listNotices(Boolean(scope)),
    source.listAcknowledgements(scope),
    source.listRequests(scope),
  ]);
  const base = { ok: true, serverNow: new Date().toISOString() };
  if (scope) {
    const [notices, acknowledgements, requests] = await common;
    return {
      ...base,
      notices: notices
        .filter((notice) => notice.status === 'active' && Date.parse(notice.effectiveAt) <= Date.now())
        .map((notice) => ({ ...notice, publishedBy: 'HireNest Privacy Desk' })),
      acknowledgements: acknowledgements.filter((record) =>
        record.tenantId === scope.tenantId && scope.subjectRefs.includes(record.subjectRef)),
      requests: requests.filter((request) => request.tenantId === scope.tenantId
        && request.requesterRef === scope.requesterRef).map(privacyRequestForOwner),
      processingRecords: [], retentionPolicies: [], deletionJobs: [], incidents: [], auditEvents: [],
      subProcessors: [], roadmapPhases: [],
    };
  }

  const [[notices, acknowledgements, requests], processingRecords, retentionPolicies, deletionJobs, incidents, auditEvents] = await Promise.all([
    common,
    source.listProcessingRecords(),
    source.listRetentionPolicies(),
    source.listDeletionJobs(),
    source.listIncidents(),
    source.listAuditEvents(),
  ]);
  return {
    ...base, notices, acknowledgements, requests, processingRecords, retentionPolicies, deletionJobs, incidents, auditEvents,
    subProcessors: SUB_PROCESSOR_INVENTORY,
    roadmapPhases: DPDP_ROADMAP_PHASES,
  };
}
