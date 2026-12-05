#!/usr/bin/env node
/**
 * Bundle the offline static-wiki React Flow player (IIFE).
 * Output: server/assets/static-flow-player.{js,css}
 */
import * as esbuild from 'esbuild';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'server/assets');
const outJs = join(outDir, 'static-flow-player.js');
const outCss = join(outDir, 'static-flow-player.css');

await mkdir(outDir, { recursive: true });

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: [join(root, 'lib/staticFlowPlayer/entry.tsx')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  jsx: 'automatic',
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
  loader: {
    '.css': 'css',
  },
});

// esbuild writes CSS next to JS when CSS is imported; ensure path.
const cssBeside = outJs.replace(/\.js$/, '.css');
try {
  const css = await readFile(cssBeside, 'utf8');
  if (cssBeside !== outCss) {
    await writeFile(outCss, css, 'utf8');
  }
} catch {
  // If no separate CSS emit, pull xyflow styles manually.
  const xy = await readFile(
    join(root, 'node_modules/@xyflow/react/dist/style.css'),
    'utf8'
  );
  await writeFile(outCss, xy, 'utf8');
}

console.log(
  `Wrote ${outJs} (${result.metafile ? 'with meta' : 'ok'}) and ${outCss}`
);
