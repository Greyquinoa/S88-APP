# From IO List to PCS7 Project — Without the Manual Middle

**Internal Engineering Tools — 45-minute walkthrough**

- **Audience:** Automation engineers · Team leads · Managers
- **Duration:** 45 min (30 present + 15 Q&A)
- **Format:** Live tool + slides

A working demo of the PCS7 Engineering Studio: how days of manual matrix building, symbol table editing, and CFC wiring became a guided, auditable, repeatable pipeline — and what that means for how this team delivers projects.

---

## Agenda

| # | Topic | Time |
|---|---|---|
| 1 | The problem we actually have | 5 min |
| 2 | What the tool is, in one pass | 3 min |
| 3 | Live walkthrough: IO list → generated project | 15 min |
| 4 | What's under the hood (for the engineers) | 5 min |
| 5 | Impact: time, quality, consistency | 4 min |
| 6 | Roadmap & what we need from this room | 3 min |
| 7 | Open floor | 15 min |

> **Speaker note:** Say this, don't read it — *"I'm not here to sell you a tool. I'm here to show you a working one, live, on real project data, and then take your questions. If something breaks during the demo, that's useful information too — flag it."*
> Naming three audiences up front signals you've thought about what each group needs: engineers want mechanism, leads want repeatability, managers want time and risk. Callback to this in the impact section.

---

## 01 · The Problem

### Every PCS7 project starts the same way

An IO list in Excel, a pile of hardware catalogues, and a deadline. Everything between those two things has been manual, error-prone, and locked in one engineer's head.

| Today, without the tool | What actually happens |
|---|---|
| IO addresses assigned by hand per station | Copy-paste errors, duplicate addresses caught in FAT, not before |
| Unit types & instances tracked in spreadsheets | Naming drifts across engineers; no single source of truth |
| Hardware config re-typed from catalogue PDFs | Slot/subslot mistakes only surface at commissioning |
| CFC/SFC wiring done module-by-module in the Engineering System | Hours of repetitive clicking for work that follows a fixed pattern |
| Handover between engineers | Tribal knowledge — the project "works" because one person remembers why |

> **Speaker note:** Tone — matter-of-fact, not accusatory. Everyone in the room has lived at least one row of this table. Let a beat of silence do the work after the last row; managers connect it to schedule risk, engineers to their own frustration.
>
> **If asked "isn't this just Excel discipline?"** — No: the failure mode isn't sloppiness, it's that PCS7 project structure (hierarchy, addressing, symbol tables) genuinely doesn't fit in a flat spreadsheet, so people build workarounds that don't survive a handover.

---

## 02 · The Approach

### One guided pipeline, not one big black box

Each stage is a real step you can inspect, correct, and re-run — not a single "generate" button that hides the decisions being made.

```
[1] IO Import  →  [2] EPH/EM Import  →  [3] Library  →
[4] Hierarchy & Instances  →  [5] HW Config  →  [6] Generate
```

| Step | What happens |
|---|---|
| **1. IO Import** | Excel IO list in, addresses & duplicates resolved |
| **2. EPH/EM Import** | Equipment lists mapped to composite types |
| **3. Library** | Reusable unit types, versioned & audited |
| **4. Hierarchy & Instances** | Plant structure, deduplicated by name |
| **5. HW Config** | Controllers, slots, fieldbuses from catalogue |
| **6. Generate** | CFC/SFC XML, ready to import to the Engineering System |

> **Speaker note:** Point at the diagram, not the screen, while introducing this — it's the map for the whole demo. Come back to it verbally between each live step ("we just finished box 2, moving to box 3").
>
> **For team leads:** emphasize each box is independently re-runnable. A change to the IO list doesn't mean redoing hardware config. That's the repeatability pitch.

---

## 03 · Live Demo · Step 1 — IO Import

### From Excel chaos to resolved addresses

Upload the plant's IO list. The engine allocates addresses per controller, catches duplicate tags before they become a FAT finding, and shows exactly what it consolidated.

**Mock of the Review screen:**

| Tag Name | Unit | Address | Status |
|---|---|---|---|
| 101-FT-001 | U-101 | %IW1024 | OK |
| 101-LT-002 | U-101 | %IW1026 | OK |
| 101-PV-003 | U-101 | %QW512 | ⚠ VAL-002 duplicate |
| 102-FT-001 | U-102 | %IW1024 | OK |

> **Speaker note** *(~4 min live)*
> **Do live:** Upload a real (or sanitized) project IO list. Show the column-mapping screen once — say "you map it once, the tool remembers your mapping next time" — then jump to Review.
>
> **For engineers:** "Addresses are allocated per controller, not globally — so pulling one station out doesn't reshuffle everyone else's addresses."
>
> **For managers:** "That duplicate warning would have been a FAT punch-list item. Here it's a checkbox before the project even has hardware configured."

---

## 04 · Live Demo · Step 2 — Library & Instances

### One type, many plants

Define a unit type once — its CFC blocks, parameters, IO connections — then stamp out instances across the plant hierarchy. Every instance stays traceable to its type, with full audit history.

- **Library (the "master")** — Composite CM types built from real hardware/software blocks. Every change is logged — who changed which block↔variable mapping, and when. This is what makes reuse safe across projects, not just convenient.
- **Instances (the "stamp")** — Hundreds of physical units, each an instance of a library type, placed correctly in the plant hierarchy. Name collisions are caught project-wide, not just within one import file.

> **Speaker note** *(~5 min live)*
> **Do live:** Open Library, show the audit log for one composite type (the hierarchical block↔variable view). Then jump to Instances and filter/search at scale — the grid should feel instant even with hundreds of rows. Say so explicitly: "this used to lag noticeably before we optimized it — worth naming since it's exactly the kind of thing that erodes trust in a tool."
>
> **Team lead angle:** the audit log answers "who changed this and why did the project break" — usually the first question in any post-mortem.

---

## 05 · Live Demo · Step 3 — Hardware Configuration

### Catalogue-driven, not hand-typed

Controllers, slots, and fieldbuses come from a shared hardware catalogue — imported once, reused across every project, exportable to share between sites.

- **Catalogue** — Export/import with preview + selective commit, so a shared library update never silently overwrites local work.
- **Slot Model** — Data-driven slot/subslot rules (fixed and replaceable defaults), with no per-hardware-family special-casing in code.
- **Fieldbuses** — Controllers and their fieldbus topology configured together, cascading cleanly if a controller is later removed.

> **Speaker note** *(~3 min live)*
> **Do live:** Show the searchable module combobox and the "show all CFG subslots" import modal — recent additions, and a good "we listened to feedback and shipped it" beat if anyone in the room requested it.
>
> **Keep this brief** — hardware config is the least visually interesting step; don't over-invest time here relative to Generate, which is the payoff.

---

## 06 · Live Demo · Step 4 (the payoff) — Generate

### Press one button, watch it happen

Everything upstream resolves into real CFC/SFC XML, ready to import straight into the Engineering System — with a live progress stream, not a frozen spinner and hope.

**Mock of the Generate screen:**

```
AS02: building XML…
[██████████████░░░░░░]  68%  ·  4 of 6 stations  ·  est. 40s remaining

Station   Instances   Result
AS01      212         ✔ Generated
AS02      184         ⏳ In progress
```

> **Speaker note** *(~3 min live)*
> **Do live:** Click Generate on the demo project and let the real progress bar run — actual percentages, auto-jump to this tab when done. Don't fake it with a canned screenshot if you can run it live; the real thing landing is more convincing than any slide.
>
> **Say out loud:** "This one click replaces what used to be hours of manual CFC wiring per station, done consistently every time — the tool doesn't get tired on station six the way a person does."
>
> If generation is slow on the demo dataset, pre-stage a smaller project so this doesn't eat your clock.

---

## 07 · For the Engineers in the Room

### What makes this trustworthy, not just fast

Speed without correctness is worse than doing it by hand — so most of the engineering effort has gone into making the automation provably right.

- **Deterministic addressing** — Sequential packing with cursor-based allocation and explicit identifier resolution. The same input always produces the same addresses, matching CFG baseline generation exactly.
- **Cascade-safe deletes** — Removing a controller cleans up every dependent import, signal, config, and fieldbus. No orphaned records silently corrupting the next generation run.
- **Global uniqueness checks** — Unit names are validated project-wide, with per-conflict prompts during generation rather than a blanket failure that tells you nothing.
- **Full audit trail** — Library changes and instance history are logged hierarchically — block↔variable relationships, not just "something changed."

> **Speaker note:** This slide exists for the skeptics — every engineering team has someone who distrusts automation until they see the guardrails. Naming them explicitly pre-empts "but what if it messes up my project" before it's asked.
>
> **Optional if time allows:** open one specific example — e.g. the duplicate-instance prompt — and show it actually stopping you rather than silently overwriting.

---

## 08 · Impact

### What this changes for how we deliver

Framed for three audiences at once: engineers get their week back, leads get a repeatable process, managers get a predictable schedule.

| Metric | Placeholder — replace before presenting |
|---|---|
| CFC/SFC wiring per station | Hours → minutes |
| Source of truth for unit types | 1× (no spreadsheet forks between engineers) |
| Duplicate/address conflicts | Caught pre-FAT, not at commissioning |
| Library changes attributed & timestamped | 100% |

> ⚠️ **Replace before presenting:** swap these placeholders for one real number from your own project history — e.g. *"Project X's IO list was 1,400 rows and took engineer Y three days to address by hand; the tool did it in four minutes."* A single concrete anecdote beats four abstract stats.
>
> **Manager framing:** this isn't about replacing engineers — it's about moving their time from repetitive data entry to the judgment calls the tool can't make (process design, edge-case handling, commissioning).

---

## 09 · Roadmap

### Where this goes next

| Status | Item | Detail |
|---|---|---|
| ✅ Shipped | SFC import & sequencer properties | Branching, loops, and jumps now render from real project XML; Technological Pre-Actions moved to a dedicated modal for clarity |
| ✅ Shipped | Performance pass on Instances grid | Batched writes and memoized filtering — the grid stays responsive at hundreds of rows instead of degrading |
| 🔧 In progress | Generic hardware slot model | Removing remaining per-hardware-family special cases so new controller families need data, not code changes |
| 🙋 Asking this room | Which manual step hurts the most right now? | We've prioritized by what we've seen — tell us what we haven't seen |

> **Speaker note:** The last row is the actual point of this slide — an invitation, not a status update. Pause after reading it. If the room is quiet, prompt team leads by name if you know their current project pain points.

---

## 10 · Wrap

### Questions, pushback, and "what if" scenarios welcome

The tool is running on real project structure, not a sandbox — so if you've got an edge case from your own project, we can try it live right now instead of taking it as an action item.

> **Speaker note** *(15 min floor)*
> **Have ready:** the app running and logged into a real (or realistic demo) project, so "can it handle X" can become "let's find out" instead of "let me get back to you."
>
> **Likely questions to pre-think:**
> - *"What happens if the IO list format changes next project?"* — column mapping is remembered/reusable.
> - *"Can two engineers work on the same project at once?"* — check the current concurrency model before presenting; confirm honestly rather than guess.
> - *"What's the failure mode if generation fails halfway?"* — point to the per-station status list from the Generate demo.

---

## Appendix — For You, Not the Audience

### How to make this land in the room

Delivery mechanics matter more than slide count for a mixed technical/management audience. Twelve things that make the difference between "nice tool" and "we need this."

1. **Lead with the live tool, not the slides, for the demo block.** Slides for framing (problem, roadmap, impact) — screen-share the actual running app for steps 3–6. A live tool that works is more persuasive than any mockup in this deck.
2. **Rehearse the demo path twice, on the actual machine you'll present from.** Once for timing, once to catch anything environment-specific (VPN, DB connection, a stale port). Screen-share lag and unexpected dialogs are the #1 killer of technical demos.
3. **Pre-stage a small, clean demo project.** Not your messiest real project — something with ~2 stations and a deliberately-included duplicate/conflict so the "catches errors" story has something to catch on cue.
4. **Have a fallback recording for the Generate step.** If live generation is slow or the network is unreliable in the room, a 30-second screen recording as backup means you're never stuck narrating a spinner.
5. **Say the audience's job title before you say the feature.** "For team leads, this means..." primes people to listen for their own stake. This deck's speaker notes use this pattern deliberately — reuse it out loud.
6. **Replace every placeholder stat before you present.** Section 08 has intentional placeholders. A real number from a real past project is the single highest-leverage edit you can make to this deck.
7. **Budget time asymmetrically — don't split 45 minutes evenly.** IO Import and Generate are the emotional core. Hardware Config can be 90 seconds. Protect the 15-minute floor at the end; that's where buy-in actually happens.
8. **Name the guardrails before someone asks about risk.** Section 07 exists so you say "cascade-safe deletes" and "audit trail" before a skeptical engineer asks "what happens if it breaks something."
9. **Invite an edge case from the room during Q&A instead of just answering in the abstract.** "Give me a case from your last project" and trying it live turns skeptics into advocates — they watch their own problem get solved in real time.
10. **Don't oversell — name one thing it doesn't do yet.** The roadmap's honesty (an open question, not just wins) builds more trust than a deck that claims the tool is finished.
11. **Stand near the screen, not behind a lectern, during the live demo.** Physically signals "watch this happen," not "listen to me talk about it." If remote, keep your camera on during the demo narration, not just the slides.
12. **End on the invitation, not a summary slide.** Closing with "which manual step hurts you most right now" gives the room something to do with the next 15 minutes, rather than passively receiving a recap they already heard.
