import { existsSync } from 'node:fs';
import { join, normalize } from 'node:path';

const PORT = Number(process.env.E2E_PORT || 3334);
const ROOT = normalize(join(import.meta.dir, '..'));

const HTML = `<!DOCTYPE html>
<html>
  <head><meta charset="utf-8"><title>local-first-ai playwright fixture</title></head>
  <body>
    <script type="module">
      try {
        const createRouter = await import('/playwright-dist/local-first-ai.js');
        window.createRouter = createRouter;
      } catch (e) {
        window.__routerError = String(e?.stack ?? e);
      }
    </script>
  </body>
</html>`;

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(HTML, { headers: { 'Content-Type': 'text/html' } });
    }
    const filePath = join(ROOT, url.pathname);
    if (!filePath.startsWith(ROOT)) return new Response('forbidden', { status: 403 });
    if (!existsSync(filePath)) return new Response('not found', { status: 404 });
    return new Response(Bun.file(filePath));
  },
});

console.error(`local-first-ai playwright fixture serving on http://localhost:${PORT}`);
