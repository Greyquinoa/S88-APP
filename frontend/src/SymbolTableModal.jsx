import React, { useState, useEffect } from "react";
import SymbolTableGrid from "./SymbolTableGrid.tsx";
import { getAllSlotChannels } from "./api.js";

export default function SymbolTableModal({ importId, stations, onClose }) {
  const [symbolData, setSymbolData] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadSymbolTable();
  }, [importId, stations]);

  async function loadSymbolTable() {
    if (!importId || !stations || stations.length === 0) {
      setSymbolData([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      // Single batch API call instead of looping through 100+ slots
      const stationData = await getAllSlotChannels(importId);
      const allChannels = [];

      for (const station of stationData) {
        for (const slot of station.slots) {
          for (const channel of slot.channels) {
            // Filter to only channels with assigned signal names
            if (!channel.tag) continue;

            // Include the subslot (e.g. an IO-Link port) in the key — two subslots on
            // the same slot can share a channel number, and without this they'd
            // collide onto one grid row (getRowId in SymbolTableGrid dedupes by this).
            const deviceSlotChannel = slot.subslot != null
              ? `${station.stationAddress}:${slot.slot}.${slot.subslot}:${channel.channel}`
              : `${station.stationAddress}:${slot.slot}:${channel.channel}`;
            const dataType = mapSignalType(channel.signal_type);

            allChannels.push({
              station: station.stationName,
              deviceSlotChannel,
              address: channel.address || "—",
              signalName: channel.tag,
              dataType,
              description: channel.description || "—",
            });
          }
        }
      }

      // Add row numbers
      allChannels.forEach((ch, i) => {
        ch.rowNum = i + 1;
      });

      setSymbolData(allChannels);
    } catch (err) {
      console.error("Failed to load symbol table:", err);
      setSymbolData([]);
    } finally {
      setLoading(false);
    }
  }

  function mapSignalType(signalType) {
    if (!signalType) return "—";
    const typeMap = {
      DI: "DI",
      DO: "DO",
      AI: "AI",
      AO: "AO",
      PA: "PA",
      INFRA: "INFRA",
      MIXED: "MIXED",
    };
    return typeMap[signalType] || signalType.toUpperCase();
  }

  return (
    <div style={modalOverlayStyle}>
      <div style={modalContentStyle}>
        <div style={modalHeaderStyle}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: "var(--sx-text)" }}>
            Symbol Table
          </h2>
          <button
            onClick={onClose}
            title="Close"
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              fontSize: 24,
              color: "var(--sx-text-disabled)",
              padding: "0 8px",
              display: "flex",
              alignItems: "center",
            }}
          >
            ✕
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          <SymbolTableGrid data={symbolData} loading={loading} />
        </div>

        <div style={modalFooterStyle}>
          <button
            onClick={onClose}
            style={{
              padding: "8px 18px",
              borderRadius: 4,
              border: "1px solid var(--sx-border)",
              background: "var(--sx-surface-2)",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: 14,
              whiteSpace: "nowrap",
              color: "var(--sx-text)",
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

const modalOverlayStyle = {
  position: "fixed",
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  background: "rgba(0, 0, 40, 0.4)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1000,
};

const modalContentStyle = {
  display: "flex",
  flexDirection: "column",
  width: "98%",
  maxWidth: 1800,
  height: "90vh",
  background: "var(--sx-surface)",
  borderRadius: 4,
  boxShadow: "0 20px 25px -5px rgba(0, 0, 40, 0.1), 0 10px 10px -5px rgb(var(--sx-ink) / 0.04)",
  overflow: "hidden",
};

const modalHeaderStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "20px 24px",
  background: "var(--sx-surface-2)",
  borderBottom: "1px solid var(--sx-border)",
  flexShrink: 0,
};

const modalFooterStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
  gap: 12,
  padding: "16px 24px",
  background: "var(--sx-surface-2)",
  borderTop: "1px solid var(--sx-border)",
  flexShrink: 0,
};
