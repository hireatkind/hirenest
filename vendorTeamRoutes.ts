import type express from 'express';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { matchesVendorCapabilities } from './src/lib/vendorRequirementEligibility';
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
      memberRoles: (data.member_roles || {}) as Record<string, VendorRole>,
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
      .order('created_at', { ascending: true });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.set('Cache-Control', 'private, no-store').json({
      members: (data || []).flatMap(member => {
        const role = ctx.memberRoles[member.id] ?? member.role;
        return isVendorRole(role) ? [{ ...member, role, dualWorkspace: member.role !== role }] : [];
      }),
      currentUserId: ctx.userId, agencyEmailDomain: ctx.domain,
    });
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

  app.post('/api/vendor/team/invitation-requests', async (req, res) => {
    const ctx = await guard(req, res);
    if (!ctx) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const role = body.role;
    if (!name || name.length > 120 || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !isVendorRole(role)) {
      res.status(400).json({ error: 'Enter a name, valid email and agency role.' });
      return;
    }

    const [organization, requester, admins] = await Promise.all([
      ctx.admin.from('organizations').select('name').eq('id', ctx.orgId).maybeSingle(),
      ctx.admin.from('profiles').select('email').eq('id', ctx.userId).eq('org_id', ctx.orgId).maybeSingle(),
      ctx.admin.from('profiles').select('id, organization:org_id!inner(type)')
        .eq('role', 'admin').eq('status', 'active').eq('organization.type', 'internal'),
    ]);
    if (organization.error || !organization.data || requester.error || !requester.data?.email || admins.error || !admins.data?.length) {
      res.status(503).json({ error: 'HQ could not receive the request. Try again shortly.' });
      return;
    }

    const orgName = organization.data.name;
    const requesterEmail = requester.data.email;
    const requestedRole = role === 'vendor_admin' ? 'Vendor Admin' : 'Vendor Recruiter';
    const day = new Date().toISOString().slice(0, 10);
    const notifications = admins.data.map(({ id: userId }) => {
      // Keep same-day retries for the same request from creating duplicate alerts.
      const hash = createHash('sha256')
        .update(JSON.stringify(['vendor_team_invitation_request', ctx.orgId, userId, email, role, day]))
        .digest('hex');
      const id = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
      return {
        id,
        user_id: userId,
        kind: 'account',
        title: 'Agency team invitation requested',
        body: `${requesterEmail} requested ${requestedRole} access for ${name} (${email}) at ${orgName}. Verify the request, then approve the agency email domain in Organizations or assign the verified user in Users.`,
        link: '/admin/users',
      };
    });
    const { error } = await ctx.admin.from('notifications').upsert(notifications, { onConflict: 'id', ignoreDuplicates: true });
    if (error) {
      res.status(503).json({ error: 'HQ could not receive the request. Try again shortly.' });
      return;
    }
    res.status(202).json({ ok: true });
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

  // Confirm that an open requirement has an active canonical vendor share.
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
    const { data: org } = await admin.from('organizations').select('status, type, strategic_partner_enabled, staffing_capabilities, engagement_models').eq('id', auth.orgId).maybeSingle();
    if (!org || (org.type !== 'vendor' && !org.strategic_partner_enabled) || org.status !== 'approved') {
      res.status(403).json({ error: 'Your agency is not approved yet.' });
      return;
    }
    const reqId = req.params.id;
    const { data: r } = await admin
      .from('requirements')
      .select('id, status, client_org_id, currency, employment_type')
      .eq('id', reqId)
      .maybeSingle();
    if (!r || r.status !== 'open') {
      res.status(404).json({ error: 'This requirement is not open for submissions.' });
      return;
    }
    if (r.client_org_id === auth.orgId || !matchesVendorCapabilities(r, org)) {
      res.status(403).json({ error: 'This requirement is unavailable in your vendor workspace.' });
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
    res.status(403).json({ error: 'This requirement has not been shared with your agency.' });
  });
}
