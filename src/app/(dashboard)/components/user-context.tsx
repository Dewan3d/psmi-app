'use client';

// ============================================================
// PSMI System — User & Role Context
// ============================================================
// Provides reactive access to the authenticated user's profile,
// role, and RBAC flags (isAdmin, isViewer) across all dashboard pages.
// ============================================================

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { getSession } from '@/actions/auth';
import { Profile, UserRole } from '@/lib/types/database';

interface UserContextValue {
  profile: Profile | null;
  role: UserRole | null;
  locationId: string | null;
  isAdmin: boolean;
  isViewer: boolean;
  isScr: boolean;
  canScan: boolean;
  loading: boolean;
  refetch: () => Promise<void>;
}

const UserContext = createContext<UserContextValue>({
  profile: null,
  role: null,
  locationId: null,
  isAdmin: false,
  isViewer: false,
  isScr: false,
  canScan: false,
  loading: true,
  refetch: async () => {},
});

export function UserProvider({
  children,
  initialProfile = null,
}: {
  children: React.ReactNode;
  initialProfile?: Profile | null;
}) {
  const [profile, setProfile] = useState<Profile | null>(initialProfile);
  const [loading, setLoading] = useState<boolean>(!initialProfile);

  const loadUser = useCallback(async () => {
    try {
      const session = await getSession();
      if (session?.profile) {
        setProfile(session.profile as Profile);
      } else {
        setProfile(null);
      }
    } catch (err) {
      console.error('Failed to load user session:', err);
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);

  // Only fetch on mount if Server Layout did not already supply the profile
  useEffect(() => {
    if (!initialProfile) {
      loadUser();
    }
  }, [initialProfile, loadUser]);

  const role = profile?.role || null;
  const locationId = profile?.location_id || null;
  const isAdmin = role === 'ADMIN';
  const isViewer = role === 'VIEWER';
  const isScr = role === 'SCR';
  const canScan = isAdmin || isScr;

  return (
    <UserContext.Provider
      value={{
        profile,
        role,
        locationId,
        isAdmin,
        isViewer,
        isScr,
        canScan,
        loading,
        refetch: loadUser,
      }}
    >
      {children}
    </UserContext.Provider>
  );
}

export function useUser() {
  const context = useContext(UserContext);
  if (!context) {
    throw new Error('useUser must be used within a UserProvider');
  }
  return context;
}
