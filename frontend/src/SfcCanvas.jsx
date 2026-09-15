// SfcCanvas.jsx — read-only vertical SFC chain viewer for one EquipmentPhase.
// Renders START/step/END boxes and small transition boxes connected by simple
// vertical lines, with inline comments beside steps that have one. Fixed
// vertical layout (no dagre) — sufficient for a single-chain-at-a-time view.
import { useMemo, useState, useRef, useEffect } from 'react';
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

function StepNode({ data }) {
  const { name, kind, raw } = data;
  const isStart = kind === 'start';
  const isEnd = kind === 'end';
  const hasActions = raw?.actions && raw.actions.length > 0;
  const bgColor = isEnd ? '#FFFFFF' : (hasActions ? '#D9D9D9' : '#FFFFFF');

  return (
    <div style={{
      width: STEP_W, height: STEP_H, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: bgColor,
      border: isStart ? '2.5px solid #1a1a1a' : '1px solid #6b6b6b',
      borderRadius: 4, fontSize: 13, fontWeight: isStart ? 600 : 500, color: '#1a1a1a',
      boxSizing: 'border-box', position: 'relative',
    }}>
      <Handle type="target" position={Position.Top} style={{ visibility: 'hidden' }} />
      {name}
      <Handle type="source" position={Position.Bottom} style={{ visibility: 'hidden' }} />
    </div>
  );
}

function TransitionNode({ data }) {
  const { raw } = data;
  const hasCondition = raw?.condition;
  const bgColor = hasCondition ? '#D9D9D9' : '#FFFFFF';

  return (
    <div style={{
      width: TRANS_W, height: TRANS_H, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: bgColor, border: '1px solid #6b6b6b', borderRadius: 3,
      fontSize: 11, fontWeight: 500, color: '#1a1a1a', boxSizing: 'border-box', position: 'relative',
    }}>
      <Handle type="target" position={Position.Top} style={{ visibility: 'hidden' }} />
      {data.name}
      <Handle type="source" position={Position.Bottom} style={{ visibility: 'hidden' }} />
    </div>
  );
}

function CommentNode({ data }) {
  return (
    <div style={{
      fontSize: 12, color: '#2563EB', maxWidth: 220, whiteSpace: 'normal',
      display: 'flex', alignItems: 'center', height: STEP_H,
    }}>
      {data.text}
    </div>
  );
}

const NODE_TYPES = { sfcStep: StepNode, sfcTransition: TransitionNode, sfcComment: CommentNode };

function buildFlow(chain) {
  const nodes = [];
  const edges = [];
  let prevId = null;

  chain.nodes.forEach((n, idx) => {
    const y = idx * ROW_SPACING;
    const boxW = n.type === 'step' ? STEP_W : TRANS_W;
    const x = -boxW / 2; // center the single-chain column at x=0

    const id = n.id || `${n.type}-${idx}`;
    nodes.push({
      id,
      type: n.type === 'step' ? 'sfcStep' : 'sfcTransition',
      position: { x, y },
      data: { name: n.name, kind: n.kind, raw: n },
      draggable: false,
      selectable: true,
    });

    if (n.type === 'step' && n.comment) {
      nodes.push({
        id: `${id}-comment`,
        type: 'sfcComment',
        position: { x: boxW / 2 + COMMENT_GAP, y },
        data: { text: n.comment },
        draggable: false,
        selectable: false,
      });
    }

    if (prevId) {
      edges.push({
        id: `${prevId}->${id}`,
        source: prevId,
        target: id,
        type: 'straight',
        style: { stroke: '#6b6b6b', strokeWidth: 1.5 },
      });
    }
    prevId = id;
  });

  return { nodes, edges };
}

function ChainCanvas({ chain, onSelectNode }) {
  const { nodes, edges } = useMemo(() => buildFlow(chain), [chain]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={true}
      panOnScroll
      fitView
      fitViewOptions={{ padding: 0.3 }}
      onNodeClick={(_, node) => {
        if (node.data?.raw) onSelectNode(node.data.raw);
      }}
      proOptions={{ hideAttribution: true }}
    >
      <Background gap={16} size={1} color="#eee" />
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
      background: '#FFFFFF', borderLeft: '1px solid rgba(28,27,25,0.1)',
      boxShadow: '-8px 0 24px -12px rgba(0,0,0,0.15)', padding: 16, overflowY: 'auto', zIndex: 10,
    }}>
      <div
        onMouseDown={handleResizeStart}
        style={{
          position: 'absolute', left: '-3px', top: 0, bottom: 0, width: 6,
          cursor: 'col-resize', background: 'transparent', zIndex: 20,
        }}
        onMouseEnter={(e) => e.target.style.background = 'rgba(37, 99, 235, 0.3)'}
        onMouseLeave={(e) => e.target.style.background = 'transparent'}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>{node.name}</div>
        <button onClick={onClose} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16 }}>×</button>
      </div>
      {node.comment && (
        <div style={{ fontSize: 12, color: '#2563EB', marginBottom: 12 }}>{node.comment}</div>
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
            Condition
          </div>
          {node.condition ? <ConditionTree node={node.condition} /> : (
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
function ActionTable({ action }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div style={{ marginBottom: 8, border: '1px solid rgba(28,27,25,0.1)', borderRadius: 6, overflow: 'hidden' }}>
      <button onClick={() => setExpanded(e => !e)} style={{
        width: '100%', display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px',
        fontSize: 12, fontWeight: 500, background: '#FBF8F0', border: 'none', cursor: 'pointer',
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
            borderTop: '1px solid rgba(28,27,25,0.06)',
          }}>
            <span>Action</span><span>Data type</span><span>Interconnection</span>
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
        borderTop: '1px solid rgba(28,27,25,0.04)',
      }}>
        {block.label}
      </div>
      {block.params.map((p, i) => (
        <div key={`p${i}`} style={{
          display: 'grid', gridTemplateColumns: '1.4fr 1fr 1.2fr', fontSize: 11,
          padding: `3px 8px 3px ${indent + 8}px`, borderTop: '1px solid rgba(28,27,25,0.04)',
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
            color: 'var(--color-text-secondary)', borderTop: '1px solid rgba(28,27,25,0.04)',
          }}>
            {c.role}
          </div>
          <ActionBlockRows block={c} depth={depth + 2} />
        </div>
      ))}
    </>
  );
}

function ConditionTree({ node, depth = 0 }) {
  return (
    <div style={{ marginLeft: depth ? 12 : 0, marginBottom: 4 }}>
      <div style={{ fontSize: 12 }}>
        <span style={{ fontWeight: 500 }}>{node.tag}</span>
        {node.name ? <span style={{ color: 'var(--color-text-secondary)' }}> · {node.name}</span> : null}
      </div>
      {node.attributes && (
        <div style={{ fontSize: 11, color: 'var(--color-text-secondary)', marginLeft: 8 }}>
          {Object.entries(node.attributes).map(([k, v]) => (
            <div key={k}>{k}: {v}</div>
          ))}
        </div>
      )}
      {(node.children || []).map((c, i) => <ConditionTree key={i} node={c} depth={depth + 1} />)}
    </div>
  );
}

export default function SfcCanvas({ chains }) {
  const [chainIdx, setChainIdx] = useState(0);
  const [selectedNode, setSelectedNode] = useState(null);
  const [panelWidth, setPanelWidth] = useState(340);
  const [showSequencerModal, setShowSequencerModal] = useState(false);
  const containerRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(window.innerWidth);
  const chain = chains?.[chainIdx];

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

  if (!chains || !chains.length) {
    return <div style={{ padding: 24, color: 'var(--color-text-secondary)' }}>No SFC chains found in this phase.</div>;
  }

  return (
    <div ref={containerRef} style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', gap: 6, padding: '8px 12px', borderBottom: '1px solid rgba(28,27,25,0.08)', flexShrink: 0, alignItems: 'center' }}>
        {chains.map((c, i) => (
          <button key={i} onClick={() => { setChainIdx(i); setSelectedNode(null); }}
            style={{
              padding: '5px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
              border: i === chainIdx ? 'none' : '1px solid rgba(28,27,25,0.15)',
              background: i === chainIdx ? 'var(--color-accent)' : 'transparent',
              color: i === chainIdx ? 'white' : 'var(--color-text-primary)',
            }}>
            {c.chainName}
          </button>
        ))}
        {chain?.actions?.length > 0 && (
          <button onClick={() => setShowSequencerModal(true)}
            style={{
              marginLeft: 'auto', padding: '5px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
              border: '1px solid rgba(28,27,25,0.15)', background: 'transparent', color: 'var(--color-text-primary)',
            }}>
            Sequencer properties ({chain.actions.length})
          </button>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <ReactFlowProvider>
          <ChainCanvas chain={chain} onSelectNode={setSelectedNode} />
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
