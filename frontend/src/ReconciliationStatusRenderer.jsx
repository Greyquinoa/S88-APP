import React from 'react';

const statusConfig = {
  OK: { label: 'OK', color: 'var(--sx-green-strong)', bg: 'var(--sx-green-bg)', icon: 'ti-circle-check' },
  IMPORTED_OK: { label: 'Imported', color: 'var(--sx-petrol)', bg: 'var(--sx-petrol-bg)', icon: 'ti-circle-check' },
  DUMMY: { label: 'Dummy', color: 'var(--sx-red)', bg: 'var(--sx-red-bg)', icon: 'ti-alert-circle' },
  DUMMY_ACCEPTED: { label: 'Accepted', color: 'var(--sx-orange)', bg: 'var(--sx-yellow-bg)', icon: 'ti-circle-check' },
  ERROR: { label: 'Error', color: 'var(--sx-purple)', bg: 'var(--sx-purple-bg)', icon: 'ti-alert-triangle' },
  PENDING: { label: 'Pending', color: 'var(--sx-text-secondary)', bg: 'var(--sx-surface-2)', icon: 'ti-hourglass-2' },
};

export default function ReconciliationStatusRenderer({ reconData, instanceName }) {
  const data = reconData?.[instanceName];
  if (!data) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%',
        color: 'var(--sx-text-disabled)', fontSize: 12
      }}>
        —
      </div>
    );
  }

  const config = statusConfig[data.status] || statusConfig.PENDING;

  const getTooltip = () => {
    const parts = [];
    if (data.isImported) parts.push('✓ Imported');
    if (data.isGenerated) parts.push('✓ Generated');
    if (data.acceptedAt) {
      const date = new Date(data.acceptedAt).toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      parts.push(`Accepted ${date}`);
      if (data.acceptedBy) parts.push(`by ${data.acceptedBy}`);
    }
    return parts.join(' · ');
  };

  return (
    <div
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%',
      }}
      title={getTooltip()}
    >
      <span style={{
        display: 'inline-flex', alignItems: 'center', gap: 5,
        padding: '2px 8px', borderRadius: 4, fontSize: 11, fontWeight: 600,
        background: config.bg, color: config.color, whiteSpace: 'nowrap',
      }}>
        <i className={`ti ${config.icon}`} aria-hidden="true" style={{ fontSize: 13 }} />
        {config.label}
      </span>
    </div>
  );
}
