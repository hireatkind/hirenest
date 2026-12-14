import type { SupabaseClient } from '@supabase/supabase-js';
import { sendEmailResult } from './alertsEngine';

const minute = 60_000;
const shareFields = 'id, requirement_id, vendor_org_id, shared_at, acknowledged_at, due_at, revoked_at, requirements!inner(title,status), organizations!requirement_vendor_shares_vendor_org_id_fkey(name,status)';
type Share = {
  id: string; requirement_id: string; vendor_org_id: string; shared_at: string;
  acknowledged_at: string | null; due_at: string; revoked_at: string | null;
  requirements: { title: string; status: string };
  organizations: { name: string; status: string };
};
type ReminderKind = 'two_hours' | 'thirty_minutes' | 'one_profile' | 'manual';

export function dueVendorReminders(remainingMs: number, windowMs: number, profileCount: number): ReminderKind[] {
  if (remainingMs <= 0 || profileCount >= 2) return [];
  const kinds: ReminderKind[] = [];
  if (remainingMs <= 30 * minute) kinds.push('thirty_minutes');
  else if (remainingMs <= 120 * minute && windowMs > 120 * minute) kinds.push('two_hours');
  if (profileCount === 1) kinds.push('one_profile');
  return kinds;
}

function eligible(share: Share, now: number) {
  return Boolean(share.acknowledged_at && !share.revoked_at && share.requirements.status === 'open' &&
    share.organizations.status === 'approved' && Date.parse(share.due_at) > now);
}

async function submittedProfiles(db: SupabaseClient, share: Share) {
  const { count, error } = await db.from('submissions').select('id', { count: 'exact', head: true })
    .eq('requirement_id', share.requirement_id).eq('vendor_org_id', share.vendor_org_id)
    .eq('is_valid', true).neq('stage', 'withdrawn');
  if (error) throw error;
  return count ?? 0;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

async function sendReminder(db: SupabaseClient, share: Share, kind: ReminderKind, count: number, actor?: string, requestId?: string) {
  const key = `vendor_deadline:${share.id}:${share.shared_at}:${kind}:${requestId ?? ''}`;
  const { data: email, error } = await db.rpc('vendor_reminder_recipient', { p_share_id: share.id });
  if (error) throw error;
  if (typeof email !== 'string' || !email) return { sent: false, reason: 'No active vendor email address.' };
  if (!eligible(share, Date.now())) return { sent: false, reason: 'The acknowledged share is no longer open.' };

  const { error: claimError } = await db.from('alert_log').insert({
    dedupe_key: key, requirement_share_id: share.id, reminder_kind: kind,
    included_profile_follow_up: count === 1, triggered_by: actor ?? null,
  });
  if (claimError?.code === '23505') return { sent: false, reason: 'This reminder was already sent or is being processed.' };
  if (claimError) throw claimError;

  const expiry = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(share.due_at));
  const timeLeft = Math.ceil((Date.parse(share.due_at) - Date.now()) / minute);
  const title = share.requirements.title.replace(/[\r\n]/g, ' ');
  const followUp = count === 1
    ? 'We have received one profile. Sending only one limits the pool for shortlisting. Please send one or two additional qualified profiles.'
    : 'Please send your strongest qualified profiles before the deadline.';
  const url = (process.env.APP_BASE_URL || 'https://os.hirenestworkforce.com').replace(/\/$/, '');
  const result = await sendEmailResult([email], kind === 'one_profile'
    ? `Additional qualified profiles requested · ${title}`
    : `Submission reminder · ${timeLeft} minutes left · ${title}`,
    `<p>The submission window for <strong>${escapeHtml(title)}</strong> ends at ${expiry} IST.</p>
     <p>${followUp}</p><p><a href="${escapeHtml(url)}/vendor/requirements/${share.requirement_id}">Open requirement</a></p>`);
  if (!result.ok) {
    const { error: releaseError } = await db.from('alert_log').delete().eq('dedupe_key', key).is('sent_at', null);
    if (releaseError) throw releaseError;
    return { sent: false, reason: 'The email provider could not send the reminder.' };
  }
  const sentAt = new Date().toISOString();
  const { error: stampError } = await db.from('alert_log').update({ sent_at: sentAt }).eq('dedupe_key', key);
  if (stampError) throw stampError;
  return { sent: true, sentAt };
}

export async function runVendorSlaReminders(db: SupabaseClient) {
  const now = Date.now();
  let sent = 0;
  // Keyset pagination keeps every active share eligible for processing.
  let after: string | undefined;
  for (;;) {
    let query = db.from('requirement_vendor_shares').select(shareFields).eq('requirements.status', 'open')
      .not('acknowledged_at', 'is', null).is('revoked_at', null).gt('due_at', new Date(now).toISOString())
      .order('id').limit(100);
    if (after) query = query.gt('id', after);
    const { data, error } = await query.overrideTypes<Share[], { merge: false }>();
    if (error) throw error;
    if (!data.length) break;
    for (const share of data) {
      if (!eligible(share, Date.now())) continue;
      try {
        const count = await submittedProfiles(db, share);
        const kinds = dueVendorReminders(Date.parse(share.due_at) - Date.now(), Date.parse(share.due_at) - Date.parse(share.shared_at), count);
        if (!kinds.length) continue;
        const { data: history, error: historyError } = await db.from('alert_log')
          .select('reminder_kind, sent_at, included_profile_follow_up')
          .eq('requirement_share_id', share.id).gte('created_at', share.shared_at);
        if (historyError) throw historyError;
        for (const kind of kinds) {
          if (history.some(entry => entry.reminder_kind === kind ||
              (kind === 'one_profile' && entry.sent_at && entry.included_profile_follow_up))) continue;
          if ((await sendReminder(db, share, kind, count)).sent) sent++;
          break;
        }
      } catch (error) {
        console.warn('[vendor-sla] Could not process the share', share.id, error instanceof Error ? error.message : '');
      }
    }
    if (data.length < 100) break;
    after = data[data.length - 1].id;
  }
  return { sent };
}

export async function sendManualVendorSlaReminder(db: SupabaseClient, shareId: string, actorId: string, requestId: string) {
  const { data, error } = await db.from('requirement_vendor_shares').select(shareFields).eq('id', shareId)
    .maybeSingle().overrideTypes<Share, { merge: false }>();
  if (error) throw error;
  if (!data || !eligible(data, Date.now())) return { sent: false, reason: 'An open, acknowledged share is required.' };
  return sendReminder(db, data, 'manual', await submittedProfiles(db, data), actorId, requestId);
}

export async function listAcknowledgedShares(db: SupabaseClient, page: number) {
  const size = 25;
  const { data, count, error } = await db.from('requirement_vendor_shares').select(shareFields, { count: 'exact' })
    .not('acknowledged_at', 'is', null).order('acknowledged_at', { ascending: false }).order('id')
    .range((page - 1) * size, page * size - 1).overrideTypes<Share[], { merge: false }>();
  if (error) throw error;
  if (!data.length) return { rows: [], total: count ?? 0 };
  const { data: log, error: logError } = await db.from('alert_log').select('requirement_share_id, sent_at, reminder_kind')
    .in('requirement_share_id', data.map(share => share.id)).not('sent_at', 'is', null)
    .order('sent_at', { ascending: false });
  if (logError) throw logError;
  return {
    rows: data.map(share => ({
      id: share.id, requirementId: share.requirement_id, title: share.requirements.title,
      vendorName: share.organizations.name, acknowledgedAt: share.acknowledged_at, dueAt: share.due_at,
      canSend: eligible(share, Date.now()), reminders: log.filter(event => event.requirement_share_id === share.id),
    })),
    total: count ?? 0,
  };
}
