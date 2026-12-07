import React, { useEffect, useState } from 'react';
import { apiJson } from './authFetch';
import { useAuth } from './AuthContext';

// Shown to an admin whenever the open project belongs to someone else.
export default function OwnerBanner({ projectId }) {
  const { user, isAdmin } = useAuth();
  const [owner, setOwner] = useState(null);

  useEffect(() => {
    setOwner(null);
    if (!isAdmin || !projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const p = await apiJson('GET', `/projects/${projectId}`);
        if (!p.owner_id || p.owner_id === user.id) return;
        const users = await apiJson('GET', '/admin/users');
        const o = users.find((u) => u.id === p.owner_id);
        if (!cancelled) setOwner(o ? (o.display_name || o.email) : 'another user');
      } catch { /* banner is informational */ }
    })();
    return () => { cancelled = true; };
  }, [projectId, isAdmin, user?.id]);

  if (!owner) return null;
  return (
    <div role="status" style={{ background: 'var(--sx-yellow-bg)', color: 'var(--sx-orange-strong)', borderBottom: '1px solid var(--sx-yellow)',
                                padding: '8px 16px', fontSize: 13, fontWeight: 500 }}>
      You are working in <strong>{owner}</strong>'s project. Your changes are recorded in the audit log.
    </div>
  );
}
