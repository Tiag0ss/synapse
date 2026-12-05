/**
 * Deterministic SVG snapshot of a Synapse flow graph.
 * Keep in sync with server/services/flowSvgRender.ts
 */

export type FlowSvgPort = { id: string; name: string };

export type FlowSvgNode = {
  id: string;
  position: { x: number; y: number };
  data: {
    label?: string;
    kind?: string;
    inputs?: FlowSvgPort[];
    outputs?: FlowSvgPort[];
    shape?: string;
    inputsSide?: string;
    outputsSide?: string;
  };
};

export type FlowSvgEdge = {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string | null;
  data?: { direction?: string } | null;
};

type Side = 'left' | 'right' | 'top' | 'bottom';
type Shape = 'rectangle' | 'rounded' | 'pill' | 'diamond' | 'circle';
type Box = { x: number; y: number; w: number; h: number };

const COLORS = {
  bg: '#0a0e13',
  panel: '#121a22',
  text: '#e8eef6',
  muted: '#8b9aab',
  accent: '#14b8a6',
  ok: '#10b981',
  danger: '#ef4444',
  warn: '#f59e0b',
  edge: '#5ec4b6',
};

function escapeXml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function kindOf(n: FlowSvgNode): string {
  return String(n.data?.kind || 'process').toLowerCase();
}

function resolvedShape(n: FlowSvgNode): Shape {
  const raw = String(n.data?.shape || 'auto').toLowerCase();
  if (
    raw === 'rectangle' ||
    raw === 'rounded' ||
    raw === 'pill' ||
    raw === 'diamond' ||
    raw === 'circle'
  ) {
    return raw;
  }
  const kind = kindOf(n);
  if (kind === 'start' || kind === 'end') return 'pill';
  return 'rounded';
}

function accentFor(n: FlowSvgNode): string {
  const kind = kindOf(n);
  if (kind === 'start') return COLORS.ok;
  if (kind === 'end') return COLORS.danger;
  if (kind === 'decision' || kind === 'question') return COLORS.warn;
  return COLORS.accent;
}

function portSide(n: FlowSvgNode, which: 'inputs' | 'outputs'): Side {
  const raw =
    which === 'inputs'
      ? String(n.data?.inputsSide || 'left')
      : String(n.data?.outputsSide || 'right');
  if (raw === 'left' || raw === 'right' || raw === 'top' || raw === 'bottom') return raw;
  return which === 'inputs' ? 'left' : 'right';
}

function nodeSize(n: FlowSvgNode): { w: number; h: number } {
  if (kindOf(n) === 'participant') return { w: 120, h: 340 };
  const inputs = n.data?.inputs || [];
  const outputs = n.data?.outputs || [];
  const portRows = Math.max(inputs.length, outputs.length, 1);
  const shape = resolvedShape(n);
  if (shape === 'circle') {
    const s = Math.max(112, 64 + portRows * 20);
    return { w: s, h: s };
  }
  if (shape === 'diamond') {
    const s = Math.max(140, 72 + portRows * 22);
    return { w: s, h: s };
  }
  return {
    w: 168,
    h: Math.max(52, 52 + Math.max(0, portRows - 1) * 18),
  };
}

function normalizeHandleId(raw: string | null | undefined): string {
  return String(raw || '').replace(/__(src|tgt)$/i, '');
}

function findPortIndex(ports: FlowSvgPort[], handle: string): number {
  const id = normalizeHandleId(handle);
  if (!id) return 0;
  const i = ports.findIndex((p) => p.id === id || p.name === id);
  return i >= 0 ? i : 0;
}

/** Handle anchor in absolute SVG coords (node box + RF-style side percentage). */
function handlePoint(
  box: Box,
  n: FlowSvgNode,
  which: 'source' | 'target',
  handle: string | null | undefined
): { x: number; y: number; side: Side } {
  const inputs = n.data?.inputs || [];
  const outputs = n.data?.outputs || [];
  const hid = normalizeHandleId(handle);

  let side: Side;
  let ports: FlowSvgPort[];
  let index: number;

  if (kindOf(n) === 'participant') {
    const inIdx = inputs.findIndex((p) => p.id === hid || p.name === hid);
    const outIdx = outputs.findIndex((p) => p.id === hid || p.name === hid);
    if (which === 'source') {
      if (outIdx >= 0 || (inIdx < 0 && outputs.length)) {
        side = 'right';
        ports = outputs;
        index = outIdx >= 0 ? outIdx : 0;
      } else {
        side = 'left';
        ports = inputs;
        index = inIdx >= 0 ? inIdx : 0;
      }
    } else if (inIdx >= 0 || (outIdx < 0 && inputs.length)) {
      side = 'left';
      ports = inputs;
      index = inIdx >= 0 ? inIdx : 0;
    } else {
      side = 'right';
      ports = outputs;
      index = outIdx >= 0 ? outIdx : 0;
    }
    // Handles live on the lifeline band (below header, above footer).
    const header = 40;
    const footer = 40;
    const bandTop = box.y + header;
    const bandH = Math.max(40, box.h - header - footer);
    const count = Math.max(ports.length, 1);
    const pct = (index + 1) / (count + 1);
    const y = bandTop + bandH * pct;
    if (side === 'left') return { x: box.x, y, side };
    return { x: box.x + box.w, y, side };
  }

  if (which === 'source') {
    side = portSide(n, 'outputs');
    ports = outputs.length ? outputs : inputs;
    index = findPortIndex(ports, hid);
  } else {
    side = portSide(n, 'inputs');
    ports = inputs.length ? inputs : outputs;
    index = findPortIndex(ports, hid);
  }
  const count = Math.max(ports.length, 1);
  const pct = (index + 1) / (count + 1);
  if (side === 'left') return { x: box.x, y: box.y + box.h * pct, side };
  if (side === 'right') return { x: box.x + box.w, y: box.y + box.h * pct, side };
  if (side === 'top') return { x: box.x + box.w * pct, y: box.y, side };
  return { x: box.x + box.w * pct, y: box.y + box.h, side };
}

function smoothstepPath(
  x1: number,
  y1: number,
  side1: Side,
  x2: number,
  y2: number,
  side2: Side
): string {
  const offset = 24;
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const exit = (side: Side, x: number, y: number) => {
    if (side === 'left') return { x: x - offset, y };
    if (side === 'right') return { x: x + offset, y };
    if (side === 'top') return { x, y: y - offset };
    return { x, y: y + offset };
  };
  const a = exit(side1, x1, y1);
  const b = exit(side2, x2, y2);
  // Orthogonal: out → align → in (same idea as RF smoothstep).
  if (side1 === 'left' || side1 === 'right') {
    if (side2 === 'left' || side2 === 'right') {
      return `M ${x1} ${y1} L ${a.x} ${y1} L ${a.x} ${midY} L ${b.x} ${midY} L ${b.x} ${y2} L ${x2} ${y2}`;
    }
    return `M ${x1} ${y1} L ${a.x} ${y1} L ${a.x} ${b.y} L ${x2} ${y2}`;
  }
  if (side2 === 'top' || side2 === 'bottom') {
    return `M ${x1} ${y1} L ${x1} ${a.y} L ${midX} ${a.y} L ${midX} ${b.y} L ${x2} ${b.y} L ${x2} ${y2}`;
  }
  return `M ${x1} ${y1} L ${x1} ${a.y} L ${b.x} ${a.y} L ${b.x} ${y2} L ${x2} ${y2}`;
}

function wrapText(label: string, maxChars: number): string[] {
  const words = String(label || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}

function renderNode(n: FlowSvgNode, box: Box): string {
  const kind = kindOf(n);
  const accent = accentFor(n);
  const label = String(n.data?.label || n.id);
  const shape = resolvedShape(n);

  if (kind === 'participant') {
    const headerH = 36;
    const footerY = box.y + box.h - 36;
    const cx = box.x + box.w / 2;
    const lines = wrapText(label, 14);
    const title = lines
      .map(
        (ln, i) =>
          `<text x="${cx}" y="${box.y + 18 + i * 12}" fill="${COLORS.text}" font-size="12" font-weight="600" text-anchor="middle">${escapeXml(ln)}</text>`
      )
      .join('');
    const foot = lines
      .map(
        (ln, i) =>
          `<text x="${cx}" y="${footerY + 18 + i * 12}" fill="${COLORS.text}" font-size="12" font-weight="600" text-anchor="middle">${escapeXml(ln)}</text>`
      )
      .join('');
    return `<g data-node="${escapeXml(n.id)}">
  <rect x="${box.x}" y="${box.y}" width="${box.w}" height="${headerH}" rx="8" fill="${COLORS.panel}" stroke="${accent}" stroke-width="1.5"/>
  ${title}
  <line x1="${cx}" y1="${box.y + headerH}" x2="${cx}" y2="${footerY}" stroke="${accent}" stroke-width="1.5"/>
  <rect x="${box.x}" y="${footerY}" width="${box.w}" height="${headerH}" rx="8" fill="${COLORS.panel}" stroke="${accent}" stroke-width="1.5"/>
  ${foot}
</g>`;
  }

  const lines = wrapText(label, shape === 'diamond' || shape === 'circle' ? 10 : 16);
  const textBlock = lines
    .map((ln, i) => {
      const ty = box.y + box.h / 2 - ((lines.length - 1) * 7) + i * 14;
      return `<text x="${box.x + box.w / 2}" y="${ty}" fill="${COLORS.text}" font-size="13" font-weight="600" text-anchor="middle" dominant-baseline="middle">${escapeXml(ln)}</text>`;
    })
    .join('');

  if (shape === 'circle') {
    const r = box.w / 2;
    return `<g data-node="${escapeXml(n.id)}">
  <circle cx="${box.x + r}" cy="${box.y + r}" r="${r - 1}" fill="${COLORS.panel}" stroke="${accent}" stroke-width="1.5"/>
  ${textBlock}
</g>`;
  }

  if (shape === 'diamond') {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const pts = `${cx},${box.y + 3} ${box.x + box.w - 3},${cy} ${cx},${box.y + box.h - 3} ${box.x + 3},${cy}`;
    return `<g data-node="${escapeXml(n.id)}">
  <polygon points="${pts}" fill="${COLORS.panel}" stroke="${accent}" stroke-width="1.5" stroke-linejoin="round"/>
  ${textBlock}
</g>`;
  }

  const rx = shape === 'pill' ? Math.min(box.w, box.h) / 2 : shape === 'rectangle' ? 4 : 12;
  return `<g data-node="${escapeXml(n.id)}">
  <rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${rx}" fill="${COLORS.panel}" stroke="${accent}" stroke-width="1.5"/>
  ${textBlock}
</g>`;
}

function edgeDirection(e: FlowSvgEdge): 'forward' | 'reverse' | 'both' {
  const v = String(e.data?.direction || 'forward').toLowerCase();
  if (v === 'reverse' || v === 'both') return v;
  return 'forward';
}

function renderEdge(
  e: FlowSvgEdge,
  boxes: Map<string, Box>,
  nodes: Map<string, FlowSvgNode>,
  idx: number
): string {
  const sNode = nodes.get(e.source);
  const tNode = nodes.get(e.target);
  const sBox = boxes.get(e.source);
  const tBox = boxes.get(e.target);
  if (!sNode || !tNode || !sBox || !tBox) return '';

  const a = handlePoint(sBox, sNode, 'source', e.sourceHandle);
  const b = handlePoint(tBox, tNode, 'target', e.targetHandle);
  const d = smoothstepPath(a.x, a.y, a.side, b.x, b.y, b.side);
  const dir = edgeDirection(e);
  const markerStart =
    dir === 'reverse' || dir === 'both' ? ` marker-start="url(#arrowStart)"` : '';
  const markerEnd =
    dir === 'forward' || dir === 'both' ? ` marker-end="url(#arrowEnd)"` : '';

  const label = e.label != null ? String(e.label).trim() : '';
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2 - 6;
  const labelSvg = label
    ? `<rect x="${midX - Math.min(80, label.length * 3.4) - 4}" y="${midY - 11}" width="${Math.min(160, label.length * 6.8 + 8)}" height="16" rx="3" fill="${COLORS.panel}" fill-opacity="0.95"/>
  <text x="${midX}" y="${midY}" fill="${COLORS.text}" font-size="10" font-weight="600" text-anchor="middle" dominant-baseline="middle">${escapeXml(label)}</text>`
    : '';

  return `<g data-edge="${idx}">
  <path d="${d}" fill="none" stroke="${COLORS.edge}" stroke-width="2"${markerStart}${markerEnd}/>
  ${labelSvg}
</g>`;
}

/** Render nodes+edges to a Synapse-themed SVG string. */
export function renderFlowGraphToSvg(
  nodes: FlowSvgNode[],
  edges: FlowSvgEdge[]
): string {
  if (!nodes.length) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <rect width="100%" height="100%" fill="${COLORS.bg}"/>
  <text x="160" y="95" fill="${COLORS.muted}" font-size="14" text-anchor="middle">Empty flow</text>
</svg>`;
  }

  const pad = 48;
  const boxes = new Map<string, Box>();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    const { w, h } = nodeSize(n);
    const x = Number(n.position?.x) || 0;
    const y = Number(n.position?.y) || 0;
    boxes.set(n.id, { x, y, w, h });
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }

  const width = Math.max(320, maxX - minX + pad * 2);
  const height = Math.max(240, maxY - minY + pad * 2);
  const shifted = new Map<string, Box>();
  for (const [id, b] of boxes) {
    shifted.set(id, {
      x: b.x - minX + pad,
      y: b.y - minY + pad,
      w: b.w,
      h: b.h,
    });
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edgeSvg = edges
    .map((e, i) => renderEdge(e, shifted, byId, i))
    .filter(Boolean)
    .join('\n');
  const nodeSvg = nodes
    .map((n) => {
      const box = shifted.get(n.id);
      return box ? renderNode(n, box) : '';
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <marker id="arrowEnd" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
      <path d="M0,0 L8,3 L0,6 Z" fill="${COLORS.edge}"/>
    </marker>
    <marker id="arrowStart" markerWidth="10" markerHeight="10" refX="0" refY="3" orient="auto" markerUnits="strokeWidth">
      <path d="M8,0 L0,3 L8,6 Z" fill="${COLORS.edge}"/>
    </marker>
  </defs>
  <rect width="100%" height="100%" fill="${COLORS.bg}"/>
  ${edgeSvg}
  ${nodeSvg}
</svg>
`;
}

/** BoardJson (`type: reactflow`) → SVG. */
export function renderFlowBoardJsonToSvg(raw: string | null | undefined): string | null {
  if (raw == null || !String(raw).trim()) return null;
  let parsed: {
    type?: string;
    nodes?: FlowSvgNode[];
    edges?: FlowSvgEdge[];
  };
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    return null;
  }
  if (parsed?.type && parsed.type !== 'reactflow') return null;
  const nodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
  const edges = Array.isArray(parsed.edges) ? parsed.edges : [];
  return renderFlowGraphToSvg(nodes, edges);
}
