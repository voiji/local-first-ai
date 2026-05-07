import { existsSync } from 'node:fs';
import { join, normalize } from 'node:path';

const PORT = 3334;
const ROOT = normalize(join(import.meta.dir, '..'));

const HTML = `<!DOCTYPE html>
<html>
  <head><meta charset="utf-8"><title>smart-llm playwright fixture</title></head>
  <body>
    <script type="module">
      try {
        const smartLlm = await import('/playwright-dist/smart-llm.js');
        window.smartLlm = smartLlm;
      } catch (e) {
        window.__smartLlmError = String(e?.stack ?? e);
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

console.error(`smart-llm playwright fixture serving on http://localhost:${PORT}`);
