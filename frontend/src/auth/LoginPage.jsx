import React, { useState } from 'react';
import { useAuth } from './AuthContext';
import './auth.css';

export default function LoginPage() {
  const { login, notice } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (pending) return;
    setPending(true); setError('');
    try { await login(email, password); }
    catch (err) {
      // The server sends one generic message for every failure; 429 = throttled.
      setError(err.status === 429 ? 'Too many attempts. Please wait and try again.' : 'Invalid email or password.');
      setPassword('');
    } finally { setPending(false); }
  }

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit} autoComplete="on">
        <h1 className="auth-title">S88X</h1>
        <p className="auth-muted">Sign in to continue</p>
        {notice && <div className="auth-notice" role="status">{notice}</div>}
        {error && <div className="auth-error" role="alert">{error}</div>}
        <label className="auth-label" htmlFor="email">Email or username</label>
        <input id="email" name="email" type="text" className="auth-input" value={email}
               onChange={(e) => setEmail(e.target.value)} autoComplete="username" autoFocus required />
        <label className="auth-label" htmlFor="password">Password</label>
        <input id="password" name="password" type="password" className="auth-input" value={password}
               onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        <button type="submit" className="auth-btn primary" disabled={pending || !email || !password}>
          {pending ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="auth-hint">Accounts are created by an administrator.</p>
      </form>
    </div>
  );
}
