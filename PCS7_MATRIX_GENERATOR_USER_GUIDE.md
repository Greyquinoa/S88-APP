# PCS7 Matrix Generator — User Manual

Import plant data, configure hardware, and generate PCS7 XML — step by step.

---

## Table of Contents

1. [Getting Started](#getting-started)
2. [Projects](#projects)
3. [IO Import](#io-import)
4. [EPH/EM Import](#ephm-import)
5. [Library](#library)
6. [Unit Types](#unit-types)
7. [Hierarchy](#hierarchy)
8. [Instances](#instances)
9. [HW Config](#hw-config)
10. [Generate](#generate)
11. [Troubleshooting / FAQ](#troubleshooting--faq)

---

## Getting Started

PCS7 Matrix Generator has no login — open the app and you're in. Here's the fastest path from a blank slate to your first generated XML file.

### 1. Create a project

Go to **Projects** and click **New project**. Give it a name and click **Create** — it loads automatically.

Add at least one **user project** (e.g. `AS01`) underneath it. Each user project produces its own XML file later, so you need at least one before you can generate anything.

See: [Projects](#projects)

### 2. Upload your CM/EM/EPH library

Go to **Library → Upload Library** and upload your `SIE_LIB.XML` file. This only needs to be done once — the library is shared across all projects.

See: [Library](#library)

### 3. Bring in your plant data

Depending on what you're starting from:

- If you have a **plant IO/signal list** (Excel), use [IO Import](#io-import) — upload it, map its columns, review the assignments, and promote it into instances.
- If you have a **Physical Model / equipment matrix**, use [EPH/EM Import](#ephm-import) instead.

Either path ends with real instances appearing in your project.

### 4. Organize your plant hierarchy (optional)

If you didn't build one automatically during import, use [Hierarchy](#hierarchy) to create the folder structure your instances will be filed under. You can also skip this — the app falls back to one default folder.

### 5. Finish and generate

Go to [Instances](#instances) and confirm every instance has a **User Project**, a **Controller**, and (if you built one) a **Folder**. Once they do, click **Generate XML**.

You'll land on [Generate](#generate), where your XML files are ready to preview and download.

---

That's the shortest useful path through the app. For hardware-specific setup (stations, modules, MRP redundancy) see [HW Config](#hw-config); for reusable unit templates see [Unit Types](#unit-types).

If something doesn't work as expected, check the [Troubleshooting / FAQ](#troubleshooting--faq) page next.

---

## Projects

Projects are where all your work lives. Every import, hierarchy, and instance you create belongs to a project, and each project can contain multiple **user projects** — one per AS station — each of which produces its own XML file when you generate.

### Create a new project

1. Click **New project** in the top right.
2. Type a name (e.g. `Plant_A`).
3. Click **Create**.

The project becomes active immediately and appears in the Saved Projects list.

### Load an existing project

Click anywhere on a project's row in the Saved Projects table to load it. The sidebar updates to show the active project name, along with a running summary of its library counts and instance count.

### Delete a project

Click the trash icon on the right of a project's row, then confirm. **This cannot be undone.**

### Add a user project

One XML file is generated per user project (e.g. `AS01.xml`, `AS02.xml`). To add one:

1. Under **User Projects**, click **Add user project**.
2. It's auto-named `AS01`, `AS02`, etc. — rename it inline if you'd like something more specific.

You can add as many user projects as your plant has AS stations. Remove one with the trash icon next to its name — if any instances still reference it, you'll be asked to confirm.

### Set up PCS7 project IDs

Each user project needs a set of PCS7 identifiers (Project Name/ID, Device Name/ID, CPU ID, Process Cell/ID, Unit Name/ID, CM Folder ID, Export User, Unit Author) before you can generate correct XML. There are two ways to fill these in:

- **Upload a PCS7 XML export** — click the upload icon next to a user project to open the config modal, then upload a SimaticML export. The fields auto-fill from the file.
- **Edit manually** — expand the PCS7 Project Config panel for a user project and type the values in directly, then click **Save**.

### Common issues

**A project I expected to see isn't in the list.**
Projects are shared across everyone using the app — there's no per-user filtering. If a project is missing, confirm you're looking at the right database/environment, or ask whoever last worked on it whether it was deleted.

**I can't tell which project is currently active.**
Check the sidebar — it always shows the current project name under **Project**, along with its library and instance counts. If it shows a dash, no project is loaded yet.

---

## IO Import

Upload your plant's Control Module IO/signal list (an Excel file) here, map it to the fields the app understands, and promote it into real instances in your project.

The screen has six sub-tabs: **Function Mapping**, **Upload**, **Column Mapping**, **Hierarchy**, **Review**, and **Auto Workflow**. Most of these stay locked until you've uploaded and selected a file.

### 1. Upload your IO list

1. Go to the **Upload** tab.
2. Click **+ Upload IO List**, or drag your Excel file onto the panel.
3. If the file has multiple sheets, pick the one to import.
4. Optionally choose a saved **Column Map** preset to auto-apply your usual field mapping.

Uploaded imports are listed on the left. Click one to select it as the active import — the other tabs unlock once one is selected.

**Reimport** (the refresh icon) lets you replace the file behind an existing import while keeping its saved column mappings. **Delete** (the trash icon) removes an import entirely.

### 2. Set up function mapping (optional but recommended)

The **Function Mapping** tab lets you define reusable rules like "function code XV → CM type CCM_VALVE," so the app can automatically suggest a CM type for each row later. Save a named preset here once, and reuse it on every future import.

### 3. Map your columns

Once an import is selected, go to **Column Mapping** to tell the app which Excel column holds which field — tag name, description, signal type, CM type, AS assignment, and so on.

You can save this mapping as a named preset so you don't have to redo it for similar files in the future.

### 4. Build the hierarchy (optional)

The **Hierarchy** tab can auto-build a folder structure from your tag naming convention. If you skip this, everything falls back into a single default ProcessCell folder — you can also build the hierarchy manually later on the [Hierarchy](#hierarchy) screen.

### 5. Review and promote

The **Review** tab is where you check the app's work before committing it to your project.

- Each row shows the tag, its assigned CM type, its resolved hierarchy path, and its status.
- Use the filter chips (**All / Auto / Approved / Manual / Unresolved**) to narrow the list.
- Edit a row's assigned type directly in its dropdown if the automatic guess is wrong.
- Click **Approve all auto** to accept every automatically-assigned row at once.
- Click **Promote to project** when you're happy with the review — this creates the actual instances in your project.

### 6. Or, run it all at once

The **Auto Workflow** tab runs upload → column mapping → type assignment → promotion as a single one-click pipeline, useful once you already have a known-good column map and function mapping saved from a previous import.

### Sending IO data to hardware configuration

If your IO list also needs to drive hardware setup, use **Import Hardware** after uploading (once the AS-assignment column is mapped). This splits the rows by controller and sends them to the [HW Config](#hw-config) screen for hardware ingestion.

### Common issues

**Some rows show "Unresolved" in Review.**
The app couldn't automatically match a function code to a CM type. Go to the Review tab, filter by **Unresolved**, and manually assign a CM type to each of those rows.

**A tab I need is greyed out.**
Column Mapping, Hierarchy, Review, and Auto Workflow are disabled until you've selected an uploaded import from the Upload tab's list — a fresh page load resets this selection, so you may need to click your import again.

**I uploaded the wrong file.**
Use **Reimport** to replace the file on the existing import (keeps your column mapping), or delete the import and start over.

---

## EPH/EM Import

This is a separate import pipeline from [IO Import](#io-import), used for **Equipment Phase (EPH)** and **Equipment Module (EM)** rows rather than Control Module IO rows. Use it when your source data describes units and their equipment types (e.g. a Physical Model matrix) instead of individual signals.

The screen has three visible sub-tabs: **Type Mappings**, **Upload**, and **Review**.

### 1. Define type mappings

Before uploading, set up how values in your Excel file map to composite CM types.

1. Go to **Type Mappings**.
2. Create a new config, or select an existing one.
3. For each Excel column value you expect (e.g. a type code), map it to the composite CM type it should instantiate, with a match mode and priority.

Save this as a named config so you can reuse it across uploads.

### 2. Upload your file

1. Go to **Upload**.
2. Click **+ Upload EPH/EM List**, or drag your file onto the panel.
3. Choose which column identifies the unit, and select the type-mapping config to apply.

Previously uploaded imports are listed under **Stored Imports** — click one to select it as active.

### 3. Review and promote

1. Go to **Review**.
2. Check each row's proposed assignment; patch or reject individual rows as needed.
3. Run auto-assignment if you haven't already.
4. If the app detects a naming conflict with an existing instance, a conflict resolution dialog appears — resolve each conflict before continuing.
5. Click **Promote** to create the resulting Unit Instances in your project.

### Common issues

**Review is greyed out.**
You need to select a stored import from the Upload tab first — the tab unlocks once an import is active.

**Promotion is blocked by a naming conflict.**
This means a row would create an instance with a name that already exists. Resolve each conflict in the dialog that appears (typically by renaming or skipping the conflicting row) before promotion can continue.

**I don't see the type I need in Type Mappings.**
Make sure the type exists in your [Library](#library) first — as a composite CM type. Type Mappings can only point to composites that are already defined.

---

## Library

The Library is the master catalog of Control Module (CM), Equipment Module (EM), and Equipment Phase (EPH) types your project can use. It's loaded from a Siemens `SIE_LIB.XML` export and shared across all projects.

There are five sub-tabs: **Upload Library**, **Type Configuration**, **Composite CM Types**, **Mode Commands**, and **Audit Log**.

### Upload or replace the library

1. Go to **Upload Library**.
2. Drag `SIE_LIB.XML` onto the panel, or click to browse.
3. Once loaded, you'll see a confirmation with the CM/EM/EPH counts and the last-updated timestamp.

Uploading again replaces the current library. This only needs to be done once — the library persists in the database and is shared by every project.

### Configure types

**Type Configuration** lets you search and inspect every CM/EM/EPH type in the library.

1. Filter by type (All / CMT / EMT / EPH) and search by name.
2. Select a type to see its **Blocks**, **Inputs**, and **Outputs**.
3. In **Blocks**, toggle optional blocks on or off — required blocks can't be disabled, and a block can also be marked "conditional."
4. In **Inputs**/**Outputs**, edit a variable's default value, or toggle whether it's usable in mappings.
5. Use the trash icon to remove a type from the library entirely.

Changes here save automatically.

### Build composite CM types

A composite groups several CM types together into one reusable template — useful for equipment made of multiple linked modules (e.g. a valve with its NIF companion block).

1. Go to **Composite CM Types**.
2. Create a new composite, or select an existing one.
3. Add, remove, or reorder its members.
4. Wire connections between members (interconnections, or static/derived values).
5. If the composite needs a valve-command matrix, configure its columns and mode rows.
6. Set up per-member IO-connection rules so members auto-wire to hardware inputs.

Composites you create here are used throughout the app — in [Unit Types](#unit-types), [EPH/EM Import](#ephm-import) type mappings, and [Instances](#instances) via **Add Composite**.

### Manage mode commands

**Mode Commands** holds the named-command-to-integer lookup table used in matrix cell dropdowns (e.g. valve command matrices).

Click **Edit** to add, remove, or rename rows, then **Save**.

### Valve sequencing (IEMT_SEQ)

The matrix decides **which** valves open in each mode (block IEMT_MTX). Valve sequencing, which is optional, decides the **order** they open in. It is written to a second block, **IEMT_SEQ**, in the same CM.

It is off by default. A matrix composite without sequencing generates exactly the same output as before.

#### Enter the sequence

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

#### Checks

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

#### What is generated

IEMT_SEQ is written with the **same writer and layout as IEMT_MTX**: one `ModeXX` structure per matrix mode (slot `ModeXX` = mode number, as in IEMT_MTX). Each holds `iModeNr` and one `RCMyy` per valve, followed by the block's trailing structure variables (IEMT_MTX: `Mtx`, `MtxIn`; IEMT_SEQ: `MtxIn`, `Q` — as in a PCS 7 export). Otherwise the only difference is the RCM values: IEMT_MTX holds command codes, IEMT_SEQ holds steps. `RCMyy` is valve *yy* (the *yy*-th row of the matrix), and its value is that valve's step. All valves are written for every mode, with `0` for valves that are not sequenced.

The block is written as `<CM type>\IEMT_SEQ` inside the same CM as IEMT_MTX. The PCS 7 CM type must therefore contain an IEMT_SEQ block.

#### Worked example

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

#### CSV

**Export CSV** / **Import CSV** in the sequence grid use the same layout as the matrix CSV (`CM \ Mode` corner cell, `4. Fill` mode headers, one row per valve). The cell values are steps. Import matches valves by name and modes by number, replaces the current steps, and reports any rows or modes that aren't in the matrix.

#### Sequence view

Below the grid, a read-only **Sequence view** shows the opening order without needing any PCS 7 knowledge. It uses each valve's **tag** (the matrix column name, e.g. `XV-101`, or `RCMyy` if the column has no name) and never bare valve numbers.

- **Mode tabs** — *All modes*, *Mode 1*, *Mode 2*, … labelled with the real mode number (`iModeNr`), not the slot name. A warning icon marks any mode with a problem.
- **All modes** — one row per mode with its chain, e.g. `XV-101 ➜ XV-103 ➜ XV-102`. Valves that open together sit in a dashed box. The rows animate in a loop to show the order; hover a valve to highlight it in every mode; click a row to open that mode.
- **Mode detail** — the steps run left to right with connectors. Each valve is a card (tag, `RCMyy` below, status **CLOSED / OPENING / OPEN** with a rotating gate icon). It plays once when you open a mode and stops with everything OPEN; click a step, or the mode tab again, to replay. A sentence summarises the order, e.g. *"Mode 4: XV-101 opens first, then XV-102 and XV-103 together."* Valves with step 0 are listed under **Not in sequence**.
- **Problems** — duplicate steps (unless parallel steps are allowed), gaps and invalid values show an amber badge on the valve and on the mode tab and overview row, with the exact reason and field reference (e.g. `Mode04.RCM02`). The view does not compare the sequence with the matrix's command values.

Keyboard (click the view first): a number key selects that mode, **Space** plays/pauses (or replays when finished), **←** / **→** step, **Esc** returns to *All modes*.

The view follows your system's light/dark setting, respects *reduce motion* (no animation and no autoplay; step with the arrow keys), and shows a visible focus outline. It updates as you type, is hidden when no sequence data exists, and also appears read-only in a matrix instance's **Parameters** panel.

Generation logs one line per CM instance (`IEMT_SEQ — n mode(s), m valve(s) sequenced, k warning(s)`) and a summary line. Errors stop generation with a message that names the composite.

### Review the audit log

**Audit Log** shows every create/update/delete change made to the library, with before/after field values.

Filter by action type, user, or date range to find a specific change.

### Common issues

**The sidebar shows "No library loaded."**
Go to Upload Library and upload your `SIE_LIB.XML` file — nothing else in the app works until a library exists.

**A CM type I need is missing after a re-upload.**
Re-uploading replaces the whole library. If a type existed before and doesn't appear in your new file, it will no longer be available — check the Audit Log to confirm what changed.

**I can't tell why a block won't toggle off.**
Required blocks are always on and can't be disabled — only blocks marked optional in Type Configuration can be toggled.

---

## Unit Types

Unit Types are reusable S88 unit templates. Instead of building the same combination of composite CM types over and over, define it once as a Unit Type, then create as many Unit Instances of it as you need — one per physical unit in your plant.

This screen is optional. If your plant doesn't use repeating unit templates, you can skip straight to building [Instances](#instances) directly.

There are two sub-tabs: **Unit Configuration** and **Unit Instances**.

### Define a unit type

1. Go to **Unit Configuration**.
2. Click **Import from PCS7** to bring one in from an existing PCS7 export, or click **+** to create a new one from scratch.
3. Give it a name and description.
4. Click **Add Member** for each composite CM type the unit should contain — give each member an alias (e.g. `XV10`, `UNIT_PLC`).
5. Expand a member's row to assign EM/EPH roles if needed.
6. Under **Unit Level Connections**, wire members together (interconnections or static values).
7. Click **View Spirograph** for a visual diagram of how members connect.
8. Click **Save Unit Type**.

### Create unit instances

Once a unit type exists, use **Unit Instances** to create concrete copies of it in your project.

1. Go to **Unit Instances**.
2. Click **Add Unit Instance**.
3. Pick the unit type, give the instance a name, choose its parent hierarchy path, and assign it to a user project.
4. Repeat for each physical unit you need.

Instance fields (name, parent path, user project) save automatically as you edit them inline.

### Expand instances into real CM/EM/EPH instances

Unit Instances are templates until you expand them. Click **Generate Instances** to turn each Unit Instance into its actual set of CM/EM/EPH instances on the [Instances](#instances) screen. If any resulting instance name would conflict with one that already exists, you'll be asked to resolve the conflict first.

### Common issues

**A composite type I need isn't in the dropdown.**
Composite CM types are defined in [Library → Composite CM Types](#build-composite-cm-types). Create it there first.

**Generate Instances didn't create anything.**
Check that the Unit Instance has a unit type, name, and user project assigned — incomplete Unit Instances are skipped.

**Two units ended up with clashing instance names.**
This is exactly what the conflict-resolution dialog during expansion is for — if you skipped past it, delete the conflicting instances and re-run Generate Instances, resolving each conflict this time.

---

## Hierarchy

The Hierarchy screen builds the ISA-S88 plant folder tree that your instances and hardware get filed under — think of it as the filing cabinet everything else gets organized into.

If you skip this step entirely, the app automatically falls back to a single ProcessCell folder for the whole project.

### Understand the tree

Each folder can optionally be tagged with an S88 type:

- **ProcessCell** — typically the top level, one per project
- **Unit** — a major process area or equipment group
- **EMOD** — an equipment module, nested under a unit
- **— plain —** — a folder with no specific S88 meaning, useful for organizational grouping (e.g. "CM", "NIF")

Instances are assigned to whichever folder makes sense for them on the [Instances](#instances) screen.

### Build the tree

1. Click **+ Add root folder** to start a new top-level branch, or use the **+** icon next to any existing folder to add a child.
2. Type the folder's name.
3. Pick its S88 type from the dropdown, if applicable.
4. Keep nesting until you reach the folders instances will actually live in.

Click a folder's name field to rename it inline. Use the arrow icon to expand or collapse a branch.

### Delete a folder

Click the trash icon next to a folder. If any instances are currently assigned to that folder or one of its descendants, you'll be asked to confirm — deleting clears their folder assignment rather than deleting the instances themselves.

### Add unit descriptions

The right-hand **Equipments (Units)** panel lists every folder tagged as a Unit, with an editable description field for each — useful for documenting what a unit actually does.

### Common issues

**Generation says "Saving hierarchy… try again in a moment."**
The app hasn't finished writing your latest folder edit to the database yet. Wait a few seconds and try generating again.

**An instance's folder dropdown is empty or missing options.**
Only leaf folders (folders with no children) can hold instances. If a folder you expect to see isn't listed, check whether it still has child folders under it.

**I deleted a folder by accident along with everything under it.**
Folder deletion cascades to all descendant folders. There's no undo — you'll need to rebuild the branch manually. Instances that were assigned to it are not deleted, only unassigned.

---

## Instances

This is the central working screen — the matrix/grid where you create, configure, and finalize every Control Module (CM), Equipment Module (EM), and Equipment Phase (EPH) instance in your project. Everything else in the app (Library, Hierarchy, IO Import) feeds into what you do here, and this is also where you trigger XML generation.

Instances are split across three sub-tabs: **CM**, **EM**, and **EPH**.

### Add an instance manually

1. Click **Add Instance**.
2. A blank row appears — fill in:
   - **Type** — the CM/EM/EPH type, from your [Library](#library)
   - **Instance Name** — must be unique across the whole project
   - **Sample MS** — the sampling cycle time in milliseconds
   - **Controller (AS)** — which hardware controller owns this instance
   - **User Project** — which XML output this instance belongs to
   - **Folder** — where it sits in your [Hierarchy](#hierarchy)

Edit any cell inline by clicking it.

### Add a batch from a composite

If you've defined a composite CM type in the Library:

1. Click **Add Composite**.
2. Pick the composite type.
3. Enter a base name.
4. Choose the user project, and optionally assign each member to a different folder.
5. Confirm to create the whole linked batch of instances at once.

### Map signals to hardware

Click **Map Signals** on an instance's row to open the mapping dialog, where you can:

- Bind each block's input/output variable to a hardware signal from the latest [HW Config](#hw-config) import
- Edit static values directly
- View or override derived values
- Edit matrix-cell overrides (for CM types with a mode/command matrix)

The dialog also flags any datatype mismatches between a variable and the hardware signal you're binding it to.

### Reconcile against imported hardware

Rather than mapping every instance by hand, you can auto-match:

- **Generate Connections** (in the per-type toolbar) — auto-reconciles the whole project's dummy IOs against imported hardware signals.
- **Run Reconciliation** (top toolbar) — the same idea, with a summary view.
- **View Overview** — shows every instance's reconciliation status, with bulk **Accept** / **Revert to Dummy** actions and status filter chips.

Each instance also gets an **Accept** / **Revert to Dummy** action individually in the grid.

### Assign roles (EM/EPH only)

For EM or EPH instances, selecting a row opens a **Role** panel where you assign which CM/EM instances fill each named role the type requires (e.g. `BasePumpModule`).

### Preview and export

**View Exported Blocks** on an instance shows a preview of exactly what will be written into the generated XML for it — useful for double-checking a mapping before generating.

### Generate XML

Once every instance has a user project, a controller, and a folder (if a hierarchy is defined), the **Generate XML** button becomes active. Click it to move to the [Generate](#generate) screen and produce your output files.

### Common issues

**Generate XML is disabled and I don't know why.**
It requires every single instance to have a User Project, a Controller, and (if you have a hierarchy) a Folder assigned — not just the ones you can currently see in the grid. Use the grid's column filters to search for blank values in the User Project, Controller, or Folder columns.

**An instance name is rejected as a duplicate.**
Instance names must be unique across the whole project, not just within CM/EM/EPH. Rename the new one, or delete the old one if it's no longer needed.

**Map Signals shows a datatype warning.**
The hardware signal you're binding doesn't match the variable's expected type (e.g. binding a digital signal to an analog input). Pick a different signal, or confirm the mismatch is intentional if your hardware genuinely differs from the type default.

---

## HW Config

This screen manages PLC hardware configuration — stations, racks, slots and modules, IP addresses, MRP redundancy, and the module template catalogue. It's organized as a left-hand navigation (Import / Catalogue / a list of Controllers), with each controller having its own Controller / Configuration / MRP sub-tabs.

### Import a hardware baseline

1. Go to **Import**.
2. Upload a baseline `.CFG` file from your PCS7 system, or an IO-list Excel file.
3. Use **Backfill from CFG** if you need to re-derive mappings from an existing CFG.
4. If prompted, map the IO-list columns — the app suggests matches automatically, but you can override any of them.
5. Review the staged rows before applying them.

> **Tip:** Hardware import needs a baseline to work from — the app can't create hardware structure from an IO list alone.

### Manage the module catalogue

The **Catalogue** tab holds reusable hardware module templates — the definitions used to populate slots quickly.

- Add or edit a template directly, including its signal types and slot/subslot compatibility rules.
- Click **Import from .cfg** to bulk-add or update templates by parsing an existing `.cfg` file.
- Delete a template with the trash icon — if it's currently in use, you'll be asked to confirm.

### Configure a controller

Select a controller from the left-hand list, then use its **Controller** tab to:

- Edit its name and station type (S7-400, S7-300, WinAC, etc.)
- Add, edit, or delete its fieldbuses
- Delete the controller entirely (this cascades to its imports, signals, configs, and fieldbuses)

### Configure stations and slots

Under a controller's **Configuration** tab:

1. Click **Add station**, pick a device type/interface module template, and fill in its name and IP address.
2. Add slots/modules to the station.
3. Edit slot channel parameters, potential group, PIP mapping, PA profile, and subslot profile as needed.
4. Use bulk-select to approve or delete multiple stations at once, or **Copy** a station to reuse its setup.
5. For ET200SP-style stations, use the auto-slot editor to configure slots quickly.

Click **Symbol Table** to see every configured signal across the station in one place.

### Generate and download CFG

From the Configuration tab, use **Generate CFG** (with options for All / Selected / Approved stations only), then **Download CFG**. The download includes summary stats — station, module, and signal counts.

### Configure MRP (redundancy)

Under a controller's **MRP** tab:

1. Assign device roles in the ring.
2. Draw or edit port links using the canvas view, or fill them in via a form.
3. Set the domain name and fieldbus.
4. Click **Save**, then **Download** to get the MRP-augmented CFG.

Device node positions on the canvas are remembered locally in your browser.

### Common issues

**A catalogue template won't delete.**
If it's currently used by a station or slot, the app blocks deletion and shows a usage-check confirmation — remove or reassign those usages first.

**My IO addresses don't match what I expected.**
Address allocation happens per controller, using a sequential packing strategy from a cursor-based baseline. If addresses look off, check that the correct baseline CFG was imported for that controller.

**Two modules show the same address.**
This is flagged as a conflict during generation. Open the conflicting stations/modules in Configuration and change one of their addresses, then regenerate.

---

## Generate

This is the final step — view and download the PCS7 XML files produced from your project.

### Generate your output

XML generation is triggered from the [Instances](#instances) screen, not from here — click **Generate XML** there once every instance has a user project, controller, and folder assigned. You're automatically brought to this screen when generation completes.

### View and download results

Once generation finishes, this screen lists one file per user project.

For each file you can:

- **Expand** it to preview the first 150 lines
- **Copy** its contents to the clipboard
- **Download** it individually

If more than one file was generated, **Download all** grabs every file at once.

Each file's row also shows quick stats — block count, variable count, message count, and file size — so you can sanity-check the output before downloading.

### Start over

Click **Back** to return to the Instances screen if you need to make changes and regenerate.

### Common issues

**The screen says "No XML generated yet."**
Nothing has been generated for this project. Go to [Instances](#instances) and click **Generate XML** — if that button is disabled, see the Instances page's troubleshooting section for what's blocking it.

**A generated file looks smaller/larger than expected.**
Check the per-file stats (blocks, vars, size) against what you'd expect given your instance count — a big mismatch usually means some instances weren't included, often because they weren't assigned to that particular user project.

**I need the previous version of a file I already regenerated.**
This app doesn't keep a version history of generated output — each generation replaces the previous result. If you need the old file, you'll need to have downloaded it beforehand.

---

## Troubleshooting / FAQ

### General

#### Do I need to log in?

No. There's no login or user accounts anywhere in this app — anyone with access to it can see and edit everything. It's a single shared workspace, not a multi-tenant system. There's also no per-project ownership: any project one person creates, everyone can open and edit.

#### How do I know my changes are saved?

Most edits (renaming, inline field changes) save automatically as you make them — you don't need to click a separate Save button in most places, though a few dialogs (Unit Types, Mode Commands) do have an explicit **Save** action. If something looks like it hasn't taken effect after a moment, refresh the page and check whether your change persisted.

#### Can I undo a change?

No — there's no undo/redo in this app. If you need to revert something:

- Reload the page to discard any *unsaved* edits still in progress.
- For anything already saved (a deleted folder, a deleted instance), you'll need to manually recreate it — there's no built-in history or version control for project data.

#### Can multiple people work on the same project at once?

Yes, but there's no real-time collaboration — if two people edit the same thing at the same time, the most recent save wins and the other person's change may be silently overwritten. For anything destructive (deleting instances, folders, or a whole project), coordinate with whoever else might be using it.

### Errors during setup

#### "No library loaded"

You haven't uploaded a `SIE_LIB.XML` file yet. Go to [Library → Upload Library](#upload-or-replace-the-library) and upload one — nothing else in the app works meaningfully without a library loaded.

#### A tab I need is greyed out / disabled

Several screens (IO Import, EPH/EM Import) unlock their later tabs only once you've selected an uploaded file from an earlier tab. This selection can reset on a page reload — reselect your import and the tab should become clickable again.

#### "Saving hierarchy… try again in a moment."

The app hasn't finished writing your latest hierarchy edit to the database. Wait a few seconds, then retry the action that triggered the message (usually Generate XML).

### Errors during import

#### Some IO rows show "Unresolved" after import

The app couldn't automatically match a function code to a CM type. Go to [IO Import → Review](#5-review-and-promote), filter by **Unresolved**, and manually assign a CM type to each flagged row.

#### Promotion is blocked by a naming conflict

This happens in both [IO Import](#io-import) and [EPH/EM Import](#ephm-import) when a row would create an instance whose name already exists in the project. A conflict resolution dialog appears — resolve each one (typically by renaming or skipping) before the import can complete.

#### My composite/type mapping doesn't show the type I need

The type has to already exist in the [Library](#library) — as a composite CM type for EPH/EM type mappings, or as a base CM type for IO function mappings. Create it in the Library first, then come back.

### Errors during instance setup and generation

#### "Generate XML" is disabled and I can't tell why

The button requires **every** instance in the project — not just the ones visible on screen — to have a **User Project**, a **Controller**, and (if a hierarchy exists) a **Folder** assigned. Use the column filters in the [Instances](#instances) grid to search each of those columns for blanks.

#### An instance name is rejected as a duplicate

Instance names must be unique across the entire project, across CM, EM, and EPH types combined — not just within one type. Rename the new instance, or delete the old one if it's no longer needed.

#### Two hardware modules show the same address

This is flagged as a conflict, usually surfaced during CFG generation or reconciliation. Open the conflicting stations/modules in [HW Config → Configure stations and slots](#configure-stations-and-slots) and change one of their addresses, then regenerate.

#### A signal mapping shows a datatype warning

The hardware signal you're binding to a variable doesn't match its expected type (e.g. a digital signal bound to an analog input). Either pick a different signal, or proceed only if you're confident the mismatch is intentional for your hardware.

#### The generated XML looks smaller than I expected

Check the per-file stats on the [Generate](#generate) screen (block/variable counts) against your instance count. A shortfall usually means some instances weren't assigned to that particular user project, so they were excluded from that file.

### Network / connectivity

#### The app seems frozen or an action never completes

This usually means the backend API isn't reachable. Check:

- That the backend service is actually running.
- Your network connection, if the app is hosted remotely rather than run locally.

Refreshing the page will show a clearer error if the backend is genuinely down, rather than the UI just waiting indefinitely.

#### I got a red error banner — what do I do?

Read the message text first; most errors in this app describe exactly what's wrong (a missing field, a conflicting value, a failed save). Fix the specific issue named in the banner and retry the action — the banner usually clears on its own once the underlying problem is resolved.

### Still stuck?

There's no in-app support contact — if none of the above resolves it, reach out to whoever manages the app/database for your team.

---

**PCS7 Matrix Generator — internal user manual**
