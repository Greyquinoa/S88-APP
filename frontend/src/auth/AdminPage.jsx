import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Copy } from 'lucide-react';
import { apiJson } from './authFetch';
import { useAuth } from './AuthContext';
import './auth.css';

const fmt = (d) => (d ? new Date(d).toLocaleString() : '—');

function Modal({ title, onClose, children }) {
  return (
    <div className="auth-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="auth-card auth-modal" role="dialog" aria-label={title}>
        <h2 className="auth-title" style={{ fontSize: 18 }}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

// ── Users ───────────────────────────────────────────────────────────────────
function UsersTab() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null);   // {type:'create'} | {type:'reset', user}

  const load = useCallback(() => apiJson('GET', '/admin/users').then(setUsers).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  async function patch(u, body) {
    setError('');
    try { await apiJson('PATCH', `/admin/users/${u.id}`, body); await load(); }
    catch (e) { setError(e.message); }
  }

  return (
    <>
      {error && <div className="auth-error" role="alert">{error}</div>}
      <div className="auth-toolbar"><button className="auth-btn primary" onClick={() => setDialog({ type: 'create' })}>Create user</button></div>
      <div className="auth-table-wrap">
        <table className="auth-table">
          <thead><tr><th>Login</th><th>Name</th><th>Role</th><th>Status</th><th>Last login</th><th /></tr></thead>
          <tbody>
            {users.map((u) => {
              const locked = u.locked_until && new Date(u.locked_until) > new Date();
              const self = u.id === me.id;
              return (
                <tr key={u.id}>
                  <td>{u.email}</td><td>{u.display_name || '—'}</td>
                  <td>
                    <select value={u.role} disabled={self} onChange={(e) => patch(u, { role: e.target.value })} aria-label={`Role of ${u.email}`}>
                      <option value="user">user</option><option value="admin">admin</option>
                    </select>
                  </td>
                  <td>{u.is_active ? (locked ? 'Locked' : 'Active') : 'Disabled'}</td>
                  <td>{fmt(u.last_login_at)}</td>
                  <td className="auth-actions">
                    {u.role !== 'admin' && <button className="auth-btn small" onClick={() => setDialog({ type: 'projects', user: u })}>Projects</button>}
                    {!self && <button className="auth-btn small" onClick={() => patch(u, { isActive: !u.is_active })}>{u.is_active ? 'Disable' : 'Enable'}</button>}
                    {locked && <button className="auth-btn small" onClick={() => patch(u, { unlock: true })}>Unlock</button>}
                    {!self && <button className="auth-btn small" onClick={() => setDialog({ type: 'reset', user: u })}>Reset password</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {dialog?.type === 'create' && <CreateUserDialog onClose={() => { setDialog(null); load(); }} />}
      {dialog?.type === 'projects' && <UserProjectsDialog user={dialog.user} onClose={() => setDialog(null)} />}
      {dialog?.type === 'reset' && <ResetPasswordDialog user={dialog.user} onClose={() => setDialog(null)} />}
    </>
  );
}

function UserProjectsDialog({ user, onClose }) {
  const [rows, setRows] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    apiJson('GET', `/admin/users/${user.id}/projects`)
      .then((r) => { setRows(r); setPicked(new Set(r.filter((x) => x.is_member).map((x) => x.id))); })
      .catch((e) => setError(e.message));
  }, [user.id]);
  const toggle = (id) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const shown = (rows || []).filter((r) => r.name.toLowerCase().includes(filter.toLowerCase()));
  async function save() {
    setSaving(true); setError('');
    try { await apiJson('PUT', `/admin/users/${user.id}/projects`, { projectIds: [...picked] }); onClose(); }
    catch (e) { setError(e.message); setSaving(false); }
  }
  return (
    <Modal title={`Project access — ${user.email}`} onClose={onClose}>
      {error && <div className="auth-error" role="alert">{error}</div>}
      <p className="auth-muted">The user sees only the ticked projects. Several users can share the same project.</p>
      <input className="auth-input" placeholder="Filter projects" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div style={{ maxHeight: 320, overflow: 'auto', margin: '8px 0' }}>
        {!rows && !error && <div className="auth-muted">Loading…</div>}
        {shown.map((r) => (
          <label key={r.id} className="auth-check" style={{ margin: '6px 0' }}>
            <input type="checkbox" checked={r.is_owner || picked.has(r.id)} disabled={r.is_owner} onChange={() => toggle(r.id)} />
            {r.name}{r.is_owner && <span className="auth-muted" style={{ margin: 0 }}> (owner — change under All projects)</span>}
          </label>
        ))}
        {rows && !shown.length && <div className="auth-muted">No projects.</div>}
      </div>
      <div className="auth-row">
        <button className="auth-btn" onClick={onClose}>Cancel</button>
        <button className="auth-btn primary" onClick={save} disabled={!rows || saving}>Save</button>
      </div>
    </Modal>
  );
}

function SecretOnce({ label, value }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <div className="auth-notice">{label}</div>
      <div className="auth-secret">
        <code>{value}</code>
        <button type="button" className="auth-btn small" onClick={() => { navigator.clipboard?.writeText(value); setCopied(true); }}>
          <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <div className="auth-error" style={{ marginTop: 8 }}>This password will not be shown again. Hand it to the user securely.</div>
    </>
  );
}

function CreateUserDialog({ onClose }) {
  const [form, setForm] = useState({ email: '', displayName: '', role: 'user', password: '' });
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault(); setError('');
    try {
      const body = { email: form.email, displayName: form.displayName, role: form.role };
      if (form.password) body.password = form.password;
      setResult(await apiJson('POST', '/admin/users', body));
    } catch (err) { setError(err.message); }
  }
  return (
    <Modal title="Create user" onClose={onClose}>
      {result ? (
        <>
          <div className="auth-notice">User {result.user.email} created.</div>
          {result.generatedPassword && <SecretOnce label="Generated password:" value={result.generatedPassword} />}
          <div className="auth-row"><button className="auth-btn primary" onClick={onClose}>Done</button></div>
        </>
      ) : (
        <form onSubmit={submit}>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <label className="auth-label">Login (email or username)</label>
          <input className="auth-input" type="text" value={form.email} onChange={set('email')} required autoFocus />
          <label className="auth-label">Display name (optional)</label>
          <input className="auth-input" value={form.displayName} onChange={set('displayName')} />
          <label className="auth-label">Role</label>
          <select className="auth-input" value={form.role} onChange={set('role')}><option value="user">user</option><option value="admin">admin</option></select>
          <label className="auth-label">Password (leave empty to generate one)</label>
          <input className="auth-input" type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
          <div className="auth-row"><button type="button" className="auth-btn" onClick={onClose}>Cancel</button><button className="auth-btn primary">Create</button></div>
        </form>
      )}
    </Modal>
  );
}

function ResetPasswordDialog({ user, onClose }) {
  const [adminPassword, setAdminPassword] = useState('');
  const [manual, setManual] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  async function submit(e) {
    e.preventDefault(); setError('');
    try {
      const body = { adminPassword };
      if (manual && newPassword) body.newPassword = newPassword;
      setResult(await apiJson('POST', `/admin/users/${user.id}/reset-password`, body));
      setAdminPassword(''); setNewPassword('');
    } catch (err) { setError(err.message); }
  }
  return (
    <Modal title={`Reset password — ${user.email}`} onClose={onClose}>
      {result ? (
        <>
          <div className="auth-notice">Password reset. All of this user's sessions were signed out.</div>
          <SecretOnce label={result.generated ? 'Generated password:' : 'New password:'} value={result.password} />
          <div className="auth-row"><button className="auth-btn primary" onClick={onClose}>Done</button></div>
        </>
      ) : (
        <form onSubmit={submit}>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <p className="auth-muted">Existing passwords cannot be viewed — only replaced. The user's current sessions end immediately.</p>
          <label className="auth-label">Your own password (confirmation)</label>
          <input className="auth-input" type="password" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} autoComplete="current-password" required autoFocus />
          <label className="auth-check"><input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} /> Type the new password myself (otherwise one is generated)</label>
          {manual && <input className="auth-input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" minLength={3} placeholder="New password (min 12 characters)" />}
          <div className="auth-row"><button type="button" className="auth-btn" onClick={onClose}>Cancel</button><button className="auth-btn primary" disabled={!adminPassword}>Reset password</button></div>
        </form>
      )}
    </Modal>
  );
}

// ── Projects ────────────────────────────────────────────────────────────────
function ProjectsTab() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState([]);
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { const [p, u] = await Promise.all([apiJson('GET', '/admin/projects'), apiJson('GET', '/admin/users')]); setProjects(p); setUsers(u); }
    catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function act(fn) { setError(''); try { await fn(); await load(); } catch (e) { setError(e.message); } }

  return (
    <>
      {error && <div className="auth-error" role="alert">{error}</div>}
      <div className="auth-table-wrap">
        <table className="auth-table">
          <thead><tr><th>Name</th><th>Owner</th><th>Also shared with</th><th>Created</th><th>Updated</th><th>Imports</th><th /></tr></thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id} className={p.deleted_at ? 'auth-deleted' : ''}>
                <td>{p.name}{p.deleted_at && <span className="auth-tag">deleted {fmt(p.deleted_at)}</span>}</td>
                <td>
                  <select value={p.owner_id || ''} aria-label={`Owner of ${p.name}`}
                          onChange={(e) => e.target.value && act(() => apiJson('PATCH', `/admin/projects/${p.id}`, { ownerId: e.target.value }))}>
                    {!p.owner_id && <option value="">(unassigned)</option>}
                    {users.filter((u) => u.is_active || u.id === p.owner_id).map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}
                  </select>
                </td>
                <td>{(p.members || []).filter((m) => m !== p.owner_email).join(', ') || '—'}</td>
                <td>{fmt(p.created_at)}</td><td>{fmt(p.updated_at)}</td><td>{p.import_count}</td>
                <td className="auth-actions">
                  {p.deleted_at
                    ? <button className="auth-btn small" onClick={() => act(() => apiJson('POST', `/admin/projects/${p.id}/restore`, {}))}>Restore</button>
                    : <>
                        <button className="auth-btn small" onClick={() => navigate(`/projects?open=${p.id}`)}>Open</button>
                        <button className="auth-btn small danger" onClick={() => {
                          if (window.confirm(`Delete project "${p.name}" (owner: ${p.owner_email || 'unassigned'})?\nIt can be restored for ${30} days.`)) act(() => apiJson('DELETE', `/projects/${p.id}`));
                        }}>Delete</button>
                      </>}
                </td>
              </tr>
            ))}
            {!projects.length && <tr><td colSpan={7} className="auth-muted">No projects.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ── Audit log ───────────────────────────────────────────────────────────────
function AuditTab() {
  const [filters, setFilters] = useState({ actor: '', action: '', from: '', to: '' });
  const [page, setPage] = useState(0);
  const [data, setData] = useState({ total: 0, rows: [] });
  const [error, setError] = useState('');
  const LIMIT = 50;

  const load = useCallback(async () => {
    const q = new URLSearchParams({ limit: LIMIT, offset: page * LIMIT });
    for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
    try { setData(await apiJson('GET', `/admin/audit-log?${q}`)); setError(''); } catch (e) { setError(e.message); }
  }, [filters, page]);
  useEffect(() => { load(); }, [load]);
  const set = (k) => (e) => { setPage(0); setFilters({ ...filters, [k]: e.target.value }); };

  return (
    <>
      {error && <div className="auth-error" role="alert">{error}</div>}
      <div className="auth-toolbar">
        <input className="auth-input inline" placeholder="User login" value={filters.actor} onChange={set('actor')} />
        <input className="auth-input inline" placeholder="Action (e.g. auth.login)" value={filters.action} onChange={set('action')} />
        <input className="auth-input inline" type="date" value={filters.from} onChange={set('from')} aria-label="From" />
        <input className="auth-input inline" type="date" value={filters.to} onChange={set('to')} aria-label="To" />
      </div>
      <div className="auth-table-wrap">
        <table className="auth-table">
          <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Target</th><th>Result</th><th>IP</th><th>Details</th></tr></thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={`${r.id}-${r.at}`}>
                <td>{fmt(r.at)}</td><td>{r.actor_email || '—'}</td><td>{r.action}</td>
                <td>{r.target_type ? `${r.target_type} ${r.target_id ?? ''}` : '—'}</td>
                <td className={r.outcome === 'failure' ? 'auth-fail' : ''}>{r.outcome}</td>
                <td>{r.ip || '—'}</td>
                <td className="auth-details">{r.details ? JSON.stringify(r.details) : ''}</td>
              </tr>
            ))}
            {!data.rows.length && <tr><td colSpan={7} className="auth-muted">No events.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="auth-toolbar">
        <button className="auth-btn small" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <span className="auth-muted">{data.total ? `${page * LIMIT + 1}–${Math.min((page + 1) * LIMIT, data.total)} of ${data.total}` : '0'}</span>
        <button className="auth-btn small" disabled={(page + 1) * LIMIT >= data.total} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </>
  );
}

export default function AdminPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState('users');
  return (
    <div className="auth-admin">
      <div className="auth-admin-head">
        <h1 className="auth-title" style={{ fontSize: 22, margin: 0 }}>Administration</h1>
        <button className="auth-btn" onClick={() => navigate('/')}>Back to app</button>
      </div>
      <div className="auth-tabs" role="tablist">
        {[['users', 'Users'], ['projects', 'All projects'], ['audit', 'Audit log']].map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`auth-tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === 'users' && <UsersTab />}
      {tab === 'projects' && <ProjectsTab />}
      {tab === 'audit' && <AuditTab />}
    </div>
  );
}
