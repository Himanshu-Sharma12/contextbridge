import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AuthSession,
  AuthUser,
  LoginPayload,
  RegisterPayload,
} from '@contextbridge/shared-types';
import { apiRequest, setUnauthorizedHandler } from '../../lib/api-client';

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  sessionNotice: string | null;
  clearSessionNotice: () => void;
  login: (payload: LoginPayload) => Promise<AuthUser>;
  register: (payload: RegisterPayload) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<AuthUser | null>(null);
  const userRef = useRef<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const handleExpiredSession = useCallback(() => {
    if (userRef.current !== null) {
      setSessionNotice('Your session expired. Please sign in again.');
    }
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(handleExpiredSession);
    return () => setUnauthorizedHandler(null);
  }, [handleExpiredSession]);

  useEffect(() => {
    let active = true;

    async function restoreSession() {
      try {
        const me = await apiRequest<AuthUser>('/auth/me', { notifyOn401: false });
        if (active) {
          setUser(me);
        }
      } catch {
        if (active) {
          setUser(null);
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    }

    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (payload: LoginPayload): Promise<AuthUser> => {
    const session = await apiRequest<AuthSession>('/auth/login', {
      method: 'POST',
      body: payload,
      notifyOn401: false,
    });
    setSessionNotice(null);
    setUser(session.user);
    return session.user;
  }, []);

  const register = useCallback(async (payload: RegisterPayload): Promise<AuthUser> => {
    const session = await apiRequest<AuthSession>('/auth/register', {
      method: 'POST',
      body: payload,
      notifyOn401: false,
    });
    setSessionNotice(null);
    setUser(session.user);
    return session.user;
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await apiRequest('/auth/logout', { method: 'POST', notifyOn401: false });
    } finally {
      setUser(null);
      setSessionNotice(null);
      queryClient.clear();
    }
  }, [queryClient]);

  const clearSessionNotice = useCallback(() => setSessionNotice(null), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      sessionNotice,
      clearSessionNotice,
      login,
      register,
      logout,
    }),
    [user, isLoading, sessionNotice, clearSessionNotice, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
