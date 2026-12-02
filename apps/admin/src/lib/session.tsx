"use client";
/**
 * Operator session for the console pages: loads /auth/me (identity, permissions, CSRF token), keeps it in React
 * state only, and sends the operator back to sign-in when the server says the session is gone (idle 15 min,
 * absolute 8 h, logout, revocation, or a credential reset).
 */
import { usePathname, useRouter } from "next/navigation";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { platformApi, setCsrf, setUnauthenticatedHandler } from "./api";

export interface Operator {
  id: string;
  email: string;
  displayName: string;
  role: "super_admin" | "operations_admin" | "support";
}
interface Me {
  operator: Operator;
  permissions: string[];
  reauthValidUntil: string | null;
  csrfToken: string;
}
interface SessionValue {
  operator: Operator;
  can: (permission: string) => boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession outside SessionProvider");
  return value;
}

export function SessionProvider({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);

  const toLogin = useCallback(
    (reason: "expired" | "signed_out") => {
      setCsrf(null);
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      router.replace(`/login?reason=${reason}&next=${next}`);
    },
    [router],
  );

  const refresh = useCallback(async () => {
    const data = await platformApi.get<Me>("/auth/me");
    setCsrf(data.csrfToken);
    setMe(data);
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      toLogin("expired");
    });
    refresh().catch(() => {
      toLogin("expired");
    });
  }, [refresh, toLogin, pathname]);

  const value = useMemo<SessionValue | null>(
    () =>
      me && {
        operator: me.operator,
        can: (permission) => me.permissions.includes(permission),
        refresh,
        signOut: async () => {
          await platformApi.send("POST", "/auth/logout").catch(() => undefined);
          setMe(null);
          toLogin("signed_out");
        },
      },
    [me, refresh, toLogin],
  );
  if (!value) return fallback;
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
