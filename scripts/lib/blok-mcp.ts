/**
 * Minimal MCP client for the seeding scripts.
 *
 * It speaks the streamable-HTTP transport directly rather than pulling in an
 * SDK: a seed script needs one method, `tools/call`, and nothing else.
 */

export interface McpClient {
  call(name: string, args: Record<string, unknown>, handle?: string): Promise<unknown>;
}

export function mcpClient(url: string, token: string): McpClient {
  let nextId = 0;

  return {
    async call(name, args, handle) {
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      };
      // The schema marks `handle` as a header, but the server reads it from
      // the arguments too; sending both is what actually gets accepted.
      if (handle) headers['blok-handle'] = handle;
      const payloadArgs = handle ? { ...args, handle } : args;

      // WORKAROUND: this endpoint answers 400 with an empty body on every
      // other request, whatever the tool, the arguments or the delay between
      // calls — a strict 200/400/200/400 alternation. Cause unknown; one
      // retry gets through. Remove once the server stops alternating.
      let response: Response | undefined;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ jsonrpc: '2.0', id: ++nextId, method: 'tools/call', params: { name, arguments: payloadArgs } }),
        });
        if (response.ok || response.status !== 400) break;
      }
      if (!response?.ok) throw new Error(`${name}: HTTP ${response?.status} ${await response?.text()}`);

      const body = await response.text();
      const lines = body.split('\n').filter((line) => line.startsWith('data: '));
      const payload = JSON.parse(lines.length ? lines[lines.length - 1]!.slice(6) : body);
      if (payload.error) throw new Error(`${name}: ${JSON.stringify(payload.error)}`);

      const text = payload.result?.content?.[0]?.text;
      if (payload.result?.isError) throw new Error(`${name}: ${text}`);
      try {
        return typeof text === 'string' ? JSON.parse(text) : payload.result;
      } catch {
        return text;
      }
    },
  };
}

export interface SeededContent {
  id: string;
  type: string;
  data: Record<string, unknown>;
  children?: Array<{ type: string; data: Record<string, unknown> }>;
}

export interface SeededDatabase {
  database: { id: string; data: Record<string, unknown> };
  rows: Array<{ data: { properties: Record<string, unknown> } }>;
}

/** Write one page: an optional database, then content blocks. */
export async function fillPage(
  client: McpClient,
  pageId: string,
  blocks: SeededContent[],
  database?: SeededDatabase
): Promise<void> {
  const opened = (await client.call('blok_open', { documentId: pageId, write: true, view: 'edit' })) as {
    handle: string;
    view?: { blocks?: Array<{ id: string }> };
  };
  const commands: Array<Record<string, unknown>> = [];

  if (database) {
    commands.push({
      name: 'block.insert',
      args: { type: 'database', position: 'end', data: database.database.data, id: database.database.id },
    });
    // A database places its own children: `block.insert` with it as parent is
    // refused (SELF_PLACED_PARENT). Rows go in through the tool's command.
    for (const row of database.rows) {
      commands.push({ name: 'database.addRow', args: { id: database.database.id, values: row.data.properties } });
    }
  }

  for (const block of blocks) {
    commands.push({
      name: 'block.insert',
      args: {
        type: block.type,
        position: 'end',
        data: block.data,
        // A callout carries its prose as a child block, so it has to travel.
        ...(block.children?.length ? { children: block.children.map(({ type, data }) => ({ type, data })) } : {}),
      },
    });
  }

  const blank = opened.view?.blocks?.[0];
  if (blank) commands.push({ name: 'block.delete', args: { id: blank.id } });

  await client.call('blok_execute', { commands }, opened.handle);
  await client.call('blok_close', {}, opened.handle);
}
