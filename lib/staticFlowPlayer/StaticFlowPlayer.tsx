'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import { StaticFlowObjectNode } from '@/lib/staticFlowPlayer/StaticFlowObjectNode';
import { parseFlowDocument, type FlowNodeData } from '@/lib/flowDocument';
import { decorateFlowEdges } from '@/lib/flowEdges';
import {
  answerFlowRun,
  initialFlowRunState,
  startFlowRun,
  type FlowRunState,
} from '@/lib/flowRun';

const nodeTypes = { flowObject: StaticFlowObjectNode };

const ui = {
  run: 'Run',
  stop: 'Stop',
  prompt: 'Choose',
  done: 'Done',
  error: 'Error',
};

export type StaticFlowPlayerProps = {
  boardJson: string;
  allowRun?: boolean;
  className?: string;
};

function PlayerInner({ boardJson, allowRun = true, className }: StaticFlowPlayerProps) {
  const doc = useMemo(() => parseFlowDocument(boardJson), [boardJson]);
  const hostRef = useRef<HTMLDivElement>(null);
  const { fitView } = useReactFlow();
  const [run, setRun] = useState<FlowRunState>(initialFlowRunState());

  const nodes = useMemo(
    () =>
      doc.nodes.map((n) => ({
        ...n,
        style: { background: 'transparent', border: 'none', padding: 0 },
        data: {
          ...n.data,
          runActive: run.currentNodeId === n.id,
        },
      })),
    [doc.nodes, run.currentNodeId]
  );

  const edges = useMemo(
    () =>
      decorateFlowEdges(doc.nodes, doc.edges).map((e) => ({
        ...e,
        style: {
          ...(e.style || {}),
          stroke: 'var(--accent-soft, #7ec8be)',
          strokeWidth: 2,
        },
      })),
    [doc.nodes, doc.edges]
  );

  const refit = useCallback(() => {
    const host = hostRef.current;
    if (!host || host.clientWidth < 16 || host.clientHeight < 16) return;
    try {
      fitView({ padding: 0.2, duration: 0 });
    } catch {
      /* ignore */
    }
  }, [fitView]);

  useEffect(() => {
    setRun(initialFlowRunState());
    const id = window.requestAnimationFrame(() => {
      refit();
      window.setTimeout(refit, 60);
      window.setTimeout(refit, 200);
    });
    return () => window.cancelAnimationFrame(id);
  }, [boardJson, refit]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => refit());
    ro.observe(host);
    return () => ro.disconnect();
  }, [refit]);

  const startRun = () =>
    setRun(startFlowRun(doc.nodes as Node<FlowNodeData>[], doc.edges as Edge[]));
  const stopRun = () => setRun(initialFlowRunState());
  const pickOption = (optionId: string) =>
    setRun(
      answerFlowRun(doc.nodes as Node<FlowNodeData>[], doc.edges as Edge[], run, optionId)
    );

  const btnGhost: CSSProperties = {
    appearance: 'none',
    background: 'transparent',
    border: '1px solid var(--border, #243041)',
    borderRadius: 6,
    color: 'var(--text, #e8eef6)',
    cursor: 'pointer',
    fontSize: 12,
    padding: '4px 8px',
  };
  const btnPrimary: CSSProperties = {
    ...btnGhost,
    background: 'var(--accent, #14b8a6)',
    borderColor: 'transparent',
    color: 'var(--accent-fg, #041512)',
    fontWeight: 600,
  };

  return (
    <div
      ref={hostRef}
      className={className}
      style={{
        position: 'relative',
        display: 'flex',
        minHeight: 0,
        width: '100%',
        height: '100%',
        flexDirection: 'column',
        background: 'var(--bg, #0a0e13)',
        color: 'var(--text, #e8eef6)',
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {allowRun ? (
        <div
          style={{
            display: 'flex',
            flexShrink: 0,
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
            borderBottom: '1px solid var(--border, #243041)',
            padding: '6px 8px',
            fontSize: 12,
          }}
        >
          <button type="button" style={btnGhost} onClick={startRun}>
            {ui.run}
          </button>
          {run.status !== 'idle' ? (
            <button type="button" style={btnGhost} onClick={stopRun}>
              {ui.stop}
            </button>
          ) : null}
          {run.status === 'done' || run.status === 'error' ? (
            <span style={{ color: 'var(--muted, #8b9aab)' }}>
              {run.message || (run.status === 'done' ? ui.done : ui.error)}
            </span>
          ) : null}
        </div>
      ) : null}

      {allowRun && run.status === 'waiting' && run.prompt ? (
        <div
          style={{
            zIndex: 10,
            flexShrink: 0,
            borderBottom: '1px solid var(--border, #243041)',
            background: 'var(--panel, #121a22)',
            padding: '8px 12px',
            fontSize: 12,
          }}
        >
          <div style={{ fontWeight: 600 }}>{ui.prompt}</div>
          <p style={{ margin: '4px 0 0', color: 'var(--muted, #8b9aab)' }}>
            {run.prompt.question}
          </p>
          <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {run.prompt.options.map((o) => (
              <button
                key={o.id}
                type="button"
                style={btnPrimary}
                onClick={() => pickOption(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div style={{ position: 'relative', minHeight: 0, width: '100%', flex: 1 }}>
        <div style={{ position: 'absolute', inset: 0 }}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            fitViewOptions={{ padding: 0.2 }}
            minZoom={0.1}
            maxZoom={2}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            panOnDrag
            zoomOnScroll
            onInit={() => refit()}
            onPaneContextMenu={(e) => e.preventDefault()}
            onNodeContextMenu={(e) => e.preventDefault()}
            onEdgeContextMenu={(e) => e.preventDefault()}
            proOptions={{ hideAttribution: true }}
            defaultEdgeOptions={{
              type: 'smoothstep',
              style: { stroke: 'var(--accent-soft, #7ec8be)', strokeWidth: 2 },
            }}
          >
            <Background gap={18} size={1} color="var(--border, #243041)" />
            <MiniMap
              pannable
              zoomable
              maskColor="color-mix(in srgb, var(--bg, #0a0e13) 55%, transparent)"
              nodeColor="var(--accent, #14b8a6)"
              nodeStrokeColor="var(--border-strong, #354a60)"
              bgColor="var(--panel, #121a22)"
            />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      </div>
    </div>
  );
}

export default function StaticFlowPlayer(props: StaticFlowPlayerProps) {
  return (
    <ReactFlowProvider>
      <PlayerInner {...props} />
    </ReactFlowProvider>
  );
}
