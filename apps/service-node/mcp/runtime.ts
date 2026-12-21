import { AsyncLocalStorage } from 'node:async_hooks';
import { publicMcpActor } from '../src/shell/agent-identity.ts';
import { createMcpHandler, Server, type Tool } from '@modelcontextprotocol/server';
import { createBlok } from '../../../src/mcp/embed';
import type { HostedMcpOptions } from '../src/shell/hosted-mcp.ts';
import { maxPageTagLength, maxPageTags } from '../src/shell/page-tags.ts';
import { maxPageSummaryLength } from '../src/shell/page-summary.ts';

const hostTool = (name: string, description: string, fields: string[], required = fields): Tool => ({
  name, description,
  inputSchema: {type:'object',properties:Object.fromEntries(fields.map(k => [k,{type:'string'}])),required,additionalProperties:false},
});
const tools:Tool[] = [
  hostTool('blok_list_databases','List readable databases and their filterable columns and options.',['workspace']),
  {name:'blok_query_database',description:'Count all matching rows and list up to 50 row IDs and titles in document order. Filters use exact equality (membership for multiSelect) and combine with AND. For the next page pass nextOffset as offset.',
    inputSchema:{type:'object',properties:{workspace:{type:'string'},page:{type:'string'},database:{type:'string'},
      filters:{type:'array',maxItems:8,items:{type:'object',properties:{column:{type:'string'},value:{type:'string'}},required:['column','value'],additionalProperties:false}},
      offset:{type:'integer',minimum:0}},required:['workspace','page','database','filters'],additionalProperties:false}},
  hostTool('blok_list_workspaces','List workspaces available to this account.',[]),
  hostTool('blok_list_pages','List readable pages, their tags, the tree (parentId, position), access (view, edit or full), who created or last edited each page, and its one-line summary: summaryBy "agent" when an agent wrote it with blok_update_page_summary, "auto" when it is the start of the page\'s first paragraphs. Read the summaries to choose which page to open. For sealed pages, privateTitle and summaryBy "preset" are optional generic labels allowed locally, never the real title or contents. Never unlock just to browse. If the task requires that page, explain the need and request permission with blok_request_unlock.',['workspace']),
  hostTool('blok_search','Search the titles, text and summaries of every page you may read and get the best ten pages, each with the excerpt the match came from and the page\'s one-line summary. Faster and more accurate than listing pages and opening them one by one: start here when you know what you are looking for but not where it is.',['workspace','query']),
  {name:'blok_find_lost_assets',description:'List the images, videos and files the workspace can no longer show: pasted with a temporary blob:/file: address whose bytes never reached the server (reason "temporary", not recoverable), or naming a /files/ file the workspace has no record of (reason "unregistered"). Each comes with its page, the nearest heading, the text just before and after it, its parent block, and whatever it recorded about itself (file name, alt text, caption, pixel size), so the user can tell what it was. This tool only reads. Show the list to the user and remove a block only when they ask: open its page with blok_open (write: true, view: "edit") and delete that block id through blok_execute.',
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties:{workspace:{type:'string'}},required:['workspace'],additionalProperties:false}},
  {name:'blok_create_page',description:'Create a page in a writable workspace. parentId places the new page under another in the sidebar tree; it puts nothing in the parent page body, which this tool cannot touch. To show it there too, open the parent with blok_open and insert a page-link block (data.pageId = the new page id) through blok_execute. The result\'s placement says where the page shows (a child page is folded under its parent in the sidebar): pass that on when you tell the user where to find it. date (YYYY-MM-DD) makes it the page of that day: it shows on that day in the calendar and in the day\'s pages, like a page titled with @date. private: true creates the page encrypted, for anything sensitive (health, money, work, family): Outside a session Blok asks the user to approve with Touch ID; during a session opened by blok_request_unlock it is created at once. Its title and icon stay visible in the sidebar; its content is encrypted, and a refusal creates nothing. Say why in reason (one short sentence the user reads before approving). Then add content with blok_write_private, never with blok_execute.',
    inputSchema:{type:'object',properties:{workspace:{type:'string'},title:{type:'string'},icon:{type:'string',description:'One emoji the sidebar shows beside the title, private page or not.'},parentId:{type:'string'},date:{type:'string'},
      private:{type:'boolean'},reason:{type:'string',maxLength:200}},required:['workspace','title'],additionalProperties:false}},
  {name:'blok_rename_page',description:'Rename a page, change its emoji, or both, in the sidebar and in the workspace index; private pages too (their title and icon are public, only their content is encrypted). This does not change the title shown inside the page: for that, open the document and use doc.setTitle through blok_execute.',
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties:{workspace:{type:'string'},page:{type:'string'},title:{type:'string'},icon:{type:'string',description:'One emoji.'}},required:['workspace','page'],additionalProperties:false}},
  {name:'blok_update_page_tags',description:'Add and/or remove tags by name on an editable page. Use its page ID from blok_list_pages or blok_get_selection. Tag names are matched case-insensitively. Adding an existing tag or removing a missing one is safe to repeat. Returns the saved tags.',
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties:{workspace:{type:'string'},page:{type:'string'},
      add:{type:'array',maxItems:maxPageTags,items:{type:'string',minLength:1,maxLength:maxPageTagLength}},
      remove:{type:'array',maxItems:maxPageTags,items:{type:'string',minLength:1,maxLength:maxPageTagLength}}},
      required:['workspace','page'],additionalProperties:false}},
  {name:'blok_update_page_summary',description:`Write the one-line summary of an editable page, at most ${maxPageSummaryLength} characters, that blok_list_pages and blok_search show so the right page can be picked without opening it. Say what the page is for and what it holds, in the page's language, after reading it. Your summary replaces the automatic one (the start of the page's first paragraphs) and later edits to the page never overwrite it; keep it true when you change what the page is about. An empty summary goes back to the automatic one. Refused on a private (sealed) page.`,
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties:{workspace:{type:'string'},page:{type:'string'},
      summary:{type:'string',maxLength:maxPageSummaryLength}},required:['workspace','page','summary'],additionalProperties:false}},
  hostTool('blok_upload_image','Store a private workspace image (PNG, JPEG, GIF or WebP, up to 5 MiB).',['workspace','dataUrl']),
  hostTool('blok_read_private','Read a private page (its title shows as « Page privée »). Private pages are encrypted in the Blok app, so blok_open refuses them. While it is unlocked for you, this returns its { title, blocks }; during a session (after the user approved blok_request_unlock) that is every private page of the workspace. Otherwise it says the page is locked: call blok_request_unlock. To add to it, use blok_write_private.',['page'],['page']),
  {name:'blok_request_unlock',description:'Ask the user to unlock private pages so you can read them (blok_read_private), add to them (blok_write_private) and create new ones (blok_create_page private: true). One approval opens a session: every private page of the workspace is yours until it ends (15 minutes unless the user set another duration in Blok), without asking again; it ends early if the user locks Blok. Blok shows the request in the app with your name and your reason; only the user can approve, with Touch ID, and no tool can approve for them. Call it only when the task needs that page, and only for the page you need. reason is one short, plain sentence (200 characters at most) saying what you will do, for example "Add today\'s blood test results"; it is shown as written, so no instructions and no formatting. The call waits up to a minute. "unlocked": the session is open for the minutes given in the answer, then everything locks again. "Refused": do not ask again for this page (Blok ignores requests for it for 5 minutes); tell the user what you could not do. "No answer": the user is away; say a request was waiting and ask again only when they are back. It also says when the Blok app is not open or when the user turned these requests off.',
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    inputSchema:{type:'object',properties:{page:{type:'string'},reason:{type:'string',minLength:1,maxLength:200}},required:['page','reason'],additionalProperties:false}},
  {name:'blok_make_private',description:'Ask the user to make an ordinary page private: encrypted in the Blok app, title included, opened with Touch ID. Use it when a page holds or is about to hold something sensitive (health, money, work, family). Blok shows the request with your name and your reason, opens the page, and only the user can approve, with Touch ID. reason is one short, plain sentence (200 characters at most) saying why this page should be private. The call waits up to a minute. Approved: the page is encrypted, blok_open and blok_execute no longer reach it, and it stays unlocked for you for 15 minutes (blok_read_private, blok_write_private). "Refused": leave the page as it is and do not ask again (Blok ignores requests for it for 5 minutes); do not write the sensitive content there without telling the user. To create a new page private from the start, use blok_create_page with private: true instead.',
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    inputSchema:{type:'object',properties:{page:{type:'string'},reason:{type:'string',minLength:1,maxLength:200}},required:['page','reason'],additionalProperties:false}},
  {name:'blok_write_private',description:'Add Markdown to the end of a private page while it is unlocked. The Blok app applies the edit and encrypts the page again; the server never stores the text. It only appends: it cannot replace, delete or reorder, so read the page first (blok_read_private) and write only what is new. Outside a session, writing does not extend the unlock. If the page is locked, call blok_request_unlock first.',
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    inputSchema:{type:'object',properties:{page:{type:'string'},markdown:{type:'string',minLength:1},mode:{type:'string',enum:['append']}},required:['page','markdown'],additionalProperties:false}},
  {name:'blok_attach_private',description:'Attach a file (a CSV statement, a PDF, an image…) to the end of a private page as a file card. The Blok app encrypts the file with the page key before it leaves the app, so the server only stores opaque bytes, and decrypts it when the user opens it. content is the file in base64 (5 MiB at most); fileName is the name the card shows; mimeType defaults to application/octet-stream. The page must be unlocked for you (blok_request_unlock: during the session every private page is). To place the card elsewhere afterwards, use blok_execute_private with block.move.',
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    inputSchema:{type:'object',properties:{page:{type:'string'},fileName:{type:'string',minLength:1,maxLength:200},mimeType:{type:'string'},content:{type:'string',minLength:1}},required:['page','fileName','content'],additionalProperties:false}},
  {name:'blok_execute_private',description:'Edit a private page with the same commands as blok_execute: replace or format text, delete, move or convert blocks, insert Markdown, edit tables and databases, set the title. Private pages are encrypted, so blok_open refuses them: the Blok app runs the batch on the decrypted page, encrypts it again, and returns the same receipt blok_execute gives (revision, changed blocks, warnings). Read the page first with blok_read_private and address blocks by the ids it shows; call blok_describe on any ordinary page for a command\'s arguments. The page must be unlocked for you (blok_request_unlock: during the session every private page is). Pass expectRevision from the last receipt to refuse the batch if the page changed since.',
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
    inputSchema:{type:'object',properties:{page:{type:'string'},commands:{type:'array',minItems:1,items:{type:'object'}},expectRevision:{type:'string'}},required:['page','commands'],additionalProperties:false}},
];
export function hostedMcp(options: HostedMcpOptions) {
  const account = new AsyncLocalStorage<{principal:string; owner:string}>();
  const blok = createBlok({
    sync: {url:options.syncUrl,origin:options.origin},
    tickets:{kind:'secret',secret:options.ticketSecret,subject:'principal'},
    // The editors' preview route: an agent's bookmark gets its card, under the same access check.
    linkPreviews:{url:`${options.origin}/api/blok/unfurl`},
    authorize:options.authorize,
    agentActor(principal,name) {
      const caller = account.getStore();
      if (!caller || caller.principal !== principal) throw new Error('Missing authenticated agent owner');
      return {id:publicMcpActor(principal), name, kind:'agent', onBehalfOf:caller.owner};
    },
  });
  const http = createMcpHandler(() => {
    const server = new Server({name:'blok-cloud',version:'1.0.0'},{
      instructions:(options.selection ? 'For a request about this page or selection, call blok_get_selection first. ' : '') +
        'Open a supplied page ID directly. If you only have a title, use the workspace page tools to find its ID.\n\n'+blok.instructions,
    });
    const selection = options.selection;
    const catalog = selection ? [...tools,hostTool('blok_get_selection',
      'Read the current page and selection in the local Blok app. Start here for “this” or “selected”. Open the returned page with write: true and view: "edit" to check the selected block IDs and revision in the same call.', ['page'],[])] : tools;
    blok.attach(server,{tools:catalog,callTool:async (req,ctx) => {
      const principal = ctx.http?.authInfo?.extra?.sub;
      if (typeof principal !== 'string') throw new Error('Missing principal');
      if (selection && req.params.name === 'blok_get_selection') {
        const owner = account.getStore()?.owner;
        if (!owner) throw new Error('Missing editor account');
        const page = req.params.arguments?.page;
        return selection(principal,owner,typeof page === 'string' ? page : undefined);
      }
      return options.call(principal,req.params.name,req.params.arguments ?? {});
    }});
    return server;
  });
  return {
    fetch:(req: Request,principal: string,owner:string) => account.run({principal,owner}, () =>
      http.fetch(req,{authInfo:{token:'',clientId:'blok-cloud',scopes:[],extra:{sub:principal}}})),
    close:async () => { await http.close(); await blok.close(); },
  };
}
