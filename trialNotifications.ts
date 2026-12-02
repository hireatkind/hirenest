import type { SupabaseClient } from "@supabase/supabase-js";
import { sendNotificationEmailViaSmtp } from "./emailService";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function trialEmailHtml(kind: "reminder" | "expired" | "extended", expiry: string, url: string, daysRemaining: number): string {
  const expired = kind === "expired";
  const extended = kind === "extended";
  const heading = expired
    ? "Your HireNestOS trial has ended"
    : extended
      ? "Your trial extension is approved"
      : `Your HireNestOS trial ends in ${daysRemaining} ${daysRemaining === 1 ? "day" : "days"}`;
  const message = expired
    ? "Your trial has ended. Your workspace data is still available in read-only mode. Choose a plan to restore full access to requirements, submissions and interviews."
    : extended
      ? "Your HireNestOS trial has been extended. You can continue working in your workspace until the new expiry below."
      : "Your trial is almost over. Review your subscription now so your team can continue creating requirements, submitting candidates and scheduling interviews without interruption.";
  const button = expired ? "Restore full access" : extended ? "View your subscription" : "Review subscription options";
  const label = expired ? "TRIAL EXPIRED" : extended ? "EXTENSION APPROVED" : `${daysRemaining} ${daysRemaining === 1 ? "DAY" : "DAYS"} REMAINING`;
  return `<div style="margin:0;padding:32px 12px;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#17233b">
    <div style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #dce4ef;border-radius:16px;overflow:hidden">
      <div style="padding:24px 32px;background:#13294b;color:#fff;font-size:20px;font-weight:700;letter-spacing:.2px">HireNest<span style="color:#79afff">OS</span></div>
      <div style="padding:32px">
        <div style="display:inline-block;padding:6px 10px;border-radius:5px;background:${expired ? '#fff0ed' : extended ? '#e9f8f0' : '#fff4df'};color:${expired ? '#a63b2b' : extended ? '#176746' : '#8a5b09'};font-size:11px;font-weight:700;letter-spacing:1px">${label}</div>
        <h1 style="margin:18px 0 12px;font-size:25px;line-height:1.3;color:#13294b">${heading}</h1>
        <p style="margin:0 0 22px;font-size:15px;line-height:1.65;color:#40516a">${message}</p>
        <div style="padding:16px 18px;border:1px solid #dce4ef;border-radius:9px;background:#f8faff">
          <div style="font-size:12px;color:#61718a">${extended ? 'New trial expiry' : 'Trial expiry'}</div>
          <div style="margin-top:5px;font-size:16px;font-weight:700;color:#13294b">${expiry}</div>
        </div>
        <p style="margin:26px 0"><a href="${url}" style="display:inline-block;padding:13px 20px;border-radius:8px;background:#2459d3;color:#fff;font-size:14px;font-weight:700;text-decoration:none">${button}</a></p>
        <p style="margin:0;font-size:13px;line-height:1.6;color:#61718a">Questions about your plan? Reply to this email and the HireNest team will help.</p>
      </div>
      <div style="padding:18px 32px;border-top:1px solid #e7edf5;font-size:12px;line-height:1.5;color:#718097">HireNest Workforce Pvt. Ltd. · <a href="https://os.hirenestworkforce.com" style="color:#2459d3">os.hirenestworkforce.com</a></div>
    </div>
  </div>`;
}

/** Uses the existing transactional outbox. Missing email configuration leaves work pending. */
export async function runTrialNotificationJob(sb: SupabaseClient) {
  const summary = { claimed: 0, sent: 0, failed: 0, skipped: 0 };
  const queued = await sb.rpc("enqueue_trial_reminders");
  if (queued.error) throw queued.error;
  // One notice per trial expiry. The existing claim RPC handles concurrent workers
  // and the subscription trigger cancels notices if the expiry or plan changes.
  const { data: expiredTrials, error: expiredError } = await sb
    .from("account_subscriptions")
    .select("account_id,trial_ends_at")
    .eq("plan_id", "free_trial")
    .in("subscription_status", ["trialing", "expired"])
    .lte("trial_ends_at", new Date().toISOString());
  if (expiredError) throw expiredError;
  const notices = (expiredTrials || [])
    .filter((sub) => UUID.test(sub.account_id))
    .map((sub) => ({
      event_type: "TRIAL_REMINDER_REQUESTED",
      entity_type: "organization",
      entity_id: sub.account_id,
      payload: { org_id: sub.account_id, trial_ends_at: sub.trial_ends_at, days_remaining: 0, notice_type: "expired" },
      idempotency_key: `TRIAL_EXPIRED:${sub.account_id}:${sub.trial_ends_at}`,
    }));
  if (notices.length) {
    const { error: enqueueError } = await sb.from("event_outbox")
      .upsert(notices, { onConflict: "idempotency_key", ignoreDuplicates: true });
    if (enqueueError) throw enqueueError;
  }
  const claimed = await sb.rpc("claim_trial_notifications", { p_limit: 25 });
  if (claimed.error) throw claimed.error;
  const events = claimed.data || [];
  summary.claimed = events.length;
  const processEvent = async (event: (typeof events)[number]) => {
    const { data: subscription, error } = await sb
      .from("account_subscriptions")
      .select("trial_ends_at,subscription_status,plan_id")
      .eq("account_id", event.entity_id)
      .maybeSingle();
    if (error) throw error;
    const expiryMs = Date.parse(subscription?.trial_ends_at || "");
    const expiredNotice = event.payload?.notice_type === "expired";
    const stale =
      (event.event_type === "TRIAL_REMINDER_REQUESTED" &&
        subscription &&
        (expiredNotice
          ? expiryMs > Date.now()
          : Math.ceil((expiryMs - Date.now()) / 86_400_000) !== Number(event.payload.days_remaining))) ||
      !subscription ||
      subscription.plan_id !== "free_trial" ||
      !["trialing", "expired"].includes(subscription.subscription_status) ||
      expiryMs !==
        Date.parse(event.payload.trial_ends_at);
    if (stale) {
      await sb
        .from("event_outbox")
        .update({
          status: "processed",
          processed_at: new Date().toISOString(),
          last_error: "Cancelled: trial changed",
        })
        .eq("id", event.id);
      summary.skipped += 1;
      return;
    }
    const { data: recipients, error: recipientError } = await sb
      .from("profiles")
      .select("email,role")
      .eq("org_id", event.entity_id)
      .eq("status", "active")
      .in("role", ["vendor_admin", "client_manager"]);
    if (recipientError) throw recipientError;
    const { data: organization, error: orgError } = await sb
      .from("organizations")
      .select("name,type,contact_email")
      .eq("id", event.entity_id)
      .maybeSingle();
    if (orgError) throw orgError;
    if (organization?.name === "Internal / Unmapped") {
      const skipped = await sb.from("event_outbox").update({
        status: "processed",
        processed_at: new Date().toISOString(),
        last_error: "Skipped: internal unmapped organization",
        trial_claimed_until: null,
      }).eq("id", event.id);
      if (skipped.error) throw skipped.error;
      summary.skipped += 1;
      return;
    }
    const emails = [
      ...new Set(
        [
          ...(recipients || []).map((r) => r.email as string),
          ...((recipients || []).some((r) => r.email) ? [] : [organization?.contact_email]),
        ].filter((email): email is string => Boolean(email)),
      ),
    ];
    const expiry = new Intl.DateTimeFormat("en-IN", {
      dateStyle: "long", timeStyle: "short", timeZone: "Asia/Kolkata",
    }).format(new Date(subscription.trial_ends_at)) + " IST";
    const kind = event.event_type === "TRIAL_EXTENSION_APPROVED"
      ? "extended" : expiredNotice ? "expired" : "reminder";
    const subject =
      kind === "extended"
        ? "Your HireNestOS trial extension is approved"
        : kind === "expired"
          ? "Your HireNestOS trial has ended — restore full access"
          : Number(event.payload.days_remaining) === 2
            ? "Your HireNestOS trial ends in 2 days"
            : `${Number(event.payload.days_remaining)} ${Number(event.payload.days_remaining) === 1 ? "day" : "days"} left in your HireNestOS trial`;
    const baseUrl = (process.env.APP_BASE_URL || "https://os.hirenestworkforce.com").replace(/\/+$/, "");
    const subscriptionUrl = `${baseUrl}/${organization?.type === "client" ? "client" : "vendor"}/subscription`;
    // Recheck immediately before sending: approvals/conversions can happen after a claim.
    const current = await sb
      .from("event_outbox")
      .select("processed_at")
      .eq("id", event.id)
      .single();
    if (current.error) throw current.error;
    if (current.data.processed_at) {
      summary.skipped += 1;
      return;
    }
    const sent = await sendNotificationEmailViaSmtp({
      to: emails,
      subject,
      html: trialEmailHtml(kind, expiry, subscriptionUrl, Number(event.payload.days_remaining) || 0),
      from: "admin",
    });
    const result = await sb
      .from("event_outbox")
      .update(
        sent.ok
          ? {
              status: "processed",
              processed_at: new Date().toISOString(),
              last_error: null,
              trial_claimed_until: null,
            }
          : {
              last_error: sent.error || "Email delivery failed",
              trial_claimed_until: null,
            },
      )
      .eq("id", event.id);
    if (result.error) throw result.error;
    if (sent.ok) summary.sent += 1;
    else summary.failed += 1;
  };
  // A bounded pool keeps a backlog within the Vercel request window without
  // starting every external email request at once.
  let nextEvent = 0;
  await Promise.all(Array.from({ length: Math.min(3, events.length) }, async () => {
    while (nextEvent < events.length) {
      const event = events[nextEvent++];
      await processEvent(event);
    }
  }));
  return summary;
}
