// services/channelGroups.js — Shared per-channel-group resolver for mixed-datatype modules
//
// A module's I/O layout is one or more "channel groups" per direction (input/output):
//   { startByte, channels, datatype, identifier, bytes }
// This lets a module mix datatypes within one direction — e.g. IO-Link 1/1 Byte:
// 1 Byte channel (1 byte) + 8 Bool channels (packed into the next byte).
//
// Channel numbering is a flat 0-based index across a direction's channel run, exactly
// like hw_signals.channel today. Groups are ordered and their channel ranges are
// contiguous slices of that flat index: group 1 = channels [0, g1.channels), group 2 =
// channels [g1.channels, g1.channels+g2.channels), etc.
//
// Both cfgGenerator.js (raw .cfg SYMBOL/ADDRESS generation) and connections.js
// (hw_signals → PLC address resolution for XML/symbol-table export) call into this
// module so the two exports can never disagree, mirroring connections.js's own
// pre-existing comment that they must "agree".
'use strict';

const { defaultIdentifiers } = require('./hwAddressEngine');

// Bytes-per-channel for each supported datatype. 'Mixed' is the CFG-import fallback
// placeholder (whole group treated as one opaque byte run — no per-channel split).
const DATATYPE_BYTES_PER_CHANNEL = {
  Bool: 1 / 8,
  Byte: 1,
  Word: 2,
  Int: 2,
  DWord: 4,
  Real: 4,
  Mixed: null, // caller must not ask for per-channel math on a 'Mixed' group
};

/** Read a template row's channel_groups (already-parsed JSONB), defaulting to empty. */
function normalizeChannelGroups(tpl) {
  const cg = tpl && tpl.channel_groups;
  return {
    input: (cg && Array.isArray(cg.input)) ? cg.input : [],
    output: (cg && Array.isArray(cg.output)) ? cg.output : [],
  };
}

/** Sum channels/bytes across a direction's group list. */
function totalsFromGroups(groups) {
  const list = Array.isArray(groups) ? groups : [];
  return {
    channels: list.reduce((s, g) => s + (Number(g.channels) || 0), 0),
    bytes: list.reduce((s, g) => s + (Number(g.bytes) || 0), 0),
  };
}

/**
 * Find which group a flat channel index falls into, and its 0-based offset within
 * that group. Returns null if the index is out of range for the given group list.
 */
function resolveChannelInGroup(groups, channelIndex) {
  const list = Array.isArray(groups) ? groups : [];
  let base = 0;
  for (const group of list) {
    const count = Number(group.channels) || 0;
    if (channelIndex < base + count) {
      return { group, indexInGroup: channelIndex - base };
    }
    base += count;
  }
  return null;
}

/**
 * Resolve one channel's SYMBOL/PLC address parts within a direction's channel_groups.
 * Byte math is keyed off the OWNING GROUP's own datatype — not a module-wide ratio —
 * so a Byte channel and a Bool channel in the same direction get correct, independent
 * addressing.
 *
 * Returns { identifier, datatype, byteOffset, bitOffset } or null if the channel index
 * doesn't fall inside any group (caller should skip/warn).
 *
 * byteOffset is relative to the module's own address base (add the slot's allocated
 * base byte address on top, same as today's callers already do).
 */
function channelAddressParts(groups, signalType, channelIndex) {
  const found = resolveChannelInGroup(groups, channelIndex);
  if (!found) return null;
  const { group, indexInGroup } = found;

  const bytesPerCh = DATATYPE_BYTES_PER_CHANNEL[group.datatype];
  const startByteOffset = (Number(group.startByte) || 1) - 1;

  let byteOffset;
  let bitOffset = 0;
  if (bytesPerCh == null || bytesPerCh >= 1) {
    // Byte/Word/DWord/Mixed — whole-byte-or-more channels, no bit packing.
    const perCh = bytesPerCh == null ? 0 : bytesPerCh;
    byteOffset = startByteOffset + Math.round(indexInGroup * perCh);
  } else {
    // Bit-packed (Bool): 8 channels per byte.
    const perByte = Math.round(1 / bytesPerCh);
    byteOffset = startByteOffset + Math.floor(indexInGroup / perByte);
    bitOffset = indexInGroup % perByte;
  }

  const identifier = group.identifier || defaultIdentifiers(signalType).in || defaultIdentifiers(signalType).out || null;
  return { identifier, datatype: group.datatype, byteOffset, bitOffset };
}

/**
 * Split a legacy module's combined channel_count across input/output when building
 * its migration-time fallback channel_groups. A module with bytes on only one side
 * gets the full count there. A true MIXED module (bytes on both sides) historically
 * stored channel_count as the COMBINED total across both directions (see
 * cfgGenerator.js's isMixed ratio math: chCount = tpl.channel_count, inChCount =
 * round(input_bytes / (totalBytes/chCount))) — reuse that exact formula so a
 * single-group migration round-trips to the same totals the legacy ratio math
 * already produced, instead of naively duplicating the combined count onto both
 * sides (which would double it).
 */
function splitLegacyChannelCount(channelCount, inputBytes, outputBytes) {
  const inBytes = inputBytes || 0;
  const outBytes = outputBytes || 0;
  if (inBytes > 0 && outBytes > 0) {
    const totalBytes = inBytes + outBytes;
    const bytesPerCh = channelCount > 0 ? totalBytes / channelCount : 0;
    const inputChannels = bytesPerCh > 0 ? Math.round(inBytes / bytesPerCh) : 0;
    return { inputChannels, outputChannels: Math.max(0, (channelCount || 0) - inputChannels) };
  }
  if (inBytes > 0) return { inputChannels: channelCount || 0, outputChannels: 0 };
  if (outBytes > 0) return { inputChannels: 0, outputChannels: channelCount || 0 };
  return { inputChannels: 0, outputChannels: 0 };
}

module.exports = {
  normalizeChannelGroups,
  totalsFromGroups,
  resolveChannelInGroup,
  channelAddressParts,
  splitLegacyChannelCount,
  DATATYPE_BYTES_PER_CHANNEL,
};
