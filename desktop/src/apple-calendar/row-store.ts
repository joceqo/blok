import { openHeadlessRoom } from '../../../src/components/modules/collaboration/headless-session';
import { createStoreAgentSession } from '../../../src/components/modules/agent/store-session';
import type { WebSocketLike } from '../../../src/components/modules/collaboration/types';
import { YBlockSerializer } from '../../../src/components/modules/yjs/serializer';
import { databaseRowTitle, titlePropertyIdOf } from '../../../src/shared/database-rows';
import { createHeadlessPorts } from '../../../src/view/agent-runtime';
import { buildMcpContracts, type McpContracts } from '../../../src/view/mcp-contracts';
import type { DocumentStore } from '../../../src/components/modules/yjs/document-store';
import { htmlToSegmentsNode } from '../../../src/view/rich-text-node';
import type { AgentCommand } from '../../../types/agent';
import type { DatabaseRowStore, RowValues, SyncRow } from './types';

/** Where a row keeps the event it is synced with: `data.appleCalendar`. */
export const ROW_KEY = 'appleCalendar';

export interface RowIdentity {
  calendarId: string;
  externalId: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

interface Block { id: string; type: string; data: Record<string, unknown>; parent?: string | null; lastEditedAt?: number }

/** The rows of one database, as the sync reads them, from a document's blocks. */
export const readSyncRows = (blocks: readonly Block[], databaseId: string, datePropertyId: string, calendarId: string): SyncRow[] => {
  const database = blocks.find(block => block.id === databaseId && block.type === 'database');

  if (database === undefined) throw new Error('La base synchronisée n’est plus dans sa page.');
  const titleId = titlePropertyIdOf(database.data);

  return blocks.flatMap((block): SyncRow[] => {
    if (block.type !== 'database-row' || block.parent !== databaseId || block.data.template === true) return [];
    const properties = isRecord(block.data.properties) ? block.data.properties : {};
    const date = properties[datePropertyId];
    const identity = block.data[ROW_KEY];
    const externalId = isRecord(identity) && identity.calendarId === calendarId && typeof identity.externalId === 'string' ? identity.externalId : undefined;

    return [{
      id: block.id,
      title: databaseRowTitle(block, titleId),
      date: typeof date === 'string' && date !== '' ? date : null,
      editedAt: typeof block.lastEditedAt === 'number' ? block.lastEditedAt : 0,
      ...(externalId === undefined ? {} : { externalId }),
    }];
  });
};

export interface RowStoreTarget {
  /** `${server}/api/blok`, as the editor's `server` option. */
  server: string;
  /** The document that holds the database block. */
  pageId: string;
  databaseId: string;
  datePropertyId: string;
  calendarId: string;
  ticket(doc: string): Promise<string>;
  actor: { id: string; name: string };
}

const syncUrl = (server: string, doc: string): string => {
  const base = new URL(server.replace(/\/+$/, ''), window.location.origin);

  return `${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}${base.pathname === '/' ? '' : base.pathname}/sync/${encodeURIComponent(doc)}`;
};

/**
 * The database's page as a headless room member. Writes go through the same
 * agent commands as `blok_execute` (database.addRow, setRowValues, deleteRow),
 * so templates, positions and the title mirror follow the editor's rules.
 */
export const openRowStore = async (target: RowStoreTarget): Promise<DatabaseRowStore> => {
  const contracts = buildMcpContracts({ pageTitles: 'off' });
  const room = await openHeadlessRoom({
    url: syncUrl(target.server, target.pageId),
    docId: target.pageId,
    serializer: new YBlockSerializer({ htmlToSegments: htmlToSegmentsNode, richTextFieldsFor: contracts.richTextFieldsFor }),
    // As the provider's own default: the browser socket, typed as the provider sees it.
    socketFactory: (url, protocols) => new WebSocket(url, protocols) as unknown as WebSocketLike,
    ticketSource: () => target.ticket(target.pageId),
    writeDenied: false,
  });

  return rowStoreOver(room.store, target, contracts, async () => {
    try {
      await room.flushAppends();
      const pending = room.outbox.pendingIds();

      if (pending.length > 0) await room.outbox.waitFor(pending, 10_000);
    } finally {
      await room.close();
    }
  });
};

/** The row store over a document already loaded: a room's, or a test's. */
export const rowStoreOver = (
  store: DocumentStore,
  target: Pick<RowStoreTarget, 'databaseId' | 'datePropertyId' | 'calendarId' | 'actor'>,
  contracts: McpContracts,
  closeRoom: () => Promise<void>,
): DatabaseRowStore => {
  const room = { store };
  const agent = createStoreAgentSession({
    store: room.store,
    tools: contracts.runtimes,
    contract: contracts.live,
    actor: { id: target.actor.id, name: target.actor.name, kind: 'agent' },
    ports: createHeadlessPorts({ sanitizeFor: type => contracts.runtimes.get(type)?.sanitize, richTextFieldsFor: contracts.richTextFieldsFor }),
    richTextFieldsFor: contracts.richTextFieldsFor,
  });
  const run = async (command: AgentCommand): Promise<Record<string, unknown>> => {
    const result = await agent.execute({ commands: [command] });

    if (!result.ok) throw new Error(result.error.message);
    const first = result.results[0];

    return isRecord(first) ? first : {};
  };
  const schemaIds = (): { titleId?: string } => {
    const database = room.store.toJSON().find(block => block.id === target.databaseId);

    return { titleId: database === undefined ? undefined : titlePropertyIdOf(database.data as Record<string, unknown>) };
  };
  const valuesOf = (values: RowValues): Record<string, unknown> => {
    const { titleId } = schemaIds();

    return { ...(titleId === undefined ? {} : { [titleId]: values.title }), [target.datePropertyId]: values.date };
  };
  const setIdentity = (rowId: string, externalId: string | null): void => {
    room.store.updateBlockData(rowId, ROW_KEY, externalId === null ? undefined : { calendarId: target.calendarId, externalId } satisfies RowIdentity);
  };

  return {
    rows: async () => readSyncRows(room.store.toJSON() as Block[], target.databaseId, target.datePropertyId, target.calendarId),
    createRow: async (values, externalId) => {
      const result = await run({ name: 'database.addRow', args: { id: target.databaseId, values: valuesOf(values) } });
      const rowId = result.rowId;

      if (typeof rowId !== 'string') throw new Error('La ligne n’a pas été créée.');
      setIdentity(rowId, externalId);
      return rowId;
    },
    updateRow: async (rowId, values) => {
      await run({ name: 'database.setRowValues', args: { id: target.databaseId, rowId, values: valuesOf(values) } });
    },
    deleteRow: async (rowId) => {
      await run({ name: 'database.deleteRow', args: { id: target.databaseId, rowId } });
    },
    setExternalId: async (rowId, externalId) => setIdentity(rowId, externalId),
    close: async () => {
      try {
        await closeRoom();
      } finally {
        agent.close();
      }
    },
  };
};
