import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShellApp } from './app.ts';

const url = process.env.SHELL_TEST_DATABASE_URL;
describe.skipIf(!url)('shared calendar on PostgreSQL', () => {
  const schema = 'calendar_' + randomUUID().replaceAll('-', '');
  const owner = new pg.Pool({connectionString: url});
  const db = new pg.Pool({connectionString: url, options: '-csearch_path=' + schema});
  const app = createShellApp(db, 'k'.repeat(32), new Set());
  const range = '?from=2026-03-22T23:00:00Z&to=2026-03-29T22:00:00Z&fromDate=2026-03-23&toDate=2026-03-30';
  const make = () => ({id:randomUUID(), title:'Point équipe', allDay:false, start:'2026-03-29T21:00:00.000Z', end:'2026-03-29T22:00:00.000Z', pageId:null as string | null, revision:0});
  const call = (user: string, method: string, path: string, body?: unknown, space = 'alpha') => app.request('/api/workspaces/' + space + '/calendar' + path,
    {method, headers:{Authorization:'Bearer '+user}, body: body ? JSON.stringify(body) : undefined});
  const list = async (user: string) => {
    const res = await call(user, 'GET', range);
    expect(res.status).toBe(200);
    return (await res.json()).events as Array<ReturnType<typeof make>>;
  };
  let sql = '';
  beforeAll(async () => {
    await owner.query('CREATE SCHEMA ' + schema);
    sql = await readFile(process.env.SHELL_TEST_SCHEMA_PATH ?? new URL('../../../service/schema.sql', import.meta.url), 'utf8');
    await db.query(sql);
    await db.query(sql);
    await db.query(`INSERT INTO users(id,email) SELECT id,id||'@example.test' FROM unnest(ARRAY['owner','member','viewer','outside']) id;
      INSERT INTO workspaces(id,slug,name) VALUES('a','alpha','Alpha'),('b','beta','Beta');
      INSERT INTO memberships VALUES ('a','owner','admin'),('a','viewer','viewer'),('a','member','member'),('b','outside','admin');
      INSERT INTO pages(id,workspace_id,metadata,visibility) VALUES('parent','a','{}','private'),('child','a','{"parentId":"parent"}','inherit'),('alien','b','{}','workspace');
      INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('parent','owner','full','owner');`);
    for (const id of ['owner','member','viewer','outside']) await db.query(
      "INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [createHash('sha256').update(id).digest('hex'),id]);
  });
  afterAll(async () => {
    await db.end();
    try { await owner.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); } finally { await owner.end(); }
  });

  it('synchronizes personal workspace choices across clients with read-only memberships and partial writes', async () => {
    await db.query("INSERT INTO workspaces(id,slug,name) VALUES('studio','studio','Studio'); INSERT INTO memberships VALUES('studio','viewer','viewer'),('studio','owner','admin')");
    const get = async (token: string) => (await (await app.request('/api/session', {headers:{Authorization:'Bearer '+token}})).json()).calendarWorkspaces;
    const patch = (user: string, body: object) => call(user,'PATCH','/preferences', {accountId:user,...body}, 'studio');
    expect(await get('viewer')).toEqual([]);
    const writes = await Promise.all([patch('viewer',{connected:true}),patch('viewer',{visible:false})]);
    expect(writes.map(r=>r.status)).toEqual([200,200]);
    expect((await patch('viewer',{connected:true})).status).toBe(200);
    expect(await get('viewer')).toEqual([{id:'studio',connected:true,visible:false}]);
    expect(await get('owner')).toEqual([]);
    expect((await patch('owner',{accountId:'viewer',visible:true})).status).toBe(403);
    expect((await patch('outside',{connected:true})).status).toBe(403);
    expect((await patch('expired',{connected:true})).status).toBe(401);
    expect((await patch('viewer',{visible:'yes'})).status).toBe(400);
    expect((await patch('viewer',{connected:false,visible:true})).status).toBe(200);
    expect(await get('viewer')).toEqual([{id:'studio',connected:false,visible:true}]);
    await db.query("DELETE FROM memberships WHERE workspace_id='studio' AND user_id='viewer'");
    expect(await get('viewer')).toEqual([]);
  });

  it('shares events, prevents lost updates and cross-workspace mutations, and respects floating-day boundaries', async () => {
    const e = make(), write = (event: typeof e) => call('member','PUT','/'+event.id,event);
    const created = await write(e);
    expect(await created.json()).toEqual({event:{...e,revision:1}});
    expect(await list('viewer')).toContainEqual({...e,revision:1,readOnly:true});
    const results = await Promise.all(['A','B'].map(title => write({...e,title,revision:1})));
    expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    expect((await call('member','DELETE','/'+e.id+'?revision=1')).status).toBe(409);
    expect((await call('outside','DELETE','/'+e.id+'?revision=2',undefined,'beta')).status).toBe(404);
    expect((await call('viewer','DELETE','/'+e.id+'?revision=2')).status).toBe(403);
    expect((await call('member','DELETE','/'+e.id+'?revision=2')).status).toBe(200);
    expect((await write({...e, revision:2})).status).toBe(404);
    const before = {...make(),allDay:true,start:'2026-03-22',end:'2026-03-23'};
    const inside = {...make(),allDay:true,start:'2026-03-29',end:'2026-03-30'};
    const after = {...make(),start:'2026-03-29T22:00:00Z',end:'2026-03-29T23:00:00Z'};
    for (const item of [before,inside,after]) expect((await write(item)).status).toBe(200);
    const events = await list('member');
    expect(events).toContainEqual({...inside,revision:1});
    expect(events.map(item=>item.id)).not.toContain(before.id);
    expect(events.map(item=>item.id)).not.toContain(after.id);
    expect((await call('outside','GET',range)).status).toBe(403);
  });

  it('gives the organizer sole ownership of the event, leaving a guest an answer or a proposal', async () => {
    const event = {...make(), participantIds:['owner','member']};
    const path = '/' + event.id;
    expect((await call('member','PUT',path,event)).status).toBe(200);
    const saved = {...event, revision:1};
    for (const change of [
      {start:'2026-03-29T20:30:00Z'}, {end:'2026-03-29T22:30:00Z'},
      {allDay:true,start:'2026-03-29',end:'2026-03-30'},
      {title:'Ordre du jour'}, {pageId:'parent'}, {participantIds:['owner','viewer']},
    ]) {
      expect((await call('owner','PUT',path,{...saved,...change})).status).toBe(403);
    }
    expect((await call('owner','DELETE',path+'?revision=1')).status).toBe(403);
    expect((await list('owner')).find(item => item.id === event.id)).toMatchObject({revision:1,readOnly:true});
    // Ce qu'un invité garde : sa réponse, et une proposition de créneau.
    expect((await call('owner','PUT','/events/'+event.id+'/response',{response:'accepted'})).status).toBe(200);
    expect((await call('owner','PUT',path+'/proposals',{revision:1,start:'2026-03-29T18:00:00.000Z'})).status).toBe(200);
    // L'organisateur écrit tout, et lui seul.
    expect((await call('member','PUT',path,{...saved,title:'Ordre du jour'})).status).toBe(200);
    expect((await call('member','PUT',path,{...saved,revision:2,end:'2026-03-29T22:30:00Z'})).status).toBe(200);
    expect((await call('member','DELETE',path+'?revision=3')).status).toBe(200);
  });

  it('hands an event with no surviving organizer back to an administrator', async () => {
    const event = make();
    expect((await call('member','PUT','/'+event.id,event)).status).toBe(200);
    await db.query('UPDATE workspace_calendar_events SET organizer_id=NULL WHERE id=$1', [event.id]);
    // Un événement sans organisateur ne doit pas se figer, et l'écrire ne l'approprie pas.
    expect((await call('owner','PUT','/'+event.id,{...event,revision:1,title:'Repris'})).status).toBe(200);
    expect((await list('owner')).find(item => item.id === event.id)?.readOnly).toBeUndefined();
    await db.query('DELETE FROM schema_migrations WHERE version=32');
    await db.query(sql);
    const {rows:[row]} = await db.query<{organizer_id:string | null}>(
      'SELECT organizer_id FROM workspace_calendar_events WHERE id=$1', [event.id]);
    expect(row.organizer_id).toBe('owner');
    expect((await call('member','PUT','/'+event.id,{...event,revision:2,title:'Encore'})).status).toBe(403);
    expect((await call('owner','DELETE','/'+event.id+'?revision=2')).status).toBe(200);
  });

  it('lets an invited viewer suggest a time and only the organizer decide it', async () => {
    const event = {...make(), participantIds:['viewer']};
    const path = '/' + event.id;
    await call('owner','PUT',path,event);
    const proposedStart = '2026-03-29T18:00:00.000Z';
    const propose = (user:string, start = proposedStart) => call(user,'PUT',path+'/proposals',{revision:1,start});
    const inbox = async (user:string) => (await (await app.request('/api/workspaces/alpha/notifications',
      {headers:{Authorization:'Bearer '+user}})).json()).notifications;
    const pending = async () => (await inbox('owner')).filter((item:{type:string}) => item.type === 'calendar_proposal');
    const decide = (user:string,id:string,decision:string) => call(user,'POST',path+'/proposals/'+id,{decision});
    expect((await propose('member')).status).toBe(404);
    expect((await propose('viewer')).status).toBe(200);
    expect((await propose('viewer')).status).toBe(200);
    const [first] = await pending();
    expect(await pending()).toHaveLength(1);
    expect(first).toMatchObject({eventTitle:event.title,proposedStart});
    expect((await list('viewer')).find(item=>item.id===event.id)).toMatchObject({start:event.start,revision:1,proposedStart});
    expect((await decide('member',first.id,'accept')).status).toBe(404);
    expect((await decide('owner',first.id,'decline')).status).toBe(200);
    expect((await inbox('viewer')).some((n:{type:string})=>n.type==='calendar_proposal_declined')).toBe(true);
    await propose('viewer');
    const [old] = await pending();
    const later = '2026-03-29T19:00:00.000Z';
    await propose('viewer',later);
    expect((await decide('owner',old.id,'accept')).status).toBe(404);
    const [proposal] = await pending();
    expect((await decide('owner',proposal.id,'accept')).status).toBe(200);
    expect((await list('viewer')).find(item=>item.id===event.id)).toMatchObject({start:later,end:'2026-03-29T20:00:00.000Z',revision:2});
    expect(await pending()).toHaveLength(0);
    expect((await inbox('viewer')).some((n:{type:string})=>n.type==='calendar_proposal_accepted')).toBe(true);
    await call('owner','DELETE',path+'?revision=2');
  });

  it('expires suggestions after a move or a revoked invitation and preserves all-day duration', async () => {
    const event = {...make(),allDay:true,start:'2026-03-26',end:'2026-03-28',participantIds:['member']};
    const path = '/' + event.id;
    const save = (patch:Partial<typeof event>) => call('owner','PUT',path,{...event,...patch});
    const propose = (revision:number) => call('member','PUT',path+'/proposals',{revision,start:'2026-03-29'});
    const pending = async () => (await db.query('SELECT id FROM workspace_notifications WHERE proposal_event_id=$1',[event.id])).rows;
    const accept = (id:string) => call('owner','POST',path+'/proposals/'+id,{decision:'accept'});
    expect((await save({})).status).toBe(200);
    expect((await propose(1)).status).toBe(200);
    const [beforeMove] = await pending();
    expect((await save({start:'2026-03-25',end:'2026-03-27',revision:1})).status).toBe(200);
    expect((await accept(beforeMove.id)).status).toBe(404);
    expect((await propose(1)).status).toBe(409);
    expect((await propose(2)).status).toBe(200);
    const [beforeRemoval] = await pending();
    expect((await save({start:'2026-03-25',end:'2026-03-27',revision:2,participantIds:[]})).status).toBe(200);
    expect((await accept(beforeRemoval.id)).status).toBe(404);
    expect((await propose(3)).status).toBe(404);
    expect((await save({revision:3})).status).toBe(200);
    expect((await propose(4)).status).toBe(200);
    const [valid] = await pending();
    expect((await accept(valid.id)).status).toBe(200);
    const {rows:[saved]} = await db.query('SELECT starts_at,ends_at,all_day,revision FROM workspace_calendar_events WHERE id=$1',[event.id]);
    expect(saved).toMatchObject({starts_at:new Date('2026-03-29'),ends_at:new Date('2026-03-31'),all_day:true,revision:5});
    await call('owner','DELETE',path+'?revision=5');
  });

  it('preserves the invitation when the linked page is inaccessible, revoked or purged', async () => {
    await db.query("INSERT INTO pages(id,workspace_id,metadata,visibility) VALUES('attachment','a','{}','private')");
    await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('attachment','owner','full','owner')");
    const event = {...make(),pageId:'attachment',participantIds:['member']};
    const inbox = async () => (await (await app.request('/api/workspaces/alpha/notifications',
      {headers:{Authorization:'Bearer member'}})).json()).notifications;
    expect((await call('owner','PUT','/'+event.id,event)).status).toBe(200);
    const notifications = await inbox();
    expect(notifications).toMatchObject([{type:'calendar_invitation',eventTitle:event.title}]);
    expect(notifications[0]).not.toHaveProperty('pageId');
    const invited = async () => (await list('member')).find(item => item.id === event.id);
    expect(await invited()).toMatchObject({pageId:null,readOnly:true});
    await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('attachment','member','view','owner')");
    expect(await invited()).toMatchObject({pageId:'attachment'});
    await db.query("DELETE FROM page_shares WHERE user_id='member' AND page_id='attachment'");
    expect(await inbox()).toEqual(notifications);
    expect(await invited()).toMatchObject({pageId:null,readOnly:true});
    await db.query("DELETE FROM page_shares WHERE page_id='attachment'; DELETE FROM pages WHERE id='attachment'");
    expect(await inbox()).toEqual(notifications);
    expect(await invited()).toMatchObject({pageId:null,readOnly:true,revision:2});
    expect((await list('viewer')).some(item => item.id === event.id)).toBe(false);
    expect((await call('member','DELETE','/'+event.id+'?revision=2')).status).toBe(404);
    expect((await call('owner','DELETE','/'+event.id+'?revision=2')).status).toBe(200);
    expect(await inbox()).toEqual([]);
  });
  it('reevaluates page visibility for the event title, mutations, and previously granted links', async () => {
    const e = {...make(),title:'Conseil privé',pageId:'child'};
    const send = (user: string, event: ReturnType<typeof make>) => call(user,'PUT','/'+event.id,event);
    expect((await send('member',e)).status).toBe(404);
    expect((await send('owner',{...e,pageId:'alien'})).status).toBe(404);
    expect((await send('owner',e)).status).toBe(200);
    expect((await list('member')).some(item=>item.id===e.id)).toBe(false);
    expect((await send('member',{...e,revision:1,pageId:null})).status).toBe(404);
    expect((await call('member','DELETE','/'+e.id+'?revision=1')).status).toBe(404);
    await db.query("INSERT INTO page_shares(page_id,user_id,level,granted_by) VALUES('parent','member','view','owner')");
    expect(await list('member')).toContainEqual({...e,revision:1,readOnly:true});
    await db.query("DELETE FROM page_shares WHERE user_id='member'");
    expect((await list('member')).some(item=>item.id===e.id)).toBe(false);
    await db.query("UPDATE pages SET trashed=true WHERE id='child'");
    expect((await list('owner')).some(item=>item.id===e.id)).toBe(false);
  });
});
