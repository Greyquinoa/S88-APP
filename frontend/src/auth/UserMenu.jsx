import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, KeyRound, LogOut, ShieldCheck, User } from 'lucide-react';
import { useAuth } from './AuthContext';

// Title bar account menu: trigger shows the user, popover has identity,
// administration (admins), change password and sign out.
export default function UserMenu() {
  const { user, logout, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!user) return null;
  const TriggerIcon = isAdmin ? ShieldCheck : User;
  const go = (path) => { setOpen(false); navigate(path); };

  return (
    <div className="um-root" ref={rootRef}>
      <button
        className="um-trigger"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={user.email}
      >
        <TriggerIcon size={14} />
        <span className="um-trigger-label">{isAdmin ? 'Admin' : (user.displayName || user.email)}</span>
        <ChevronDown size={12} className="um-chevron" />
      </button>

      {open && (
        <div className="um-popover" role="menu">
          <div className="um-id">
            <div className="um-name">{user.displayName || user.email}</div>
            {user.displayName && <div className="um-email">{user.email}</div>}
            <span className="um-role">{String(user.role || '').toLowerCase()}</span>
          </div>
          {isAdmin && (
            <button className="um-item" role="menuitem" onClick={() => go('/admin')}>
              <ShieldCheck size={16} /> Administration
            </button>
          )}
          <button className="um-item" role="menuitem" onClick={() => go('/change-password')}>
            <KeyRound size={16} /> Change password
          </button>
          <button className="um-item" role="menuitem" onClick={() => { setOpen(false); logout(); }}>
            <LogOut size={16} /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
