'use client';

import { memo, useEffect, type CSSProperties } from 'react';
import {
  Handle,
  Position,
  useUpdateNodeInternals,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  normalizePortSide,
  resolvedNodeShape,
  type FlowNodeData,
  type FlowPort,
  type FlowPortSide,
} from '@/lib/flowDocument';

type FlowObjectNodeType = Node<FlowNodeData, 'flowObject'>;

function sideToPosition(side: FlowPortSide): Position {
  if (side === 'right') return Position.Right;
  if (side === 'top') return Position.Top;
  if (side === 'bottom') return Position.Bottom;
  return Position.Left;
}

function handleStyle(
  side: FlowPortSide,
  index: number,
  count: number,
  accent: string
): CSSProperties {
  const pct = `${((index + 1) / (count + 1)) * 100}%`;
  const base: CSSProperties = {
    width: 11,
    height: 11,
    background: accent,
    border: '2px solid var(--bg, #0a0e13)',
    borderRadius: 999,
    transform: 'translate(-50%, -50%)',
  };
  if (side === 'left') return { ...base, top: pct, left: 0 };
  if (side === 'right') return { ...base, top: pct, left: '100%' };
  if (side === 'top') return { ...base, left: pct, top: 0 };
  return { ...base, left: pct, top: '100%' };
}

function Ports({
  ports,
  side,
  type,
  accent,
}: {
  ports: FlowPort[];
  side: FlowPortSide;
  type: 'source' | 'target';
  accent: string;
}) {
  const count = Math.max(ports.length, 1);
  const position = sideToPosition(side);
  return (
    <>
      {ports.map((port, i) => (
        <Handle
          key={`${port.id}-${side}`}
          id={port.id}
          type={type}
          position={position}
          title={port.name || port.id}
          style={handleStyle(side, i, count, accent)}
        />
      ))}
    </>
  );
}

function ParticipantNode({
  id,
  data,
  accent,
}: {
  id: string;
  data: FlowNodeData;
  accent: string;
}) {
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    updateNodeInternals(id);
    const t = window.setTimeout(() => updateNodeInternals(id), 0);
    return () => window.clearTimeout(t);
  }, [id, data.inputs, data.outputs, updateNodeInternals]);

  const boxStyle: CSSProperties = {
    background: 'var(--panel, #121a22)',
    border: `1.5px solid ${accent}`,
    borderRadius: 8,
    color: 'var(--text, #e8eef6)',
    padding: '8px 14px',
    minWidth: 100,
    textAlign: 'center',
    fontWeight: 600,
    fontSize: 13,
  };
  const highlight = data.runActive ? `0 0 0 2px ${accent}` : undefined;

  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        width: 120,
        height: 340,
        flexDirection: 'column',
        alignItems: 'center',
        boxShadow: highlight,
      }}
    >
      <div style={boxStyle}>{data.label}</div>
      <div style={{ position: 'relative', width: '100%', flex: 1, minHeight: 220 }}>
        <div
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            left: '50%',
            top: 0,
            height: '100%',
            width: 1,
            transform: 'translateX(-50%)',
            background: accent,
          }}
        />
        <Ports ports={data.inputs} side="left" type="target" accent={accent} />
        <Ports ports={data.outputs} side="right" type="source" accent={accent} />
      </div>
      <div style={boxStyle}>{data.label}</div>
    </div>
  );
}

function StaticFlowObjectNodeComponent({ id, data }: NodeProps<FlowObjectNodeType>) {
  const updateNodeInternals = useUpdateNodeInternals();
  const shape = resolvedNodeShape(data.kind, data.shape);
  const accent =
    data.kind === 'start'
      ? 'var(--ok, #10b981)'
      : data.kind === 'end'
        ? 'var(--danger, #ef4444)'
        : data.kind === 'decision' || data.kind === 'question'
          ? 'var(--warn, #f59e0b)'
          : 'var(--accent, #14b8a6)';
  const inputsSide = normalizePortSide(data.inputsSide, 'left');
  const outputsSide = normalizePortSide(data.outputsSide, 'right');
  const portRows = Math.max(data.inputs.length, data.outputs.length, 1);

  useEffect(() => {
    updateNodeInternals(id);
    const t = window.setTimeout(() => updateNodeInternals(id), 0);
    return () => window.clearTimeout(t);
  }, [id, inputsSide, outputsSide, data.inputs, data.outputs, shape, updateNodeInternals]);

  if (data.kind === 'participant') {
    return <ParticipantNode id={id} data={data} accent={accent} />;
  }

  const isCircle = shape === 'circle';
  const isDiamond = shape === 'diamond';
  const isPill = shape === 'pill';
  const isRectangle = shape === 'rectangle';
  const circleSize = Math.max(112, 64 + portRows * 20);
  const diamondSize = Math.max(140, 72 + portRows * 22);
  const highlight = data.runActive ? `0 0 0 2px ${accent}` : undefined;

  let shellStyle: CSSProperties;
  if (isCircle) {
    shellStyle = {
      position: 'relative',
      width: circleSize,
      height: circleSize,
      borderRadius: '50%',
      background: 'var(--panel, #121a22)',
      border: `1.5px solid ${accent}`,
      boxShadow: highlight,
      color: 'var(--text, #e8eef6)',
      overflow: 'hidden',
    };
  } else if (isDiamond) {
    shellStyle = {
      position: 'relative',
      width: diamondSize,
      height: diamondSize,
      background: 'transparent',
      border: 'none',
      boxShadow: highlight,
      color: 'var(--text, #e8eef6)',
    };
  } else {
    shellStyle = {
      position: 'relative',
      minWidth: 168,
      minHeight: 52 + Math.max(0, portRows - 1) * 18,
      background: 'var(--panel, #121a22)',
      border: `1.5px solid ${accent}`,
      borderRadius: isPill ? 999 : isRectangle ? 4 : 12,
      boxShadow: highlight,
      color: 'var(--text, #e8eef6)',
      padding: '8px 12px',
    };
  }

  return (
    <div style={shellStyle}>
      {isDiamond ? (
        <svg
          style={{ pointerEvents: 'none', position: 'absolute', inset: 0, width: '100%', height: '100%' }}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden
        >
          <polygon
            points="50,3 97,50 50,97 3,50"
            fill="var(--panel, #121a22)"
            stroke={accent}
            strokeWidth="2"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : null}
      <Ports ports={data.inputs} side={inputsSide} type="target" accent={accent} />
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          height: '100%',
          minHeight: '2.5rem',
          alignItems: 'center',
          justifyContent: 'center',
          padding: isDiamond ? '32% 22%' : '0 1.5rem',
          textAlign: 'center',
        }}
      >
        <div style={{ maxWidth: '7.5rem', fontSize: 14, fontWeight: 600, lineHeight: 1.3 }}>
          {data.label}
        </div>
      </div>
      <Ports ports={data.outputs} side={outputsSide} type="source" accent={accent} />
    </div>
  );
}

export const StaticFlowObjectNode = memo(StaticFlowObjectNodeComponent);
