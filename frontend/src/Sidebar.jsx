import React, { useState } from 'react';
import UserMenu from './auth/UserMenu';
import { BookMarked, FileText, FolderTree, Cpu, Boxes, BookOpenCheck, Home, ArrowDownToLine, LayoutPanelTop, Workflow, HelpCircle } from 'lucide-react';

// Brand, theme toggle and the menu (collapse) button live in TitleBar.jsx.

// ids index into App.jsx's STEPS array — keep the two in sync.
const STEPS_CONFIG = [
  { id: 0, label: 'Projects', icon: null, component: Home },
  { id: 1, label: 'IO Import', icon: null, component: FileText },
  { id: 2, label: 'EPH/EM Import', icon: null, component: LayoutPanelTop },
  { id: 3, label: 'Library', icon: null, component: BookMarked },
  { id: 4, label: 'Unit Types', icon: null, component: Boxes },
  { id: 5, label: 'Hierarchy', icon: null, component: FolderTree },
  { id: 6, label: 'Instances', icon: null, component: BookOpenCheck },
  { id: 7, label: 'HW Config', icon: null, component: Cpu },
  { id: 8, label: 'Generate', icon: null, component: ArrowDownToLine },
  { id: 9, label: 'SFC', icon: null, component: Workflow },
];

export default function Sidebar({ activeStep, onStepChange, libStatus, projectName, instanceCount = 0,
                                  expanded: expandedProp, onExpandedChange }) {
  // Controlled by the title bar's menu button when props are given.
  const [expandedLocal, setExpandedLocal] = useState(true);
  const expanded = expandedProp ?? expandedLocal;
  const setExpanded = onExpandedChange ?? setExpandedLocal;

  return (
    <>
      {/* Sidebar Panel - shown when expanded */}
      {expanded && (
        <div className="sidebar-panel-expanded">
          <div
            title={projectName || 'No project selected'}
            style={{
              padding: '0.5rem 1rem',
              borderBottom: '1px solid var(--sx-border)',
              fontSize: '0.8125rem',
              fontWeight: 500,
              color: projectName ? 'var(--sx-green-strong)' : 'var(--sx-text-disabled)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {projectName || 'No project selected'}
          </div>

          {/* Navigation list */}
          <nav className="sidebar-nav">
            {STEPS_CONFIG.map(step => (
              <button
                key={step.id}
                onClick={() => onStepChange(step.id)}
                className={`sidebar-nav-item ${activeStep === step.id ? 'active' : ''}`}
              >
                {step.component ? (
                  <step.component size={18} style={{ flexShrink: 0 }} />
                ) : (
                  <i className={`ti ${step.icon}`} style={{ fontSize: 14 }} />
                )}
                <span style={{ flex: 1, textAlign: 'left' }}>{step.label}</span>
              </button>
            ))}
          </nav>

          {/* Summary Section - always visible below nav */}
          <div style={{
            padding: '1rem',
            borderTop: '1px solid var(--sx-border)',
            backgroundColor: 'var(--sx-surface-2)',
            marginTop: 'auto',
            fontSize: '0.875rem'
          }}>
            {projectName ? (
              <div style={{ marginBottom: '0.75rem' }}>
                <div className="sidebar-kicker">Project</div>
                <div style={{ color: 'var(--sx-petrol-strong)', fontWeight: 500, wordBreak: 'break-word' }}>{projectName}</div>
              </div>
            ) : (
              <div style={{ marginBottom: '0.75rem', color: 'var(--sx-text-disabled)' }}>
                <div className="sidebar-kicker">Project</div>
                <div>—</div>
              </div>
            )}
            <div style={{ marginBottom: '0.75rem' }}>
              <div className="sidebar-kicker">Library</div>
              {libStatus && (libStatus.cm_count > 0 || libStatus.em_count > 0 || libStatus.eph_count > 0) ? (
                <div style={{ color: 'var(--sx-petrol-strong)', fontWeight: 400 }}>
                  <div>CM: {libStatus.cm_count || 0}</div>
                  <div>EM: {libStatus.em_count || 0}</div>
                  <div>EPH: {libStatus.eph_count || 0}</div>
                </div>
              ) : (
                <div style={{ color: 'var(--sx-text-disabled)' }}>—</div>
              )}
            </div>
            <div>
              <div className="sidebar-kicker">Instances</div>
              <div style={{ color: 'var(--sx-petrol-strong)', fontWeight: 500 }}>{instanceCount}</div>
            </div>
          </div>
          <div style={{ padding: '0 1rem 1rem 1rem', borderTop: '1px solid var(--sx-border)', display: 'flex', gap: '0.75rem' }}>
            <a
              href="http://localhost:3001/docs/"
              target="_blank"
              rel="noopener noreferrer"
              className="sidebar-nav-item"
              style={{ gap: '0.5rem', justifyContent: 'flex-start', width: '100%', marginBottom: 0 }}
              title="User Guide"
            >
              <HelpCircle size={18} style={{ flexShrink: 0 }} />
              <span>Help</span>
            </a>
          </div>
          <UserMenu />
        </div>
      )}

      {/* Icon Rail - shown only when collapsed */}
      {!expanded && (
        <div style={{ position: 'relative' }}>
          <div className="sidebar-rail">
            {STEPS_CONFIG.map(step => (
              <button
                key={step.id}
                onClick={() => onStepChange(step.id)}
                className={`sidebar-rail-item ${activeStep === step.id ? 'active' : ''}`}
                title={step.label}
                aria-label={step.label}
              >
                {step.component ? (
                  <step.component size={20} />
                ) : (
                  <i className={`ti ${step.icon}`} />
                )}
              </button>
            ))}

            <div style={{ flex: 1 }} />

            {/* Help link */}
            <a
              href="http://localhost:3001/docs/"
              target="_blank"
              rel="noopener noreferrer"
              className="sidebar-rail-item"
              title="User Guide"
              style={{ marginBottom: '0.5rem' }}
            >
              <HelpCircle size={20} />
            </a>

            <UserMenu compact />

            {/* Progress indicator */}
            {libStatus?.cm_count > 0 && (
              <div
                style={{
                  width: '2.75rem',
                  height: '2.75rem',
                  borderRadius: 2,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  color: 'var(--sx-green)',
                  background: 'var(--color-background-secondary)',
                  marginBottom: '1rem',
                  cursor: 'default',
                }}
                title={`${libStatus.cm_count} types loaded`}
              >
                {libStatus.cm_count}
              </div>
            )}
          </div>

          {/* Notch handle sticking from right edge */}
          <button
            className="sidebar-notch-handle"
            onClick={() => setExpanded(true)}
            title="Expand sidebar"
            aria-label="Expand sidebar"
          >
            <i className="ti ti-chevron-right" />
          </button>
        </div>
      )}
    </>
  );
}
