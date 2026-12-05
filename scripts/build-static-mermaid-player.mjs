#!/usr/bin/env node
/**
 * Bundle offline Mermaid renderer for static wiki pages (IIFE).
 * Output: server/assets/static-mermaid-player.js
 */
import * as esbuild from 'esbuild';
import { mkdir } from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'server/assets');
const outJs = join(outDir, 'static-mermaid-player.js');

await mkdir(outDir, { recursive: true });

await esbuild.build({
  absWorkingDir: root,
  entryPoints: [join(root, 'lib/staticMermaidPlayer/entry.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  outfile: outJs,
  minify: true,
  sourcemap: false,
  logLevel: 'info',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  alias: {
    '@': root,
  },
});

console.log(`Wrote ${outJs}`);
