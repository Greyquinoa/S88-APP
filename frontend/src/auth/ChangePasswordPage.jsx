import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson } from './authFetch';
import './auth.css';

// Reachable any time from the user menu — never forced.
export default function ChangePasswordPage() {
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (next !== again) { setError('The new passwords do not match.'); return; }
    setPending(true);
    try {
      await apiJson('POST', '/auth/change-password', { currentPassword: current, newPassword: next });
      setDone(true); setCurrent(''); setNext(''); setAgain('');
    } catch (err) { setError(err.message); }
    finally { setPending(false); }
  }

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <h1 className="auth-title" style={{ fontSize: 22 }}>Change password</h1>
        <p className="auth-muted">At least 3 characters.</p>
        {done && <div className="auth-notice" role="status">Password changed. Your other sessions were signed out.</div>}
        {error && <div className="auth-error" role="alert">{error}</div>}
        <label className="auth-label" htmlFor="cur">Current password</label>
        <input id="cur" type="password" className="auth-input" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        <label className="auth-label" htmlFor="new">New password</label>
        <input id="new" type="password" className="auth-input" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={3} required />
        <label className="auth-label" htmlFor="again">Repeat new password</label>
        <input id="again" type="password" className="auth-input" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
        <div className="auth-row">
          <button type="button" className="auth-btn" onClick={() => navigate('/')}>Back</button>
          <button type="submit" className="auth-btn primary" disabled={pending || !current || !next || !again}>
            {pending ? 'Saving…' : 'Change password'}
          </button>
        </div>
      </form>
    </div>
  );
}
