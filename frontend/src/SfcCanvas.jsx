// SfcCanvas.jsx — read-only vertical SFC chain viewer for one EquipmentPhase.
// Renders START/step/END boxes and small transition boxes connected by simple
// vertical lines, with inline comments beside steps that have one. Also
// renders the four branching/looping constructs the backend projector
// (project.js) now exposes as a recursive `chain.sequence` tree: alternate
// (selection) branches, simultaneous (parallel) branches, loops, and jumps —
// see layoutSequence() below.
import { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import {
  ReactFlow, ReactFlowProvider, Background, Controls,
  Handle, Position, MarkerType,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import SequencerPropertiesModal from './SequencerPropertiesModal.jsx';

const STEP_W = 140;
const STEP_H = 44;
const TRANS_W = 90;
const TRANS_H = 26;
const ROW_SPACING = 90;
const COMMENT_GAP = 24;
const BRANCH_GAP = 60;
const BAR_HEIGHT = 10;
const BAR_GAP = 24;
const JUMP_OFFSET_X = 160;
const LOOP_OFFSET_X = 70;
const COMMENT_MAX_WIDTH = 220;

function StepNode({ data }) {
  const { name, kind, raw, highlighted, selected } = data;
  const isStart = kind === 'start';
  const isEnd = kind === 'end';
  const hasActions = raw?.actions && raw.actions.length > 0;
  const bgColor = isEnd ? 'var(--sx-surface)' : (hasActions ? 'var(--sx-border)' : 'var(--sx-surface)');
  // `highlighted` (jump-navigation target) and `selected` (currently open in
  // the side panel) share the same blue treatment — they're mutually
  // exclusive in practice, since opening the side panel clears any pending
  // jump highlight and vice versa.
  const isMarked = highlighted || selected;

  return (
    <div style={{
      width: STEP_W, height: STEP_H, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: bgColor,
      border: isStart ? '2.5px solid var(--sx-text)' : (isMarked ? '2.5px solid var(--sx-petrol)' : '1px solid var(--sx-text-secondary)'),
      boxShadow: isMarked ? '0 0 0 3px color-mix(in srgb, var(--sx-petrol) 20%, transparent)' : 'none',
      borderRadius: 4, fontSize: 13, fontWeight: isStart ? 600 : 500, color: 'var(--sx-text)',
      boxSizing: 'border-box', position: 'relative',
    }}>
      {/* Every handle carries an explicit id once a node has more than one of
          the same type ("top"/"bottom" for the normal flow, "right" for the
          loop-back only) — with two target handles present, xyflow does not
          reliably default an id-less edge to the unlabeled one, which was
          causing normal top-to-bottom edges to attach to the wrong handle
          and render as diagonals. Every edge in this file now passes an
          explicit sourceHandle/targetHandle to match. */}
      <Handle type="target" position={Position.Top} id="top" style={{ visibility: 'hidden' }} />
      {name}
      {/* Right-side target: a loop-back edge re-entering this step
          horizontally (see layoutLoop) — distinct from the normal
          top/bottom flow. */}
      <Handle type="target" position={Position.Right} id="right" style={{ visibility: 'hidden' }} />
      <Handle type="source" position={Position.Bottom} id="bottom" style={{ visibility: 'hidden' }} />
    </div>
  );
}

function TransitionNode({ data }) {
  const { raw, selected } = data;
  const hasCondition = raw?.condition;
  const bgColor = hasCondition ? 'var(--sx-border)' : 'var(--sx-surface)';

  return (
    <div style={{
      width: TRANS_W, height: TRANS_H, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: bgColor,
      border: selected ? '2.5px solid var(--sx-petrol)' : '1px solid var(--sx-text-secondary)',
      boxShadow: selected ? '0 0 0 3px color-mix(in srgb, var(--sx-petrol) 20%, transparent)' : 'none',
      borderRadius: 3,
      fontSize: 11, fontWeight: 500, color: 'var(--sx-text)', boxSizing: 'border-box', position: 'relative',
    }}>
      <Handle type="target" position={Position.Top} id="top" style={{ visibility: 'hidden' }} />
      {data.name}
      {/* Left-side target: a loop's last step branches into its side-
          positioned loop transition horizontally (see layoutLoop), not from
          above. Right-side source: that same loop transition's back-edge,
          which exits to the side rather than continuing down. The jump
          connector (JumpTeeEdge) also enters via the existing "top" target
          handle above, since JUMPTrans sits below its own tee point. */}
      <Handle type="target" position={Position.Left} id="left" style={{ visibility: 'hidden' }} />
      <Handle type="source" position={Position.Right} id="right" style={{ visibility: 'hidden' }} />
      <Handle type="source" position={Position.Bottom} id="bottom" style={{ visibility: 'hidden' }} />
    </div>
  );
}

function CommentNode({ data }) {
  return (
    <div style={{
      fontSize: 12, color: 'var(--sx-petrol)', maxWidth: 220, whiteSpace: 'normal',
      display: 'flex', alignItems: 'center', height: STEP_H,
    }}>
      {data.text}
    </div>
  );
}

// Divergence/convergence bars: single line for alternate (selection) branches,
// double line for simultaneous (parallel) branches — the visual signal PCS7
// uses to distinguish the two (confirmed against reference screenshots).
// Carries one named handle per branch (at that branch's exact x-offset) plus
// one shared "main" handle centered on the bar, so edges to/from it can be
// routed as clean vertical drops rather than diagonals converging on a
// single point (which is what a single shared handle produces).
function BarNode({ data }) {
  const { width, double, branchOffsets } = data;
  return (
    <div style={{ width, height: BAR_HEIGHT, position: 'relative' }}>
      <div style={{ position: 'absolute', top: double ? 0 : 4, left: 0, right: 0, height: 2, background: 'var(--sx-inverse-bg)' }} />
      {double && <div style={{ position: 'absolute', top: 7, left: 0, right: 0, height: 2, background: 'var(--sx-inverse-bg)' }} />}
      <Handle type="target" position={Position.Top} id="main" style={{ left: width / 2, visibility: 'hidden' }} />
      <Handle type="source" position={Position.Bottom} id="main" style={{ left: width / 2, visibility: 'hidden' }} />
      {branchOffsets.map((x, i) => (
        <Handle key={i} type="source" position={Position.Bottom} id={`branch-${i}`} style={{ left: x, visibility: 'hidden' }} />
      ))}
      {branchOffsets.map((x, i) => (
        <Handle key={`t${i}`} type="target" position={Position.Top} id={`branch-${i}`} style={{ left: x, visibility: 'hidden' }} />
      ))}
    </div>
  );
}

// Jump target: a small non-connected, clickable label box naming the jump's
// destination (chain + step). Not wired via an edge — the target may be a
// different chain entirely (confirmed: EphEmJump can point cross-chain), so a
// drawn line to it doesn't generally make sense. Clicking navigates instead.
function JumpTargetNode({ data }) {
  const { targetChainName, targetStepName, reachable, onNavigate } = data;
  return (
    <div
      onClick={reachable ? onNavigate : undefined}
      title={reachable ? 'Jump to this step' : `Target not found in this phase's chains`}
      style={{
        padding: '5px 10px', borderRadius: 4, fontSize: 11, fontWeight: 500,
        border: `1px solid ${reachable ? 'var(--sx-petrol)' : 'rgb(var(--sx-ink) / 0.25)'}`,
        color: reachable ? 'var(--sx-petrol)' : 'var(--color-text-secondary)',
        background: 'var(--sx-surface)', cursor: reachable ? 'pointer' : 'default',
        display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
      }}
    >
      <span>↓</span>{targetChainName} › {targetStepName}
    </div>
  );
}

// Fallback for any construct the projector didn't recognize — degrades
// gracefully instead of silently dropping data or crashing the canvas.
function UnknownNode({ data }) {
  return (
    <div style={{
      padding: '6px 10px', borderRadius: 4, fontSize: 11, fontWeight: 500,
      border: '1.5px dashed var(--sx-orange-strong)', color: 'var(--sx-orange-strong)', background: 'var(--sx-surface-2)',
      display: 'flex', alignItems: 'center', gap: 6,
    }}>
      <span>⚠</span>Unsupported: {data.tagName}
    </div>
  );
}

const NODE_TYPES = {
  sfcStep: StepNode, sfcTransition: TransitionNode, sfcComment: CommentNode,
  sfcBar: BarNode, sfcJumpTarget: JumpTargetNode, sfcUnknown: UnknownNode,
};

// Loop-back edge: routed to the side of the column with an offset path,
// rather than a straight line through intervening nodes (matches the
// reference screenshot's side-offset loop-back line with an arrowhead).
function LoopBackEdge({ id, sourceX, sourceY, targetX, targetY, markerEnd, style }) {
  const midX = Math.max(sourceX, targetX) + LOOP_OFFSET_X;
  const path = `M ${sourceX} ${sourceY} L ${midX} ${sourceY} L ${midX} ${targetY} L ${targetX} ${targetY}`;
  return <path id={id} className="react-flow__edge-path" d={path} markerEnd={markerEnd} style={style} fill="none" />;
}

// Exactly one corner: straight down (or up) from the source, then straight
// across into the target — used for a step's branch off its own main-flow
// line where the target sits level with (or below) the branch point.
// xyflow's built-in 'step'/'smoothstep' edge types always route through a
// computed midpoint and don't collapse to a single corner even when the two
// endpoints are nearly Y-aligned, which left a small extra dip/notch — this
// hand-drawn path guarantees the minimal-bend shape PCS7 uses regardless of
// exact source/target coordinates.
function SingleCornerEdge({ id, sourceX, sourceY, targetX, targetY, markerEnd, style }) {
  const path = `M ${sourceX} ${sourceY} L ${sourceX} ${targetY} L ${targetX} ${targetY}`;
  return <path id={id} className="react-flow__edge-path" d={path} markerEnd={markerEnd} style={style} fill="none" />;
}

// Down from the source to a tee Y (the midpoint of the step's own outgoing
// line to whatever follows it), across, then into the target from above or
// below as needed — used for the jump connector, where JUMPTrans sits below
// that tee point (confirmed against reference screenshot: the tee branches
// off JUMPStep's line to T009, runs right, then down into JUMPTrans's top
// edge). teeY is passed via edge `data` since it depends on layout spacing,
// not just the two endpoints.
function JumpTeeEdge({ id, sourceX, sourceY, targetX, targetY, data, markerEnd, style }) {
  const teeY = data?.teeY ?? sourceY;
  const path = `M ${sourceX} ${sourceY} L ${sourceX} ${teeY} L ${targetX} ${teeY} L ${targetX} ${targetY}`;
  return <path id={id} className="react-flow__edge-path" d={path} markerEnd={markerEnd} style={style} fill="none" />;
}

const EDGE_TYPES = { sfcLoopBack: LoopBackEdge, sfcSingleCorner: SingleCornerEdge, sfcJumpTee: JumpTeeEdge };

const STRAIGHT_EDGE_STYLE = { stroke: 'var(--sx-text-secondary)', strokeWidth: 1.5 };

function straightEdge(sourceId, targetId, sourceHandle, targetHandle) {
  return {
    id: `${sourceId}${sourceHandle ? `:${sourceHandle}` : ''}->${targetId}${targetHandle ? `:${targetHandle}` : ''}`,
    source: sourceId, target: targetId, sourceHandle, targetHandle,
    type: 'straight', style: STRAIGHT_EDGE_STYLE,
  };
}

// Bar-to-branch connections: source/target x-offsets generally differ (the
// bar's per-branch handle vs. that branch's centered column), so a plain
// 'straight' edge draws a diagonal — visually wrong for PCS7's convention of
// a horizontal bar with clean vertical drops into each column. 'step' with
// zero corner radius routes it as vertical-then-horizontal-then-vertical.
function stepEdge(sourceId, targetId, sourceHandle, targetHandle) {
  return {
    id: `${sourceId}${sourceHandle ? `:${sourceHandle}` : ''}->${targetId}${targetHandle ? `:${targetHandle}` : ''}`,
    source: sourceId, target: targetId, sourceHandle, targetHandle,
    type: 'step', style: STRAIGHT_EDGE_STYLE,
  };
}

let uidCounter = 0;
function uid(prefix) { return `${prefix}-${uidCounter++}`; }

/**
 * Lay out a single step or transition item centered at x=0 (local coords),
 * at the given y. Returns its node(s) plus a couple of comment-node extras.
 * `onJumpNavigate` is threaded down so a step's optional jump target box can
 * trigger chain switching (see JumpTargetNode).
 */
function layoutLeaf(item, y, onJumpNavigate, highlightId) {
  const nodes = [];
  const boxW = item.type === 'step' ? STEP_W : TRANS_W;
  const id = item.id || uid(item.type);
  const isHighlighted = highlightId && item.id === highlightId;

  nodes.push({
    id,
    type: item.type === 'step' ? 'sfcStep' : 'sfcTransition',
    position: { x: -boxW / 2, y },
    data: { name: item.name, kind: item.kind, raw: item, highlighted: isHighlighted },
    draggable: false,
    selectable: true,
  });

  // rightExtent: how far this leaf's content reaches to the right of its own
  // box center, so branch layout (layoutSelection/layoutSimultaneous) can
  // space neighboring columns far enough apart that a comment or jump box
  // hanging off one column doesn't overlap the next column over.
  let rightExtent = boxW / 2;

  // Comments render for both steps and transitions — PCS7 shows a branch's
  // entry transition Comment (e.g. "Continue Mode OFF"/"ON") beside it the
  // same way a step's Comment is shown (confirmed against reference
  // screenshots — this was previously step-only, silently dropping entry
  // transition labels).
  if (item.comment) {
    const boxH = item.type === 'step' ? STEP_H : TRANS_H;
    nodes.push({
      id: `${id}-comment`,
      type: 'sfcComment',
      position: { x: boxW / 2 + COMMENT_GAP, y: y - (STEP_H - boxH) / 2 },
      data: { text: item.comment },
      draggable: false,
      selectable: false,
    });
    rightExtent = Math.max(rightExtent, boxW / 2 + COMMENT_GAP + COMMENT_MAX_WIDTH);
  }

  // A step's optional jump: render its transition below-and-right of the
  // step, tee'd off the midpoint of the step's own outgoing line (matching
  // PCS7's convention, confirmed against reference screenshots) rather than
  // a diagonal line straight to it. The target label sits beside JUMPTrans,
  // not connected by a drawn line (the target may be a different chain
  // entirely).
  let jumpEdge = null;
  if (item.type === 'step' && item.jump) {
    const jumpTransId = item.jump.transition.id || uid('jumptrans');
    // The branch point (tee) is the MIDPOINT of the step's own outgoing
    // vertical line to whatever follows it (e.g. T009). The line goes
    // straight down from the step to this midpoint, turns right, then goes
    // DOWN into JUMPTrans's top edge — JUMPTrans sits BELOW the tee line
    // (confirmed against reference screenshot after an earlier attempt had
    // this backwards). The target label sits to JUMPTrans's right, level
    // with it, with the existing down-arrow between them.
    const teeY = y + STEP_H + (ROW_SPACING - STEP_H) / 2;
    const jumpTransTopY = teeY + 20;
    nodes.push({
      id: jumpTransId,
      type: 'sfcTransition',
      position: { x: boxW / 2 + JUMP_OFFSET_X - TRANS_W / 2, y: jumpTransTopY },
      data: { name: item.jump.transition.name, raw: item.jump.transition },
      draggable: false,
      selectable: true,
    });
    // Target label sits below JUMPTrans, with the down-arrow between them
    // (per reference screenshot).
    nodes.push({
      id: `${jumpTransId}-target`,
      type: 'sfcJumpTarget',
      position: { x: boxW / 2 + JUMP_OFFSET_X - 30, y: jumpTransTopY + TRANS_H + 10 },
      data: {
        targetChainName: item.jump.targetChainName,
        targetStepName: item.jump.targetStepName,
        targetStepId: item.jump.targetStepId,
        reachable: false, // filled in by caller once chain list is known
        onNavigate: () => onJumpNavigate?.(item.jump),
      },
      draggable: false,
      selectable: false,
    });
    // Down from the step's bottom to the tee Y, across, then down into
    // JUMPTrans's top handle — a 3-segment path since the tee sits above
    // JUMPTrans, not level with or below it.
    jumpEdge = {
      id: `${id}->${jumpTransId}`, source: id, target: jumpTransId,
      sourceHandle: 'bottom', targetHandle: 'top', type: 'sfcJumpTee',
      data: { teeY },
      style: STRAIGHT_EDGE_STYLE,
    };
    rightExtent = Math.max(rightExtent, boxW / 2 + JUMP_OFFSET_X + TRANS_W / 2);
  }

  return { nodes, id, width: boxW, rightExtent, jumpEdge };
}

/**
 * Recursively lay out a `sequence` array (see project.js's projectChain
 * output) as a vertical stack starting at y=0, local x centered on 0.
 * Returns { nodes, edges, entryId, exitId, width, height } so callers
 * (including the selection/simultaneous/loop composers below) can connect
 * into and out of it, offset it horizontally for side-by-side branches, and
 * know its bounding box.
 */
function layoutSequence(sequence, onJumpNavigate, highlightId) {
  const nodes = [];
  const edges = [];
  let y = 0;
  let prevId = null;
  let prevIsBar = false; // whether prevId is a bar node (needs its "main" handle, not the default)
  let entryId = null;
  let width = STEP_W;
  // Rightward extent beyond the column's own boxes, e.g. a step's inline
  // comment (or jump transition/target) hanging off to the right — tracked
  // separately from `width` so branch spacing (layoutSelection/
  // layoutSimultaneous) can keep neighboring columns far enough apart to
  // avoid a comment overlapping the next column over.
  let rightExtent = 0;

  for (const item of sequence) {
    if (item.type === 'step' || item.type === 'transition') {
      const leaf = layoutLeaf(item, y, onJumpNavigate, highlightId);
      nodes.push(...leaf.nodes);
      if (leaf.jumpEdge) edges.push(leaf.jumpEdge);
      width = Math.max(width, leaf.width);
      rightExtent = Math.max(rightExtent, leaf.rightExtent);
      if (prevId) edges.push(straightEdge(prevId, leaf.id, prevIsBar ? 'main' : 'bottom', 'top'));
      prevIsBar = false;
      prevId = leaf.id;
      entryId = entryId || leaf.id;
      y += ROW_SPACING;
    } else if (item.type === 'selection') {
      const block = layoutSelection(item, onJumpNavigate, highlightId);
      offsetInto(nodes, edges, block, 0, y);
      width = Math.max(width, block.width);
      if (prevId) edges.push(straightEdge(prevId, block.entryId, prevIsBar ? 'main' : 'bottom', 'main'));
      prevIsBar = true; // block.exitId is the convergence bar — needs "main" as a future source
      prevId = block.exitId;
      entryId = entryId || block.entryId;
      y += block.height;
    } else if (item.type === 'simultaneous') {
      // block.entryId is the shared entry transition (always present per the
      // confirmed schema — see project.js) — a plain node, "top" handle.
      const block = layoutSimultaneous(item, onJumpNavigate, highlightId);
      offsetInto(nodes, edges, block, 0, y);
      width = Math.max(width, block.width);
      if (prevId) edges.push(straightEdge(prevId, block.entryId, prevIsBar ? 'main' : 'bottom', 'top'));
      prevIsBar = false; // block.exitId is the shared exit transition (or convergeId if none) — plain node
      prevId = block.exitId;
      entryId = entryId || block.entryId;
      y += block.height;
    } else if (item.type === 'loop') {
      const block = layoutLoop(item, onJumpNavigate, highlightId);
      offsetInto(nodes, edges, block, 0, y);
      width = Math.max(width, block.width);
      if (prevId) edges.push(straightEdge(prevId, block.entryId, prevIsBar ? 'main' : 'bottom', 'top'));
      prevIsBar = false;
      prevId = block.exitId;
      entryId = entryId || block.entryId;
      y += block.height;
    } else {
      // unknown construct fallback
      const id = uid('unknown');
      nodes.push({
        id, type: 'sfcUnknown', position: { x: -60, y },
        data: { tagName: item.tagName, rawSummary: item.rawSummary },
        draggable: false, selectable: false,
      });
      if (prevId) edges.push(straightEdge(prevId, id, prevIsBar ? 'main' : 'bottom'));
      prevIsBar = false;
      prevId = id;
      entryId = entryId || id;
      y += ROW_SPACING;
    }
  }

  return { nodes, edges, entryId, exitId: prevId, width, rightExtent, height: y };
}

/** Shift a laid-out block's nodes/edges by (dx, dy) and merge into target arrays. */
function offsetInto(targetNodes, targetEdges, block, dx, dy) {
  for (const n of block.nodes) {
    targetNodes.push({ ...n, position: { x: n.position.x + dx, y: n.position.y + dy } });
  }
  targetEdges.push(...block.edges);
}

/**
 * Alternate (selection) branching: EphEmSequenceSelection. Single-line
 * divergence/convergence bars; each branch is its own column starting with
 * its entry transition (with Comment label, e.g. "Continue Mode OFF"),
 * columns placed left-to-right, unequal branch lengths allowed.
 */
function layoutSelection(node, onJumpNavigate, highlightId) {
  const nodes = [];
  const edges = [];

  const branchBlocks = node.branches.map(branch => {
    const seq = branch.entryTransition ? [branch.entryTransition, ...branch.sequence] : branch.sequence;
    return layoutSequence(seq, onJumpNavigate, highlightId);
  });
  // Reserve enough horizontal room per column for a comment/jump box hanging
  // off its right edge (rightExtent), not just the column's own box width —
  // otherwise a step's inline comment can overlap the next branch column
  // when both are packed at the default BRANCH_GAP.
  const slotWidths = branchBlocks.map(b => Math.max(b.width, 2 * b.rightExtent));

  const totalWidth = slotWidths.reduce((sum, w) => sum + w, 0) + BRANCH_GAP * Math.max(0, branchBlocks.length - 1);
  const divergeId = uid('diverge');
  const convergeId = uid('converge');

  // Branch centers, in bar-local coordinates (0..totalWidth), used both as
  // the bar's per-branch handle x-offsets and each column's placement — so
  // the edge from the bar's branch handle drops straight down onto the
  // column's own centered content, no diagonal.
  const branchCenters = [];
  {
    let x = 0;
    for (const slotWidth of slotWidths) {
      branchCenters.push(x + slotWidth / 2);
      x += slotWidth + BRANCH_GAP;
    }
  }

  nodes.push({
    id: divergeId, type: 'sfcBar', position: { x: -totalWidth / 2, y: 0 },
    data: { width: totalWidth, double: false, branchOffsets: branchCenters }, draggable: false, selectable: false,
  });

  const branchBottomY = Math.max(...branchBlocks.map(b => b.height), ROW_SPACING);
  branchBlocks.forEach((block, i) => {
    offsetInto(nodes, edges, block, -totalWidth / 2 + branchCenters[i], BAR_GAP);
    // block.entryId is a branch's entry transition — always a plain node
    // (confirmed schema: EphEmTransitionSequence's first child is a
    // transition) — target its "top" handle, not an implicit default.
    edges.push(stepEdge(divergeId, block.entryId, `branch-${i}`, 'top'));
    edges.push(stepEdge(block.exitId, convergeId, 'bottom', `branch-${i}`));
  });

  const convergeY = BAR_GAP + branchBottomY + BAR_GAP;
  nodes.push({
    id: convergeId, type: 'sfcBar', position: { x: -totalWidth / 2, y: convergeY },
    data: { width: totalWidth, double: false, branchOffsets: branchCenters }, draggable: false, selectable: false,
  });

  return { nodes, edges, entryId: divergeId, exitId: convergeId, width: totalWidth, height: convergeY + BAR_GAP };
}

/**
 * Simultaneous (parallel) branching: EphEmSimultaneousSequences. Double-line
 * divergence/convergence bars; one shared entry transition above the bar and
 * one shared exit transition below (both confirmed to always be present as
 * siblings in the source XML — see project.js); branches are plain step
 * columns with no per-branch transition.
 */
function layoutSimultaneous(node, onJumpNavigate, highlightId) {
  const nodes = [];
  const edges = [];
  let y = 0;
  let entryId = null;

  if (node.entryTransition) {
    const leaf = layoutLeaf(node.entryTransition, y, onJumpNavigate, highlightId);
    nodes.push(...leaf.nodes);
    entryId = leaf.id;
    y += ROW_SPACING;
  }

  const branchBlocks = node.branches.map(branch => layoutSequence(branch, onJumpNavigate, highlightId));
  // See layoutSelection()'s comment on slotWidths: reserve room for a
  // comment/jump box hanging off a column's right edge, not just its box width.
  const slotWidths = branchBlocks.map(b => Math.max(b.width, 2 * b.rightExtent));
  const totalWidth = slotWidths.reduce((sum, w) => sum + w, 0) + BRANCH_GAP * Math.max(0, branchBlocks.length - 1);
  const divergeId = uid('diverge2');
  const convergeId = uid('converge2');

  // Branch centers in bar-local coords — see layoutSelection()'s identical
  // comment: used both as the bar's per-branch handle x-offsets and each
  // column's placement, so bar-to-branch edges drop straight down.
  const branchCenters = [];
  {
    let bx = 0;
    for (const slotWidth of slotWidths) {
      branchCenters.push(bx + slotWidth / 2);
      bx += slotWidth + BRANCH_GAP;
    }
  }

  nodes.push({
    id: divergeId, type: 'sfcBar', position: { x: -totalWidth / 2, y },
    data: { width: totalWidth, double: true, branchOffsets: branchCenters }, draggable: false, selectable: false,
  });
  if (entryId) edges.push(straightEdge(entryId, divergeId, 'bottom', 'main'));
  else entryId = divergeId;
  y += BAR_GAP;

  // A simultaneous branch is step-first (no per-branch transition — confirmed
  // schema), so block.entryId/exitId are plain step nodes: "top"/"bottom".
  const branchBottomY = Math.max(...branchBlocks.map(b => b.height), ROW_SPACING);
  branchBlocks.forEach((block, i) => {
    offsetInto(nodes, edges, block, -totalWidth / 2 + branchCenters[i], y);
    edges.push(stepEdge(divergeId, block.entryId, `branch-${i}`, 'top'));
  });
  y += branchBottomY + BAR_GAP;

  nodes.push({
    id: convergeId, type: 'sfcBar', position: { x: -totalWidth / 2, y },
    data: { width: totalWidth, double: true, branchOffsets: branchCenters }, draggable: false, selectable: false,
  });
  branchBlocks.forEach((block, i) => edges.push(stepEdge(block.exitId, convergeId, 'bottom', `branch-${i}`)));
  y += BAR_GAP;

  let exitId = convergeId;
  if (node.exitTransition) {
    const leaf = layoutLeaf(node.exitTransition, y, onJumpNavigate, highlightId);
    nodes.push(...leaf.nodes);
    edges.push(straightEdge(convergeId, leaf.id, 'main', 'top'));
    exitId = leaf.id;
    y += ROW_SPACING;
  }

  return { nodes, edges, entryId, exitId, width: totalWidth, height: y };
}

/**
 * Loop: EphEmLoop. No explicit back-edge exists in the XML (confirmed via
 * full-corpus search — see project.js) — the loop-back to the body's first
 * step is a rendering convention synthesized here.
 *
 * PCS7's own convention (confirmed against a reference screenshot) draws the
 * loop's trailing transition (`node.loopTransition`, e.g. "T006") NOT inline
 * in the main vertical flow, even though it sits between the loop body and
 * the next item in document order. Instead: the main line continues straight
 * down from the loop body's last step to whatever follows the loop, and the
 * loop transition is a side box branching off that last step, with its own
 * loop-back edge up to the body's first step. So the loop transition reads
 * as "the condition that sends you back", separate from "the condition that
 * lets you leave" (which PCS7 doesn't draw explicitly — the reference shows
 * no separate exit-transition box, just the main line continuing).
 */
function layoutLoop(node, onJumpNavigate, highlightId) {
  const nodes = [];
  const edges = [];

  const bodyBlock = layoutSequence(node.body, onJumpNavigate, highlightId);
  nodes.push(...bodyBlock.nodes);
  edges.push(...bodyBlock.edges);

  let width = bodyBlock.width;
  if (node.loopTransition && bodyBlock.exitId) {
    const loopTransId = node.loopTransition.id || uid('looptrans');
    const lastStepY = bodyBlock.height - ROW_SPACING;
    // Tee point is the MIDPOINT of the loop body's last step's own outgoing
    // line to whatever follows the loop (e.g. T007) — same convention as
    // the jump connector's tee (see layoutLeaf's jumpEdge). T006 sits level
    // with this tee, so the branch is a single corner (down then across),
    // no extra bend needed.
    const teeY = lastStepY + STEP_H + (ROW_SPACING - STEP_H) / 2;
    nodes.push({
      id: loopTransId,
      type: 'sfcTransition',
      position: { x: bodyBlock.width / 2 + LOOP_OFFSET_X - TRANS_W / 2, y: teeY - TRANS_H / 2 },
      data: { name: node.loopTransition.name, raw: node.loopTransition },
      draggable: false,
      selectable: true,
    });
    width = Math.max(width, bodyBlock.width + 2 * (LOOP_OFFSET_X + TRANS_W / 2));

    // Branches off the SAME point the main flow's own outgoing edge uses
    // (the step's "bottom" handle), not off the step's side — this is what
    // makes it read as a tee off the LoopStart->T007 line rather than a
    // separate line out of the step box (mirrors the jump connector's
    // convention exactly: see layoutLeaf's jumpEdge, which also sources
    // from "bottom").
    edges.push({
      id: `${bodyBlock.exitId}->${loopTransId}`, source: bodyBlock.exitId, target: loopTransId,
      sourceHandle: 'bottom', targetHandle: 'left', type: 'sfcSingleCorner', style: STRAIGHT_EDGE_STYLE,
    });

    if (bodyBlock.entryId) {
      // Loops back from the transition's right side up to the loop body's
      // first step's right side (PCS7 convention: both ends horizontal, so
      // the line doesn't overlap the main vertical flow's edges).
      edges.push({
        id: `${loopTransId}->loopback->${bodyBlock.entryId}`,
        source: loopTransId,
        sourceHandle: 'right',
        target: bodyBlock.entryId,
        targetHandle: 'right',
        type: 'sfcLoopBack',
        markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--sx-text-secondary)' },
        style: STRAIGHT_EDGE_STYLE,
      });
    }
  }

  return { nodes, edges, entryId: bodyBlock.entryId, exitId: bodyBlock.exitId, width, height: bodyBlock.height };
}

function buildFlow(chain, allChainNames, onJumpNavigate, highlightId) {
  const { nodes, edges } = layoutSequence(chain.sequence, onJumpNavigate, highlightId);

  // Jump target boxes are laid out with `reachable: false` by default (see
  // layoutLeaf) since layoutSequence doesn't know the phase's chain list —
  // patch it in here now that we're back at the top level. A target chain
  // not present in this phase (cross-phase jump) stays non-clickable; that
  // navigation isn't built yet (no confirmed real example to build against).
  for (const n of nodes) {
    if (n.type === 'sfcJumpTarget') {
      n.data.reachable = allChainNames.has(n.data.targetChainName);
    }
  }

  return { nodes, edges };
}

function ChainCanvas({ chain, allChainNames, onSelectNode, onJumpNavigate, highlightId, selectedNodeId }) {
  const { nodes: baseNodes, edges } = useMemo(
    () => buildFlow(chain, allChainNames, onJumpNavigate, highlightId),
    [chain, allChainNames, onJumpNavigate, highlightId],
  );
  // Applying the "selected" flag as a separate, narrower memo (keyed only on
  // selectedNodeId, not the full buildFlow dependency list) keeps clicking a
  // node from recomputing the underlying layout — that recomputation was
  // exactly what caused React Flow's `fitView` to reset the viewport on
  // every click before (see handleJumpNavigate's useCallback fix above).
  const nodes = useMemo(
    () => baseNodes.map(n => (
      (n.type === 'sfcStep' || n.type === 'sfcTransition')
        ? { ...n, data: { ...n.data, selected: n.id === selectedNodeId } }
        : n
    )),
    [baseNodes, selectedNodeId],
  );
  const fitViewOptions = highlightId
    ? { padding: 0.3, nodes: nodes.filter(n => n.id === highlightId).map(n => ({ id: n.id })) }
    : { padding: 0.3 };

  return (
    <ReactFlow
      key={highlightId ? `${chain.chainName}-${highlightId}` : chain.chainName}
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={true}
      panOnScroll
      fitView
      fitViewOptions={fitViewOptions}
      onNodeClick={(_, node) => {
        if (node.data?.raw) onSelectNode(node.data.raw);
      }}
      proOptions={{ hideAttribution: true }}
    >
      <Background gap={16} size={1} color="var(--sx-on-color-muted)" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

function SidePanel({ node, onClose, width, onResize, containerWidth }) {
  const panelRef = useRef(null);
  const startXRef = useRef(null);
  const startWidthRef = useRef(null);
  const maxWidth = Math.max(containerWidth * 0.5, 400); // 50% of container or 400px minimum

  const handleResizeStart = (e) => {
    e.preventDefault();
    startXRef.current = e.clientX;
    startWidthRef.current = width;
    document.addEventListener('mousemove', handleResizeMove);
    document.addEventListener('mouseup', handleResizeEnd);
  };

  const handleResizeMove = (e) => {
    if (startXRef.current === null || startWidthRef.current === null) return;
    const diff = startXRef.current - e.clientX;
    const newWidth = startWidthRef.current + diff;
    if (newWidth >= 250 && newWidth <= maxWidth) {
      onResize(newWidth);
    }
  };

  const handleResizeEnd = () => {
    startXRef.current = null;
    startWidthRef.current = null;
    document.removeEventListener('mousemove', handleResizeMove);
    document.removeEventListener('mouseup', handleResizeEnd);
  };

  if (!node) return null;
  return (
    <div ref={panelRef} style={{
      position: 'absolute', top: 0, right: 0, bottom: 0, width,
      background: 'var(--sx-surface)', borderLeft: '1px solid rgb(var(--sx-ink) / 0.1)',
      boxShadow: '-8px 0 24px -12px rgba(0, 0, 40, 0.15)', padding: 16, overflowY: 'auto', zIndex: 10,
    }}>
      <div
        onMouseDown={handleResizeStart}
        style={{
          position: 'absolute', left: '-3px', top: 0, bottom: 0, width: 6,
          cursor: 'col-resize', background: 'transparent', zIndex: 20,
        }}
        onMouseEnter={(e) => e.target.style.background = 'color-mix(in srgb, var(--sx-petrol) 30%, transparent)'}
        onMouseLeave={(e) => e.target.style.background = 'transparent'}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>{node.name}</div>
        <button onClick={onClose} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16 }}>×</button>
      </div>
      {node.comment && (
        <div style={{ fontSize: 12, color: 'var(--sx-petrol)', marginBottom: 12 }}>{node.comment}</div>
      )}

      {node.type === 'step' && (
        <div>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--color-text-secondary)', marginBottom: 6 }}>
            Actions ({node.actions?.length || 0})
          </div>
          {(node.actions || []).map((a, i) => (
            <ActionTable key={i} action={a} />
          ))}
        </div>
      )}

      {node.type === 'transition' && (
        <div>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--color-text-secondary)', marginBottom: 6 }}>
            Condition (technological)
          </div>
          {node.condition ? (
            <ActionTable action={node.condition} columnLabel="Condition" defaultExpanded />
          ) : (
            <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>No condition</div>
          )}
        </div>
      )}
    </div>
  );
}

// Mirrors PCS7's "Actions (technological) - <name>" tree grid: Action / Data
// type / Interconnection columns, with the action name as the root row and
// the resolved block program (see backend project.js's action-graph
// resolution) rendered beneath it, indented one level per nesting depth —
// matching the reference screenshots (STATEMENT_LIST > STATEMENT1 >
// EMT_AGIT.EMAQAcquire > Type | Byte | Now, and IF_ELSE > CONDITION > AND > ...).
//
// Collapsed by default: a step's action list now also includes the chain's
// pre-actions (see backend project.js), so a step commonly shows 3-4+
// actions — each with a potentially deep tree — and showing them all
// expanded at once was too crowded to scan.
// `columnLabel` swaps the header's first column between "Action" (a step's
// EphEmAction) and "Condition" (a transition's EphEmCondition) — both are
// resolved through the same action-graph block projection on the backend
// (see project.js's projectAction/projectTransitionCondition, which share
// findRootBlock/projectBlockNode), so they render with this same component.
// `defaultExpanded` starts a transition's single condition open (matching
// PCS7's own dialog, which shows it expanded immediately) while a step's
// action list — often 3-4+ entries — stays collapsed by default to avoid
// crowding.
function ActionTable({ action, columnLabel = 'Action', defaultExpanded = false }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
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
            <span>{columnLabel}</span><span>Data type</span><span>Interconnection</span>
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

export default function SfcCanvas({ chains }) {
  const [chainIdx, setChainIdx] = useState(0);
  const [selectedNode, setSelectedNode] = useState(null);
  const [panelWidth, setPanelWidth] = useState(340);
  const [showSequencerModal, setShowSequencerModal] = useState(false);
  const [highlightId, setHighlightId] = useState(null);
  const containerRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(window.innerWidth);
  const chain = chains?.[chainIdx];
  const allChainNames = useMemo(() => new Set((chains || []).map(c => c.chainName)), [chains]);

  useEffect(() => {
    if (!containerRef.current) return;
    const updateWidth = () => {
      if (containerRef.current) {
        setContainerWidth(containerRef.current.offsetWidth);
      }
    };
    const resizeObserver = new ResizeObserver(updateWidth);
    resizeObserver.observe(containerRef.current);
    updateWidth();
    return () => resizeObserver.disconnect();
  }, []);

  // Memoized so ChainCanvas's useMemo(buildFlow, [..., onJumpNavigate, ...])
  // doesn't see a new function reference on every render (e.g. when clicking
  // a node calls setSelectedNode) — an unstable reference there would
  // recompute nodes/edges and cause React Flow's `fitView` prop to re-fit
  // the viewport every time a node is selected, zooming/panning away from
  // what the user was looking at.
  const handleJumpNavigate = useCallback((jump) => {
    const targetIdx = (chains || []).findIndex(c => c.chainName === jump.targetChainName);
    if (targetIdx === -1) return; // cross-phase jump — not navigable yet
    setChainIdx(targetIdx);
    setSelectedNode(null);
    setHighlightId(jump.targetStepId);
  }, [chains]);

  if (!chains || !chains.length) {
    return <div style={{ padding: 24, color: 'var(--color-text-secondary)' }}>No SFC chains found in this phase.</div>;
  }

  return (
    <div ref={containerRef} style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', gap: 6, padding: '8px 12px', borderBottom: '1px solid rgb(var(--sx-ink) / 0.08)', flexShrink: 0, alignItems: 'center' }}>
        {chains.map((c, i) => (
          <button key={i} onClick={() => { setChainIdx(i); setSelectedNode(null); setHighlightId(null); }}
            style={{
              padding: '5px 12px', borderRadius: 4, fontSize: 12, cursor: 'pointer',
              border: i === chainIdx ? 'none' : '1px solid rgb(var(--sx-ink) / 0.15)',
              background: i === chainIdx ? 'var(--color-accent)' : 'transparent',
              color: i === chainIdx ? 'white' : 'var(--color-text-primary)',
            }}>
            {c.chainName}
          </button>
        ))}
        {chain?.actions?.length > 0 && (
          <button onClick={() => setShowSequencerModal(true)}
            style={{
              marginLeft: 'auto', padding: '5px 12px', borderRadius: 4, fontSize: 12, cursor: 'pointer',
              border: '1px solid rgb(var(--sx-ink) / 0.15)', background: 'transparent', color: 'var(--color-text-primary)',
            }}>
            Sequencer properties ({chain.actions.length})
          </button>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <ReactFlowProvider>
          <ChainCanvas
            chain={chain}
            allChainNames={allChainNames}
            onSelectNode={setSelectedNode}
            onJumpNavigate={handleJumpNavigate}
            highlightId={highlightId}
            selectedNodeId={selectedNode?.id}
          />
        </ReactFlowProvider>
        <SidePanel
          node={selectedNode}
          onClose={() => setSelectedNode(null)}
          width={panelWidth}
          onResize={setPanelWidth}
          containerWidth={containerWidth}
        />
      </div>
      {showSequencerModal && (
        <SequencerPropertiesModal chain={chain} onClose={() => setShowSequencerModal(false)} />
      )}
    </div>
  );
}
