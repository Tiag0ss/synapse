import type { Edge, Node } from '@xyflow/react';
import type { FlowNodeData } from '@/lib/flowDocument';
import { flowToMermaid } from '@/lib/flowMermaid';
import { serializeFlowDocument } from '@/lib/flowDocument';
import { renderFlowGraphToSvg, type FlowSvgEdge, type FlowSvgNode } from '@/lib/flowSvgRender';

export type FlowExportFormat = 'json' | 'mermaid' | 'svg';

function downloadBlob(filename: string, mime: string, contents: string) {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** SVG snapshot that mirrors drawn shapes, ports, and smoothstep edges. */
export function flowToSvg(nodes: Node<FlowNodeData>[], edges: Edge[]): string {
  const svgNodes: FlowSvgNode[] = nodes.map((n) => ({
    id: n.id,
    position: { x: n.position.x, y: n.position.y },
    data: {
      label: n.data.label,
      kind: n.data.kind,
      inputs: n.data.inputs,
      outputs: n.data.outputs,
      shape: n.data.shape,
      inputsSide: n.data.inputsSide,
      outputsSide: n.data.outputsSide,
    },
  }));
  const svgEdges: FlowSvgEdge[] = edges.map((e) => ({
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle,
    targetHandle: e.targetHandle,
    label: e.label != null ? String(e.label) : null,
    data: (e.data as { direction?: string } | undefined) || null,
  }));
  return renderFlowGraphToSvg(svgNodes, svgEdges);
}

export function exportFlow(
  format: FlowExportFormat,
  nodes: Node<FlowNodeData>[],
  edges: Edge[],
  basename: string
): void {
  const base = (basename || 'flow').replace(/\.md$/i, '').replace(/[^\w.-]+/g, '_') || 'flow';
  if (format === 'json') {
    downloadBlob(`${base}.flow.json`, 'application/json', serializeFlowDocument(nodes, edges));
    return;
  }
  if (format === 'mermaid') {
    downloadBlob(`${base}.mmd`, 'text/plain;charset=utf-8', flowToMermaid(nodes, edges));
    return;
  }
  downloadBlob(`${base}.svg`, 'image/svg+xml;charset=utf-8', flowToSvg(nodes, edges));
}
