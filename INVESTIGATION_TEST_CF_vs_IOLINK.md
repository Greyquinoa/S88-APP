# Investigation: Test-CF vs IOLink Family Handling

## Summary
**Test-CF family does NOT exist in the codebase.** IOLink is also not explicitly listed as a family. Both would be treated as **GSDML** (generic 3rd-party PROFIBUS/PROFINET devices).

## Key Findings

### 1. Family Derivation (cfgCatalogueParser.js)
The codebase has **13 explicit families** defined in `FAMILY_RULES` (lines 36-111):
- **Siemens ET200 families**: ET200SP, ET200eco, ET200M, ET200S, ET200pro, ET200AL, ET200iSP
- **Siemens infrastructure**: CFU, CFU_PA, S7-300, S7-400, SCALANCE
- **3rd-party/generic**: ASi, SENTRON, SINAUT, HMI, GSDML
- **Unknown**: Fallback for anything that doesn't match rules

**Neither Test-CF nor IOLink appears in FAMILY_RULES.**

The matching rules are order-number-based (Siemens MLFB codes, GSDML patterns, etc.):
```javascript
const FAMILY_RULES = [
  [/^META[/\\]PA/i,         'CFU_PA'],
  [/^6GF/,                  'CFU'],
  [/^6ES7 1[3589]\d-6/,     'ET200SP'],
  // ... more specific rules ...
  [/^GSDML/i,               'GSDML'],     // <-- IOLink & Test-CF would match here
];
```

### 2. Family-Specific Generation (cfgGenerator.js, lines 839-851)

Only **3 families** get special rendering logic:
```javascript
if (family === 'CFU_PA') {
  return renderCfuPa(...);
}
if (family === 'Scalance') {
  return renderScalance(...);
}
if (family === 'ET200SP') {
  return renderEt200sp(...);
}
// Generic fallback for all other families (including GSDML, Festo, HMI, etc.)
```

**Test-CF, IOLink, and all other non-explicit families use the generic fallback path** (lines 851-929).

### 3. Generic Fallback Rendering
The generic path is **fully family-agnostic** and handles generation identically for:
- **GSDML** devices (IOLink, Test-CF, etc.)
- **Festo** CPX modules
- **HMI** panels
- **ET200AL, ET200eco, ET200pro, ET200S, ET200iSP**
- **ASi, SENTRON, SINAUT** devices

Generic path behavior:
1. Looks up device header template by order_no (captured from baseline CFG)
2. Fills placeholders in body_template (ASSET_ID, POS_X, POS_Y)
3. Reuses SLOT 0 template if captured; falls back to hardcoded block
4. Emits PN-IO interface from generic template `GENERIC_IFACE_ORDER_NO`
5. Materializes remaining SLOT 0 subslots from `auto_slots_seed` or parsed `hw_slot_subslots`

### 4. Module Display (Frontend)

The same generic logic applies to displaying modules in project config:
- **No family-specific UI code** — modules are displayed from the database templates regardless of family
- **Templates are per-order_no, not per-family** — the body_template field stores the actual PCS7 block structure for any device type
- A Test-CF or IOLink device uses its order_no's captured template (extracted from baseline CFG during import)

## Conclusion

**Test-CF and IOLink use the SAME generic code path for both generation and display**, because:

1. ✅ Neither family is explicitly recognized — both are classified as **GSDML**
2. ✅ They share the **generic fallback renderer** in cfgGenerator.js
3. ✅ They use **identical template-lookup logic** (no per-family templates)
4. ✅ Their block structure is **captured from baseline CFG** → stored in hw_module_templates → reused for generation
5. ✅ **No family-specific business logic** differentiates them from Festo, HMI, or other GSDML devices

### Why This Design?
The system is intentionally **family-agnostic** at the generation layer. Family distinction (CFU_PA, Scalance, ET200SP) only exists for devices with **known, hard-coded slot/subslot structures** that need special template handling. All other devices fall back to:
- Template-driven body text (captured during import)
- Generic slot/subslot iteration
- Shared address/diagnostic allocation

This ensures **any new 3rd-party device (Test-CF, IOLink, etc.) works out-of-the-box** without code changes.
