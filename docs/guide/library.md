# Library

The Library is the master catalog of Control Module (CM), Equipment Module (EM), and Equipment Phase (EPH) types your project can use. It's loaded from a Siemens `SIE_LIB.XML` export and shared across all projects.

There are five sub-tabs: **Upload Library**, **Type Configuration**, **Composite CM Types**, **Mode Commands**, and **Audit Log**.

## Upload or replace the library

1. Go to **Upload Library**.
2. Drag `SIE_LIB.XML` onto the panel, or click to browse.
3. Once loaded, you'll see a confirmation with the CM/EM/EPH counts and the last-updated timestamp.

![Upload Library tab showing a loaded library](/screenshots/library-upload.png)

Uploading again replaces the current library. This only needs to be done once — the library persists in the database and is shared by every project.

## Configure types

**Type Configuration** lets you search and inspect every CM/EM/EPH type in the library.

1. Filter by type (All / CMT / EMT / EPH) and search by name.
2. Select a type to see its **Blocks**, **Inputs**, and **Outputs**.
3. In **Blocks**, toggle optional blocks on or off — required blocks can't be disabled, and a block can also be marked "conditional."
4. In **Inputs**/**Outputs**, edit a variable's default value, or toggle whether it's usable in mappings.
5. Use the trash icon to remove a type from the library entirely.

![Type Configuration tab](/screenshots/library-type-configuration.png)

Changes here save automatically.

## Build composite CM types

A composite groups several CM types together into one reusable template — useful for equipment made of multiple linked modules (e.g. a valve with its NIF companion block).

1. Go to **Composite CM Types**.
2. Create a new composite, or select an existing one.
3. Add, remove, or reorder its members.
4. Wire connections between members (interconnections, or static/derived values).
5. If the composite needs a valve-command matrix, configure its columns and mode rows.
6. Set up per-member IO-connection rules so members auto-wire to hardware inputs.

![Composite CM Types tab](/screenshots/library-composite-cm-types.png)

Composites you create here are used throughout the app — in [Unit Types](/guide/unit-types), [EPH/EM Import](/guide/eph-em-import) type mappings, and [Instances](/guide/instances) via **Add Composite**.

## Manage mode commands

**Mode Commands** holds the named-command-to-integer lookup table used in matrix cell dropdowns (e.g. valve command matrices).

![Mode Commands tab](/screenshots/library-mode-commands.png)

Click **Edit** to add, remove, or rename rows, then **Save**.

## Valve sequencing (IEMT_SEQ)

The matrix decides **which** valves open in each mode (block IEMT_MTX). Valve sequencing, which is optional, decides the **order** they open in. It is written to a second block, **IEMT_SEQ**, in the same CM.

It is off by default. A matrix composite without sequencing generates exactly the same output as before.

### Enter the sequence

1. Open a composite with **Matrix CM** checked.
2. Below the **Mode × CM Matrix**, tick **Valve sequencing (IEMT_SEQ)**.
3. In the **Valve sequence** grid (rows = valves, columns = modes, same layout as the matrix), enter each valve's step:
   - `1` = opens first, `2` = opens second, … up to the number of valves.
   - `0` or blank = the valve is not part of that mode's sequence.
4. **Save**. A sequence with errors can't be saved.

Options:

| Option | Default | Effect |
|---|---|---|
| Allow parallel steps | off | Lets two or more valves share a step, so they open together. When off, a step number may be used only once per mode. |
| Gaps in a sequence are errors | off | A missing step (e.g. `1, 2, 4`) is a warning by default. Tick this to make it an error. |

### Checks

| Check | Level | Example message |
|---|---|---|
| Step must be a whole number | error | `Mode 4 / XV102: step "2.5" is not a whole number — use 0 (not in sequence) or 1..5.` |
| Step within 0 .. number of valves | error | `Mode 1 / XV102: step 7 is out of range — allowed 0..5 (number of valves).` |
| No duplicate step in a mode (unless parallel steps are allowed) | error | `Mode 4: step 2 is assigned to XV102 and XV103 — each step may hold one valve. …` |
| No gaps (sequence must run 1, 2, 3 … from 1) | warning (error if the option is on) | `Mode 4: sequence has a gap — step 3 is missing (steps used: 1, 2, 4).` |
| Mode slot exists in the block | error | `Mode 6: IEMT_SEQ has no slot Mode06 (block defines Mode01..Mode05).` |
| Valve count within the block's RCM slots | error | `11 valves defined but IEMT_SEQ only has RCM01..RCM10 …` |

The block limits are read from the library: the **IEMT_SEQ** block if it is in the library, otherwise the `ModeXX` slots of **IEMT_MTX**. If neither block is in the library, the limit checks are skipped. Grid cells with a problem get a red (error) or amber (warning) border; hover a cell to see the message and its field reference (e.g. `Mode04.RCM02`).

The sequence is not cross-checked against the matrix's command values.

### What is generated

IEMT_SEQ is written with the **same writer and layout as IEMT_MTX**: one `ModeXX` structure per matrix mode (slot `ModeXX` = mode number, as in IEMT_MTX). Each holds `iModeNr` and one `RCMyy` per valve, followed by the block's trailing structure variables (IEMT_MTX: `Mtx`, `MtxIn`; IEMT_SEQ: `MtxIn`, `Q` — as in a PCS 7 export). Otherwise the only difference is the RCM values: IEMT_MTX holds command codes, IEMT_SEQ holds steps. `RCMyy` is valve *yy* (the *yy*-th row of the matrix), and its value is that valve's step. All valves are written for every mode, with `0` for valves that are not sequenced.

The block is written as `<CM type>\IEMT_SEQ` inside the same CM as IEMT_MTX. The PCS 7 CM type must therefore contain an IEMT_SEQ block.

### Worked example

Mode 4 ("Fill") opens five valves one after another:

| Valve \ Mode | 1 Idle | 4 Fill |
|---|---|---|
| XV101 (RCM01) | 0 | 1 |
| XV102 (RCM02) | 0 | 2 |
| XV103 (RCM03) | 0 | 3 |
| XV104 (RCM04) | 0 | 4 |
| XV105 (RCM05) | 0 | 5 |

Generated IEMT_SEQ values:

| Name | Value |
|---|---|
| Mode01.iModeNr | 1 |
| Mode01.RCM01 … RCM05 | 0 |
| Mode04.iModeNr | 4 |
| Mode04.RCM01 | 1 |
| Mode04.RCM02 | 2 |
| Mode04.RCM03 | 3 |
| Mode04.RCM04 | 4 |
| Mode04.RCM05 | 5 |

### CSV

**Export CSV** / **Import CSV** in the sequence grid use the same layout as the matrix CSV (`CM \ Mode` corner cell, `4. Fill` mode headers, one row per valve). The cell values are steps. Import matches valves by name and modes by number, replaces the current steps, and reports any rows or modes that aren't in the matrix.

### Sequence view

Below the grid, a read-only **Sequence view** shows the opening order without needing any PCS 7 knowledge. It uses each valve's **tag** (the matrix column name, e.g. `XV-101`, or `RCMyy` if the column has no name) and never bare valve numbers.

- **Mode tabs** — *All modes*, *Mode 1*, *Mode 2*, … labelled with the real mode number (`iModeNr`), not the slot name. A warning icon marks any mode with a problem.
- **All modes** — one row per mode with its chain, e.g. `XV-101 ➜ XV-103 ➜ XV-102`. Valves that open together sit in a dashed box. The rows animate in a loop to show the order; hover a valve to highlight it in every mode; click a row to open that mode.
- **Mode detail** — the steps run left to right with connectors. Each valve is a card (tag, `RCMyy` below, status **CLOSED / OPENING / OPEN** with a rotating gate icon). It plays once when you open a mode and stops with everything OPEN; click a step, or the mode tab again, to replay. A sentence summarises the order, e.g. *"Mode 4: XV-101 opens first, then XV-102 and XV-103 together."* Valves with step 0 are listed under **Not in sequence**.
- **Problems** — duplicate steps (unless parallel steps are allowed), gaps and invalid values show an amber badge on the valve and on the mode tab and overview row, with the exact reason and field reference (e.g. `Mode04.RCM02`). The view does not compare the sequence with the matrix's command values.

Keyboard (click the view first): a number key selects that mode, **Space** plays/pauses (or replays when finished), **←** / **→** step, **Esc** returns to *All modes*.

The view follows your system's light/dark setting, respects *reduce motion* (no animation and no autoplay; step with the arrow keys), and shows a visible focus outline. It updates as you type, is hidden when no sequence data exists, and also appears read-only in a matrix instance's **Parameters** panel.

Generation logs one line per CM instance (`IEMT_SEQ — n mode(s), m valve(s) sequenced, k warning(s)`) and a summary line. Errors stop generation with a message that names the composite.

## Review the audit log

**Audit Log** shows every create/update/delete change made to the library, with before/after field values.

![Audit Log tab](/screenshots/library-audit-log.png)

Filter by action type, user, or date range to find a specific change.

## Common issues

**The sidebar shows "No library loaded."**
Go to Upload Library and upload your `SIE_LIB.XML` file — nothing else in the app works until a library exists.

**A CM type I need is missing after a re-upload.**
Re-uploading replaces the whole library. If a type existed before and doesn't appear in your new file, it will no longer be available — check the Audit Log to confirm what changed.

**I can't tell why a block won't toggle off.**
Required blocks are always on and can't be disabled — only blocks marked optional in Type Configuration can be toggled.
