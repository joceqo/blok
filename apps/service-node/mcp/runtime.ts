import { AsyncLocalStorage } from 'node:async_hooks';
import { publicMcpActor } from '../src/shell/agent-identity.ts';
import { createMcpHandler, Server, type Tool } from '@modelcontextprotocol/server';
import { createBlok } from '../../../src/mcp/embed';
import type { HostedMcpOptions } from '../src/shell/hosted-mcp.ts';
import { maxPageTagLength, maxPageTags } from '../src/shell/page-tags.ts';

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
  hostTool('blok_list_pages','List readable pages, their tags, the tree (parentId, position), access (view, edit or full), and who created or last edited each page.',['workspace']),
  hostTool('blok_search','Search the workspace and get the best ten pages with the excerpt each match came from. Faster and more accurate than listing pages and opening them one by one: start here when you know what you are looking for but not where it is.',['workspace','query']),
  {name:'blok_find_lost_assets',description:'List the images, videos and files the workspace can no longer show: pasted with a temporary blob:/file: address whose bytes never reached the server (reason "temporary", not recoverable), or naming a /files/ file the workspace has no record of (reason "unregistered"). Each comes with its page, the nearest heading, the text just before and after it, its parent block, and whatever it recorded about itself (file name, alt text, caption, pixel size), so the user can tell what it was. This tool only reads. Show the list to the user and remove a block only when they ask: open its page with blok_open (write: true, view: "edit") and delete that block id through blok_execute.',
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties:{workspace:{type:'string'}},required:['workspace'],additionalProperties:false}},
  hostTool('blok_create_page','Create a page in a writable workspace. parentId places the new page under another in the sidebar tree; it puts nothing in the parent page body, which this tool cannot touch. To show it there too, open the parent with blok_open and insert a page-link block (data.pageId = the new page id) through blok_execute. The result\'s placement says where the page shows (a child page is folded under its parent in the sidebar): pass that on when you tell the user where to find it. date (YYYY-MM-DD) makes it the page of that day: it shows on that day in the calendar and in the day\'s pages, like a page titled with @date.',['workspace','title','parentId','date'],['workspace','title']),
  hostTool('blok_rename_page','Rename a page in the sidebar and in the workspace index. This does not change the title shown inside the page: for that, open the document and use doc.setTitle through blok_execute.',['workspace','page','title']),
  {name:'blok_update_page_tags',description:'Add and/or remove tags by name on an editable page. Use its page ID from blok_list_pages or blok_get_selection. Tag names are matched case-insensitively. Adding an existing tag or removing a missing one is safe to repeat. Returns the saved tags.',
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties:{workspace:{type:'string'},page:{type:'string'},
      add:{type:'array',maxItems:maxPageTags,items:{type:'string',minLength:1,maxLength:maxPageTagLength}},
      remove:{type:'array',maxItems:maxPageTags,items:{type:'string',minLength:1,maxLength:maxPageTagLength}}},
      required:['workspace','page'],additionalProperties:false}},
  hostTool('blok_upload_image','Store a private workspace image (PNG, JPEG, GIF or WebP, up to 5 MiB).',['workspace','dataUrl']),
  hostTool('blok_read_private','Read a private page (its title shows as « Page privée »). Private pages are encrypted in the Blok app, so blok_open refuses them. While the user keeps one unlocked in the app (15 minutes at most), this returns its { title, blocks }; otherwise it says the page is locked: ask the user to unlock it in Blok. It cannot write.',['page'],['page']),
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
