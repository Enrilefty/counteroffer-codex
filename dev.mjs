import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import handler from './netlify/functions/rooms.mjs';

const endpoint = '/.netlify/functions/rooms';
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/vendor/qrcode-generator.js', ['vendor/qrcode-generator.js', 'text/javascript; charset=utf-8']],
  ['/og.png', ['og.png', 'image/png']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

async function functionRequest(incoming, url) {
  const headers = new Headers(incoming.headers);
  if (incoming.method !== 'POST') return new Request(url, { method: incoming.method, headers });
  const chunks = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  return new Request(url, { method: 'POST', headers, body: Buffer.concat(chunks) });
}

const port = Number(process.env.PORT ?? 4188);
const host = process.env.HOST ?? '127.0.0.1';
const server = createServer(async (incoming, response) => {
  try {
    const url = new URL(incoming.url, 'http://127.0.0.1:' + port);
    if (url.pathname === endpoint) {
      const request = await functionRequest(incoming, url);
      const result = request
        ? await handler(request, { ip: incoming.socket.remoteAddress })
        : Response.json({ error: 'Request too large.' }, { status: 413 });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
      return;
    }

    if (incoming.method !== 'GET' && incoming.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    const file = files.get(url.pathname);
    if (!file) {
      response.writeHead(404).end('Page not found.');
      return;
    }
    const content = await readFile(new URL('./public/' + file[0], import.meta.url));
    response.writeHead(200, { 'content-type': file[1], 'cache-control': 'no-store' });
    response.end(incoming.method === 'HEAD' ? undefined : content);
  } catch (error) {
    const status = error.code === 'ENOENT' ? 404 : 500;
    if (status === 500) console.error('Local request failed:', error.name);
    response.writeHead(status).end(status === 404 ? 'Page not found.' : 'Local request failed.');
  }
});

server.listen(port, host, () => console.log('Counteroffer is listening on port ' + port));
