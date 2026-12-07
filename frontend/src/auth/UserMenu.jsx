import React from 'react';
import { useNavigate } from 'react-router-dom';
import { KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from './AuthContext';

// Compact account block for the sidebar: who am I, change password, admin area, sign out.
export default function UserMenu({ compact = false }) {
  const { user, logout, isAdmin } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;
  const btn = { display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '6px 8px', border: 'none',
                background: 'transparent', color: 'inherit', cursor: 'pointer', borderRadius: 4, fontSize: 13, textAlign: 'left' };

  if (compact) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
        {isAdmin && <button style={{ ...btn, justifyContent: 'center' }} title="Administration" aria-label="Administration" onClick={() => navigate('/admin')}><ShieldCheck size={18} /></button>}
        <button style={{ ...btn, justifyContent: 'center' }} title="Change password" aria-label="Change password" onClick={() => navigate('/change-password')}><KeyRound size={18} /></button>
        <button style={{ ...btn, justifyContent: 'center' }} title={`Sign out (${user.email})`} aria-label="Sign out" onClick={logout}><LogOut size={18} /></button>
      </div>
    );
  }
  return (
    <div style={{ padding: '0.75rem 1rem', borderTop: '1px solid var(--sx-border)' }}>
      <div style={{ fontSize: 12, color: 'var(--sx-text-secondary)', marginBottom: 6, wordBreak: 'break-all' }}>
        <div style={{ fontWeight: 600, color: 'var(--sx-petrol-strong)' }}>{user.displayName || user.email}</div>
        {user.displayName && <div>{user.email}</div>}
        <div style={{ textTransform: 'uppercase', letterSpacing: '0.5px', fontSize: 10 }}>{user.role}</div>
      </div>
      {isAdmin && <button style={btn} onClick={() => navigate('/admin')}><ShieldCheck size={16} /> Administration</button>}
      <button style={btn} onClick={() => navigate('/change-password')}><KeyRound size={16} /> Change password</button>
      <button style={btn} onClick={logout}><LogOut size={16} /> Sign out</button>
    </div>
  );
}
