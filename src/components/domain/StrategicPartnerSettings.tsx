import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button, Select } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { supabase } from '../../lib/supabase';
import type { AppRole, Organization } from '../../types/db';

interface PartnerMember {
  id: string;
  name: string;
  primaryRole: AppRole;
  secondaryRole: AppRole | null;
}

export function StrategicPartnerSettings({ organization }: { organization: Organization }) {
  const cache = useQueryClient();
  const { toast } = useToast();
  const key = ['strategic-partner-members', organization.id];
  const enabled = Boolean(organization.strategic_partner_enabled);
  const members = useQuery({
    queryKey: key,
    enabled,
    queryFn: async (): Promise<PartnerMember[]> => {
      const { data, error } = await supabase.rpc('admin_get_partner_member_roles', { p_org_id: organization.id });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const save = useMutation({
    mutationFn: async (change: { enabled: boolean } | { userId: string; role: string | null }) => {
      const common = { p_org_id: organization.id };
      const { error } = 'enabled' in change
        ? await supabase.rpc('admin_set_strategic_partner', { ...common, p_enabled: change.enabled })
        : await supabase.rpc('admin_set_partner_member_role', { ...common, p_user_id: change.userId, p_role: change.role });
      if (error) throw new Error(error.message);
    },
    onSuccess: async (_, change) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: key }),
        cache.invalidateQueries({ queryKey: ['organization_detail', organization.id] }),
        ...('enabled' in change ? [cache.invalidateQueries({ queryKey: ['organizations'] })] : []),
      ]);
      toast({ title: 'Strategic partner access updated', tone: 'success' });
    },
    onError: (error) => toast({ title: 'Could not update access', description: error.message, tone: 'error' }),
  });

  return <section className="space-y-4 rounded-lg border border-[var(--border)] p-4">
    <div className="flex flex-wrap gap-3 justify-between">
      <div>
        <h2 className="font-semibold">Two-Way Strategic Partner</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          Client workspace {enabled || organization.type === 'client' ? 'enabled' : 'disabled'}
          {' · '}Vendor workspace {enabled || organization.type === 'vendor' ? 'enabled' : 'disabled'}
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={save.isPending || (organization.status !== 'approved' && !enabled)}
        onClick={() => save.mutate({ enabled: !enabled })}>
        {enabled ? 'Disable dual access' : 'Enable dual access'}
      </Button>
    </div>
    {enabled && <>
      <p className="text-sm text-[var(--text-secondary)]">
        In the Vendor workspace, Vendor Admins can post requirements and Vendor Recruiters can view candidates shared for their jobs.
        Use the role controls below to set individual access.
      </p>
      <Link className="text-sm underline" to="/admin/vendor-capabilities">Configure sectors and engagement models</Link>
      {members.isError && <p role="alert">{members.error.message}</p>}
      {members.data?.length === 0 && <p className="text-sm">No active organisation members.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {members.data?.map(member => {
          const roles = member.primaryRole.startsWith('client_')
            ? [{ value: 'vendor_admin', label: 'Vendor admin' }, { value: 'vendor_recruiter', label: 'Vendor recruiter' }]
            : [{ value: 'client_manager', label: 'Client manager' }, { value: 'client_member', label: 'Client member' }];
          return <Select key={member.id} label={`${member.name} · ${member.primaryRole.replace('_', ' ')}`}
            value={member.secondaryRole ?? ''} disabled={save.isPending}
            options={[{ value: '', label: member.primaryRole.startsWith('vendor_') ? 'Use company default' : 'Primary workspace only' }, ...roles]}
            onChange={event => save.mutate({ userId: member.id, role: event.target.value || null })} />;
        })}
      </div>
    </>}
  </section>;
}
