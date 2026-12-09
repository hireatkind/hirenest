import type express from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendInviteEmailViaResend } from './emailService';

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

type AuthOk = { ok: true; userId: string; role: string; orgId: string | null };
type AuthResult = AuthOk | { ok: false; status: number; message: string };

interface Deps {
  authenticate: (req: express.Request, opts?: { strict?: boolean }) => Promise<AuthResult>;
  getAdmin: () => SupabaseClient | null;
}

const VENDOR_ROLES = ['vendor_admin', 'vendor_recruiter'] as const;
type VendorRole = (typeof VENDOR_ROLES)[number];
const isVendorRole = (v: unknown): v is VendorRole =>
  typeof v === 'string' && (VENDOR_ROLES as readonly string[]).includes(v);

/**
 * Vendor-organisation team management. A Vendor Admin can invite and manage users inside
 * their OWN organisation only. Every query is scoped to the caller's org_id server-side.
 */
export function registerVendorTeamRoutes(app: express.Express, deps: Deps): void {
  async function guard(req: express.Request, res: express.Response) {
    const auth = await deps.authenticate(req, { strict: true });
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.message });
      return null;
    }
    if (auth.role !== 'vendor_admin' || !auth.orgId) {
      res.status(403).json({ error: 'Only a Vendor Admin can manage the agency team.' });
      return null;
    }
    const admin = deps.getAdmin();
    if (!admin) {
      res.status(503).json({ error: 'Service unavailable.' });
      return null;
    }
    const { data, error } = await admin.rpc('vendor_team_access_context', {
      p_actor_id: auth.userId,
      p_org_id: auth.orgId,
    });
    if (error) {
      res.status(503).json({ error: 'Agency team access could not be verified.' });
      return null;
    }
    if (!data || !Array.isArray(data.member_ids) || !data.member_ids.includes(auth.userId)) {
      res.status(403).json({ error: 'Your agency membership must be verified by HireNest.' });
      return null;
    }
    return {
      admin, userId: auth.userId, orgId: auth.orgId,
      domain: typeof data.domain === 'string' ? data.domain : null,
      memberIds: data.member_ids as string[],
    };
  }

  async function audit(
    admin: SupabaseClient,
    e: { actorId: string; targetUserId?: string; action: string; after?: unknown }
  ) {
    await admin.from('access_audit_log').insert({
      actor_id: e.actorId,
      actor_role: 'vendor_admin',
      target_user_id: e.targetUserId ?? null,
      action: e.action,
      after: e.after ?? null,
    });
  }

  app.get('/api/vendor/team', async (req, res) => {
    const ctx = await guard(req, res);
    if (!ctx) return;
    const { data, error } = await ctx.admin
      .from('profiles')
      .select('id, full_name, email, phone, role, status, created_at')
      .eq('org_id', ctx.orgId)
      .in('id', ctx.memberIds)
      .in('role', [...VENDOR_ROLES])
      .order('created_at', { ascending: true });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.set('Cache-Control', 'private, no-store').json({ members: data || [], currentUserId: ctx.userId, agencyEmailDomain: ctx.domain });
  });

  app.post('/api/vendor/team', async (req, res) => {
    const ctx = await guard(req, res);
    if (!ctx) return;
    const b = (req.body || {}) as Record<string, unknown>;
    const name = String(b.name || '').trim();
    const email = String(b.email || '').trim().toLowerCase();
    const role = b.role;
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      res.status(400).json({ error: 'Name and a valid email are required.' });
      return;
    }
    if (!isVendorRole(role)) {
      res.status(400).json({ error: 'Role must be vendor_admin or vendor_recruiter.' });
      return;
    }
    if (!ctx.domain || email.split('@')[1] !== ctx.domain) {
      res.status(403).json({ error: ctx.domain
        ? `Use an @${ctx.domain} email address. HireNest can approve an exception.`
        : 'Ask HireNest to configure your agency email domain or map the user to your agency.' });
      return;
    }
    // Creating a fresh Auth account is the uniqueness boundary. Existing
    // identities must be mapped by HireNest, even if they share this domain.
    const { data: created, error: createError } = await ctx.admin.auth.admin.createUser({
      email,
      email_confirm: false,
      user_metadata: { full_name: name },
    });
    if (createError || !created.user) {
      const duplicate = createError?.code === 'email_exists' || createError?.code === 'user_already_exists'
        || /already (been registered|exists|registered)/i.test(createError?.message ?? '');
      res.status(duplicate ? 409 : 502).json({
        error: duplicate
          ? 'Ask HireNest to map this existing account to your agency.'
          : 'Could not create agency user.',
      });
      return;
    }

    const uid = created.user.id;
    // The auth signup trigger creates the profile. Only that fresh, unassigned
    // record can be promoted. Admin mappings made concurrently are preserved.
    const { data: member, error: profileError } = await ctx.admin.rpc('link_new_vendor_team_user', {
      p_actor_id: ctx.userId,
      p_org_id: ctx.orgId,
      p_user_id: uid,
      p_email: email,
      p_role: role,
      p_details: {
        full_name: name,
        phone: b.mobile ? String(b.mobile) : null,
        designation: typeof b.designation === 'string' ? b.designation.trim() : null,
        department: typeof b.department === 'string' ? b.department.trim() : null,
        business_role: typeof b.business_role === 'string' ? b.business_role.trim() : null,
      },
    });
    if (profileError || !member) {
      res.status(409).json({ error: 'The account could not be linked. Ask HireNest to review its mapping.' });
      return;
    }
    const emailSent = await sendAgencyActivation(ctx.admin, email);
    res.json({ ok: true, userId: uid, invited: true, emailSent });
  });

  async function sendAgencyActivation(admin: SupabaseClient, email: string): Promise<boolean> {
    const redirectTo = `${process.env.APP_BASE_URL || 'https://os.hirenestworkforce.com'}/reset-password`;
    try {
      // Send directly to the account owner. Recovery URLs never go to teammates.
      const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
      if (!error) return true;

      const { data } = await admin.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo } });
      const activationLink = data?.properties?.action_link;
      if (!activationLink) return false;

      const result = await sendInviteEmailViaResend({
        to: [email],
        subject: 'Activate your HireNest agency account',
        html: `<p>Use the link to set your HireNest agency account password.</p><p><a href="${escapeHtml(activationLink)}">Set password</a></p>`,
      });
      return result.ok;
    } catch {
      return false;
    }
  }

  async function loadTarget(ctx: NonNullable<Awaited<ReturnType<typeof guard>>>, id: string) {
    if (!ctx.memberIds.includes(id)) return null;
    const { data } = await ctx.admin.from('profiles').select('id, role, status, email')
      .eq('id', id).eq('org_id', ctx.orgId).in('role', [...VENDOR_ROLES]).maybeSingle();
    return data;
  }

  app.patch('/api/vendor/team/:id', async (req, res) => {
    const ctx = await guard(req, res);
    if (!ctx) return;
    const id = req.params.id;
    const b = (req.body || {}) as Record<string, unknown>;
    if (id === ctx.userId) {
      res.status(403).json({ error: 'You cannot change your own role or status.' });
      return;
    }
    const patch: Record<string, unknown> = {};
    if (b.role !== undefined) {
      if (!isVendorRole(b.role)) {
        res.status(400).json({ error: 'Invalid role.' });
        return;
      }
      patch.role = b.role;
    }
    if (b.status !== undefined) {
      if (b.status !== 'active' && b.status !== 'suspended') {
        res.status(400).json({ error: 'Status must be active or suspended.' });
        return;
      }
      patch.status = b.status;
    }
    if (b.name !== undefined) patch.full_name = String(b.name).trim();
    if (b.mobile !== undefined) patch.phone = b.mobile ? String(b.mobile) : null;
    if (Object.keys(patch).length === 0) {
      res.status(400).json({ error: 'Nothing to update.' });
      return;
    }
    const { data: updated, error } = await ctx.admin.rpc('update_vendor_team_access', {
      p_actor_id: ctx.userId,
      p_org_id: ctx.orgId,
      p_target_id: id,
      p_patch: patch,
    });
    if (error || !updated) {
      res.status(error ? 400 : 404).json({ error: error ? 'Could not update agency user.' : 'User not found in your agency.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/vendor/team/:id/resend-invite', async (req, res) => {
    const ctx = await guard(req, res);
    if (!ctx) return;
    const target = await loadTarget(ctx, req.params.id);
    if (!target || target.status !== 'active' || !target.email) {
      res.status(404).json({ error: 'Active team member not found in your agency.' });
      return;
    }
    const emailSent = await sendAgencyActivation(ctx.admin, target.email);
    if (!emailSent) {
      res.status(502).json({ error: 'Could not send the activation email.' });
      return;
    }
    await audit(ctx.admin, { actorId: ctx.userId, targetUserId: target.id, action: 'vendor_invite_resent' });
    res.json({ ok: true, emailSent });
  });

  // Self-service share: a vendor who can SEE an open requirement in their workspace may submit to it.
  // Creates the missing share row (never re-creates one HQ deliberately revoked).
  app.post('/api/vendor/requirements/:id/ensure-share', async (req, res) => {
    const auth = await deps.authenticate(req, { strict: true });
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.message });
      return;
    }
    if ((auth.role !== 'vendor_admin' && auth.role !== 'vendor_recruiter') || !auth.orgId) {
      res.status(403).json({ error: 'Vendor access required.' });
      return;
    }
    const admin = deps.getAdmin();
    if (!admin) {
      res.status(503).json({ error: 'Service unavailable.' });
      return;
    }
    const { data: org } = await admin.from('organizations').select('status, type').eq('id', auth.orgId).maybeSingle();
    if (!org || org.type !== 'vendor' || org.status !== 'approved') {
      res.status(403).json({ error: 'Your agency is not approved yet.' });
      return;
    }
    const reqId = req.params.id;
    const { data: r } = await admin
      .from('requirements')
      .select('id, status, submission_sla_hours')
      .eq('id', reqId)
      .maybeSingle();
    if (!r || r.status !== 'open') {
      res.status(404).json({ error: 'This requirement is not open for submissions.' });
      return;
    }
    const { data: existing } = await admin
      .from('requirement_vendor_shares')
      .select('id, revoked_at')
      .eq('requirement_id', reqId)
      .eq('vendor_org_id', auth.orgId)
      .maybeSingle();
    if (existing) {
      if (existing.revoked_at) {
        res.status(403).json({ error: 'This requirement was withdrawn from your agency by HireNest.' });
        return;
      }
      res.json({ ok: true, created: false });
      return;
    }
    const hours = Number(r.submission_sla_hours) > 0 ? Number(r.submission_sla_hours) : 48;
    const now = Date.now();
    const { error } = await admin.from('requirement_vendor_shares').insert({
      requirement_id: reqId,
      vendor_org_id: auth.orgId,
      shared_by: auth.userId,
      shared_at: new Date(now).toISOString(),
      due_at: new Date(now + hours * 3600_000).toISOString(),
    });
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    await admin.from('access_audit_log').insert({
      actor_id: auth.userId,
      actor_role: auth.role,
      action: 'vendor_self_share',
      after: { requirement_id: reqId, vendor_org_id: auth.orgId },
    });
    res.json({ ok: true, created: true });
  });
}
