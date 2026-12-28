'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createSupabaseBrowser } from '@/lib/supabase/client';

export interface AdminCheckState {
  authenticated: boolean;
  isAdmin: boolean;
  userEmail?: string;
  userId?: string;
  allowUserUploads: boolean;
}

let authListenerCount = 0;
let authUnsubscribe: (() => void) | null = null;

function subscribeAuthChanges(queryClient: QueryClient) {
  authListenerCount += 1;
  if (!authUnsubscribe) {
    const supabase = createSupabaseBrowser();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: string) => {
      if (
        event === 'SIGNED_IN' ||
        event === 'SIGNED_OUT' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED'
      ) {
        queryClient.invalidateQueries({ queryKey: ['admin-check'] });
        queryClient.invalidateQueries({ queryKey: ['user'] });
      }
    });
    authUnsubscribe = () => subscription.unsubscribe();
  }

  return () => {
    authListenerCount -= 1;
    if (authListenerCount <= 0 && authUnsubscribe) {
      authUnsubscribe();
      authUnsubscribe = null;
      authListenerCount = 0;
    }
  };
}

export function useIsAdmin() {
  const queryClient = useQueryClient();

  useEffect(() => subscribeAuthChanges(queryClient), [queryClient]);

  const { data, isLoading, error, refetch } = useQuery<AdminCheckState>({
    queryKey: ['admin-check'],
    queryFn: async () => {
      const res = await fetch('/api/admin/check', {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!res.ok) {
        throw new Error(`Admin check failed (${res.status})`);
      }
      const serverData = await res.json();
      const isAuthenticated = Boolean(serverData?.authenticated);

      return {
        authenticated: isAuthenticated,
        isAdmin: isAuthenticated && Boolean(serverData?.isAdmin),
        userEmail: serverData?.email,
        userId: serverData?.userId,
        allowUserUploads: serverData?.allowUserUploads ?? true,
      };
    },
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });

  return {
    isAdmin: Boolean(data?.isAdmin),
    isAuthenticated: Boolean(data?.authenticated),
    userEmail: data?.userEmail,
    allowUserUploads: data?.allowUserUploads ?? true,
    isLoading,
    error,
    refetch,
  };
}
