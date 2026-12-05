/**
 * Offline Mermaid renderer for static wiki pages.
 * Mirrors lib/mermaidRender.ts (ELK + Synapse theme) without Expand UI.
 */
import mermaid from 'mermaid';
import elkLayouts from '@mermaid-js/layout-elk';
import { mermaidSynapseInit, withElkConfig } from '@/lib/mermaidTheme';

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

let initialized = false;

function ensureMermaid() {
  if (initialized) return;
  if (Array.isArray(elkLayouts) && elkLayouts.length) {
    mermaid.registerLayoutLoaders(elkLayouts);
  }
  mermaid.initialize(mermaidSynapseInit({ useMaxWidth: true, background: 'transparent' }));
  initialized = true;
}

/** Same cycle-safe stringify guard as the in-app renderer (ELK debug graphs). */
async function withCycleSafeJsonStringify<T>(fn: () => Promise<T>): Promise<T> {
  const native = JSON.stringify;
  JSON.stringify = ((value: unknown, replacer?: unknown, space?: unknown) => {
    const seen = new WeakSet<object>();
    const safeReplacer = (key: string, val: unknown) => {
      let next = val;
      if (typeof replacer === 'function') {
        next = (replacer as (k: string, v: unknown) => unknown)(key, val);
      }
      if (typeof next === 'object' && next !== null) {
        if (seen.has(next as object)) return undefined;
        if (typeof (next as { node?: unknown }).node === 'function') return undefined;
        if (next instanceof Element || next instanceof Node) return undefined;
        seen.add(next as object);
      }
      return next;
    };
    return native(value, safeReplacer, space as number | string);
  }) as typeof JSON.stringify;

  try {
    return await fn();
  } finally {
    JSON.stringify = native;
  }
}

type EdgePoint = { x: number; y: number };

function forceSharpOrthogonalEdges(root: HTMLElement): void {
  const paths = root.querySelectorAll(
    'path[data-points], path[data-et="edge"], .edgePaths path, path.flowchart-link'
  );
  paths.forEach((node) => {
    const path = node as SVGPathElement;
    const encoded = path.getAttribute('data-points');
    if (!encoded) return;
    try {
      const points = JSON.parse(atob(encoded)) as EdgePoint[];
      if (!Array.isArray(points) || points.length < 2) return;
      const cleaned: EdgePoint[] = [];
      for (const p of points) {
        if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) continue;
        const prev = cleaned[cleaned.length - 1];
        if (prev && Math.abs(prev.x - p.x) < 0.01 && Math.abs(prev.y - p.y) < 0.01) continue;
        cleaned.push({ x: p.x, y: p.y });
      }
      if (cleaned.length < 2) return;
      path.setAttribute(
        'd',
        cleaned.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join('')
      );
    } catch {
      /* ignore malformed data-points */
    }
  });
}

function collectBlocks(root: ParentNode): HTMLElement[] {
  const found = new Set<HTMLElement>();
  root.querySelectorAll('pre.synapse-mermaid-source').forEach((el) => {
    if (el instanceof HTMLElement) found.add(el);
  });
  root.querySelectorAll('code.language-mermaid').forEach((code) => {
    const pre = code.closest('pre');
    if (pre instanceof HTMLElement) found.add(pre);
  });
  return Array.from(found);
}

async function renderWithElk(source: string, widthPx: number): Promise<string> {
  const id = `static-mmd-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const host = document.createElement('div');
  host.style.cssText = [
    'position:fixed',
    'left:0',
    'top:0',
    `width:${Math.max(320, Math.floor(widthPx))}px`,
    'height:auto',
    'opacity:0',
    'pointer-events:none',
    'z-index:-1',
    'overflow:visible',
  ].join(';');
  document.body.appendChild(host);
  try {
    const prepared = withElkConfig(source);
    const { svg } = await withCycleSafeJsonStringify(() => mermaid.render(id, prepared, host));
    return svg;
  } finally {
    host.remove();
  }
}

async function renderBlock(pre: HTMLElement, widthPx: number) {
  if (pre.dataset.mermaidRendered === '1') return;
  const code = pre.querySelector('code') || pre;
  const source = decodeBasicEntities((code.textContent || '').trim());
  if (!source) return;

  pre.dataset.mermaidRendered = '1';

  try {
    const svg = await renderWithElk(source, widthPx);
    const wrap = document.createElement('div');
    wrap.className = 'synapse-mermaid synapse-mermaid-static';
    wrap.dataset.mermaidRendered = '1';
    wrap.innerHTML = svg;
    pre.replaceWith(wrap);
    forceSharpOrthogonalEdges(wrap);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const wrap = document.createElement('div');
    wrap.className = 'synapse-mermaid synapse-mermaid-error';
    wrap.textContent = `Mermaid diagram (could not render): ${msg}`;
    const fallback = document.createElement('pre');
    fallback.textContent = source;
    wrap.appendChild(fallback);
    pre.replaceWith(wrap);
  }
}

async function mountAll() {
  ensureMermaid();
  const article = document.querySelector('article.page') || document.body;
  const widthPx =
    (article instanceof HTMLElement && (article.clientWidth || article.getBoundingClientRect().width)) ||
    720;
  const blocks = collectBlocks(document);
  for (let i = 0; i < blocks.length; i++) {
    // Sequential — Mermaid is happier without parallel renders sharing ids.
    // eslint-disable-next-line no-await-in-loop
    await renderBlock(blocks[i], widthPx);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    void mountAll();
  });
} else {
  void mountAll();
}
