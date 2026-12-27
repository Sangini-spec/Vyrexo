"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { authFetch, setStoredGuestToken } from "@/lib/access-control/client";
import type { AccessStateSnapshot } from "@/lib/access-control/types";
import type { User, Session } from "@supabase/supabase-js";

// Local dev fallback user. Only used when Supabase env vars are absent, so the
// /app voice interface is reachable without auth during local development.
// As soon as NEXT_PUBLIC_SUPABASE_URL/ANON_KEY are set, real auth takes over.
const DEV_USER = {
  id: "dev-local-user",
  email: "dev@localhost",
  app_metadata: {},
  user_metadata: { name: "Local Dev" },
  aud: "authenticated",
  created_at: new Date().toISOString(),
} as unknown as User;

const GUEST_USER = {
  id: "guest-user",
  email: "guest@vyrexo.local",
  app_metadata: {},
  user_metadata: { name: "Guest User", full_name: "Guest Explorer" },
  aud: "authenticated",
  created_at: new Date().toISOString(),
} as unknown as User;

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  accessState: AccessStateSnapshot | null;
  isAdmin: boolean;
  canBuild: boolean;
  refreshAccessState: () => Promise<AccessStateSnapshot | null>;
  signOut: () => Promise<void>;
  continueAsGuest: () => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  loading: true,
  accessState: null,
  isAdmin: false,
  canBuild: false,
  refreshAccessState: async () => null,
  signOut: async () => {},
  continueAsGuest: () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessState, setAccessState] = useState<AccessStateSnapshot | null>(null);

  const refreshAccessState = useCallback(async (): Promise<AccessStateSnapshot | null> => {
    try {
      const res = await authFetch("/api/access/status");
      if (!res.ok) return null;
      const data = await res.json();
      if (data?.ok) {
        const snap = data as AccessStateSnapshot;
        setAccessState(snap);
        return snap;
      }
    } catch {}
    return null;
  }, []);

  const continueAsGuest = () => {
    try {
      localStorage.setItem("vyrexo_guest", "true");
    } catch {}
    setUser(GUEST_USER);
    setLoading(false);
    refreshAccessState();
  };

  useEffect(() => {
    const onProfileUpdated = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) return;
      setUser((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          user_metadata: {
            ...(prev.user_metadata || {}),
            username: detail.username ?? prev.user_metadata?.username,
            full_name: detail.fullName || prev.user_metadata?.full_name,
          },
        } as User;
      });
    };
    window.addEventListener("vyrexo-profile-updated", onProfileUpdated);
    return () => window.removeEventListener("vyrexo-profile-updated", onProfileUpdated);
  }, []);

  useEffect(() => {
    // Check if user previously chose guest mode
    try {
      if (localStorage.getItem("vyrexo_guest") === "true") {
        setUser(GUEST_USER);
        setLoading(false);
        return;
      }
    } catch {}

    // Dev fallback: no Supabase configured → log in as a local dev user so the
    // app is usable locally. (DEV_USER is always role='user', never admin.)
    if (!isSupabaseConfigured) {
      setUser(DEV_USER);
      setLoading(false);
      return;
    }

    // Get initial session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  // Fetch fresh Build Access status whenever user/session changes or window refocuses
  useEffect(() => {
    if (loading || !user) return;
    refreshAccessState();

    const onFocus = () => {
      refreshAccessState();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loading, user, session?.access_token, refreshAccessState]);

  // Auto-poll when a Build Access request is pending so approval unlocks automatically
  useEffect(() => {
    if (!accessState || accessState.buildAccessStatus !== "PENDING") return;
    const timer = setInterval(() => {
      refreshAccessState();
    }, 8000);
    return () => clearInterval(timer);
  }, [accessState?.buildAccessStatus, refreshAccessState]);

  const signOut = async () => {
    try {
      localStorage.removeItem("vyrexo_guest");
    } catch {}
    setStoredGuestToken(null);
    try {
      if (isSupabaseConfigured) {
        await supabase.auth.signOut();
      }
    } catch {}
    setUser(null);
    setSession(null);
    setAccessState(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        loading,
        accessState,
        isAdmin: Boolean(accessState?.isAdmin),
        canBuild: Boolean(accessState?.canBuild),
        refreshAccessState,
        signOut,
        continueAsGuest,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
