import { createRoot } from 'react-dom/client';
import StaticFlowPlayer from '@/lib/staticFlowPlayer/StaticFlowPlayer';
import '@xyflow/react/dist/style.css';

declare global {
  interface Window {
    __SYNAPSE_FLOWS__?: Record<string, string>;
  }
}

function mountAll() {
  const hosts = document.querySelectorAll<HTMLElement>('[data-synapse-flow]');
  hosts.forEach((el, i) => {
    if (el.dataset.synapseFlowMounted === '1') return;
    const key = el.id || el.getAttribute('data-flow-key') || `flow-${i}`;
    const fromWindow = window.__SYNAPSE_FLOWS__?.[key];
    const fromScript = document.getElementById(`${key}-json`)?.textContent;
    const boardJson = fromWindow || fromScript || el.getAttribute('data-board-json') || '';
    if (!boardJson.trim()) {
      el.textContent = 'Flow data missing.';
      return;
    }
    const allowRun = el.getAttribute('data-allow-run') !== '0';
    el.dataset.synapseFlowMounted = '1';
    el.style.minHeight = el.style.minHeight || '420px';
    el.style.height = el.style.height || '100%';
    createRoot(el).render(
      <StaticFlowPlayer boardJson={boardJson} allowRun={allowRun} />
    );
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountAll);
} else {
  mountAll();
}
