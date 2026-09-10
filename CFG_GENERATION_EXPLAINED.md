# CFG Generation: Complete Reverse-Engineer Guide with AS02 Reference

## Overview

The CFG (Hardware Configuration) file is a STEP7 PCS7 configuration that defines all hardware devices (stations), their I/O modules (slots), and I/O signal mappings. The generation process takes an Excel-based "IO List" (hardware specification) and produces a valid PCS7 .cfg file.

---

## Architecture: High-Level Flow

```
┌─────────────────────────────────────────────────────────────┐
│ 1. USER UPLOADS BASELINE .cfg + EXCEL IO LIST               │
│    (Start from existing PCS7 project)                        │
└────────────────────┬────────────────────────────────────────┘
                     │
┌────────────────────▼────────────────────────────────────────┐
│ 2. PARSE BASELINE CFG (cfgParser.js)                        │
│    Extract existing:                                         │
│    - Station structure, naming, IP addresses                │
│    - Process image address ranges (digital/analog)          │
│    - Subnets, controllers, diagnostics                      │
│    - IO subsystem definitions                               │
└────────────────────┬────────────────────────────────────────┘
                     │
┌────────────────────▼────────────────────────────────────────┐
│ 3. PARSE EXCEL IO LIST (hwExcelParser.js)                   │
│    Extract per-row (2000 CMs for AS02):                     │
│    - Station address, IP, subsystem number                  │
│    - Slot number, module order_no (DI16, DQ16, etc.)       │
│    - Channel, tag, description, signal type (DI/DO/AI/AO)  │
└────────────────────┬────────────────────────────────────────┘
                     │
┌────────────────────▼────────────────────────────────────────┐
│ 4. BUILD STATIONS MAP (hwConfig.js:3455)                    │
│    Aggregate rows into hierarchical structure:              │
│    Station → Slots → Channels                               │
│    (Packing: DI/DO 16ch per module, ~8 modules per station) │
└────────────────────┬────────────────────────────────────────┘
                     │
┌────────────────────▼────────────────────────────────────────┐
│ 5. ALLOCATE ADDRESSES (hwAddressEngine.js:allocateAddresses)│
│    - Digital image: 0–511 (byte-sequential)                 │
│    - Analog image: 512+ (byte-sequential)                   │
│    - Independent cursors per controller                     │
│    No alignment gaps; strict back-to-back packing           │
└────────────────────┬────────────────────────────────────────┘
                     │
┌────────────────────▼────────────────────────────────────────┐
│ 6. GENERATE CFG BLOCKS (cfgGenerator.js:generateCfg)        │
│    - Preserve baseline (header, station, subnets, racks)   │
│    - Synthesize NEW device blocks per allocated station    │
│    - Emit LOCAL_IN/OUT_ADDRESSES + SYMBOL lines per slot   │
│    - Count down diagnostic addresses from baseline minimum  │
└────────────────────┬────────────────────────────────────────┘
                     │
┌────────────────────▼────────────────────────────────────────┐
│ 7. SAVE & RETURN (hwConfig.js:3561)                         │
│    - Store CFG text in database (hw_generated_cfgs)         │
│    - Update import status to 'generated'                    │
│    - Return preview lines + warnings                        │
└─────────────────────────────────────────────────────────────┘
```

---

## Detailed Walkthrough: AS02 Example

### Input Data: The Excel IO List

**AS02 Configuration:**
- **2000 Control Modules** (OnOff_Valve CMs): XV1001–XV3000
- **3 IO channels per CM** (tagged signals)
- **Multiple Stations** (8 slots per station, so ~250 stations)
- **Module Distribution:**
  - DI16 modules for "_GSH" (Open Limit) + "_GSL" (Closed Limit) inputs
  - DQ16 modules for "_OUT" (Open Command) outputs

**Example Excel rows (3 per CM):**
```
Subsystem_No | Station_Addr | Station_Name | IP           | Slot | MLFB          | Module_Name | Tag_CM | Postfix | Tag        | Signal_Type | Channel | Hierarchy
101          | 1            | IM155-6PN... | 192.168.1.1  | 1    | 6ES7 131...   | DI16        | XV1001 | _GSH    | XV1001_GSH | DI          | 0       | rIX/DE1/...
101          | 1            | IM155-6PN... | 192.168.1.1  | 1    | 6ES7 131...   | DI16        | XV1001 | _GSL    | XV1001_GSL | DI          | 1       | rIX/DE1/...
101          | 1            | IM155-6PN... | 192.168.1.1  | 2    | 6ES7 132...   | DQ16        | XV1001 | _OUT    | XV1001_OUT | DO          | 0       | rIX/DE1/...
```

---

### Step 1: Parse Baseline CFG

The baseline CFG file (from PCS7 export) contains:

```
FILEVERSION "3.2"
#STEP7_VERSION V5.7 + SP3 + HF3

STATION S7400 , "AS02"
BEGIN 
  ...
END 

SUBNET INDUSTRIAL_ETHERNET , "Fieldbus"
BEGIN 
  NET_ID "02D000000008"
END 

IOSUBSYSTEM 101, IOADDRESS 1, "6ES7 155-6AU00-0CN0" "V4.2", "IM155-6PN"
BEGIN
  ...
END 

IOSUBSYSTEM 101, IOADDRESS 1, SLOT 0, "6ES7 155-6AU00-0CN0", "IM155-6PN"
AUTOCREATED 
BEGIN 
  IPADDRESS "C0A80101"    (192.168.1.1 in hex)
  ...
END 
```

**Parsing extracts:**
- `minDiag = 16384` (next available diagnostic address, counting down)
- `existingAddresses = { maxInput: 0, maxOutput: 0 }` (or higher if devices exist)
- `subnetNames = ["Fieldbus", "PlantBus"]`
- `ioControllers = [{ no: 101, subnetName: "Fieldbus" }]`

---

### Step 2: Parse Excel & Build Stations Map

The Excel IO list is aggregated into a **Stations Map** structure:

```javascript
// After parsing 2000 CMs × 3 channels = 6000 rows:
stations = Map {
  // Station 1: addresses 0–47 (48 signals @ 16ch/module = 3 DI modules + 3 DQ modules)
  1 → {
    address: 1,
    name: "IM155-6PN-HF-V4.2",
    ip: "192.168.1.1",
    subsystemNo: 101,
    slots: Map {
      0 → {  // Slot 0 is the IM head (auto-created)
        slot: 0,
        orderNo: "6ES7 155-6AU00-0CN0",
        name: "IM155-6PN",
        channels: [],
        subslots: []
      },
      1 → {  // Slot 1: DI16 module
        slot: 1,
        orderNo: "6ES7 131-6BH00-0BA0",  // DI16 order code
        name: "DI16",
        channels: [
          { channel: 0, tag: "XV1001_GSH", desc: "...", signalType: "DI" },
          { channel: 1, tag: "XV1001_GSL", desc: "...", signalType: "DI" },
          { channel: 2, tag: "XV1002_GSH", desc: "...", signalType: "DI" },
          // ... 16 channels total per module
        ]
      },
      2 → {  // Slot 2: DI16 module
        slot: 2,
        orderNo: "6ES7 131-6BH00-0BA0",
        name: "DI16",
        channels: [ /* 16 channels */ ]
      },
      3 → {  // Slot 3: DQ16 module
        slot: 3,
        orderNo: "6ES7 132-6BH00-0BA0",  // DQ16 order code
        name: "DQ16",
        channels: [ /* 16 channels */ ]
      },
      // ... up to 8 I/O slots per station
    }
  },
  
  // Station 2 (address 2):
  2 → { /* same structure */ },
  
  // ... up to ~250 stations total for AS02
}
```

**Key aggregation logic:** (`hwConfig.js:3455`)
- Group rows by `station_address`
- Within each station, group by `slot`
- Within each slot, collect `channel` entries

---

### Step 3: Allocate Process Image Addresses

The **address allocator** assigns byte offsets to each slot's I/O data.

**PCS7 Memory Layout:**
```
Digital Image:    0–511 bytes
┌─────────────────────────────────────┐
│ Digital Input (DI)      │ DI16: 2 bytes (16 channels @ 1 bit each)
│ Digital Output (DO)     │ DQ16: 2 bytes (16 channels @ 1 bit each)
│ ⋮ (sequential, no gaps) │
└─────────────────────────────────────┘

Analog Image:    512+ bytes
┌─────────────────────────────────────┐
│ Analog Input (AI)       │ AI4: 8 bytes (4 channels @ 2 bytes each)
│ Analog Output (AO)      │ AO4: 8 bytes (4 channels @ 2 bytes each)
│ ⋮ (sequential, no gaps) │
└─────────────────────────────────────┘
```

**Allocation Algorithm** (`hwAddressEngine.js:146`):

```javascript
allocateAddresses(stations, templateMap) {
  const ptr = {
    digIn:  0,      // Start digital input at 0
    digOut: 0,      // Start digital output at 0
    anaIn:  512,    // Start analog input at 512
    anaOut: 512,    // Start analog output at 512
  };

  // For each station (sorted by address)
  for (station of stations) {
    // For each slot (sorted by slot number)
    for (slot of station.slots) {
      const tpl = templateMap.get(slot.orderNo);  // Look up DI16/DQ16 spec
      
      // DI16: 2 bytes input, 0 bytes output
      if (tpl.input_bytes > 0) {
        slot.inputAddr = ptr.digIn;   // 0, 2, 4, 6, ... (back-to-back)
        ptr.digIn += tpl.input_bytes; // Advance cursor: 0→2→4→6→...
      }
      if (tpl.output_bytes > 0) {
        slot.outputAddr = ptr.digOut;
        ptr.digOut += tpl.output_bytes;
      }
    }
  }
}
```

**Example allocation for AS02:**

```
Station 1:
  Slot 1 (DI16): inputAddr=0,   outputAddr=null  (ptr: digIn 0→2)
  Slot 2 (DI16): inputAddr=2,   outputAddr=null  (ptr: digIn 2→4)
  Slot 3 (DQ16): inputAddr=null, outputAddr=0   (ptr: digOut 0→2)
  Slot 4 (DI16): inputAddr=4,   outputAddr=null  (ptr: digIn 4→6)
  Slot 5 (DQ16): inputAddr=null, outputAddr=2   (ptr: digOut 2→4)
  Slot 6 (DI16): inputAddr=6,   outputAddr=null  (ptr: digIn 6→8)
  Slot 7 (DQ16): inputAddr=null, outputAddr=4   (ptr: digOut 4→6)
  Slot 8 (DI16): inputAddr=8,   outputAddr=null  (ptr: digIn 8→10)

Station 2:
  Slot 1 (DI16): inputAddr=10,  outputAddr=null  (ptr: digIn 10→12)
  ... (continues sequentially with NO GAPS or alignment)
```

---

### Step 4: Generate CFG Blocks

For each station, the generator emits PCS7 CFG blocks:

#### Device Header Block

```
IOSUBSYSTEM 101, IOADDRESS 1, "6ES7 155-6AU00-0CN0" "V4.2", "IM155-6PN"
BEGIN
  ASSET_ID "2FB00E27CDE64A8BA7B98D7DE1FEEC2F"
  INSTALLATION_DATE ""
  PN_EQUIDISTANT_CYCLE "0"
  HAS_SHARED_SUBMODULES "0"
  ADDITIONAL_INFORMATION ""
  PLANT_LOCATION ""
  PN_MSOT "30"
  PN_FIXED_UPDATE_TIME "0"
  PN_MIN_VERSION ""
  GUI_HIDE "0"
  OBJECT_REMOVEABLE "1"
  IRT_DOMAIN_NAME "syncdomain-default"
  POS_X "350"      (grid layout: 15 devices/row, 90px spacing)
  POS_Y "250"
  SIZE_X "78"
  SIZE_Y "64"
  MODULE_ADD_FLAGS "0"
  PN_DEVICE_SCF_L "32"  (non-zero when I/O modules plugged)
  CAX_APP_ID ""
  PN_GENERATED_SCF "0"
  SHARED_PROXY_DATA ""
  PN_WATCHDOGFACTOR "3"
  OBJECT_COPYABLE "1"
  CREATOR ""
  LIST_SUBMODULES ""
  COMMENT ""
  PN_DEVICE_UPD_TIME "2"  (non-zero when I/O modules plugged)
  PLANT_DESIGNATION ""
  IRT_GROUP_NR "1"
END
```

#### Slot 0 Block (Ethernet Head, Auto-Created)

```
IOSUBSYSTEM 101, IOADDRESS 1, SLOT 0, "6ES7 155-6AU00-0CN0", "IM155-6PN"
AUTOCREATED 
BEGIN 
  ASSET_ID "3A7B9C0D1E2F4A5B6C7D8E9F0A1B2C3D"
  MACADDRESS "080006010000"
  IPACTIVE "1"
  IPADDRESS "C0A80101"        (192.168.1.1 in hex: C0 A8 01 01)
  SUBNETMASK "FFFFFF00"
  ROUTERADDRESS "C0A80103"    (192.168.1.3)
  ROUTERACTIVE "0"
  ISOACTIVE "0"
  ... (24 more fields, all standard for ET200SP IM155)
END 
```

#### I/O Module Slot Block (Slot 1: DI16)

```
IOSUBSYSTEM 101, IOADDRESS 1, SLOT 1, "6ES7 131-6BH00-0BA0", "DI16"
BEGIN
  ASSET_ID "4B8C9D0E1F2A3B4C5D6E7F8A9B0C1D2E"
  INSTALLATION_DATE ""
  PN_EQUIDISTANT_CYCLE "0"
  CPU_NO "1"
  ALARM_OB_NO "40"
  OBJECT_REMOVEABLE "1"
  POS_X "0"
  POS_Y "0"
  SIZE_X "0"
  SIZE_Y "0"
  MODULE_ADD_FLAGS "0"
  CAX_APP_ID ""
  OBJECT_COPYABLE "1"
  CREATOR ""
  COMMENT ""
  IRT_GROUP_NR "1"
  REDUNDANCY_NO "1"
  
  LOCAL_IN_ADDRESSES
    ADDRESS  0, 0, 2, 0, 0, 0    (input: addr=0, byte_count=2)
  
  SYMBOL  I , 0, "XV1001_GSH", "Open Limit"       (channel 0 @ byte offset 0)
  SYMBOL  I , 1, "XV1001_GSL", "Closed Limit"     (channel 1 @ byte offset 1)
  SYMBOL  I , 2, "XV1002_GSH", "Open Limit"       (channel 2 @ byte offset 0 of byte 1)
  ... (16 channels total)
  
END
```

**ADDRESS format explanation:**
```
ADDRESS  <start_byte>, <unused>, <byte_count>, <pip_no>, <unused>, <unused>

Example: ADDRESS  0, 0, 2, 0, 0, 0
  - Process image byte: 0 (first 2 bytes: 0–1)
  - Byte count: 2 (DI16 → 16 channels in 2 bytes)
  - PIP (process image partition): 0 (single partition)
```

**SYMBOL format explanation:**
```
SYMBOL  <identifier> , <offset>, "<tag>", "<description>"

Example: SYMBOL  I , 0, "XV1001_GSH", "Open Limit"
  - I = Input direction (O for output)
  - 0 = byte offset (DI16 channels are bit-packed; offset = channel index)
  - "XV1001_GSH" = The tag name (from Excel, channel_tag mapping)
  - "Open Limit" = Description
```

#### Generating SYMBOL Offsets

For **digital modules** (DI, DQ), channels are **bit-packed** into bytes:

```
DI16 module at inputAddr=0 (2 bytes, 16 channels):
  Channel 0:  byte offset = 0, bit 0 → SYMBOL offset = 0
  Channel 1:  byte offset = 0, bit 1 → SYMBOL offset = 1
  Channel 2:  byte offset = 0, bit 2 → SYMBOL offset = 2
  ...
  Channel 8:  byte offset = 1, bit 0 → SYMBOL offset = 8
  ...
  Channel 15: byte offset = 1, bit 7 → SYMBOL offset = 15
```

For **analog modules** (AI, AO), channels are **byte-aligned**:

```
AI4 module at inputAddr=512 (8 bytes, 4 channels, 2 bytes per channel):
  Channel 0:  SYMBOL offset = 0 (bytes 512–513)
  Channel 1:  SYMBOL offset = 2 (bytes 514–515)
  Channel 2:  SYMBOL offset = 4 (bytes 516–517)
  Channel 3:  SYMBOL offset = 6 (bytes 518–519)
```

**Symbol offset calculation** (`cfgGenerator.js:162`):

```javascript
function buildSymbolLines(identifier, channels, totalBytes, channelCount) {
  const bytesPerCh = channelCount > 0 ? totalBytes / channelCount : 0;
  
  for (const ch of channels) {
    if (!ch.tag) continue;  // Skip untagged channels
    
    const chIdx = Number(ch.channel) || 0;
    
    // Determine offset based on bytes-per-channel ratio:
    const byteOfs = (bytesPerCh > 0 && bytesPerCh < 1)
      ? chIdx                            // Bit-packed digital: offset = channel index
      : Math.round(chIdx * bytesPerCh); // Byte-aligned analog: offset = channel × bytes
    
    lines.push(`SYMBOL  ${identifier} , ${byteOfs}, "${ch.tag}", "${ch.desc}"`);
  }
  return lines;
}
```

**For AS02 (DI16 + DQ16):**
```
DI16 (2 bytes / 16 channels = 0.125 bytes per channel):
  → bytesPerCh < 1, so offset = chIdx (bit-packed)
  → Offsets: 0, 1, 2, ..., 15

DQ16 (2 bytes / 16 channels = 0.125 bytes per channel):
  → bytesPerCh < 1, so offset = chIdx (bit-packed)
  → Offsets: 0, 1, 2, ..., 15
```

---

### Step 5: Assemble Complete CFG

The generator concatenates blocks in order:

```
FILEVERSION "3.2"
#STEP7_VERSION V5.7 + SP3 + HF3

STATION S7400 , "AS02"
BEGIN 
  ... (baseline, unchanged)
END 

SUBNET INDUSTRIAL_ETHERNET , "Fieldbus"
BEGIN 
  ... (baseline, unchanged)
END 

... (all baseline subnets, racks)

IOSUBSYSTEM 101, IOADDRESS 1, ...  (NEW device header for station 1)
BEGIN
  ...
END 

IOSUBSYSTEM 101, IOADDRESS 1, SLOT 0, ...  (NEW slot 0 for station 1)
AUTOCREATED 
BEGIN 
  ...
END 

IOSUBSYSTEM 101, IOADDRESS 1, SLOT 1, ...  (NEW slot 1 for station 1 — DI16)
BEGIN
  LOCAL_IN_ADDRESSES
    ADDRESS  0, 0, 2, 0, 0, 0
  SYMBOL  I , 0, "XV1001_GSH", ...
  ...
END 

IOSUBSYSTEM 101, IOADDRESS 1, SLOT 2, ...  (NEW slot 2 for station 1 — DI16)
BEGIN
  LOCAL_IN_ADDRESSES
    ADDRESS  2, 0, 2, 0, 0, 0
  SYMBOL  I , 0, "XV1002_GSH", ...
  ...
END 

... (repeat for all 250+ stations and 8 slots each)
```

**Line endings:** CRLF (`\r\n`), ends with two blank lines.

---

## Key Algorithms & Design

### 1. **Station Aggregation**

Excel rows are grouped by `(station_address, slot)` hierarchically. One station can span many Excel rows:

```
Excel Row 1: Addr=1, Slot=1, Ch=0, Tag="XV1001_GSH"
Excel Row 2: Addr=1, Slot=1, Ch=1, Tag="XV1001_GSL"
Excel Row 3: Addr=1, Slot=1, Ch=2, Tag="XV1002_GSH"
...

→ Aggregated into:
  Station[1].Slot[1].Channels = [
    { channel: 0, tag: "XV1001_GSH", ... },
    { channel: 1, tag: "XV1001_GSL", ... },
    { channel: 2, tag: "XV1002_GSH", ... },
    ...
  ]
```

### 2. **Address Allocation: Per-Controller Scoping**

When multiple controllers exist (separate PROFINET networks), each gets independent address cursors:

```javascript
for (const [controllerId, stationList] of stationsByController) {
  const ptr = {
    digIn:  0,    // Reset per controller
    digOut: 0,
    anaIn:  512,
    anaOut: 512,
  };
  // Allocate all stations in this controller group with these cursors
}
```

**AS02 case:** Single controller (101), so one address space is shared across all 250+ stations.

### 3. **Diagnostic Address Allocation**

Diagnostic addresses count **down** from the baseline minimum:

```javascript
const diag = { ptr: (parsedBaseline.minDiag || 16384) - 1 };

// Each module gets a diagnostic address:
diag.ptr--;  // 16383, 16382, 16381, ...
```

**Purpose:** Diagnostic addresses are for non-process-image data (module health, exceptions). They're reserved at the high end of the address space and count downward.

### 4. **PARAMETER Blocks**

Modules may have **parameters** (settings) baked into the CFG:

```javascript
async function buildParamLines(tpl, potentialGroup, db, assignedChannels) {
  // Fetch normalized parameters from hw_module_parameters table
  const params = db.prepare(`
    SELECT * FROM hw_module_parameters
    WHERE signal_type = ? AND order_no = ? AND is_visible = true
  `).all(tpl.signal_type, tpl.order_no);
  
  for (const p of params) {
    if (p.channel_no !== null) {
      // Channel-level: PARAM_NAME, CHANNEL_TYPE , CH_NO, "VALUE"
      lines.push(`  ${p.parameter_name}, ${p.channel_type} , ${p.channel_no}, "${value}"`);
    } else {
      // Module-level: PARAM_NAME, "VALUE"
      lines.push(`  ${p.parameter_name}, "${p.parameter_value}"`);
    }
  }
  
  return ['PARAMETER', ...lines];
}
```

**AS02 example:** DI16/DQ16 modules typically have no special parameters, so this section is empty.

---

## Data Flow: From Database to CFG

```
┌──────────────────────────────────────────────────────────────┐
│ INPUT: hw_imports table                                      │
│   ├─ baseline_cfg: Raw STEP7 file content (parsed)           │
│   ├─ hw_controller_id: FK to hw_controllers                  │
│   └─ status: 'imported' → 'configured' → 'generated'        │
└────────────────────┬─────────────────────────────────────────┘
                     │
┌────────────────────▼─────────────────────────────────────────┐
│ INPUT: hw_signals table (from Excel import)                  │
│   ├─ hw_import_id: FK to hw_imports                          │
│   ├─ station_address, station_name, ip_address              │
│   ├─ slot, module_order_no (DI16, DQ16, etc.)               │
│   ├─ channel, tag, description, signal_type (DI/DO/AI/AO)   │
│   └─ approved: boolean (filter for generation)               │
└────────────────────┬─────────────────────────────────────────┘
                     │
┌────────────────────▼─────────────────────────────────────────┐
│ INPUT: hw_module_templates table (hardware catalogue)        │
│   ├─ order_no: "6ES7 131-6BH00-0BA0" (unique identifier)    │
│   ├─ signal_type: "DI", "DO", "AI", "AO", "PA", "MIXED"    │
│   ├─ hw_category: "station", "slot", "subslot"              │
│   ├─ input_bytes, output_bytes: Process image size           │
│   ├─ in_identifier, out_identifier: "I", "Q", "IW", "QW"    │
│   ├─ param_template: Default parameters (as text)            │
│   ├─ body_template: Captured PCS7 block (with placeholders)  │
│   └─ mlfb: Part number (e.g. "6ES7 131-6BH00-0BA0")         │
└────────────────────┬─────────────────────────────────────────┘
                     │
                     ▼
           (Station → Slot → Channel aggregation)
                     │
                     ▼
           (Address allocation with cursors)
                     │
                     ▼
          (Generate blocks per family/type)
                     │
┌────────────────────▼─────────────────────────────────────────┐
│ OUTPUT: hw_generated_cfgs table                              │
│   ├─ hw_import_id: FK to hw_imports                          │
│   ├─ cfg_text: Full .cfg file (CRLF line endings)           │
│   ├─ stats: JSON { stations, modules, signals, warnings }    │
│   └─ generated_at: timestamp                                 │
└──────────────────────────────────────────────────────────────┘
```

---

## Special Cases & Edge Behaviors

### 1. **Mixed-Type Modules (MIXED)**

A module with both input and output channels (e.g., DIQ8: DI + DQ on one card):

```javascript
const isDigitalMixed = isMixed && !(tpl && tpl.default_datatype);

if (isDigitalMixed) {
  // Channels split by signalType:
  // DI channels → INPUT direction (identifier "I")
  // DO channels → OUTPUT direction (identifier "Q")
  symbolLines.push(...buildSymbolLines('I', channels.filter(c => c.signalType === 'DI'), 0, 1));
  symbolLines.push(...buildSymbolLines('O', channels.filter(c => c.signalType === 'DO'), 0, 1));
}
```

### 2. **PA (PROFIBUS PA) Devices**

CFU_PA (PA master on PROFINET) stations have special handling:

- **Slot 1:** DIQ8 (digital, user-added)
- **Slot 2:** PA Master composite (auto-created infrastructure)
- **Slot 3+:** PA transmitters (one per device on PA segment)

Each PA transmitter slot emits 3 blocks:
1. Slot header (carries DIAGNOSTIC address)
2. Subslot 1: signal data (input/output process image bytes)
3. Subslot 2: service block (auto-created diagnostics)

```javascript
for (let fi = 0; fi < funcCount; fi++) {
  const ssNo = fi + 1;
  const ssInAddr  = slot.inputAddr  + fi * perSubslotBytes;
  const ssOutAddr = slot.outputAddr + fi * perSubslotOutBytes;
  // Emit subslot block with address/symbol lines
}
```

### 3. **Scalance Network Switches**

Scalance devices are rendered entirely from GSDML (vendor descriptor), with ports populated from `hw_module_templates.port_config` (JSON):

```javascript
function renderScalance(station, templateMap, ioNo, diag, db) {
  const headTpl = findTemplate(templateMap, station.slots.get(0).orderNo);
  const ports = JSON.parse(headTpl.port_config || '[]');
  
  for (const p of ports) {
    if (p.type === 'port') {
      out.push(blocks.scalancePortBlock({ ... }));
    }
  }
}
```

### 4. **Auto-Created Subslots**

ET200SP and CFU_PA have **fixed subslot structures** captured in `hw_default_children`:

```
hw_default_children:
  parent_order_no: "6ES7 155-6AU00-0CN0"  (IM155 head)
  position_kind: "subslot"
  position: 2, child_order_no: "_S7H_IO_NORM_INTERFACE_CT"  (PN-IO interface)
  position: 3, child_order_no: "6ES7 135-6xx00-0xx0"       (RJ45 port 1)
  position: 4, child_order_no: "6ES7 135-6xx00-0xx0"       (RJ45 port 2)
```

When a station is created, these are materialized into `hw_slot_subslots` rows (auto-create):

```javascript
async function materializeDefaultTree(db, importId, addr, headOrderNo) {
  const slotRows = db.prepare(`
    SELECT position, child_order_no FROM hw_default_children
    WHERE parent_order_no=? AND position_kind='slot'
  `).all(headOrderNo);
  
  for (const s of slotRows) {
    db.prepare(`INSERT INTO hw_slot_subslots (...) VALUES (...)`).run(...);
  }
}
```

---

## Template Lookup: "Ground-Truth Rule 6"

**Critical design pattern:** When a PCS7 block's structure varies by device model, the generator uses **captured body text** instead of hardcoded field lists.

```javascript
const slotModuleTpl = await findSlotModuleTemplate(db, slot.orderNo);
if (slotModuleTpl && slotModuleTpl.body_template) {
  // Use the real, per-order_no body (e.g., GSDML PN_TI/PN_TO fields)
  out.push(blocks.ioModuleBlockFromTemplate({ ... bodyTemplate: slotModuleTpl.body_template ... }));
} else {
  // Fall back to generic ET200SP fields (CPU_NO, ALARM_OB_NO, etc.)
  out.push(blocks.ioModuleBlock({ ... }));
}
```

**Placeholders in templates:**
```
body_template: "  ASSET_ID \"{{ASSET_ID}}\"\n  POS_X \"{{POS_X}}\"\n  PN_DEVICE_SCF_L \"32\""

Filled with:
  {{ ASSET_ID }} → new GUID
  {{ POS_X }}    → calculated grid position
  {{ POS_Y }}    → calculated grid position
```

This approach is **future-proof:** when a new device family (e.g., Festo controller) is added to the catalogue, no code changes are needed — just populate its `body_template` in the database.

---

## Warnings & Diagnostics

During generation, the system collects **warnings** for later user review:

```javascript
const warnings = [];

function resolveIdentifier(tpl, dir, hasTaggedChannels, warnings, ctx) {
  const explicit = dir === 'in' ? tpl.in_identifier : tpl.out_identifier;
  if (!explicit && hasTaggedChannels) {
    warnings.push(
      `Station ${ctx.addr} slot ${ctx.slot}: no ${dir} identifier defined ` +
      `for signal type ${tpl.signal_type} — using default "${fallback}". Set it in the Catalogue.`
    );
  }
  return explicit || fallback;
}
```

**Common warnings:**
- Missing SYMBOL identifier (using fallback default)
- No template found for a subslot profile
- Address space exhausted (though PCS7 allows up to 2048 bytes per direction)

---

## Summary: AS02 CFG Generation

For the 2000-CM AS02 scenario:

1. **Input:** Baseline .cfg (minimal ET200SP setup) + Excel with 6000 rows (2000 CMs × 3 channels)
2. **Aggregation:** Excel rows → ~250 stations × ~8 slots × ~16 channels per module
3. **Address allocation:** 
   - DI modules pack sequentially: 0, 2, 4, 6, ... (2 bytes per DI16)
   - DQ modules pack sequentially: 0, 2, 4, 6, ... (2 bytes per DQ16)
   - Total: ~250 stations × 3 DI slots × 2 bytes = ~1500 bytes digital input space
4. **CFG generation:** One device header + slot 0 + 8 slots (each with SYMBOL lines) per station
5. **Output:** 10,000+ line CFG file, preserving baseline + appending new device blocks

**Key numbers:**
- ~250 stations × 8 slots = 2000 modules total
- ~1500 bytes digital input, ~1500 bytes digital output (back-to-back, no gaps)
- ~250 diagnostic addresses (16383 down to 16134)
- Grid layout: 250 stations across 17 rows (15 per row), 92px spacing

---

## References in Codebase

| File | Purpose |
|------|---------|
| `cfgParser.js` | Parse existing PCS7 .cfg files |
| `cfgGenerator.js` | Generate new device blocks + assemble CFG |
| `hwAddressEngine.js` | Allocate process-image addresses |
| `cfgBlocks.js` | Generate PCS7 block text (headers, slots, modules) |
| `hwExcelParser.js` | Parse Excel IO lists |
| `hwConfig.js` | HTTP routes (`POST /imports/:id/generate`) |
| `channelGroups.js` | Multi-datatype channel addressing |
| `autoSlotResolver.js` | Load auto-created subslot defaults |
