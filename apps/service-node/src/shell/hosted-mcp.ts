import {hintKey, localPageHints, privateListing} from './private-page-hints.ts';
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
import { UNLOCKED_TTL, unlockedPages, type UnlockedPage, type UnlockedPages } from './sealed-pages.ts';
import { cleanLine, MAX_AGENT_NAME, MAX_REASON, privateRequests, type Outcome, type PrivateRequests } from './private-requests.ts';
import type { Role } from './page-level.ts';
import { changePageTags, maxPageTags, parsePageTagChanges, readPageTags } from './page-tags.ts';
import { pageSummaries, pageSummaryLine, readPageSummary, withPageSummary } from './page-summary.ts';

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

/** What an agent reads when its request did not go through: what happened, and what to do next. */
const notGranted: Record<Exclude<Outcome,'approved'|'done'>, string> = {
  refused: 'Refused: the user declined this request in the Blok app. Do not ask again for this page (Blok will not show another request for it for 5 minutes). Tell the user what you could not do and let them decide.',
  timeout: 'No answer: the request stayed on screen in the Blok app for a minute and the user did not respond. Nothing was approved. Tell the user a request was waiting for them in Blok, and ask again only when they say they are there.',
  'no-app': 'The Blok app is not open on this workspace, so nobody can approve this. Only the user can approve, with Touch ID, in the app: ask them to open Blok, then try again.',
  disabled: 'Disabled: agent requests on private pages are turned off in Blok (Settings, "Agent requests on private pages"). Do not retry; tell the user the setting is off.',
  busy: 'Another request is already waiting for the user in the Blok app. Wait for its answer before asking again.',
  cooldown: 'The user refused a request for this page less than 5 minutes ago, so Blok did not show this one. Do not ask again; tell the user what you needed.',
  locked: 'This private page is locked. Call blok_request_unlock with the reason you need it, then try again once the user approved.',
  failed: 'The Blok app could not complete the request. Nothing was approved. Tell the user, who can retry in the app.',
};
const refusal = (outcome: Outcome): string => notGranted[outcome === 'approved' || outcome === 'done' ? 'failed' : outcome];

export function mcpBackend(pool: PgPool, origin: string, unlocked: UnlockedPages = unlockedPages, requests: PrivateRequests = privateRequests,
  requireAgentApproval = Boolean(process.env.BLOK_DEVICE_SESSION_SECRET)) {
  // On the Mac, opening a page in the editor is not consent for an agent.
  // Bind approval to the exact snapshot and MCP principal. Dropping, replacing
  // or expiring that snapshot invalidates approval without storing plaintext.
  const grants = new WeakMap<object,string>();
  const permitted = (snapshot:object, principal:string) =>
    !requireAgentApproval || grants.get(snapshot) === principal;
  function approve(page:string, principal:string) {
    const current = unlocked.get(page);
    if (current) grants.set(current,principal);
    return Boolean(current);
  }
  /**
   * The plain page an agent may use now, if any. Inside a session opened by the user's last
   * approval, every private page is the agent's: one the app has not shared yet is asked for
   * (no prompt: the app opens it only while its key is in memory). Outside one, only the page
   * it was approved for.
   */
  async function reach(actor: string, workspace: string, principal: string, page: string, agent: string): Promise<UnlockedPage | undefined> {
    const current = unlocked.get(page);
    const inSession = requests.sessionLeft(actor,workspace,principal) !== undefined;
    if (current && (inSession || permitted(current,principal))) {
      grants.set(current,principal);
      return current;
    }
    if (!inSession) return undefined;
    const outcome = await requests.relay(actor,workspace,{kind:'open',page,agent});
    if (outcome === 'locked') requests.endSessions(actor,workspace);
    const opened = outcome === 'done' ? unlocked.get(page) : undefined;
    if (opened) grants.set(opened,principal);
    return opened;
  }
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
  /**
   * The three tools an agent has on a private page it cannot open by itself. Each one only
   * carries a question to the Blok app and reports what the app did: the key never leaves the
   * app, so nothing here can approve, and an answer is believed only once its effect shows
   * (the page really is unlocked, sealed, or rewritten).
   */
  async function privateTool(principal: string, name: string, args: Record<string,unknown>): Promise<ToolResult> {
    const {rows:[token]} = await pool.query<{user_id:string;label:string}>('SELECT user_id,label FROM mcp_tokens WHERE id=$1 AND expires_at>now()',[principal.slice(4)]);
    if (!token) return denied('Invalid or expired token');
    const page = typeof args.page === 'string' ? args.page : '';
    const access = await documentAccess(pool,principal,page);
    const workspace = access.workspace;
    if (!access.read || !workspace) return denied('Page unavailable');
    const isPrivate = await isSealed(page);
    const agent = cleanLine(token.label,MAX_AGENT_NAME) || 'An agent';
    const actor = token.user_id;
    if (name === 'blok_read_private') {
      if (!isPrivate) return denied('Private page unavailable');
      const open = await reach(actor,workspace,principal,page,agent);
      return open ? text(open) : denied(notGranted.locked);
    }
    if (name === 'blok_write_private') {
      if (!access.write || !isPrivate) return denied('Private page unavailable');
      if (args.mode !== undefined && args.mode !== 'append') return denied('Only mode "append" exists: this tool adds to the end of the page and cannot replace or delete.');
      const markdown = typeof args.markdown === 'string' ? args.markdown : '';
      if (!markdown.trim() || Buffer.byteLength(markdown) > 64 << 10) return denied('markdown takes 1 byte to 64 KiB of text');
      const available = requests.availability(actor,workspace);
      if (available !== 'ok') return denied(notGranted[available]);
      const before = await reach(actor,workspace,principal,page,agent);
      const inSession = requests.sessionLeft(actor,workspace,principal) !== undefined;
      const deadline = unlocked.deadline(page);
      if (!before || deadline === undefined) return denied(notGranted.locked);
      const outcome = await requests.relay(actor,workspace,{kind:'write',page,agent,markdown});
      if (outcome === 'locked') requests.endSessions(actor,workspace);
      // Outside a session the app shares the page again after it encrypts it; that must not buy more time.
      if (!inSession) unlocked.limit(page,deadline);
      const after = unlocked.get(page);
      if (outcome !== 'done') return denied(refusal(outcome));
      if (!after || after === before) return denied(notGranted.failed);
      grants.set(after,principal);
      return text({status:'written',page,mode:'append'});
    }
    if (name === 'blok_attach_private') {
      if (!access.write || !isPrivate) return denied('Private page unavailable');
      const fileName = cleanLine(args.fileName,200);
      if (!fileName) return denied('fileName is required: the name the file card shows.');
      const content = typeof args.content === 'string' ? args.content.replace(/\s/g,'') : '';
      const bytes = Buffer.from(content,'base64');
      if (!content || bytes.toString('base64') !== content) return denied('content takes the file in base64.');
      if (bytes.length > 5 << 20) return denied('A file takes at most 5 MiB.');
      const type = typeof args.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(args.mimeType) ? args.mimeType : 'application/octet-stream';
      const available = requests.availability(actor,workspace);
      if (available !== 'ok') return denied(notGranted[available]);
      const before = await reach(actor,workspace,principal,page,agent);
      if (!before) return denied(notGranted.locked);
      const {outcome,detail} = await requests.run(actor,workspace,{kind:'attach',page,agent,file:{name:fileName,type,content}});
      if (outcome === 'locked') requests.endSessions(actor,workspace);
      const after = unlocked.get(page);
      if (after && after !== before) grants.set(after,principal);
      if (outcome === 'done') return {content:[{type:'text',text:detail ?? JSON.stringify({ok:true})}]};
      return denied(outcome === 'failed' && detail ? detail : refusal(outcome));
    }
    if (name === 'blok_execute_private') {
      if (!access.write || !isPrivate) return denied('Private page unavailable');
      if (!Array.isArray(args.commands) || args.commands.length === 0) return denied('commands takes a non-empty list of commands, the same as blok_execute takes (blok_describe documents them).');
      const batch = JSON.stringify({commands:args.commands,...(typeof args.expectRevision === 'string' ? {expectRevision:args.expectRevision} : {})});
      if (Buffer.byteLength(batch) > 256 << 10) return denied('A batch takes at most 256 KiB: split it.');
      const available = requests.availability(actor,workspace);
      if (available !== 'ok') return denied(notGranted[available]);
      const before = await reach(actor,workspace,principal,page,agent);
      const inSession = requests.sessionLeft(actor,workspace,principal) !== undefined;
      const deadline = unlocked.deadline(page);
      if (!before || deadline === undefined) return denied(notGranted.locked);
      const {outcome,detail} = await requests.run(actor,workspace,{kind:'execute',page,agent,batch});
      if (outcome === 'locked') requests.endSessions(actor,workspace);
      if (!inSession) unlocked.limit(page,deadline);
      const after = unlocked.get(page);
      if (after && after !== before) grants.set(after,principal);
      // The receipt is the editing engine's own result, as blok_execute gives it.
      if (outcome === 'done') return {content:[{type:'text',text:detail ?? JSON.stringify({ok:true})}]};
      return denied(outcome === 'failed' && detail ? detail : refusal(outcome));
    }
    const reason = cleanLine(args.reason,MAX_REASON);
    if (!reason) return denied('A reason is required: one short sentence the user will read before approving, saying what you will do with the page.');
    if (name === 'blok_request_unlock') {
      if (!isPrivate) return denied('Private page unavailable');
      const ready = () => {
        const left = requests.sessionLeft(actor,workspace,principal);
        return text({status:'unlocked',page,minutes:Math.ceil((left ?? UNLOCKED_TTL)/60_000),
          next:left === undefined
            ? 'Read it with blok_read_private and add to it with blok_write_private. It locks again by itself.'
            : 'Every private page of this workspace is open to you until then: read with blok_read_private, add with blok_write_private, create with blok_create_page private: true, all without asking again. It locks again by itself.'});
      };
      if (requests.availability(actor,workspace) === 'disabled') return denied(notGranted.disabled);
      if (await reach(actor,workspace,principal,page,agent)) return ready();
      const {outcome} = await requests.ask(actor,workspace,{kind:'unlock',page,agent,reason,minutes:requests.sessionMinutes(actor,workspace)});
      if (outcome !== 'approved') return denied(refusal(outcome));
      if (!approve(page,principal)) return denied(notGranted.failed);
      requests.startSession(actor,workspace,principal);
      return ready();
    }
    if (!access.write) return denied('Page unavailable');
    if (isPrivate) return denied('This page is already private. To read or add to it, call blok_request_unlock.');
    const {outcome} = await requests.ask(token.user_id,workspace,{kind:'make-private',page,agent,reason});
    if (outcome !== 'approved') return denied(refusal(outcome));
    if (!(await isSealed(page))) return denied(notGranted.failed);
    approve(page,principal);
    return text({status:'private',page,
      next:'The page is encrypted. blok_open and blok_execute no longer reach it: use blok_read_private and blok_write_private (it stays unlocked for you for up to '+UNLOCKED_TTL/60_000+' minutes; after that, blok_request_unlock).'});
  }
  /**
   * A page born private. Its title is never stored in the clear: the row is made with the neutral
   * title, the real one travels to the app in memory with the request, and the app encrypts it.
   * Not approved: the empty row is removed, so a refusal leaves nothing behind.
   */
  async function createPrivatePage(principal: string, args: Record<string,unknown>): Promise<ToolResult> {
    if (typeof args.title !== 'string' || !args.title || Buffer.byteLength(args.title)>4096) return denied('Invalid page title');
    const {rows:[space]} = await pool.query<{user_id:string;label:string;workspace:string}>(`SELECT t.user_id,t.label,w.id AS workspace
      FROM mcp_tokens t JOIN memberships m ON m.user_id=t.user_id JOIN workspaces w ON w.id=m.workspace_id
      WHERE t.id=$1 AND t.expires_at>now() AND (w.slug=$2 OR w.id=$2) ORDER BY (w.slug=$2) DESC LIMIT 1`,[principal.slice(4),args.workspace]);
    if (!space) return denied('Workspace unavailable');
    const available = requests.availability(space.user_id,space.workspace);
    if (available !== 'ok') return denied(notGranted[available]+' The page was not created.');
    const made = await transact(principal,'blok_create_page',args);
    if (made.isError) return made;
    const created = JSON.parse(made.content[0]?.text ?? '{}') as {id:string};
    const agent = cleanLine(space.label,MAX_AGENT_NAME) || 'An agent';
    // Inside a session the user already approved with Touch ID: the app seals it without asking again.
    const inSession = requests.sessionLeft(space.user_id,space.workspace,principal) !== undefined;
    const outcome = inSession
      ? await requests.relay(space.user_id,space.workspace,{kind:'create',page:created.id,title:args.title,agent})
      : (await requests.ask(space.user_id,space.workspace,{kind:'make-private',page:created.id,fresh:true,title:args.title,
        agent,reason:cleanLine(args.reason,MAX_REASON) || 'Create a private page'})).outcome;
    if (outcome === 'locked') requests.endSessions(space.user_id,space.workspace);
    const born = () => {
      approve(created.id,principal);
      return text({...created,title:args.title,private:true,
        next:'The page is encrypted and empty. Add to it with blok_write_private (it stays unlocked for you for up to '+UNLOCKED_TTL/60_000+' minutes, or until your session ends; after that, blok_request_unlock). blok_open and blok_execute do not reach it.'});
    };
    if ((outcome === 'approved' || outcome === 'done') && await isSealed(created.id)) return born();
    await pool.query("UPDATE pages SET deleted=true WHERE id=$1 AND NOT (content ? 'sealed')",[created.id]);
    // The app may have sealed it after the answer stopped being awaited: then it exists, and saying
    // otherwise makes the agent create it twice.
    if (await isSealed(created.id)) return born();
    await pool.query('UPDATE workspaces SET revision=revision+1 WHERE id=$1',[space.workspace]);
    return denied(refusal(outcome)+' The page was not created.');
  }
  async function call(principal: string, name: string, args: Record<string,unknown>): Promise<ToolResult> {
    if (!/^mcp:[a-f0-9]{64}$/.test(principal)) return denied('Invalid token');
    // These wait for a person, up to a minute: never inside a database transaction.
    if (name === 'blok_request_unlock' || name === 'blok_make_private' || name === 'blok_write_private' || name === 'blok_read_private' || name === 'blok_execute_private' || name === 'blok_attach_private') return privateTool(principal,name,args);
    if (name === 'blok_create_page' && args.private === true) return createPrivatePage(principal,args);
    return transact(principal,name,args);
  }
  async function transact(principal: string, name: string, args: Record<string,unknown>): Promise<ToolResult> {
    const db = await pool.connect();
    let committed = false;
    let uploaded: string | undefined;
    try {
      const databaseTool = name === 'blok_list_databases' || name === 'blok_query_database';
      // A reader walks many pages: one snapshot, so a concurrent edit cannot split the answer.
      await db.query(databaseTool || name === 'blok_search' || name === 'blok_find_lost_assets' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ':'BEGIN');
      const {rows:[account]} = await db.query<{user_id:string}>('SELECT user_id FROM mcp_tokens WHERE id=$1 AND expires_at>now() FOR SHARE',[principal.slice(4)]);
      if (!account) return denied('Invalid or expired token');
      if (name === 'blok_list_workspaces') {
        const {rows} = await db.query(`SELECT w.id,w.slug,w.name,m.role FROM workspaces w JOIN memberships m ON m.workspace_id=w.id
          WHERE m.user_id=$1 ORDER BY w.name,w.id`,[account.user_id]);
        return text({workspaces:rows.map(row => ({...row,url:`${origin}/?workspace=${row.id}`}))});
      }
      if (typeof args.workspace !== 'string') return denied('Workspace unavailable');
      const write = name === 'blok_create_page' || name === 'blok_upload_image' || name === 'blok_rename_page' || name === 'blok_update_page_tags'
        || name === 'blok_update_page_summary';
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
        // Each hit with the line that says what its page is, so the agent opens the right one.
        const summaries = await pageSummaries(db,ws.id,found.sources.map(source => source.id));
        return text({sources:citedSources(found.sources).map(source => ({...source,...summaries.get(source.id)}))});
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
        const hints = index.pages.some(page => page.sealed) ? await localPageHints() : {};
        return text({pages:index.pages.map(page => {
          if (page.sealed) {
            const id = String(page.id);
            return {...privateListing(page,hints[hintKey(principal,ws.id,id)]),
              access:index.access[id]?.level,url:pageUrl(origin,ws.id,id)};
          }
          const stamp = stamps.get(String(page.id));
          return {...withPageSummary(page),tags:readPageTags(page.tags),access:index.access[String(page.id)]?.level,url:pageUrl(origin,ws.id,String(page.id)),
            ...(stamp?.createdAt && {createdAt:stamp.createdAt.toISOString()}),
            ...(stamp?.createdBy && {createdBy:stamp.createdBy}),
            ...(stamp?.editedAt && {editedAt:stamp.editedAt.toISOString()}),
            ...(stamp?.editedBy && {editedBy:stamp.editedBy})};
        })});
      }
      if (ws.role === 'viewer') return denied('Write access required');
      if (name === 'blok_update_page_summary') {
        const summary = pageSummaryLine(args.summary);
        if (summary === undefined) return denied('A summary is one line of 160 characters at most; send an empty one to go back to the automatic summary.');
        const page = args.page;
        if (typeof page !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(page)
            || !(await documentAccess(db,principal,page,ws.slug)).write) return denied('Page unavailable');
        // A sealed page has no readable text on the server; a line about it would be some in clear.
        const {rows:[updated]} = await db.query<{metadata:Record<string,unknown>}>(
          `UPDATE pages SET metadata=CASE WHEN $2='' THEN metadata-'summary' ELSE jsonb_set(metadata,'{summary}',to_jsonb($2::text)) END,
             activity_edited_at=now(),activity_edited_by=$4
           WHERE id=$1 AND workspace_id=$3 AND NOT trashed AND NOT deleted
             AND NOT coalesce(content ? 'sealed',false) AND NOT coalesce((metadata->>'sealed')::boolean,false)
           RETURNING metadata`,[page,summary,ws.id,account.user_id]);
        if (!updated) return denied('Page unavailable: it is missing, in the trash, or private (sealed).');
        const {rows:[bumped]} = await db.query('UPDATE workspaces SET revision=revision+1 WHERE id=$1 RETURNING revision',[ws.id]);
        await db.query('COMMIT');
        committed = true;
        return text({id:page,...readPageSummary(updated.metadata),workspace:ws.slug,url:pageUrl(origin,ws.id,page),
          revision:Number(bumped.revision)});
      }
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
        const hasTitle = args.title !== undefined, hasIcon = args.icon !== undefined;
        if (!hasTitle && !hasIcon) return denied('Give a title, an icon, or both');
        if (hasTitle && (typeof args.title !== 'string' || !args.title || Buffer.byteLength(args.title)>4096)) return denied('Invalid page title');
        if (hasIcon && (typeof args.icon !== 'string' || !args.icon.trim() || [...args.icon.trim()].length > 8)) return denied('Invalid icon: give one emoji');
        const change = {...(hasTitle ? {title:args.title} : {}),...(hasIcon ? {icon:String(args.icon).trim()} : {})};
        if (typeof args.page !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(args.page)
            || !(await documentAccess(db,principal,args.page,ws.slug)).write) return denied('Page unavailable');
        // metadata only. content is the journal's projection, and the room checks its fingerprint
        // when it opens (packages/server/node/src/collab/room/page-storage.ts): editing it here
        // makes the room refuse the document outright — ProjectionDiverged, the page stops opening.
        // The title shown in the body belongs to doc.setTitle, through the room.
        // A private page's title and icon are public too: only its content is encrypted.
        const renamed = await db.query(`UPDATE pages SET metadata=metadata || $2::jsonb,
          activity_edited_at=now(),activity_edited_by=$4
          WHERE id=$1 AND workspace_id=$3 AND NOT trashed AND NOT deleted RETURNING id, metadata->>'title' AS title`,
          [args.page,JSON.stringify(change),ws.id,account.user_id]);
        if (!renamed.rowCount) return denied('Page unavailable');
        const {rows:[bumped]} = await db.query('UPDATE workspaces SET revision=revision+1 WHERE id=$1 RETURNING revision',[ws.id]);
        await db.query('COMMIT');
        committed = true;
        return text({id:args.page,title:renamed.rows[0].title,...(change.icon ? {icon:change.icon} : {}),workspace:ws.slug,url:pageUrl(origin,ws.id,args.page),
          revision:Number(bumped.revision)});
      }
      if (name === 'blok_upload_image') {
        if (typeof args.dataUrl !== 'string') return denied('Image required');
        const url = await storeWorkspaceImage(db,ws.id,args.dataUrl);
        uploaded = url.slice('/files/'.length);
        await db.query('COMMIT');
        committed = true;
        // The full URL, as the editor's own upload answers it: the desktop app signs only its
        // server's /files/ URLs, so a bare path never loads in a page.
        return text({url:new URL(url,origin).href});
      }
      if (name !== 'blok_create_page') return denied('Unknown workspace tool');
      if (typeof args.title !== 'string' || !args.title || Buffer.byteLength(args.title)>4096) return denied('Invalid page title');
      // One emoji, as the sidebar shows it (a flag or a family takes several code points).
      if (args.icon !== undefined && (typeof args.icon !== 'string' || !args.icon.trim() || [...args.icon].length > 8)) return denied('Invalid icon: give one emoji');
      const icon = typeof args.icon === 'string' ? args.icon.trim() : undefined;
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
      const metadata = {id,title:args.title,parentId,position:position.rows[0].n,...(date ? {titleDate:date} : {}),...(icon ? {icon} : {})};
      // content.title is what the page body shows; metadata.title alone leaves the editor on its placeholder.
      await db.query('INSERT INTO pages(id,workspace_id,metadata,content,visibility,activity_created_at,activity_created_by) VALUES($1,$2,$3,$4,$5,now(),$6)',
        // content is format 2: its icon is a PageIcon object. A bare emoji string is dropped when the room
        // seeds the page, the round-trip check in page-document.ts fails, and the page never opens.
        [id,ws.id,metadata,{title:args.title,...(icon ? {icon:{type:'emoji',value:icon}} : {}),blocks:[]},parentId ? 'inherit' : 'workspace',account.user_id]);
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
