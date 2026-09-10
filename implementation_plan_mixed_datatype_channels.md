# Implementation Plan: Mixed-Datatype Channel Groups for I/O Modules

**Status**: Planning Phase  
**Date**: 2026-09-08  

---

## 1. CONTEXT & PROBLEM STATEMENT

### Current State
Today, a Module in the catalogue stores **one flat block per direction**:
- `input_bytes`: total bytes consumed (e.g., 2)
- `output_bytes`: total bytes consumed (e.g., 1)
- `channel_count`: total channels (e.g., 9)
- `in_identifier`, `out_identifier`: SYMBOL identifiers (I/IW/IB/QB/etc.)

### Problem
This assumes **all channels share the same data type and byte size**. Real modules like `IO-Link I/O 1/1 Byte` mix types:
- 1 channel as `Byte` (1 byte) 
- 8 channels as `Bool` (1 bit, 1/8 byte each = 1 byte total)
- **Total: 9 channels, 2 input bytes**

Current model **cannot express this granularity** — you cannot say "channel 1 is Byte (starts at byte 1), channels 2-9 are Bool (start at byte 2)."

### Goal
Allow a Module to define **multiple "channel groups" per direction**, where each group specifies:
1. **Start byte number** (where in the process image this group begins)
2. **Channels** (count of channels in this group)
3. **Data type** (Byte, Bool, Word, DWord, etc.)
4. **Identifier** (I, IW, IB, QB per group, NOT global)
5. **Bytes used** (computed from channels × data type, or explicit override)

The overview should display:
- Multiple rows per direction (Input / Output)
- Total channels and bytes computed/read-only at bottom
- Add/delete buttons per row
- Editable fields for all above

---

## 2. SOLUTION OVERVIEW

### 2.1 Database Schema — DECIDED

**New JSONB column on `hw_module_templates`:**
```sql
ALTER TABLE hw_module_templates ADD COLUMN channel_groups JSONB;
-- Structure:
-- {
--   "input":  [ { "startByte": 1, "channels": 1, "datatype": "Byte", "identifier": "IB", "bytes": 1 },
--               { "startByte": 2, "channels": 8, "datatype": "Bool", "identifier": "I",  "bytes": 1 } ],
--   "output": [ { "startByte": 1, "channels": 1, "datatype": "Byte", "identifier": "QB", "bytes": 1 } ]
-- }
```

**Migration: full, one-way, immediate.**
- One-time migration script converts every existing row's `input_bytes` / `output_bytes` / `channel_count` /
  `in_identifier` / `out_identifier` into a single-entry `channel_groups.input[]` / `channel_groups.output[]`.
- After migration, `channel_groups` becomes the **single source of truth** everywhere (parser, API, generator, UI)
  that actively reads/writes I/O layout.
- **No table or column is ever dropped.** The legacy columns (`input_bytes`, `output_bytes`, `channel_count`,
  `in_identifier`, `out_identifier`) remain in the schema untouched, populated once at migration time as a
  historical/rollback snapshot, then left alone — no code path writes to them after migration, and no code
  path other than the one-time migration script reads them. This is a data-ownership cutover, not a schema
  cutover.
- Migration logic (single group per direction from legacy data):
  ```js
  function legacyToChannelGroup(tpl) {
    return {
      input: tpl.input_bytes > 0 ? [{
        startByte: 1, channels: tpl.channel_count || 0,
        datatype: 'Mixed', identifier: tpl.in_identifier || null, bytes: tpl.input_bytes,
      }] : [],
      output: tpl.output_bytes > 0 ? [{
        startByte: 1, channels: tpl.channel_count || 0,
        datatype: 'Mixed', identifier: tpl.out_identifier || null, bytes: tpl.output_bytes,
      }] : [],
    };
  }
  ```
- Since there's no dual-path, every reader (CFG generator, UI grid, address engine) must be updated
  in the same change — this is a hard cutover, not an additive feature.

---

### 2.2 CFG Parser Updates

**Location**: `/backend/src/services/cfgCatalogueParser.js`

#### Challenge: Extracting Channel Groups from CFG
CFG files do NOT explicitly list channel groups. Currently:
- Parse `LOCAL_IN_ADDRESSES` → extract single `ADDRESS` line
- `ADDRESS 512, 0, 8, 0, 0, 32` → `input_bytes = 8`
- No breakdown by datatype or channel subgroups

#### Solution — DECIDED: Single Fallback Group on Import

CFG files don't expose per-channel datatype breakdowns, so no heuristic splitting is attempted.
On parse:
- Parser computes `input_bytes` / `output_bytes` / `channel_count` exactly as today (unchanged parsing logic).
- Candidate object's `channel_groups` is built as **one group per non-empty direction**:
  `{ startByte: 1, channels: channel_count, datatype: 'Mixed', identifier: null, bytes: input_bytes }`
- User manually splits/edits in the Overview tab after import if the module actually mixes datatypes
  (e.g., IO-Link 1/1 Byte modules) — this is expected, normal workflow, not a gap to fix later.
- The legacy `input_bytes`/`output_bytes`/`channel_count` fields are **no longer stored** on the candidate/template
  after migration — `channel_groups` totals (computed) serve that role everywhere, including in the bulk-upsert
  write path.

---

### 2.3 Frontend Redesign: CatalogueGrid.jsx

**Location**: `/frontend/src/CatalogueGrid.jsx` ConfigureModal (lines 700–1100)

#### Current Overview Tab (Single-Row Model)
```
Channels:           [ 9       ]
Input Bytes:        [ 2       ]  Output Bytes:  [ 1       ]
Input Identifier:   [ I       ]  Output Identifier: [ Q   ]
```

#### New Overview Tab (Multi-Row Model)

**Layout Structure**:
```
Module: <name>  [icon]  Family: ET200SP

═══════════════════════════════════════════════════════════════════
INPUT SECTION
═══════════════════════════════════════════════════════════════════
┌─────────────────────────────────────────────────────────────────┐
│ Row # │ Start Byte │ Channels │ Data Type  │ Identifier │ Bytes │ Del │
├───────┼────────────┼──────────┼────────────┼────────────┼───────┼─────┤
│  1    │ [ 1      ] │ [ 1    ] │ [Byte   ▾] │ [I      ] │ 1     │ 🗑  │
│  2    │ [ 2      ] │ [ 8    ] │ [Bool   ▾] │ [I      ] │ 1     │ 🗑  │
└───────┴────────────┴──────────┴────────────┴────────────┴───────┴─────┘
[+ Add Input Channel Group]
Total Channels: 9  ·  Total Bytes: 2  (computed, read-only)

═══════════════════════════════════════════════════════════════════
OUTPUT SECTION
═══════════════════════════════════════════════════════════════════
┌─────────────────────────────────────────────────────────────────┐
│ Row # │ Start Byte │ Channels │ Data Type  │ Identifier │ Bytes │ Del │
├───────┼────────────┼──────────┼────────────┼────────────┼───────┼─────┤
│  1    │ [ 1      ] │ [ 1    ] │ [Byte   ▾] │ [Q      ] │ 1     │ 🗑  │
└───────┴────────────┴──────────┴────────────┴────────────┴───────┴─────┘
[+ Add Output Channel Group]
Total Channels: 1  ·  Total Bytes: 1  (computed, read-only)

═══════════════════════════════════════════════════════════════════
LEGACY FALLBACK (if no channel groups defined)
═══════════════════════════════════════════════════════════════════
Channels:          [ 9       ]
Input Bytes:       [ 2       ]  Output Bytes:     [ 1       ]
Input ID:          [ I       ]  Output ID:        [ Q       ]
```

#### Component Structure

**New State** (in ConfigureModal):
```javascript
const [inputGroups, setInputGroups] = useState([
  { startByte: 1, channels: 1, datatype: 'Byte', identifier: 'I' },
  { startByte: 2, channels: 8, datatype: 'Bool', identifier: 'I' },
]);
const [outputGroups, setOutputGroups] = useState([
  { startByte: 1, channels: 1, datatype: 'Byte', identifier: 'Q' },
]);
const [useChannelGroups, setUseChannelGroups] = useState(true);
```

**Editing Rows**:
- **Editable Fields**: `startByte`, `channels`, `datatype`, `identifier`
- **Computed Fields**: 
  - `bytes`: computed from `channels` × datatype size (1 for Bool, 1 for Byte, 2 for Word, etc.)
  - **Total Channels**: sum of all `channels` per direction
  - **Total Bytes**: sum of all `bytes` per direction
- **Controls**:
  - Delete button per row (calls `deleteInputGroup(index)`)
  - "+ Add Input/Output Channel Group" button (appends empty row)
  - Submit button (saves to API)

**Data Type Dropdown** (pre-defined list):
```javascript
const DATATYPES = [
  { label: 'Bool',   bytesPerChannel: 1/8 },      // 8 channels per byte
  { label: 'Byte',   bytesPerChannel: 1 },
  { label: 'Word',   bytesPerChannel: 2 },
  { label: 'DWord',  bytesPerChannel: 4 },
  { label: 'Int',    bytesPerChannel: 2 },
  { label: 'Real',   bytesPerChannel: 4 },
];
```

**Fallback Toggle** (optional, for UX clarity):
- Checkbox "Use Channel Groups" (enabled if rows exist, disabled otherwise)
- When unchecked, reverts to legacy single-row display
- For backward compatibility during transition

---

### 2.4 Database Write Path (POST / PATCH) — single source of truth

**API Endpoint** (existing): `PATCH /hw-config/module-templates/:id`, plus the catalogue import
`POST /hw-config/module-templates/bulk-upsert`.

**Handler Logic** (in `hwConfig.js`):
```javascript
async function updateModuleTemplate(id, data) {
  const { channel_groups } = data; // { input: [...], output: [...] }
  await db.prepare(
    'UPDATE hw_module_templates SET channel_groups = ? WHERE id = ?'
  ).run(JSON.stringify(channel_groups), id);
}
```
No legacy-column branch — `channel_groups` is the only field written for I/O layout.

---

### 2.5 Database Read Path (GET) — single source of truth

**API Endpoint**: `GET /hw-config/module-templates/:id` (and the list endpoint used by CatalogueGrid).

**Handler Logic**:
```javascript
async function getModuleTemplate(id) {
  const tpl = await db.prepare(
    'SELECT * FROM hw_module_templates WHERE id = ?'
  ).get(id);
  // channel_groups is already JSONB — pg driver returns it parsed.
  // Every consumer (UI, generator) computes totals from it directly:
  //   totalChannels = groups.reduce((s, g) => s + g.channels, 0)
  //   totalBytes    = groups.reduce((s, g) => s + g.bytes, 0)
  return tpl;
}
```
No fallback branch, no `hasChannelGroups` flag — after migration every row has a `channel_groups` value
(possibly `{input: [], output: []}` for modules with no signals, e.g. pure interface/head modules).

---

### 2.6 CFG Generation Updates

**Location**: `/backend/src/services/cfgGenerator.js`

#### Current Behavior (Single Address Block per Direction)
```
LOCAL_IN_ADDRESSES
  ADDRESS 512, 0, 8, 0, 0, 32
LOCAL_OUT_ADDRESSES
  ADDRESS 512, 0, 8, 0, 0, 32
```

#### New Behavior (Multiple Address Blocks)
When module has channel_groups:
```
LOCAL_IN_ADDRESSES
  ADDRESS 512, 0, 1, 0, 0, 32    ← Group 1 (Byte, 1 byte)
  ADDRESS 513, 0, 1, 0, 0, 32    ← Group 2 (Bool, 1 byte)
LOCAL_OUT_ADDRESSES
  ADDRESS 512, 0, 1, 0, 0, 32    ← Group 1 (Byte, 1 byte)
```

#### Implementation
```javascript
function generateAddressBlock(tpl, direction, baseByteAddress) {
  const groups = (tpl.channel_groups && tpl.channel_groups[direction]) || [];
  if (groups.length === 0) return null;

  // Generate one ADDRESS line per group, offset from the slot's base byte address
  return groups.map(g => {
    const absoluteStart = baseByteAddress + (g.startByte - 1);
    return `ADDRESS ${absoluteStart}, 0, ${g.bytes}, 0, 0, 32`;
  });
}
```
No fallback branch — `tpl.channel_groups` is always present after migration (empty arrays for
directions with no signals).

#### Symbol Generation (Already Handles Multiple Identifiers)
- Current code loops over `channels` array per module
- With channel_groups, pre-process channels to include group metadata
- Symbol identifier already per-address, so no change needed there

---

## 3. IMPLEMENTATION PHASES

### Phase 1: Backend Infrastructure (Weeks 1-2)
1. **Database**:
   - `ALTER TABLE hw_module_templates ADD COLUMN channel_groups JSONB` (additive only — no drops)
   - One-time migration script: populate `channel_groups` for every existing row from its legacy
     `input_bytes`/`output_bytes`/`channel_count`/`in_identifier`/`out_identifier` values.
     Legacy columns are left in place afterward, untouched by any other code path.

2. **CFG Parser** (`cfgCatalogueParser.js`):
   - Candidate object gains a `channel_groups` field built as a single fallback group per
     non-empty direction (see §2.3), alongside the existing `input_bytes`/`output_bytes` fields
     it already computes (kept only to populate the legacy columns at insert time, per the
     "don't drop" instruction — not read by any other consumer afterward).

3. **API Handlers** (`hwConfig.js`):
   - `GET` returns `channel_groups` directly (already-parsed JSONB) — no fallback branch.
   - `PATCH` / `bulk-upsert` write `channel_groups` as the operative field; also populate the
     legacy columns from computed totals so they stay non-null/consistent as a snapshot,
     without anything ever reading them back.

4. **CFG Generation** (`cfgGenerator.js`):
   - Update address-block generation to iterate `tpl.channel_groups[direction]`, emitting one
     `ADDRESS` line per group.
   - Keep SYMBOL generation logic, extended to walk groups (so per-group `identifier` and
     `datatype` are honored per channel instead of one global identifier per direction).

### Phase 2: Frontend UI (Weeks 2-3)
1. **CatalogueGrid.jsx**:
   - Refactor ConfigureModal Overview tab
   - Add InputGroupsTable and OutputGroupsTable components
   - Implement add/delete group logic
   - Compute totals (channels, bytes) from groups
   
2. **State Management**:
   - Wire up `inputGroups` / `outputGroups` state
   - Connect to existing `onPatchTemplate()` callback
   - Ensure save/cancel flows work

3. **Validation**:
   - Ensure start_bytes don't overlap within a direction
   - Ensure channels and datatype are sensible
   - Show warnings for potential conflicts

### Phase 3: Testing & Transition (Weeks 3-4)
1. **Unit Tests**:
   - Parser: verify single-group creation from legacy data
   - Generator: verify multi-group ADDRESS line generation
   - API: verify read/write of channel_groups

2. **Integration Tests**:
   - Upload CFG → preview → edit multi-groups → generate CFG
   - Verify generated CFG has correct ADDRESS lines per group

3. **Library Curation** (optional, Phase 3 or later):
   - Pre-populate known modules (IO-Link 1/1 Byte, etc.) with correct channel groups
   - Document process for maintainers

---

## 4. CRITICAL IMPLEMENTATION DECISIONS

### Decision 1: JSONB vs. Relational Table
- **JSONB**: simpler schema, no JOIN, allows future flexibility
- **Relational**: normalized, easier to query/index, future-proof
- **Chosen**: JSONB (simpler MVP, can migrate later if needed)

### Decision 2: Datatype Predefined List vs. Free-Form
- **Predefined**: Bool, Byte, Word, DWord, Int, Real, etc. (via dropdown)
- **Free-Form**: allow any string (more flexible but less safe)
- **Chosen**: Predefined dropdown with "Other" option

### Decision 3: Identifier Per-Group vs. Global
- **Per-Group** (new): each group has its own SYMBOL identifier (e.g., group 1 = I, group 2 = IW)
- **Global** (old): one identifier for entire direction
- **Chosen**: Per-Group (required for mixed types; more expressive)

### Decision 4: Multi-Group ADDRESS Lines vs. Single Packed Address
- **Multi-Line** (new): one ADDRESS line per group, separate pip assignments
- **Single Line** (old): one ADDRESS line, covers entire input/output
- **Chosen**: Multi-Line (matches real CFG structure)

### Decision 5: Backward Compatibility — DECIDED (revised per user instruction)
- **Data ownership**: migrate all existing modules immediately; `channel_groups` becomes the only
  field any code path reads or writes for I/O layout, effective immediately after migration.
- **Schema**: no table or column is ever dropped. Legacy `input_bytes`/`output_bytes`/`channel_count`/
  `in_identifier`/`out_identifier` stay in the schema as an untouched historical snapshot, written once
  by the migration (and, for new modules, once at import time) and never read again by application code.
- This is a hard cutover on data flow, paired with a purely additive (non-destructive) schema change.

---

## 5. DATA FLOW DIAGRAM

```
┌─────────────────────────────────────────────────────────────────────┐
│ USER UPLOADS CFG FILE                                               │
└──────────────────────┬──────────────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│ POST /hw-config/module-templates/parse-cfg                          │
│ → cfgCatalogueParser.parseCfgForCatalogue()                        │
│   • Extract IOSUBSYSTEM blocks                                      │
│   • Parse input_bytes, output_bytes (legacy)                        │
│   • Return candidates with empty channel_groups                     │
└──────────────────────┬──────────────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│ USER REVIEWS CANDIDATES IN PREVIEW                                  │
│ (Optional: clicks to edit, sees Overview tab)                       │
└──────────────────────┬──────────────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│ USER CLICKS "EDIT" → ConfigureModal Opens                           │
│ • Fetches full template with channel_groups via GET                 │
│ • Shows multi-group UI (Input section + Output section)             │
│ • User adds/removes/edits groups                                    │
│ • Clicks "Save" → PATCH with updated channel_groups                │
└──────────────────────┬──────────────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│ PATCH /hw-config/module-templates/:id                               │
│ • hwConfig.updateModuleTemplate()                                    │
│ • Upsert hw_io_channel_groups rows                                  │
│ • Legacy columns unchanged (fallback compat)                        │
└──────────────────────┬──────────────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│ USER COMMITS IMPORTS                                                 │
│ POST /hw-config/module-templates/bulk-upsert                        │
│ → Module added to hw_module_templates with channel_groups rows      │
└──────────────────────┬──────────────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│ PROJECT CONFIG USES MODULE                                           │
│ • Frontend displays module in grid/hierarchy                         │
│ • On export/generate: cfgGenerator reads tpl.channel_groups          │
│ • Generates one ADDRESS line per group                              │
└──────────────────────┬──────────────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────────────┐
│ GENERATED CFG OUTPUT                                                 │
│ LOCAL_IN_ADDRESSES                                                  │
│   ADDRESS 512, 0, 1, 0, 0, 32    ← Group 1 (Byte, 1 byte)         │
│   ADDRESS 513, 0, 1, 0, 0, 32    ← Group 2 (Bool, 1 byte)         │
│ SYMBOL I, 512, "Ch1", "Byte Channel"                               │
│ SYMBOL I, 513, "Ch2_0", "Bool Channel 0"                           │
│ ...                                                                  │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 6. RISK MITIGATION

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|-----------|
| Migration produces wrong/empty channel_groups for some modules | Medium | High | Dry-run migration script, diff old totals vs. new group totals before commit, keep legacy columns as an audit trail (never dropped) |
| Complex CFG generation logic | Medium | High | Start with straightforward one-ADDRESS-per-group loop; test against real generated CFGs |
| UI complexity/confusion | Medium | Medium | Clear labeling, tooltips, separate Input/Output sections, computed read-only totals |
| SYMBOL identifier collisions across groups | Low | High | Validate no duplicate identifiers/overlapping start_byte ranges per direction before save |
| Downstream code still reading legacy columns after cutover | Medium | High | Grep the full codebase for `input_bytes`/`output_bytes`/`channel_count`/`in_identifier`/`out_identifier` reads and update every call site, not just the ones this plan lists |

---

## 7. SUCCESS CRITERIA

✅ **Phase 1 Complete**:
- [ ] `channel_groups` JSONB column added to `hw_module_templates` (additive, no drops)
- [ ] Migration script populates `channel_groups` for every existing module from legacy columns
- [ ] CFG parser populates single-group fallback on new imports
- [ ] GET/PATCH/bulk-upsert API endpoints read/write `channel_groups` exclusively
- [ ] CFG generation reads exclusively from `channel_groups`

✅ **Phase 2 Complete**:
- [ ] CatalogueGrid.jsx ConfigureModal supports multi-row Input/Output tables
- [ ] Add/delete group buttons functional
- [ ] Save/cancel flows preserve state
- [ ] Validation prevents invalid group configurations (overlapping bytes, duplicate identifiers)

✅ **Phase 3 Complete**:
- [ ] Integration test: upload CFG → edit groups → generate CFG → verify ADDRESS lines
- [ ] Migration correctness test: every pre-existing module's computed totals from `channel_groups`
      match its old legacy-column totals exactly
- [ ] UI test: multi-group editing is intuitive and responsive

✅ **Example Success**:
- User imports "IO-Link I/O 1/1 Byte" module (9 channels, 2 input bytes)
- Overview tab shows two Input groups: Byte (1ch) and Bool (8ch)
- User adds one Output group: Byte (1ch, 1 byte)
- Generated CFG has 2 ADDRESS lines in LOCAL_IN, 1 in LOCAL_OUT
- Project renders correctly with proper SYMBOL mapping

