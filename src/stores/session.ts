/**
 * Session (auth) state. Tokens live in SecureStore; this store only tracks the
 * in-memory session. First login must be online; afterwards the refresh token
 * keeps the user signed in offline.
 */
import { create } from 'zustand';

import { setOnAuthFailure } from '@/lib/api/client';
import { AuthApi } from '@/lib/api/endpoints';
import { clearTokens, getAccessToken, getRefreshToken, setTokens } from '@/lib/api/tokens';
import { DEMO_EMAIL, demoName } from '@/lib/db/seed';
import { DEMO_OWNER, useDataStore } from '@/stores/data';
import { useSyncStore } from '@/stores/sync';

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated';

interface SessionUser {
  email: string;
  name: string;
}

interface SessionState {
  status: SessionStatus;
  user: SessionUser | null;
  hydrate: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name: string, openingSavings: number) => Promise<void>;
  loginDemo: () => Promise<void>;
  /** Signs out locally and revokes the refresh token on the server (best effort). */
  logout: () => Promise<void>;
}

export const useSessionStore = create<SessionState>((set) => {
  // Force logout when a token refresh ultimately fails.
  setOnAuthFailure(() => {
    set({ status: 'unauthenticated', user: null });
  });

  return {
    status: 'loading',
    user: null,

    hydrate: async () => {
      const token = await getAccessToken();
      if (token) {
        set({ status: 'authenticated' });
        // Awaited so the caller can act on the freshest rows (recurring catch-up does).
        await useSyncStore.getState().pull();
      } else {
        set({ status: 'unauthenticated' });
      }
    },

    login: async (email, password) => {
      const res = await AuthApi.login(email, password);
      await setTokens(res.accessToken, res.refreshToken);
      const name = res.user.name ?? email;
      // Point local storage at this account (wipes leftover demo/other-user data).
      useDataStore.getState().prepareForUser(res.user.email, {
        email: res.user.email,
        name,
        openingSavings: res.user.openingSavings ?? 0,
      });
      set({ status: 'authenticated', user: { email: res.user.email, name } });
      useSyncStore.getState().pull();
    },

    register: async (email, password, name, openingSavings) => {
      const res = await AuthApi.register({ email, password, name, openingSavings });
      await setTokens(res.accessToken, res.refreshToken);
      useDataStore
        .getState()
        .prepareForUser(res.user.email, { email: res.user.email, name: res.user.name ?? name, openingSavings });
      set({ status: 'authenticated', user: { email: res.user.email, name: res.user.name ?? name } });
      useSyncStore.getState().pull();
    },

    /** Offline demo entry — loads the demo dataset, no backend required. */
    loginDemo: async () => {
      await setTokens('demo-access-token', 'demo-refresh-token');
      useDataStore.getState().seedDemo();
      set({ status: 'authenticated', user: { email: DEMO_EMAIL, name: demoName() } });
    },

    logout: async () => {
      if (useDataStore.getState().ownerEmail !== DEMO_OWNER) {
        // Revoke the refresh token server-side. Offline this fails fast and the local sign-out still happens.
        const refreshToken = await getRefreshToken();
        if (refreshToken) await AuthApi.logout(refreshToken).catch(() => undefined);
      }
      await clearTokens();
      set({ status: 'unauthenticated', user: null });
    },
  };
});
