import { useState } from 'react';

const modalOverlayStyle = {
  position: 'fixed',
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  background: 'rgba(0, 0, 40, 0.5)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 1000,
};

const modalContentStyle = {
  background: 'var(--sx-surface)',
  borderRadius: 4,
  boxShadow: '0 20px 25px -5px rgba(0, 0, 40, 0.1)',
  width: '90%',
  maxWidth: 800,
  maxHeight: '90vh',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

const modalHeaderStyle = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '16px 20px',
  borderBottom: '1px solid rgb(var(--sx-ink) / 0.1)',
  flexShrink: 0,
};

const modalBodyStyle = {
  padding: '16px 20px',
  overflowY: 'auto',
  flex: 1,
};

const tabStyle = {
  padding: '6px 12px',
  borderRadius: 4,
  fontSize: 13,
  fontWeight: 500,
  border: 'none',
  cursor: 'pointer',
  background: 'transparent',
  color: 'var(--color-text-secondary)',
  marginRight: 8,
};

const activeTabStyle = {
  ...tabStyle,
  background: 'var(--color-accent)',
  color: 'var(--sx-on-color)',
};

// Mirrors PCS7's "Actions (technological) - <name>" tree grid: Action / Data
// type / Interconnection columns, with the action name as the root row and
// the resolved block program rendered beneath it, indented one level per nesting depth.
//
// Collapsed by default to keep modal readable when chain has many pre-actions.
function ActionTable({ action }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div style={{ marginBottom: 8, border: '1px solid rgb(var(--sx-ink) / 0.1)', borderRadius: 4, overflow: 'hidden' }}>
      <button onClick={() => setExpanded(e => !e)} style={{
        width: '100%', display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px',
        fontSize: 12, fontWeight: 500, background: 'var(--sx-surface-2)', border: 'none', cursor: 'pointer',
        textAlign: 'left', color: 'var(--color-text-primary)',
      }}>
        <span style={{
          display: 'inline-block', transition: 'transform 0.1s ease',
          transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)', fontSize: 10,
        }}>▶</span>
        {action.name}
      </button>
      {expanded && (
        <>
          <div style={{
            display: 'grid', gridTemplateColumns: '1.4fr 1fr 1.2fr', fontSize: 10, fontWeight: 600,
            textTransform: 'uppercase', color: 'var(--color-text-secondary)', padding: '4px 8px',
            borderTop: '1px solid rgb(var(--sx-ink) / 0.06)',
          }}>
            <span>Action</span><span>Data type</span><span>Interconnection</span>
          </div>
          {action.tree ? <ActionBlockRows block={action.tree} depth={0} /> : (
            <div style={{ padding: '3px 8px 6px 16px', fontSize: 11, color: 'var(--color-text-secondary)' }}>
              (no command data)
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ActionBlockRows({ block, depth }) {
  const indent = 8 + depth * 8;
  return (
    <>
      <div style={{
        padding: `2px 8px 2px ${indent}px`, fontSize: 11, color: 'var(--color-text-secondary)',
        borderTop: '1px solid rgb(var(--sx-ink) / 0.04)',
      }}>
        {block.label}
      </div>
      {block.params.map((p, i) => (
        <div key={`p${i}`} style={{
          display: 'grid', gridTemplateColumns: '1.4fr 1fr 1.2fr', fontSize: 11,
          padding: `3px 8px 3px ${indent + 8}px`, borderTop: '1px solid rgb(var(--sx-ink) / 0.04)',
        }}>
          <span>{p.name}</span>
          <span style={{ color: 'var(--color-text-secondary)' }}>{p.dataType}</span>
          <span style={{ color: 'var(--color-text-secondary)' }}>{p.interconnection}</span>
        </div>
      ))}
      {block.children.map((c, i) => (
        <div key={`c${i}`}>
          <div style={{
            padding: `2px 8px 2px ${indent + 8}px`, fontSize: 11, fontStyle: 'italic',
            color: 'var(--color-text-secondary)', borderTop: '1px solid rgb(var(--sx-ink) / 0.04)',
          }}>
            {c.role}
          </div>
          <ActionBlockRows block={c} depth={depth + 2} />
        </div>
      ))}
    </>
  );
}

export default function SequencerPropertiesModal({ chain, onClose }) {
  const [activeTab, setActiveTab] = useState('technological-pre-actions');

  if (!chain) return null;

  return (
    <div style={modalOverlayStyle}>
      <div style={modalContentStyle}>
        <div style={modalHeaderStyle}>
          <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--sx-text)' }}>
            Sequencer properties — {chain.chainName}
          </div>
          <button
            onClick={onClose}
            title="Close"
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              fontSize: 24,
              color: 'var(--sx-text-disabled)',
              padding: '0 8px',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            ×
          </button>
        </div>

        <div style={{ borderBottom: '1px solid rgb(var(--sx-ink) / 0.1)', padding: '0 20px', display: 'flex', gap: 4 }}>
          <button
            onClick={() => setActiveTab('technological-pre-actions')}
            style={activeTab === 'technological-pre-actions' ? activeTabStyle : tabStyle}
          >
            Technological Pre-Actions ({chain.actions?.length || 0})
          </button>
        </div>

        <div style={modalBodyStyle}>
          {activeTab === 'technological-pre-actions' && (
            <div>
              {chain.actions && chain.actions.length > 0 ? (
                chain.actions.map((a, i) => (
                  <ActionTable key={i} action={a} />
                ))
              ) : (
                <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                  No technological pre-actions defined for this chain.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
