import { memo, useMemo } from 'react';
import { Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { WorkflowEdgeDto, WorkflowNodeDto } from '@contextbridge/shared-types';
import { KIND_LABEL, STATUS_LABEL, STATUS_STYLE, StatusBadge, VerificationBadge } from './badges';
import { NODE_H, NODE_W, laneOf, layoutWorkflow, relatedKeys } from './layout';

interface CardData extends Record<string, unknown> {
  node: WorkflowNodeDto;
  dimmed: boolean;
  selected: boolean;
  collapsed: boolean;
  itemCount: number;
  onToggle: (phaseKey: string) => void;
}

const WorkflowCard = memo(function WorkflowCard({ data }: NodeProps<Node<CardData>>) {
  const { node, dimmed, selected, collapsed, itemCount, onToggle } = data;
  const isPhase = node.kind === 'phase';
  return (
    <div
      className={`rounded-lg border border-border border-l-4 bg-surface px-3 py-2 text-ink shadow-sm transition-opacity ${STATUS_STYLE[node.status].accent} ${dimmed ? 'opacity-30' : ''} ${selected ? 'ring-2 ring-accent' : ''} ${isPhase ? 'font-semibold' : ''}`}
      style={{ width: NODE_W, minHeight: NODE_H }}
      data-testid={`wf-node-${node.key}`}
    >
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !bg-slate-400" />
      <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wide text-muted">
        <span>{KIND_LABEL[node.kind]}</span>
        {node.source !== 'derived' && <span>{node.source === 'user' ? 'yours' : 'working state'}</span>}
      </div>
      <p className="mt-0.5 line-clamp-2 text-sm leading-snug" title={node.title}>
        {node.title}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <StatusBadge status={node.status} />
        <VerificationBadge node={node} />
        {node.waitingOn.length > 0 && node.status !== 'completed' && (
          <span className="rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] text-slate-800" title="Waiting on unfinished dependencies">
            waits on {node.waitingOn.length}
          </span>
        )}
      </div>
      {isPhase && (
        <button
          type="button"
          className="nodrag nopan mt-1.5 text-[11px] font-medium text-accent underline"
          onClick={(e) => {
            e.stopPropagation();
            onToggle(node.key);
          }}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${node.title}`}
        >
          {collapsed ? `Expand (${itemCount})` : `Collapse (${itemCount})`}
        </button>
      )}
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !bg-slate-400" />
    </div>
  );
});

const nodeTypes = { workflow: WorkflowCard };

export interface WorkflowCanvasProps {
  nodes: WorkflowNodeDto[];
  edges: WorkflowEdgeDto[];
  allNodes: WorkflowNodeDto[];
  selectedKey: string | null;
  collapsed: ReadonlySet<string>;
  onSelect: (key: string | null) => void;
  onTogglePhase: (phaseKey: string) => void;
}

export function WorkflowCanvas({ nodes, edges, allNodes, selectedKey, collapsed, onSelect, onTogglePhase }: WorkflowCanvasProps) {
  const layout = useMemo(() => layoutWorkflow(nodes, edges), [nodes, edges]);
  const related = useMemo(() => (selectedKey ? relatedKeys(edges, selectedKey) : null), [edges, selectedKey]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const n of allNodes) if (n.kind !== 'phase') c.set(laneOf(n), (c.get(laneOf(n)) ?? 0) + 1);
    return c;
  }, [allNodes]);

  const rfNodes: Array<Node<CardData>> = useMemo(
    () =>
      nodes.map((n) => {
        const isRelated = !related || n.key === selectedKey || related.upstream.has(n.key) || related.downstream.has(n.key);
        return {
          id: n.key,
          type: 'workflow',
          position: layout.positions.get(n.key) ?? { x: 0, y: 0 },
          data: { node: n, dimmed: !isRelated && n.kind !== 'phase', selected: n.key === selectedKey, collapsed: collapsed.has(n.key), itemCount: counts.get(n.key) ?? 0, onToggle: onTogglePhase },
          draggable: false,
          ariaLabel: `${KIND_LABEL[n.kind]}: ${n.title}. ${STATUS_LABEL[n.status]}.`,
        };
      }),
    [nodes, layout, related, selectedKey, collapsed, counts, onTogglePhase],
  );

  const shown = useMemo(() => new Set(nodes.map((n) => n.key)), [nodes]);
  const rfEdges: Edge[] = useMemo(
    () =>
      edges
        .filter((e) => shown.has(e.from) && shown.has(e.to) && !(e.kind === 'contains' && allNodes.find((n) => n.key === e.from)?.kind === 'phase'))
        .map((e) => {
          const inScope = (k: string) => k === selectedKey || Boolean(related?.upstream.has(k)) || Boolean(related?.downstream.has(k));
          const active = !related || (inScope(e.from) && inScope(e.to));
          const color = e.kind === 'blocks' ? '#ef4444' : e.kind === 'depends_on' || e.kind === 'workspace_dependency' ? '#6366f1' : '#94a3b8';
          return {
            id: e.id,
            source: e.from,
            target: e.to,
            label: related ? e.label : undefined,
            animated: Boolean(related) && active && e.kind !== 'contains',
            style: { stroke: color, strokeWidth: active ? 2 : 1, opacity: active ? 1 : 0.15, strokeDasharray: e.kind === 'verified_by' || e.kind === 'informs' ? '5 4' : undefined },
            markerEnd: { type: MarkerType.ArrowClosed, color },
          } satisfies Edge;
        }),
    [edges, shown, allNodes, related, selectedKey],
  );

  return (
    <div className="h-[62vh] min-h-[360px] w-full rounded-xl border border-border bg-canvas" data-testid="workflow-canvas">
      <ReactFlow
        key={nodes.map((n) => n.key).join('|')}
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, n) => onSelect(n.id)}
        onPaneClick={() => onSelect(null)}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        fitView
        fitViewOptions={{ padding: { top: '24px', left: '24px', right: '24px', bottom: '24px' }, maxZoom: 1 }}
        minZoom={0.1}
        maxZoom={1.75}
        proOptions={{ hideAttribution: false }}
        aria-label="Project workflow graph"
      >
        <Background gap={20} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable position="top-right" style={{ width: 140, height: 96 }} className="!hidden sm:!block" nodeColor={(n) => STATUS_STYLE[(n.data as CardData).node.status].stroke} />
      </ReactFlow>
    </div>
  );
}
