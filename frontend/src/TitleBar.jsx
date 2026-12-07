import React from 'react';
import { Menu, Moon, Sun, HelpCircle, ShieldCheck, User, FolderOpen } from 'lucide-react';
import { useColorSchema } from './hooks/useColorSchema';
import { useAuth } from './auth/AuthContext';

// Set to link the brand back to the landing page; renders as plain text when unset.
const HOME_URL = import.meta.env.VITE_HOME_URL;
const HELP_URL = 'http://localhost:3001/docs/';

// Full-width Siemens application header: menu toggle, wordmark, app name on the
// left; project, user, theme toggle and help on the right.
export default function TitleBar({ sidebarExpanded, onToggleSidebar, projectName }) {
  const { colorSchema, toggleColorSchema } = useColorSchema();
  const { user, isAdmin } = useAuth();
  const schemaLabel = colorSchema === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  const SchemaIcon = colorSchema === 'dark' ? Sun : Moon;
  const UserIcon = isAdmin ? ShieldCheck : User;

  const brand = (
    <>
      <span className="titlebar-wordmark">SIEMENS</span>
      <span className="titlebar-divider" aria-hidden="true" />
      <span className="titlebar-appname">S88X</span>
    </>
  );

  return (
    <header className="titlebar">
      <button
        className="titlebar-icon-btn"
        onClick={onToggleSidebar}
        title={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
        aria-label={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
        aria-expanded={sidebarExpanded}
      >
        <Menu size={18} />
      </button>

      {HOME_URL ? (
        <a href={HOME_URL} className="titlebar-brand" title="Back to home">{brand}</a>
      ) : (
        <div className="titlebar-brand">{brand}</div>
      )}

      <div className="titlebar-spacer" />

      {projectName && (
        <div className="titlebar-item" title={`Project: ${projectName}`}>
          <FolderOpen size={14} />
          <span className="titlebar-item-label">Project</span>
          <span className="titlebar-chip">{projectName}</span>
        </div>
      )}

      {user && (
        <div className="titlebar-item" title={user.email}>
          <UserIcon size={14} />
          <span>{isAdmin ? 'Admin' : (user.displayName || user.email)}</span>
        </div>
      )}

      <button
        className="titlebar-icon-btn"
        onClick={toggleColorSchema}
        title={schemaLabel}
        aria-label={schemaLabel}
      >
        <SchemaIcon size={16} />
      </button>

      <a
        className="titlebar-icon-btn"
        href={HELP_URL}
        target="_blank"
        rel="noopener noreferrer"
        title="User Guide"
        aria-label="User Guide"
      >
        <HelpCircle size={16} />
      </a>
    </header>
  );
}
