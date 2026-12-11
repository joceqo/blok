import {readWorkspaceDatabases} from './workspace-databases.ts';
import {citedSources, searchWorkspacePages} from './workspace-search.ts';
import {lostAssets} from './lost-assets.ts';
import {DatabaseInputError} from './database-reader.ts';
import { createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { PgPool } from '../db/pool.ts';
import { documentAccess } from './room-tickets.ts';
import { loadIndexPages, workspaceIndex } from './workspace-index.ts';
import { removeAssetFile } from './asset-storage.ts';
import { storeWorkspaceImage } from './workspace-media.ts';
import { WorkspaceError } from './workspace-scope.ts';
import { unlockedPages, type UnlockedPages } from './sealed-pages.ts';
import type { Role } from './page-level.ts';
import { changePageTags, maxPageTags, parsePageTagChanges, readPageTags } from './page-tags.ts';

import type { EditorSelections } from './editor-selection.ts';

interface ToolResult { isError?: boolean; content: {type:'text';text:string}[] }
export interface HostedMcpOptions {
  selection?(principal:string, owner:string, page?:string): Promise<ToolResult>;
  syncUrl: string;
  origin: string;
  ticketSecret: string;
  authorize(principal: string, doc: string, write: boolean): Promise<boolean>;
  call(principal: string, name: string, args: Record<string,unknown>): Promise<ToolResult>;
}
interface Runtime {
  fetch(request: Request,principal: string,owner: string): Promise<Response>;
  close(): Promise<void>;
}
interface HostedMcpModule { hostedMcp(options: HostedMcpOptions): Runtime }
const text = (value: unknown): ToolResult => ({content:[{type:'text',text:JSON.stringify(value)}]});
const denied = (message: string): ToolResult => ({isError:true,content:[{type:'text',text:message}]});

// The URL that opens a page in the app. Callers get an id and a slug; the address bar wants the
// workspace uuid and the port, and neither travels in the protocol — so every answer that names a
// page carries the link, or the caller leaves to rebuild it out of band.
const pageUrl = (origin: string, workspace: string, page: string) =>
  `${origin}/?page=${page}&workspace=${workspace}`;

export function mcpBackend(pool: PgPool, origin: string, unlocked: UnlockedPages = unlockedPages) {
  const isSealed = async (doc: string) =>
    Boolean((await pool.query("SELECT 1 FROM pages WHERE id=$1 AND jsonb_typeof(content)='object' AND content ? 'sealed'",[doc])).rowCount);
  async function authorize(principal: string, doc: string, write: boolean) {
    if (!/^mcp:[a-f0-9]{64}$/.test(principal)) return false;
    const access = await documentAccess(pool,principal,doc);
    if (write ? !access.write : !access.read) return false;
    // The editor engine would see a sealed page as empty, and a write would erase it.
    if (await isSealed(doc)) return false;
    // Opening the document seals the seed route, as for a human editor.
    await pool.query('UPDATE pages SET admission_started=true WHERE id=$1 AND NOT deleted AND NOT trashed AND NOT admission_started',[doc]);
    return true;
  }
  async function call(principal: string, name: string, args: Record<string,unknown>): Promise<ToolResult> {
    if (!/^mcp:[a-f0-9]{64}$/.test(principal)) return denied('Invalid token');
    const db = await pool.connect();
    let committed = false;
    let uploaded: string | undefined;
    try {
      const databaseTool = name === 'blok_list_databases' || name === 'blok_query_database';
      // A reader walks many pages: one snapshot, so a concurrent edit cannot split the answer.
      await db.query(databaseTool || name === 'blok_search' || name === 'blok_find_lost_assets' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ':'BEGIN');
      const {rows:[account]} = await db.query<{user_id:string}>('SELECT user_id FROM mcp_tokens WHERE id=$1 AND expires_at>now() FOR SHARE',[principal.slice(4)]);
      if (!account) return denied('Invalid or expired token');
      if (name === 'blok_read_private') {
        const page = typeof args.page === 'string' ? args.page : '';
        if (!(await documentAccess(db,principal,page)).read || !(await isSealed(page))) return denied('Private page unavailable');
        const open = unlocked.get(page);
        return open ? text(open) : denied('Page privée verrouillée : demande à Joce de la déverrouiller dans Blok.');
      }
      if (name === 'blok_list_workspaces') {
        const {rows} = await db.query(`SELECT w.id,w.slug,w.name,m.role FROM workspaces w JOIN memberships m ON m.workspace_id=w.id
          WHERE m.user_id=$1 ORDER BY w.name,w.id`,[account.user_id]);
        return text({workspaces:rows.map(row => ({...row,url:`${origin}/?workspace=${row.id}`}))});
      }
      if (typeof args.workspace !== 'string') return denied('Workspace unavailable');
      const write = name === 'blok_create_page' || name === 'blok_upload_image' || name === 'blok_rename_page' || name === 'blok_update_page_tags';
      // By slug or by id: blok_list_workspaces answers with both, and names the id first
      // in every row and url it builds, so that is what a caller hands back. The slug wins
      // a tie, which is what this took before.
      const {rows:[ws]} = await db.query<{id:string;slug:string;revision:string;role:Role}>(`SELECT w.id,w.slug,w.revision,m.role
        FROM workspaces w JOIN memberships m ON m.workspace_id=w.id WHERE (w.slug=$1 OR w.id=$1) AND m.user_id=$2
        ORDER BY (w.slug=$1) DESC LIMIT 1
        ${write ? 'FOR UPDATE OF w FOR SHARE OF m' : ''}`,[args.workspace,account.user_id]);
      if (!ws) return denied('Workspace unavailable');
      if (databaseTool) return text(await readWorkspaceDatabases(db,ws.id,account.user_id,ws.role,
        name === 'blok_list_databases' ? 'list' : 'query', args));
      if (name === 'blok_search') {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query || query.length > 1200) return denied('A search takes 1 to 1200 characters');
        await db.query("SET LOCAL statement_timeout = '5s'");
        const found = await searchWorkspacePages(db,{workspaceId:ws.id,userId:account.user_id,role:ws.role,
          question:query,palette:false,limit:10});
        return text({sources:citedSources(found.sources)});
      }
      if (name === 'blok_find_lost_assets') {
        await db.query("SET LOCAL statement_timeout = '5s'");
        const found = await lostAssets(db,{workspaceId:ws.id,userId:account.user_id,role:ws.role});
        return text({...found,lost:found.lost.map(asset => ({...asset,pageUrl:pageUrl(origin,ws.id,asset.pageId)}))});
      }
      if (name === 'blok_list_pages') {
        const index = workspaceIndex(await loadIndexPages(db,ws.id,account.user_id),ws.role,Number(ws.revision));
        const visible = index.pages.map(page => String(page.id));
        // Who made each page and when, and what this account may do with it. Without the first an
        // agent cannot answer "the pages I made this week"; without the second it writes blind.
        const {rows:activity} = await db.query<{id:string;createdAt:Date|null;createdBy:string|null;editedAt:Date|null;editedBy:string|null}>(
          `SELECT p.id,p.activity_created_at AS "createdAt",maker.email AS "createdBy",
                  p.activity_edited_at AS "editedAt",editor.email AS "editedBy"
           FROM pages p LEFT JOIN users maker ON maker.id=p.activity_created_by
             LEFT JOIN users editor ON editor.id=p.activity_edited_by
           WHERE p.workspace_id=$1 AND p.id=ANY($2::text[])`,[ws.id,visible]);
        const stamps = new Map(activity.map(row => [row.id,row]));
        return text({pages:index.pages.map(page => {
          const stamp = stamps.get(String(page.id));
          return {...page,tags:readPageTags(page.tags),access:index.access[String(page.id)]?.level,url:pageUrl(origin,ws.id,String(page.id)),
            ...(stamp?.createdAt && {createdAt:stamp.createdAt.toISOString()}),
            ...(stamp?.createdBy && {createdBy:stamp.createdBy}),
            ...(stamp?.editedAt && {editedAt:stamp.editedAt.toISOString()}),
            ...(stamp?.editedBy && {editedBy:stamp.editedBy})};
        })});
      }
      if (ws.role === 'viewer') return denied('Write access required');
      if (name === 'blok_update_page_tags') {
        const changes = parsePageTagChanges(args.add, args.remove);
        if (!changes) return denied('Provide at least one valid tag name in add or remove, without using the same name in both.');
        const page = args.page;
        if (typeof page !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(page)
            || !(await documentAccess(db,principal,page,ws.slug)).write) return denied('Page unavailable');
        const {rows:[current]} = await db.query<{tags: unknown}>(
          "SELECT metadata->'tags' AS tags FROM pages WHERE id=$1 AND workspace_id=$2 AND NOT trashed AND NOT deleted FOR UPDATE",
          [page,ws.id]);
        if (!current) return denied('Page unavailable');
        const before = readPageTags(current.tags);
        const tags = changePageTags(before, changes);
        if (tags.length > maxPageTags) return denied(`A page can have up to ${maxPageTags} tags.`);
        const changed = tags.length !== before.length || tags.some((tag, index) => tag !== before[index]);
        let revision = Number(ws.revision);
        if (changed) {
          await db.query(`UPDATE pages SET metadata=jsonb_set(metadata,'{tags}',$2::jsonb),
            activity_edited_at=now(),activity_edited_by=$3 WHERE id=$1`,
            [page,JSON.stringify(tags),account.user_id]);
          const {rows:[updated]} = await db.query('UPDATE workspaces SET revision=revision+1 WHERE id=$1 RETURNING revision',[ws.id]);
          revision = Number(updated.revision);
        }
        await db.query('COMMIT');
        committed = true;
        return text({id:page,tags,changed,workspace:ws.slug,url:pageUrl(origin,ws.id,page),revision});
      }
      if (name === 'blok_rename_page') {
        if (typeof args.title !== 'string' || !args.title || Buffer.byteLength(args.title)>4096) return denied('Invalid page title');
        if (typeof args.page !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args.page)
            || !(await documentAccess(db,principal,args.page,ws.slug)).write) return denied('Page unavailable');
        // metadata only. content is the journal's projection, and the room checks its fingerprint
        // when it opens (packages/server/node/src/collab/room/page-storage.ts): editing it here
        // makes the room refuse the document outright — ProjectionDiverged, the page stops opening.
        // The title shown in the body belongs to doc.setTitle, through the room.
        const renamed = await db.query(`UPDATE pages SET metadata=jsonb_set(metadata,'{title}',to_jsonb($2::text)),
          activity_edited_at=now(),activity_edited_by=$4
          WHERE id=$1 AND workspace_id=$3 AND NOT trashed AND NOT deleted RETURNING id`,
          [args.page,args.title,ws.id,account.user_id]);
        if (!renamed.rowCount) return denied('Page unavailable');
        const {rows:[bumped]} = await db.query('UPDATE workspaces SET revision=revision+1 WHERE id=$1 RETURNING revision',[ws.id]);
        await db.query('COMMIT');
        committed = true;
        return text({id:args.page,title:args.title,workspace:ws.slug,url:pageUrl(origin,ws.id,args.page),
          revision:Number(bumped.revision)});
      }
      if (name === 'blok_upload_image') {
        if (typeof args.dataUrl !== 'string') return denied('Image required');
        const url = await storeWorkspaceImage(db,ws.id,args.dataUrl);
        uploaded = url.slice('/files/'.length);
        await db.query('COMMIT');
        committed = true;
        return text({url});
      }
      if (name !== 'blok_create_page') return denied('Unknown workspace tool');
      if (typeof args.title !== 'string' || !args.title || Buffer.byteLength(args.title)>4096) return denied('Invalid page title');
      const parentId = args.parentId || null;
      const date = args.date ?? null;
      if (date !== null && !isCalendarDay(date)) return denied('Invalid date: give a calendar day as YYYY-MM-DD');
      let parentTitle = '';
      if (parentId !== null) {
        if (typeof parentId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(parentId) ||
            !(await documentAccess(db,principal,parentId,ws.slug)).write) return denied('Parent page unavailable');
        const {rows:[parent]} = await db.query(`SELECT metadata->>'title' AS title FROM pages WHERE id=$1 AND workspace_id=$2`,[parentId,ws.id]);
        parentTitle = parent?.title ?? '';
      }
      const position = await db.query('SELECT count(*)::int AS n FROM pages WHERE workspace_id=$1 AND NOT deleted AND NOT trashed',[ws.id]);
      const id = randomUUID();
      const metadata = {id,title:args.title,parentId,position:position.rows[0].n,...(date ? {titleDate:date} : {})};
      // content.title is what the page body shows; metadata.title alone leaves the editor on its placeholder.
      await db.query('INSERT INTO pages(id,workspace_id,metadata,content,visibility,activity_created_at,activity_created_by) VALUES($1,$2,$3,$4,$5,now(),$6)',
        [id,ws.id,metadata,{title:args.title,blocks:[]},parentId ? 'inherit' : 'workspace',account.user_id]);
      await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES($1,$2,'full',$2)",[id,account.user_id]);
      const {rows:[revision]} = await db.query('UPDATE workspaces SET revision=revision+1 WHERE id=$1 RETURNING revision',[ws.id]);
      await db.query('COMMIT');
      committed = true;
      // A child page shows folded under its parent: say so, or the agent tells the user it is
      // "in the sidebar" and the user looks for it among the top-level pages.
      const placement = parentId === null
        ? {parent:null,inParentBody:false,sidebar:'At the top level of the sidebar, with no parent page.'}
        : {parent:{id:parentId,title:parentTitle,url:pageUrl(origin,ws.id,parentId)},inParentBody:false,
          sidebar:`Folded under its parent page "${parentTitle}": the user must expand "${parentTitle}" in the sidebar to see it. `+
            'Nothing links to it from the parent page body; insert a page-link block there if it should show in the page.'};
      return text({id,title:args.title,workspace:ws.slug,url:pageUrl(origin,ws.id,id),
        revision:Number(revision.revision),placement});
    } catch (error) {
      if (error instanceof WorkspaceError || error instanceof DatabaseInputError) return denied(error.message);
      throw error;
    } finally {
      try {
        if (!committed) {
          await db.query('ROLLBACK');
          if (uploaded && !(await db.query('SELECT 1 FROM assets WHERE name=$1', [uploaded])).rowCount)
            await removeAssetFile(uploaded);
        }
      } finally { db.release(); }
    }
  }
  return {authorize,call};
}

/** A real calendar day, written YYYY-MM-DD: a page dated by an agent shows on that day of the calendar. */
function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

export function createHostedMcp(pool: PgPool, editors?: EditorSelections) {
  const app = new Hono();
  let runtime: Promise<Runtime> | undefined;
  app.use('*',bodyLimit({maxSize:8<<20,onError:c => c.json({error:'Request too large'},413)}));
  app.all('/',async c => {
    const bearer = c.req.header('Authorization');
    // MCP clients are not browsers. Said plainly: a token-shaped answer here sends the caller
    // looking at its credentials when the header it should drop is Origin.
    if (c.req.header('Origin') !== undefined)
      return c.json({error:'This endpoint refuses any request carrying an Origin header. Call it from an MCP client, not a browser page.'},403);
    if (!bearer?.startsWith('Bearer ') || bearer.length <= 7)
      return c.json({error:'Bearer token required'},401);
    const digest = createHash('sha256').update(bearer.slice(7)).digest('hex');
    const {rows:[token]} = await pool.query<{user_id:string}>('UPDATE mcp_tokens SET last_used_at=now() WHERE id=$1 AND expires_at>now() RETURNING user_id',[digest]);
    if (!token) return c.json({error:'Invalid or expired token'},401);
    const secret = process.env.TICKET_SECRET, origin = process.env.PUBLIC_URL;
    if (!secret || !origin) return c.json({error:'MCP transport configuration unavailable'},503);
    if (!runtime) {
      // The editor command engine and protocol SDK share one runtime across stateless HTTP requests.
      const url = new URL('../../dist/shell/mcp-runtime.mjs',import.meta.url);
      runtime = (import(url.href) as Promise<HostedMcpModule>)
        .then(mod => mod.hostedMcp({...mcpBackend(pool,new URL(origin).origin),
          selection:editors && (async (principal,owner,page) => {
            let found;
            try { found = await editors.read(owner,page); }
            catch (error) { return denied((error as Error).message); }
            const access = await documentAccess(pool,principal,found.page,found.workspace);
            return access.read && access.actor === owner ? text(found) : denied('Page unavailable');
          }),ticketSecret:secret,origin:new URL(origin).origin,
          syncUrl:process.env.MCP_SYNC_URL || 'ws://room:18102/api/blok/sync'}))
        .catch(error => { runtime = undefined; throw error; });
    }
    return (await runtime).fetch(c.req.raw,'mcp:'+digest, token.user_id);
  });
  return app;
}
