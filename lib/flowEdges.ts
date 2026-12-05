import { MarkerType, type Edge, type Node } from '@xyflow/react';
import type { FlowNodeData } from '@/lib/flowDocument';

export type FlowEdgeDirection = 'forward' | 'reverse' | 'both';

export function normalizeEdgeDirection(raw: unknown): FlowEdgeDirection {
  const v = String(raw || 'forward').toLowerCase();
  if (v === 'reverse' || v === 'both') return v;
  return 'forward';
}

export function getEdgeDirection(edge: Pick<Edge, 'data'>): FlowEdgeDirection {
  const data = edge.data as { direction?: unknown } | undefined;
  return normalizeEdgeDirection(data?.direction);
}

export function edgeDirectionMarkers(
  direction: FlowEdgeDirection,
  color: string
): Pick<Edge, 'markerStart' | 'markerEnd'> {
  const arrow = {
    type: MarkerType.ArrowClosed,
    width: 18,
    height: 18,
    color,
  };
  if (direction === 'both') return { markerStart: arrow, markerEnd: arrow };
  if (direction === 'reverse') return { markerStart: arrow, markerEnd: undefined };
  return { markerStart: undefined, markerEnd: arrow };
}

/** Human-readable label for an edge from the source output port name. */
export function edgeOutputLabel(
  nodes: Node<FlowNodeData>[],
  edge: Pick<Edge, 'source' | 'sourceHandle' | 'label'>
): string {
  const source = nodes.find((n) => n.id === edge.source);
  if (!source) return '';
  const handle = edge.sourceHandle != null ? String(edge.sourceHandle) : '';
  if (!handle) {
    return source.data.outputs[0]?.name || '';
  }
  const port =
    source.data.outputs.find((p) => p.id === handle) ||
    source.data.outputs.find((p) => p.name === handle) ||
    source.data.inputs.find((p) => p.id === handle) ||
    source.data.inputs.find((p) => p.name === handle);
  if (!port) return '';
  // Empty port names (sequence docks) must not become edge labels.
  return port.name || '';
}

/** Show an on-edge label for branches, sequence messages, or explicit labels. */
export function shouldShowEdgeLabel(
  nodes: Node<FlowNodeData>[],
  edge: Pick<Edge, 'source' | 'target' | 'label'>
): boolean {
  if (edge.label != null && String(edge.label).trim()) return true;
  const source = nodes.find((n) => n.id === edge.source);
  const target = nodes.find((n) => n.id === edge.target);
  if (!source) return false;
  if (source.data.kind === 'participant' || target?.data.kind === 'participant') {
    return !!(edge.label && String(edge.label).trim());
  }
  if (source.data.kind === 'decision' || source.data.kind === 'question') return true;
  return source.data.outputs.length > 1;
}

/** Ensure edges carry sourceHandle/targetHandle and a branch label when useful. */
export function decorateFlowEdges(
  nodes: Node<FlowNodeData>[],
  edges: Edge[],
  options?: { selectedEdgeId?: string | null; markerColor?: string; selectedMarkerColor?: string }
): Edge[] {
  const selectedId = options?.selectedEdgeId ?? null;
  const color = options?.markerColor || 'var(--accent-soft)';
  const selectedColor = options?.selectedMarkerColor || 'var(--accent)';
  return edges.map((e) => {
    const source = nodes.find((n) => n.id === e.source);
    const target = nodes.find((n) => n.id === e.target);
    const sourceHandle =
      e.sourceHandle || source?.data.outputs[0]?.id || undefined;
    const targetHandle =
      e.targetHandle || target?.data.inputs[0]?.id || undefined;
    const explicit = e.label != null ? String(e.label).trim() : '';
    const inferred = edgeOutputLabel(nodes, { ...e, sourceHandle });
    const labelCandidate = explicit || inferred;
    const showLabel = shouldShowEdgeLabel(nodes, {
      source: e.source,
      target: e.target,
      label: labelCandidate,
    });
    const label = showLabel ? labelCandidate : undefined;
    const direction = getEdgeDirection(e);
    const markers = edgeDirectionMarkers(
      direction,
      e.id === selectedId ? selectedColor : color
    );
    return {
      ...e,
      // Orthogonal routing keeps edges aligned with the handles they leave/enter.
      type: e.type || 'smoothstep',
      sourceHandle,
      targetHandle,
      ...markers,
      label: label || undefined,
      labelStyle: label
        ? {
            fill: 'var(--text)',
            fontSize: 10,
            fontWeight: 600,
          }
        : undefined,
      labelBgStyle: label
        ? {
            fill: 'var(--panel)',
            fillOpacity: 0.95,
          }
        : undefined,
      labelBgPadding: label ? ([3, 5] as [number, number]) : undefined,
      labelBgBorderRadius: label ? 4 : undefined,
      data: {
        ...((e.data as object) || {}),
        direction,
      },
    };
  });
}

/** When a node's outputs change, refresh labels on outgoing edges. */
export function syncOutgoingEdgeLabels(
  nodes: Node<FlowNodeData>[],
  edges: Edge[],
  nodeId: string
): Edge[] {
  return decorateFlowEdges(
    nodes,
    edges.map((e) => (e.source === nodeId ? { ...e, label: undefined } : e))
  );
}
