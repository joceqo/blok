import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { createMcpHandler, Server } from '@modelcontextprotocol/server';
import { gateway } from '../../../runtime/gateway.ts';
import { choosePorts, listen } from '../../../runtime/instance.ts';

const handler = createMcpHandler(() => {
  const server = new Server({ name: 'bridge-test', version: '1' }, {
    capabilities: { tools: {}, resources: {} },
  });
  server.setRequestHandler('tools/list', async () => ({
    tools: ['echo', 'blok_list_workspaces'].map(name => ({ name, inputSchema: { type: 'object' } })),
  }));
  server.setRequestHandler('tools/call', async ({ params }) => {
    switch (params.name) {
      case 'echo':
        return { content: [{ type: 'text', text: String(params.arguments?.text) }] };
      case 'blok_list_workspaces':
        return { content: [{ type: 'text', text: JSON.stringify({ workspaces: [{ id: 'test-workspace' }] }) }] };
      default:
        return { isError: true, content: [{ type: 'text', text: `Unknown fixture tool: ${params.name}` }] };
    }
  });
  server.setRequestHandler('resources/read', async ({ params: { uri } }) => ({ contents: [{ uri, text: uri }] }));
  return server;
});

const ports = await choosePorts(['public', 'api', 'room']);
const origin = `http://127.0.0.1:${ports.public}`;
let initialized = false;
const api = createServer(async (req, res) => {
  const body = await text(req);
  const response = req.headers.authorization === 'Bearer test'
    ? await handler.fetch(new Request(origin + req.url, { method: req.method, headers: req.headers, body }))
    : new Response(null, { status: 401 });
  if (JSON.parse(body).method === 'notifications/initialized') initialized = response.status === 202;
  res.writeHead(response.status, { ...Object.fromEntries(response.headers), 'X-Request-Id': 'bridge-sdk-test' });
  if (response.body) await pipeline(Readable.fromWeb(response.body), res);
  else res.end();
});
await listen(api, ports.api);
const front = gateway(ports, '.');
await listen(front.server, ports.public);
front.setReady();
front.setStorage('ready');
console.log(origin);

process.stdin.resume();
await once(process.stdin, 'end');
await front.stopAccepting();
await Promise.all([front.server, api].map(server => new Promise(resolve => server.close(resolve))));
await handler.close();
assert.ok(initialized, 'the legacy initialized notification must reach the SDK and return HTTP 202');
