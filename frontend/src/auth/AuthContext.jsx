import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { apiJson, installAuthFetch, setCsrfToken, setUnauthorizedHandler } from './authFetch';
import LoginPage from './LoginPage';
import ChangePasswordPage from './ChangePasswordPage';
import AdminPage from './AdminPage';

installAuthFetch();

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);   // first GET /auth/me in flight
  const [notice, setNotice] = useState('');

  const apply = useCallback((data) => {
    setCsrfToken(data?.csrfToken);
    setUser(data?.user || null);
  }, []);

  // Who am I? (No tokens are stored client-side; the HttpOnly cookie is the session.)
  useEffect(() => {
    apiJson('GET', '/auth/me').then(apply).catch(() => apply(null)).finally(() => setLoading(false));
  }, [apply]);

  // Any 401 after login = expired/revoked session → back to login with a notice.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken('');
      setUser((u) => { if (u) setNotice('Your session has expired. Please sign in again.'); return null; });
    });
  }, []);

  const login = useCallback(async (email, password) => {
    const data = await apiJson('POST', '/auth/login', { email, password });
    setNotice('');
    apply(data);
  }, [apply]);

  const logout = useCallback(async () => {
    try { await apiJson('POST', '/auth/logout', {}); } catch { /* already gone */ }
    setCsrfToken('');
    setUser(null);
    setNotice('');
  }, []);

  const value = useMemo(() => ({ user, loading, notice, login, logout, isAdmin: user?.role === 'admin' }),
    [user, loading, notice, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// Route guard (UX only — the server enforces everything). Unauthenticated users see
// the login page in place, so they land back on the page they asked for after signing in.
export function AuthGate({ children }) {
  const { user, loading, isAdmin } = useAuth();
  if (loading) return <div className="auth-screen"><div className="auth-muted">Loading…</div></div>;
  if (!user) return <LoginPage />;
  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route path="/change-password" element={<ChangePasswordPage />} />
      <Route path="/admin/*" element={isAdmin ? <AdminPage /> : <Navigate to="/" replace />} />
      <Route path="*" element={children} />
    </Routes>
  );
}
