import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { Button, Input, Select, Textarea, Dialog, ErrorState } from "../ui/kit";
import { useToast } from "../ui/Toast";
import { mapSupabaseError } from "../../lib/errors";
interface TrialRequest {
  id: string;
  org_id: string;
  org_name: string;
  requested_days: number;
  approved_days?: number | null;
  request_reason: string;
  status: string;
  requested_at: string;
  review_reason: string | null;
  internal_notes: string | null;
  follow_up_date: string | null;
  previous_expiry: string | null;
  new_expiry: string | null;
  feedback_experience?: string | null;
  feedback_challenge?: string | null;
  feedback_suggestion?: string | null;
}
export function TrialExtensionRequests({
  orgId,
  admin = false,
}: {
  orgId?: string;
  admin?: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [approvedDays, setApprovedDays] = useState("14");
  const [days, setDays] = useState("14");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [exception, setException] = useState(false);
  const [editing, setEditing] = useState<TrialRequest | null>(null);
  const [saving, setSaving] = useState(false);
  const [experience, setExperience] = useState("");
  const [challenge, setChallenge] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [feedbackRequestId, setFeedbackRequestId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["trial_requests", orgId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc(
        "list_trial_extension_requests",
        { p_org_id: orgId || null },
      );
      if (error) throw error;
      return (data || []) as TrialRequest[];
    },
  });
  const policy = useQuery({
    queryKey: ["trial_policy"],
    enabled: admin,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("trial_extension_policy")
        .select("max_standard_extensions")
        .single();
      if (error) throw error;
      return data;
    },
  });
  const approvedForOrg = editing
    ? (q.data || []).filter((request) => request.org_id === editing.org_id && request.status === "approved").length
    : 0;
  const requiresException = Boolean(editing && policy.data && approvedForOrg >= policy.data.max_standard_extensions);
  const missingClientFeedback = Boolean(editing && (!editing.feedback_experience || !editing.feedback_challenge || !editing.feedback_suggestion));
  async function run(decision?: "approved" | "rejected") {
    setSaving(true);
    try {
      const args = decision
        ? {
            p_request_id: editing!.id,
            p_decision: decision,
            p_reason: reason,
            p_notes: notes || null,
            p_follow_up: followUp || null,
            p_exception: exception,
            p_approved_days: Number(approvedDays),
          }
        : { p_org_id: orgId, p_days: Number(days), p_reason: reason,
            p_experience: experience, p_challenge: challenge, p_suggestion: suggestion };
      const { error } = await supabase.rpc(
        decision ? "review_trial_extension" : "request_trial_extension_with_feedback",
        args,
      );
      if (error) throw error;
      await qc.invalidateQueries();
      setEditing(null);
      setReason("");
      if (!decision) { setExperience(""); setChallenge(""); setSuggestion(""); }
      toast({
        title: decision ? "Trial request reviewed" : "Extension requested",
        tone: "success",
      });
    } catch (e) {
      toast({
        title: "Request failed",
        description: mapSupabaseError(e),
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  }
  async function saveFeedback() {
    if (!feedbackRequestId) return;
    setSaving(true);
    try {
      const { error } = await supabase.rpc("submit_trial_extension_feedback", {
        p_request_id: feedbackRequestId, p_experience: experience,
        p_challenge: challenge, p_suggestion: suggestion,
      });
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["trial_requests"] });
      setFeedbackRequestId(null);
      setExperience(""); setChallenge(""); setSuggestion("");
      toast({ title: "Feedback shared with HireNest", tone: "success" });
    } catch (error) {
      toast({ title: "Feedback not saved", description: mapSupabaseError(error), tone: "error" });
    } finally { setSaving(false); }
  }
  return (
    <section className="space-y-4 rounded-lg border border-[var(--border)] p-4">
      <h2 className="font-semibold">Trial extension requests and history</h2>
      {admin && policy.data && (
        <label className="text-[13px]">
          Normal extension limit per organisation{" "}
          <input
            aria-label="Normal extension limit"
            type="number"
            min="0"
            max="20"
            className="border rounded p-1 w-20"
            defaultValue={policy.data.max_standard_extensions}
            onBlur={async (e) => {
              const n = Number(e.target.value);
              if (!Number.isInteger(n) || n < 0 || n > 20) return;
              const { error } = await supabase
                .from("trial_extension_policy")
                .update({ max_standard_extensions: n })
                .eq("id", true);
              if (error)
                toast({
                  title: "Policy update failed",
                  description: error.message,
                  tone: "error",
                });
              else await qc.invalidateQueries({ queryKey: ["trial_policy"] });
            }}
          />
        </label>
      )}
      {!admin && (
        <div className="space-y-3">
          <Select
            label="Additional days requested"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            options={[14, 21, 30].map((n) => ({
              value: String(n),
              label: `${n} additional days`,
            }))}
          />
          <Input
            label="Reason for extension"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Textarea label="What did you use during the trial?" value={experience} onChange={(e) => setExperience(e.target.value)} />
          <Textarea label="What was the biggest challenge?" value={challenge} onChange={(e) => setChallenge(e.target.value)} />
          <Textarea label="What should we improve?" value={suggestion} onChange={(e) => setSuggestion(e.target.value)} />
          <Button
            onClick={() => run()}
            loading={saving}
            disabled={
              reason.trim().length < 3 ||
              experience.trim().length < 3 || challenge.trim().length < 3 || suggestion.trim().length < 3 ||
              q.data?.some((r) => r.status === "pending")
            }
          >
            Request extension
          </Button>
        </div>
      )}
      {q.error && (
        <ErrorState
          message="Could not load extension requests."
          onRetry={() => q.refetch()}
        />
      )}
      {!q.isLoading && !q.error && !q.data?.length && (
        <p className="text-[13px]">No extension requests yet.</p>
      )}
      {!admin && q.data?.map((request) => (
        <div key={`feedback-${request.id}`} className="rounded-md border border-[var(--border)] p-3 text-[13px] space-y-2">
          <p className="font-medium">{request.status === 'approved' ? 'Approved extension' : 'Extension request'} · +{request.requested_days} days</p>
          {request.feedback_experience ? (
            <div className="space-y-1">
              <p><strong>Used:</strong> {request.feedback_experience}</p>
              <p><strong>Challenge:</strong> {request.feedback_challenge}</p>
              <p><strong>Improve:</strong> {request.feedback_suggestion}</p>
            </div>
          ) : feedbackRequestId === request.id ? (
            <div className="space-y-2">
              <Textarea label="What did you use during the trial?" value={experience} onChange={(e) => setExperience(e.target.value)} />
              <Textarea label="What was the biggest challenge?" value={challenge} onChange={(e) => setChallenge(e.target.value)} />
              <Textarea label="What should we improve?" value={suggestion} onChange={(e) => setSuggestion(e.target.value)} />
              <Button onClick={saveFeedback} loading={saving} disabled={[experience,challenge,suggestion].some((x)=>x.trim().length<3)}>Send feedback</Button>
            </div>
          ) : <Button variant="outline" size="sm" onClick={() => { setFeedbackRequestId(request.id); setExperience(""); setChallenge(""); setSuggestion(""); }}>Share trial feedback</Button>}
        </div>
      ))}
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              {[
                "Organisation",
                "Requested",
                "Days",
                "Reason",
                "Status",
                "Expiry",
                "Follow-up",
                "Action",
              ].map((v) => (
                <th key={v}>{v}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {q.data?.map((r) => (
              <tr key={r.id} id={`trial-request-${r.id}`}>
                <td>{r.org_name}</td>
                <td>{new Date(r.requested_at).toLocaleDateString()}</td>
                <td>Requested: +{r.requested_days}{r.approved_days != null && <div>Approved: +{r.approved_days}</div>}</td>
                <td>
                  {r.request_reason}
                  {admin && r.feedback_experience && <div className="mt-2 space-y-1 border-t border-[var(--border)] pt-2">
                    <p><strong>Used:</strong> {r.feedback_experience}</p>
                    <p><strong>Challenge:</strong> {r.feedback_challenge}</p>
                    <p><strong>Improve:</strong> {r.feedback_suggestion}</p>
                  </div>}
                  {admin && r.internal_notes && (
                    <p>Internal: {r.internal_notes}</p>
                  )}
                </td>
                <td>
                  {r.status}
                  {admin && r.review_reason && <p>{r.review_reason}</p>}
                </td>
                <td>
                  {r.new_expiry ? new Date(r.new_expiry).toLocaleString() : "—"}
                </td>
                <td>{r.follow_up_date || "—"}</td>
                <td>
                  {admin && r.status === "pending" && (
                    <Button
                      size="sm"
                      onClick={() => {
                        setEditing(r);
                        setApprovedDays(String(r.requested_days));
                        setReason("");
                        setNotes("");
                        setFollowUp("");
                        setException(false);
                      }}
                    >
                      Review
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Dialog
        open={!!editing}
        onClose={() => setEditing(null)}
        title="Review trial extension"
      >
        <div className="space-y-3">
          <p>
            {editing?.org_name} requested +{editing?.requested_days} days. The selected
            approved duration is added to the existing expiry. 30 days requires Platform/Super Admin approval. An old
            expired trial may remain expired after extension.
          </p>
          {editing?.feedback_experience && (
            <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-[13px] space-y-1">
              <p className="font-medium">Trial feedback from {editing.org_name}</p>
              <p><strong>Used:</strong> {editing.feedback_experience}</p>
              <p><strong>Challenge:</strong> {editing.feedback_challenge}</p>
              <p><strong>Improve:</strong> {editing.feedback_suggestion}</p>
            </div>
          )}
          {missingClientFeedback && (
            <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
              Client feedback has not been submitted. Ask the organisation to open Subscription and select Share trial feedback on this request before approving it.
            </p>
          )}
          <Select label="Days to approve" value={approvedDays} onChange={e => setApprovedDays(e.target.value)} options={[14,21,30].map(n=>({value:String(n),label:`${n} days`}))} />
          <Input
            label="Approval / rejection reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Input
            label="Internal notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <Input
            label="Follow-up date"
            type="date"
            value={followUp}
            onChange={(e) => setFollowUp(e.target.value)}
          />
          <label className="flex gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={exception}
              onChange={(e) => setException(e.target.checked)}
            />
            Explicit exception to normal extension limit (higher approval
            required)
          </label>
          {requiresException && (
            <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
              This organisation has reached the normal extension limit ({policy.data?.max_standard_extensions}).
              Select the exception above and use a Platform Admin or Super Admin account to approve it.
              For vendors who submitted feedback, you can use Vendor Reactivation for the 14-day reactivation.
            </p>
          )}
          <div className="flex gap-2">
            <Button
              disabled={reason.trim().length < 3 || missingClientFeedback || (requiresException && !exception)}
              loading={saving}
              onClick={() => run("approved")}
            >
              Approve
            </Button>
            <Button
              variant="danger"
              disabled={reason.trim().length < 3 || saving}
              onClick={() => run("rejected")}
            >
              Reject
            </Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
