import { WORKFLOW_PHASE_KEYS, type WorkflowEdgeDto, type WorkflowNodeDto, type WorkflowStatus } from '@contextbridge/shared-types';

export const NODE_W = 232;
export const NODE_H = 100;
const GAP_X = 64;
const GAP_Y = 20;
const LANE_GAP = 44;
const MAX_DEPTH = 12;

export interface WorkflowFilters {
  statuses: WorkflowStatus[];
  module: string;
  provider: string;
  search: string;
}

export const EMPTY_FILTERS: WorkflowFilters = { statuses: [], module: '', provider: '', search: '' };

export function laneOf(node: WorkflowNodeDto): string {
  return node.kind === 'phase' ? node.key : (node.phaseKey ?? 'phase:work');
}

export function matchesFilters(node: WorkflowNodeDto, f: WorkflowFilters): boolean {
  if (f.statuses.length > 0 && !f.statuses.includes(node.status)) return false;
  if (f.module && node.module !== f.module) return false;
  if (f.provider && !node.ai.some((a) => a.provider === f.provider)) return false;
  const q = f.search.trim().toLowerCase();
  if (q && !`${node.title} ${node.summary} ${node.key}`.toLowerCase().includes(q)) return false;
  return true;
}

export function isFiltering(f: WorkflowFilters): boolean {
  return f.statuses.length > 0 || Boolean(f.module) || Boolean(f.provider) || Boolean(f.search.trim());
}

/** Which nodes are shown: filters apply to items; a phase stays when any of its items is shown; collapsed phases hide their items. */
export function visibleNodes(nodes: WorkflowNodeDto[], filters: WorkflowFilters, collapsed: ReadonlySet<string>): WorkflowNodeDto[] {
  const items = nodes.filter((n) => n.kind !== 'phase' && matchesFilters(n, filters));
  const lanesWithItems = new Set(items.map(laneOf));
  const filtering = isFiltering(filters);
  const phases = nodes.filter((n) => n.kind === 'phase' && (!filtering || lanesWithItems.has(n.key)));
  return [...phases, ...items.filter((n) => !collapsed.has(laneOf(n)))];
}

/** Upstream = what a node waits on (transitively); downstream = what waits on it. */
export function relatedKeys(edges: WorkflowEdgeDto[], key: string): { upstream: Set<string>; downstream: Set<string> } {
  const walk = (next: (e: WorkflowEdgeDto) => [string, string]) => {
    const out = new Set<string>();
    const stack = [key];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const e of edges) {
        if (e.kind === 'contains') continue;
        const [a, b] = next(e);
        if (a === cur && !out.has(b) && b !== key) {
          out.add(b);
          stack.push(b);
        }
      }
    }
    return out;
  };
  return {
    upstream: walk((e) => [e.to, e.from]),
    downstream: walk((e) => [e.from, e.to]),
  };
}

export interface WorkflowLayout {
  positions: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
}

/**
 * Swimlane layout, computed here (no layout library): one lane per phase, left to right by
 * dependency depth. Deterministic: the same graph always yields the same positions.
 */
export function layoutWorkflow(nodes: WorkflowNodeDto[], edges: WorkflowEdgeDto[]): WorkflowLayout {
  const nodeByKey = new Map(nodes.map((n) => [n.key, n]));
  const shown = new Set(nodeByKey.keys());
  const preds = new Map<string, string[]>();
  for (const e of edges) {
    if (!shown.has(e.from) || !shown.has(e.to)) continue;
    if (nodeByKey.get(e.from)?.kind === 'phase') continue;
    const list = preds.get(e.to) ?? [];
    list.push(e.from);
    preds.set(e.to, list);
  }
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (key: string): number => {
    const known = memo.get(key);
    if (known !== undefined) return known;
    if (visiting.has(key)) return 0; // defensive: the builder never emits cycles
    visiting.add(key);
    let d = 0;
    for (const p of preds.get(key) ?? []) d = Math.max(d, depth(p) + 1);
    visiting.delete(key);
    const capped = Math.min(d, MAX_DEPTH);
    memo.set(key, capped);
    return capped;
  };

  const positions = new Map<string, { x: number; y: number }>();
  const laneKeys = [...WORKFLOW_PHASE_KEYS.filter((k) => nodes.some((n) => laneOf(n) === k)), ...new Set(nodes.map(laneOf).filter((k) => !(WORKFLOW_PHASE_KEYS as readonly string[]).includes(k)))];
  let y = 0;
  let maxCols = 0;
  for (const lane of laneKeys) {
    const members = nodes.filter((n) => n.kind !== 'phase' && laneOf(n) === lane).sort((a, b) => a.title.localeCompare(b.title) || a.key.localeCompare(b.key));
    const columns = new Map<number, WorkflowNodeDto[]>();
    for (const n of members) {
      const d = depth(n.key);
      const col = columns.get(d) ?? [];
      col.push(n);
      columns.set(d, col);
    }
    const header = nodeByKey.get(lane);
    if (header) positions.set(header.key, { x: 0, y });
    let rows = 1;
    for (const [d, col] of columns) {
      maxCols = Math.max(maxCols, d + 2);
      rows = Math.max(rows, col.length);
      col.forEach((n, i) => positions.set(n.key, { x: (d + 1) * (NODE_W + GAP_X), y: y + i * (NODE_H + GAP_Y) }));
    }
    y += rows * (NODE_H + GAP_Y) - GAP_Y + LANE_GAP;
  }
  return { positions, width: Math.max(1, maxCols) * (NODE_W + GAP_X), height: Math.max(0, y - LANE_GAP) };
}
