import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.API_URL ?? 'http://localhost:3000';

/**
 * pdf.js loads its image and colour decoders by fixed file name from `wasmUrl`, so they can't go
 * through Vite's hashed assets. Serves them at /pdfjs/ in dev and copies them there in a build.
 * Its script engine (quickjs) is left out on purpose: PDFs never run scripts here.
 */
function pdfjsDecoders(): Plugin {
  const dir = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'wasm');
  const files = ['jbig2.wasm', 'jbig2_nowasm_fallback.js', 'openjpeg.wasm', 'openjpeg_nowasm_fallback.js', 'qcms_bg.wasm'];
  return {
    name: 'pdfjs-decoders',
    configureServer(server) {
      server.middlewares.use('/pdfjs/', (req, res, next) => {
        const name = (req.url ?? '').slice(1).split('?')[0];
        if (!files.includes(name)) return next();
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        res.end(readFileSync(join(dir, name)));
      });
    },
    generateBundle() {
      for (const name of files) this.emitFile({ type: 'asset', fileName: `pdfjs/${name}`, source: readFileSync(join(dir, name)) });
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsDecoders()],
  server: {
    port: 5173,
    proxy: {
      '/api': target,
      '/auth': target,
      '/scim': target,
      // AI agents: OAuth for MCP clients, and the MCP server.
      '/oauth': target,
      '/mcp': target,
      '/.well-known': target,
      '/socket.io': { target, ws: true },
    },
  },
});
