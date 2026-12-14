import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button, PageHeader, Pagination } from '../../components/ui/kit';
import { useToast } from '../../components/ui/Toast';
import { formatLocalDateTime } from '../../lib/format';
import { supabase } from '../../lib/supabase';

interface AcknowledgedShare {
  id: string;
  requirementId: string;
  title: string;
  vendorName: string;
  acknowledgedAt: string;
  dueAt: string;
  canSend: boolean;
  reminders: Array<{ sent_at: string; reminder_kind: string }>;
}

const endpoint = '/api/admin/acknowledged-requirements';
const reminderLabels: Record<string, string> = {
  two_hours: 'Two-hour reminder',
  thirty_minutes: 'Thirty-minute reminder',
  one_profile: 'One-profile follow-up',
  manual: 'Manual reminder',
};

async function adminRequest<T>(path: string, body?: object): Promise<T> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Sign in as a HireNest admin.');
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The reminder service is unavailable.');
  return result;
}

export function AcknowledgedRequirementsPage() {
  const [page, setPage] = useState(1);
  const { toast } = useToast();
  const query = useQuery({
    queryKey: ['acknowledged-requirements', page],
    queryFn: () => adminRequest<{ rows: AcknowledgedShare[]; total: number }>(`${endpoint}?page=${page}`),
  });
  const reminder = useMutation({
    mutationFn: (id: string) => adminRequest<{ sent: boolean; reason?: string }>(`${endpoint}/${id}/reminder`, {
      requestId: crypto.randomUUID(),
    }),
    onSuccess: ({ sent, reason }) => {
      toast(sent ? { title: 'Reminder sent', tone: 'success' } : { title: 'Reminder unavailable', description: reason, tone: 'info' });
      void query.refetch();
    },
    onError: (error) => toast({ title: 'Reminder failed', description: error.message, tone: 'error' }),
  });

  return <div className="space-y-4">
    <PageHeader title="Acknowledged requirements" />
    {query.isPending && <p>Loading acknowledged requirements…</p>}
    {query.isError && <p role="alert">{query.error.message}</p>}
    {query.data?.rows.length === 0 && <p>No vendor acknowledgements found.</p>}
    {query.data?.rows.map(row => <article key={row.id} className="space-y-3 rounded-lg border border-[var(--border)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link className="font-semibold underline" to={`/admin/requirements/${row.requirementId}`}>{row.title}</Link>
          <p className="text-sm text-[var(--text-secondary)]">{row.vendorName}</p>
        </div>
        <Button size="sm" variant="outline" disabled={!row.canSend || reminder.isPending}
          loading={reminder.isPending && reminder.variables === row.id} onClick={() => reminder.mutate(row.id)}>
          Send reminder
        </Button>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <span>Acknowledged {formatLocalDateTime(row.acknowledgedAt)}</span>
        <span>Due {formatLocalDateTime(row.dueAt)}</span>
      </div>
      {row.reminders.length > 0 ? <ul className="space-y-1 text-xs text-[var(--text-secondary)]">
        {row.reminders.map(event => <li key={`${event.reminder_kind}:${event.sent_at}`}>
          {reminderLabels[event.reminder_kind]} sent {formatLocalDateTime(event.sent_at)}
        </li>)}
      </ul> : <p className="text-xs text-[var(--text-secondary)]">No reminder emails sent yet.</p>}
    </article>)}
    {query.data && <Pagination page={page} totalCount={query.data.total} onPageChange={setPage} />}
  </div>;
}
