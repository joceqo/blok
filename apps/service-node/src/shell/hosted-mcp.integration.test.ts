import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {Hono} from 'hono';
import {EditorSelections,editorSelectionRoutes} from './editor-selection.ts';
import {createHostedMcp} from './hosted-mcp.ts';
import {hashSecret} from '../auth/codes.ts';
import {seedUpdate} from '../../../../packages/server/node/src/collab/room/page-document.ts';

// The media service is not running in this suite: storing an image answers the path it would.
vi.mock('./workspace-media.ts', async (original) => ({
  ...(await original<typeof import('./workspace-media.ts')>()),
  storeWorkspaceImage: vi.fn(async () => '/files/'+'a'.repeat(32)+'.png'),
}));

const url=process.env.SHELL_TEST_DATABASE_URL;
describe.skipIf(!url)('hosted MCP workspace tools',()=>{
  const schema='hostedmcp_'+randomUUID().replaceAll('-','');
  const admin=new pg.Pool({connectionString:url}), pool=new pg.Pool({connectionString:url,options:'-csearch_path='+schema});
  const app=new Hono().route('/mcp',createHostedMcp(pool));
  const rpc=async(method:string,params:object,server=app)=>{
    const res=await server.request('/mcp',{method:'POST',headers:{authorization:'Bearer robot','content-type':'application/json',accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    const text=await res.text();expect(res.status).toBe(200);
    return JSON.parse(text.split('\n').find(s=>s.startsWith('data: '))?.slice(6) ?? text).result;
  };
  const callTool=(name:string,args:Record<string,unknown>)=>rpc('tools/call',{name,arguments:args});
  const payload=async(name:string,args:Record<string,unknown>)=>{
    const result=await callTool(name,args);
    expect(result.isError,result.content[0].text).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };
  beforeAll(async()=>{
    vi.stubEnv('PUBLIC_URL','http://127.0.0.1:17777');vi.stubEnv('TICKET_SECRET','a'.repeat(40));
    await admin.query('CREATE SCHEMA '+schema);
    await pool.query(await readFile(new URL('../../../service/schema.sql',import.meta.url),'utf8'));
    await pool.query("INSERT INTO workspaces(id,slug,name) VALUES('w','demo','Demo')");
    await pool.query("INSERT INTO users(id,email) VALUES('author','author@test')");
    await pool.query("INSERT INTO memberships VALUES('w','author','member')");
    await pool.query("INSERT INTO mcp_tokens(id,user_id,label,expires_at) VALUES($1,'author','test',now()+interval '1 hour')",[hashSecret('robot')]);
  });
  beforeEach(async()=>{await pool.query('DELETE FROM page_shares');await pool.query('DELETE FROM pages');});
  afterAll(async()=>{vi.unstubAllEnvs();await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();});

  // blok_list_workspaces answers with an id first and a url built from that id,
  // so an agent passes the id back. Taking only the slug refused it as
  // "Workspace unavailable" — the account HAS the workspace, and nothing said
  // which of the two names the tool wanted.
  it('takes a workspace by the id it just listed, as well as by slug', async () => {
    const listed=await payload('blok_list_workspaces',{});
    const space=listed.workspaces[0];
    expect(space.id).toBe('w');

    const byId=await payload('blok_create_page',{workspace:space.id,title:'Par identifiant'});
    expect(byId.id).toBeTruthy();

    const bySlug=await payload('blok_create_page',{workspace:space.slug,title:'Par slug'});
    expect(bySlug.id).toBeTruthy();
  });

  it('dates a page for a calendar day, and refuses a day that does not exist', async () => {
    const dated=await payload('blok_create_page',{workspace:'demo',title:'À tester le 12 décembre',date:'2026-12-12'});
    const {rows:[page]}=await pool.query("SELECT metadata->>'titleDate' AS day FROM pages WHERE id=$1",[dated.id]);
    expect(page.day).toBe('2026-12-12');

    expect((await callTool('blok_create_page',{workspace:'demo',title:'Non',date:'2026-02-30'})).isError).toBe(true);
    expect((await callTool('blok_create_page',{workspace:'demo',title:'Non',date:'demain'})).isError).toBe(true);
  });

  it('creates a page with an icon that the collaboration room can open', async () => {
    // A bare emoji string in content failed the room's format-2 round-trip check: the page never opened.
    const created=await payload('blok_create_page',{workspace:'demo',title:'Carnet des appels',icon:'📞'});
    const {rows:[page]}=await pool.query('SELECT content FROM pages WHERE id=$1',[created.id]);
    expect(() => seedUpdate(page.content)).not.toThrow();
    expect(page.content.icon).toEqual({type:'emoji',value:'📞'});
  });

  it('answers an uploaded image with its full URL on this server', async () => {
    // A bare "/files/…" path is not this server's origin to the desktop app, which signs only
    // its own server's /files/ URLs: an agent's image never loaded ("Le lien ne répond pas").
    const image=await payload('blok_upload_image',{workspace:'demo',dataUrl:'data:image/png;base64,iVBORw0KGgo='});
    expect(image.url).toBe('http://127.0.0.1:17777/files/'+'a'.repeat(32)+'.png');
  });

  it('still refuses a workspace the account is not a member of', async () => {
    const result=await callTool('blok_create_page',{workspace:'nowhere',title:'Non'});
    expect(result.isError).toBe(true);
  });

  it('reads a selection across the embedded editor channel and a real MCP tools/call', async () => {
    const editors = new EditorSelections();
    const embedded = new Hono().route('/mcp',createHostedMcp(pool,editors));
    const routes = new Hono().route('/api/workspaces/:slug/editor-selection',editorSelectionRoutes(pool,editors));
    expect((await rpc('tools/list',{})).tools.map((t:{name:string})=>t.name)).not.toContain('blok_get_selection');
    expect((await rpc('tools/list',{},embedded)).tools.map((t:{name:string})=>t.name)).toContain('blok_get_selection');
    const page = await payload('blok_create_page',{workspace:'demo',title:'Selection'});
    await pool.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,'author',now()+interval '1 hour')",[hashSecret('desktop')]);
    const path = '/api/workspaces/demo/editor-selection/'+page.id;
    const headers = {Authorization:'Bearer desktop','Content-Type':'application/json'};
    const channel = await routes.request(path,{headers});
    expect(channel.status).toBe(200);
    const reader = channel.body!.getReader();
    try {
      await reader.read();
      const call = rpc('tools/call',{name:'blok_get_selection',arguments:{}},embedded);
      const line = new TextDecoder().decode((await reader.read()).value);
      const id = /data: ([-a-f0-9]+)/.exec(line)![1];
      const selection = {kind:'text',blockIds:['paragraph'],text:'Second occurrence',stateVector:[0]};
      const answer = await routes.request(path,{method:'POST',headers,body:JSON.stringify({id,selection})});
      expect(answer.status).toBe(204);
      const reply = await call;
      expect(JSON.parse(reply.content[0].text)).toEqual({workspace:'demo',page:page.id,selection});
    } finally { await reader.cancel(); }
  });

  it('gives every named page the URL that opens it, so the caller never rebuilds one',async()=>{
    // Without this an agent ends on "it is written" and cannot say where: the slug it gets back
    // is not what the URL takes, and the port lives nowhere in the protocol.
    const created=await payload('blok_create_page',{workspace:'demo',title:'Ou est-ce'});
    expect(created.url).toBe('http://127.0.0.1:17777/?page='+created.id+'&workspace=w');
    const renamed=await payload('blok_rename_page',{workspace:'demo',page:created.id,title:'La meme page'});
    expect(renamed.url).toBe(created.url);
    const listed=await payload('blok_list_pages',{workspace:'demo'});
    expect(listed.pages.find((p:{id:string})=>p.id===created.id).url).toBe(created.url);
    const spaces=await payload('blok_list_workspaces',{});
    expect(spaces.workspaces.find((w:{slug:string})=>w.slug==='demo').url).toBe('http://127.0.0.1:17777/?workspace=w');
  });

  it('says where a new page shows in the sidebar, so the agent can tell the user where to look',async()=>{
    // A child page sits folded under its parent in the sidebar. An agent that only says
    // "filed under X" sends the user looking for it among the top-level pages, where it is not.
    const root=await payload('blok_create_page',{workspace:'demo',title:'Racine'});
    expect(root.placement).toEqual({parent:null,inParentBody:false,
      sidebar:'At the top level of the sidebar, with no parent page.'});

    const child=await payload('blok_create_page',{workspace:'demo',title:'Enfant',parentId:root.id});
    expect(child.placement).toEqual({parent:{id:root.id,title:'Racine',url:root.url},inParentBody:false,
      sidebar:'Folded under its parent page "Racine": the user must expand "Racine" in the sidebar to see it. '+
        'Nothing links to it from the parent page body; insert a page-link block there if it should show in the page.'});
  });

  it('writes the title into the stored document, not only into the index metadata',async()=>{
    const created=await payload('blok_create_page',{workspace:'demo',title:'Spec API'});
    const {rows:[page]}=await pool.query('SELECT metadata,content FROM pages WHERE id=$1',[created.id]);
    expect(page.metadata.title).toBe('Spec API');
    // The page body reads its heading from content.title; without it the editor shows its placeholder.
    expect(page.content).toEqual({title:'Spec API',blocks:[]});
  });

  it('updates page tags atomically, safely on repeat, and lists the saved tags', async () => {
    const tools = (await rpc('tools/list', {})).tools.map((tool: {name: string}) => tool.name);
    expect(tools).toContain('blok_update_page_tags');
    const page = await payload('blok_create_page', {workspace:'demo', title:'Tags'});
    const args = {workspace:'w', page:page.id};
    const change = (patch: Record<string, unknown>) => payload('blok_update_page_tags', {...args, ...patch});
    expect(await change({add:[' Projet ', 'PROJET', 'Équipe']})).toMatchObject({id:page.id, tags:['Projet', 'Équipe'], changed:true});
    await Promise.all([change({add:['Éditorial']}), change({add:['Archive']})]);
    const saved = await change({add:['A relire'], remove:['pRoJeT', 'Manquant']});
    expect([...saved.tags].sort()).toEqual(['A relire', 'Archive', 'Éditorial', 'Équipe'].sort());
    expect(await change({add:['a relire'], remove:['projet']})).toMatchObject({tags:saved.tags, changed:false, revision:saved.revision});
    expect((await callTool('blok_update_page_tags', {...args, add:['Propriété'], remove:['propriété']})).isError).toBe(true);

    const listed = await payload('blok_list_pages', {workspace:'demo'});
    expect(listed.pages.find((entry: {id:string}) => entry.id === page.id)?.tags).toEqual(saved.tags);
    const {rows:[stored]} = await pool.query('SELECT metadata,content FROM pages WHERE id=$1', [page.id]);
    expect(stored.metadata.tags).toEqual(saved.tags);
    expect(stored.content).toEqual({title:'Tags', blocks:[]});
  });

  it('keeps page tags private and refuses mutation on read-only or trashed pages', async () => {
    const metadata = (id: string) => ({id, title:id, parentId:null, tags:['Confidentiel']});
    await pool.query(`INSERT INTO pages(id,workspace_id,metadata,visibility,trashed)
      VALUES ('tag-private','w',$1,'private',false), ('tag-readonly','w',$2,'private',false),
             ('tag-trashed','w',$3,'workspace',true)`,
      [metadata('tag-private'), metadata('tag-readonly'), metadata('tag-trashed')]);
    await pool.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('tag-readonly','author','view','author')");
    for (const page of ['tag-private', 'tag-readonly', 'tag-trashed']) {
      expect((await callTool('blok_update_page_tags', {workspace:'demo', page, remove:['Confidentiel']})).isError).toBe(true);
    }
    const listed = await payload('blok_list_pages', {workspace:'demo'});
    expect(listed.pages).toEqual([expect.objectContaining({id:'tag-readonly', tags:['Confidentiel'], access:'view'})]);
  });

  it('renames a page in the index and in the stored document, and refuses a page outside the workspace',async()=>{
    const created=await payload('blok_create_page',{workspace:'demo',title:'Brouillon'});
    await pool.query("UPDATE pages SET content=jsonb_set(content,'{blocks}','[{\"id\":\"b\",\"type\":\"paragraph\"}]') WHERE id=$1",[created.id]);
    const renamed=await payload('blok_rename_page',{workspace:'demo',page:created.id,title:'Spec facturation'});
    expect(renamed.title).toBe('Spec facturation');
    const {rows:[page]}=await pool.query('SELECT metadata,content FROM pages WHERE id=$1',[created.id]);
    expect(page.metadata.title).toBe('Spec facturation');
    // content is the journal's projection, not a column to edit. Writing it here changes the
    // fingerprint the room checks on open (page-storage.ts), and the room then refuses to load
    // the document at all — ProjectionDiverged, the page stops opening. Leave it alone; the body
    // title is doc.setTitle's job, through the room.
    expect(page.content).toEqual({title:'Brouillon',blocks:[{id:'b',type:'paragraph'}]});
    expect((await callTool('blok_rename_page',{workspace:'demo',page:'absent',title:'X'})).isError).toBe(true);
    expect((await callTool('blok_rename_page',{workspace:'demo',page:created.id,title:''})).isError).toBe(true);
  });

  it('searches the workspace with the product ranking and cites the block a match came from',async()=>{
    const created=await payload('blok_create_page',{workspace:'demo',title:'Facturation'});
    await pool.query(`UPDATE pages SET content=jsonb_set(content,'{blocks}',$2::jsonb) WHERE id=$1`,
      [created.id,JSON.stringify([{id:'intro',type:'paragraph',data:{text:'La relance des impayés part à J+30.'}}])]);
    const found=await payload('blok_search',{workspace:'demo',query:'relance impayés'});
    expect(found.sources.map((s:{id:string})=>s.id)).toEqual([created.id]);
    expect(found.sources[0].blockId).toBe('intro');
    expect(found.sources[0].excerpt).toContain('relance');
    // A private page the account cannot read never reaches the agent.
    await pool.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES('secret','w',$1,$2,'private')",
      [{title:'Secret'},{title:'Secret',blocks:[{id:'s',type:'paragraph',data:{text:'La relance des impayés secrète.'}}]}]);
    expect((await payload('blok_search',{workspace:'demo',query:'relance impayés'})).sources.map((s:{id:string})=>s.id)).toEqual([created.id]);
    expect((await callTool('blok_search',{workspace:'demo',query:'   '})).isError).toBe(true);
  });

  // An agent picking among hundreds of pages by title alone opens them at random. Each page says
  // what it is in one line: the agent's own words when one wrote them, its opening otherwise.
  describe('one-line page summaries', () => {
    const withText = async (title: string, text: string) => {
      const created = await payload('blok_create_page', {workspace:'demo', title});
      await pool.query(`UPDATE pages SET content=jsonb_set(content,'{blocks}',$2::jsonb) WHERE id=$1`,
        [created.id, JSON.stringify([{id:'p', type:'paragraph', data:{text}}])]);
      return created.id as string;
    };
    const listedRow = async (id: string) =>
      (await payload('blok_list_pages', {workspace:'demo'})).pages.find((page: {id: string}) => page.id === id);

    it('lists the opening of a page as its summary until an agent writes one', async () => {
      const id = await withText('Facturation', 'Les factures partent le 5 du mois.');

      const row = await listedRow(id);

      expect(row).toMatchObject({summary:'Les factures partent le 5 du mois.', summaryBy:'auto'});
      expect(row).not.toHaveProperty('excerpt');
    });

    it('keeps the summary an agent wrote through later edits, and goes back to the opening when cleared', async () => {
      expect((await rpc('tools/list', {})).tools.map((tool: {name: string}) => tool.name)).toContain('blok_update_page_summary');
      const id = await withText('Facturation', 'Les factures partent le 5 du mois.');

      const written = await payload('blok_update_page_summary',
        {workspace:'demo', page:id, summary:'  Procédure de\n relance   des impayés  '});
      expect(written).toMatchObject({id, summary:'Procédure de relance des impayés', summaryBy:'agent'});
      await pool.query(`UPDATE pages SET content=jsonb_set(content,'{blocks}',$2::jsonb) WHERE id=$1`,
        [id, JSON.stringify([{id:'p', type:'paragraph', data:{text:'Tout autre chose.'}}])]);
      expect(await listedRow(id)).toMatchObject({summary:'Procédure de relance des impayés', summaryBy:'agent'});

      expect(await payload('blok_update_page_summary', {workspace:'demo', page:id, summary:''}))
        .toMatchObject({summary:'Tout autre chose.', summaryBy:'auto'});
      expect(await listedRow(id)).toMatchObject({summary:'Tout autre chose.', summaryBy:'auto'});
    });

    it('refuses a summary longer than one line of 160 characters', async () => {
      const id = await withText('Long', 'Texte.');

      expect((await callTool('blok_update_page_summary', {workspace:'demo', page:id, summary:'x'.repeat(161)})).isError).toBe(true);
      expect(await listedRow(id)).toMatchObject({summaryBy:'auto'});
    });

    it('refuses a page it may only read, and a sealed page whose summary would leak it', async () => {
      await pool.query(`INSERT INTO pages(id,workspace_id,metadata,content,visibility)
        VALUES ('lecture','w','{"id":"lecture","title":"Lecture"}','{"title":"Lecture","blocks":[]}','private'),
               ('scellee','w','{"id":"scellee","title":"Page privée","sealed":true}',
                '{"sealed":{"v":1,"alg":"AES-256-GCM","iv":"a","ct":"b"}}','workspace')`);
      await pool.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('lecture','author','view','author')");

      for (const page of ['lecture', 'scellee', 'absente']) {
        expect((await callTool('blok_update_page_summary', {workspace:'demo', page, summary:'Santé'})).isError).toBe(true);
      }
      const {rows} = await pool.query("SELECT metadata FROM pages WHERE id IN ('lecture','scellee')");
      for (const {metadata} of rows) expect(metadata).not.toHaveProperty('summary');
    });

    it('finds a page by the words of its summary, and shows each hit with its summary', async () => {
      const id = await withText('Fournisseurs', 'Liste tenue à jour chaque trimestre.');
      await payload('blok_update_page_summary', {workspace:'demo', page:id, summary:'Tarifs négociés avec les imprimeurs'});

      const found = await payload('blok_search', {workspace:'demo', query:'tarifs imprimeurs'});

      expect(found.sources.map((source: {id: string}) => source.id)).toEqual([id]);
      expect(found.sources[0]).toMatchObject({summary:'Tarifs négociés avec les imprimeurs', summaryBy:'agent'});
    });
  });

  it('lists the media a page can no longer show, with what surrounded them and the link to the page',async()=>{
    const created=await payload('blok_create_page',{workspace:'demo',title:'workvivo'});
    await pool.query(`UPDATE pages SET content=jsonb_set(content,'{blocks}',$2::jsonb) WHERE id=$1`,
      [created.id,JSON.stringify([
        {id:'h',type:'header',data:{level:3,text:'Pulse Surveys'}},
        {id:'lost',type:'image',data:{url:'blob:tauri://localhost/2c60',fileName:'image.png',naturalWidth:2950,naturalHeight:1570}},
      ])]);
    const tools=(await rpc('tools/list',{})).tools.map((t:{name:string})=>t.name);
    expect(tools).toContain('blok_find_lost_assets');
    const found=await payload('blok_find_lost_assets',{workspace:'demo'});
    expect(found.lost).toEqual([{pageId:created.id,pageTitle:'workvivo',blockId:'lost',type:'image',reason:'temporary',
      url:'blob:tauri://localhost/2c60',fileName:'image.png',size:'2950×1570',section:'Pulse Surveys',
      pageUrl:`http://127.0.0.1:17777/?page=${created.id}&workspace=w`}]);
  });

  it('names the Origin header as the reason it refused, instead of blaming the token',async()=>{
    const refused=await app.request('/mcp',{method:'POST',headers:{authorization:'Bearer robot','content-type':'application/json',
      accept:'application/json, text/event-stream',origin:'https://example.test'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toMatch(/Origin/);
  });

  it('lists only pages the account may read, and says what it may do with each',async()=>{
    const mine=await payload('blok_create_page',{workspace:'demo',title:'À moi'});
    // Someone else's private page, and a child of it: neither is this account's to see.
    await pool.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES('theirs','w',$1,$2,'private')",
      [{title:'La leur'},{title:'La leur',blocks:[]}]);
    await pool.query("INSERT INTO pages(id,workspace_id,metadata,content,visibility) VALUES('under','w',$1,$2,'inherit')",
      [{title:'Sous la leur',parentId:'theirs'},{title:'Sous la leur',blocks:[]}]);
    const listed=await payload('blok_list_pages',{workspace:'demo'});
    const ids=listed.pages.map((page:{id:string})=>page.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain('theirs');
    expect(ids).not.toContain('under');
    // What the agent may do, and who made the page: without them it writes blind and cannot
    // answer "the pages I created this week".
    const row=listed.pages.find((page:{id:string})=>page.id===mine.id);
    expect(row.access).toBe('full');
    expect(row.createdBy).toBe('author@test');
    expect(Date.parse(row.createdAt)).toBeGreaterThan(0);
  });
});
