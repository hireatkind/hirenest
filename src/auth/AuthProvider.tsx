import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import type { AppRole, Organization, Profile } from '../types/db';
import { clearRequirementListCache } from '../lib/requirementListRefresh';
import { ORGANIZATION_PREVIEW_KEY } from './organizationPreview';

interface PartnerWorkspaceAccess {
  active_role: AppRole | null;
  primary_role: AppRole;
  secondary_role: AppRole | null;
}

interface AuthContextValue {
  partnerWorkspaceRoles: AppRole[];
  vendorHiringRole: 'client_manager' | 'client_member' | null;
  switchPartnerWorkspace: (role: AppRole) => Promise<void>;
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  organization: Organization | null;
  loading: boolean;
  isConfigured: boolean;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
  homeRoute: string;
  isImpersonating: boolean;
  impersonatedOrg: Organization | null;
  startImpersonating: (org: Organization) => void;
  stopImpersonating: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function getHomeRouteForRole(role: AppRole | null | undefined, status?: string): string {
  if (!role || role === 'pending' || status === 'pending_approval') return '/pending';
  if (status === 'suspended') return '/suspended';
  switch (role) {
    case 'admin':
      return '/admin/ceo';
    case 'recruiter':
      return '/recruiter';
    case 'client_manager':
    case 'client_member':
      return '/client';
    case 'vendor_admin':
    case 'vendor_recruiter':
      return '/vendor';
    case 'candidate':
      return '/candidate';
    default:
      return '/pending';
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [workspace, setWorkspace] = useState<PartnerWorkspaceAccess | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);

  const [impersonatedOrg, setImpersonatedOrg] = useState<Organization | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.sessionStorage.getItem(ORGANIZATION_PREVIEW_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const loadProfileAndOrg = useCallback(async (userId: string, accessToken: string) => {
    try {
      // Never trust user_metadata for role; read role & status from public.profiles
      let typedProfile: Profile | null = null;
      let typedOrg: Organization | null = null;

      try {
        const { data: profData, error: profErr } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', userId)
          .maybeSingle();

        if (!profErr && profData) {
          typedProfile = profData as Profile;
          if (typedProfile.org_id) {
            const { data: orgData } = await supabase
              .from('organizations')
              .select('*')
              .eq('id', typedProfile.org_id)
              .maybeSingle();
            typedOrg = (orgData as Organization) || null;
          }
        }
      } catch {
        // Direct read failed, will fallback to backend profile endpoint below
      }

      // If direct Supabase read failed or was blocked by client network / CORS / adblocker:
      if (!typedProfile) {
        try {
          const res = await fetch('/api/auth/profile', { headers: { Authorization: `Bearer ${accessToken}` } });
          if (res.ok) {
            const backendData = await res.json();
            if (backendData.ok && backendData.profile) {
              typedProfile = backendData.profile as Profile;
              typedOrg = (backendData.organization as Organization) || null;
            }
          }
        } catch {
          // Non-blocking fallback
        }
      }

      const { data: access, error: accessError } = typedOrg?.strategic_partner_enabled
        ? await supabase.rpc('get_partner_workspace_access')
        : { data: null, error: null };
      if (accessError) throw accessError;
      setWorkspace(access as PartnerWorkspaceAccess | null);
      setProfile(typedProfile);
      setOrganization(typedOrg);
    } catch {
      setWorkspace(null);
      setProfile(null);
      setOrganization(null);
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    let mounted = true;
    let profileLoadTimer: ReturnType<typeof setTimeout> | undefined;

    supabase.auth.getSession().then(async ({ data: { session: initialSession } }) => {
      if (!mounted) return;
      setSession(initialSession);
      if (initialSession?.user) {
        await loadProfileAndOrg(initialSession.user.id, initialSession.access_token);
      }
      if (mounted) setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, currentSession) => {
      if (!mounted) return;
      clearTimeout(profileLoadTimer);
      setSession(currentSession);
      if (event === 'SIGNED_OUT' || !currentSession?.user) {
        clearRequirementListCache();
        setWorkspace(null);
        setProfile(null);
        setOrganization(null);
        queryClient.clear(); // Section 10: Clear in-memory TanStack Query cache on sign-out
        setLoading(false);
        return;
      }
      // Return before querying Supabase so auth notifications can release the session lock.
      profileLoadTimer = setTimeout(async () => {
        await loadProfileAndOrg(currentSession.user.id, currentSession.access_token);
        if (mounted) setLoading(false);
      }, 0);
    });

    return () => {
      mounted = false;
      clearTimeout(profileLoadTimer);
      subscription.unsubscribe();
    };
  }, [loadProfileAndOrg, queryClient]);

  const refreshProfile = useCallback(async () => {
    if (session?.user?.id) {
      await loadProfileAndOrg(session.user.id, session.access_token);
    }
  }, [session?.user?.id, session?.access_token, loadProfileAndOrg]);

  const switchPartnerWorkspace = useCallback(async (target: AppRole) => {
    const { data, error } = await supabase.rpc('switch_partner_workspace', { p_role: target });
    if (error) throw error;
    await queryClient.cancelQueries();
    queryClient.clear();
    setWorkspace(data as PartnerWorkspaceAccess);
  }, [queryClient]);

  const startImpersonating = useCallback(
    (targetOrg: Organization) => {
      try {
        window.sessionStorage.setItem(ORGANIZATION_PREVIEW_KEY, JSON.stringify(targetOrg));
      } catch {
        // ignore
      }
      setImpersonatedOrg(targetOrg);
      queryClient.clear();
    },
    [queryClient]
  );

  const stopImpersonating = useCallback(() => {
    try {
      window.sessionStorage.removeItem(ORGANIZATION_PREVIEW_KEY);
    } catch {
      // ignore
    }
    setImpersonatedOrg(null);
    queryClient.clear();
  }, [queryClient]);

  const signOut = useCallback(async () => {
    stopImpersonating();
    clearRequirementListCache();
    queryClient.clear();
    await supabase.auth.signOut();
    setSession(null);
    setWorkspace(null);
    setProfile(null);
    setOrganization(null);
  }, [queryClient, stopImpersonating]);

  // If active user is Admin / Recruiter and impersonating an org:
  const isActualHq = profile?.role === 'admin' || profile?.role === 'recruiter';
  const isImpersonating = Boolean(impersonatedOrg && isActualHq);

  const effectiveProfile: Profile | null = isImpersonating && profile && impersonatedOrg
    ? {
        ...profile,
        role:
          impersonatedOrg.type === 'vendor'
            ? 'vendor_admin'
            : impersonatedOrg.type === 'client'
              ? 'client_manager'
              : profile.role,
        org_id: impersonatedOrg.id,
      }
    : profile && workspace
      ? workspace.active_role ? { ...profile, role: workspace.active_role } : { ...profile, status: 'suspended' }
      : profile;

  const effectiveOrganization: Organization | null = isImpersonating && impersonatedOrg
    ? impersonatedOrg
    : organization;

  const explicitClientRole = [workspace?.primary_role, workspace?.secondary_role]
    .find(role => role === 'client_manager' || role === 'client_member');
  const vendorHiringRole = effectiveOrganization?.strategic_partner_enabled &&
    effectiveOrganization.status === 'approved' && effectiveProfile?.status === 'active' &&
    (effectiveProfile.role === 'vendor_admin' || effectiveProfile.role === 'vendor_recruiter')
    ? (isImpersonating ? 'client_member' : explicitClientRole ??
      (effectiveProfile.role === 'vendor_admin' ? 'client_manager' : 'client_member'))
    : null;

  const homeRoute = getHomeRouteForRole(effectiveProfile?.role, effectiveProfile?.status);

  return (
    <AuthContext.Provider
      value={{
        partnerWorkspaceRoles: !isImpersonating && workspace?.secondary_role
          ? [workspace.primary_role, workspace.secondary_role] : [],
        vendorHiringRole,
        switchPartnerWorkspace,
        session,
        user: session?.user ?? null,
        profile: effectiveProfile,
        organization: effectiveOrganization,
        loading,
        isConfigured: isSupabaseConfigured,
        refreshProfile,
        signOut,
        homeRoute,
        isImpersonating,
        impersonatedOrg,
        startImpersonating,
        stopImpersonating,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
