import {afterEach, expect, it, vi} from 'vitest';
import {CloudClient} from './client';
import {mentionPeople} from './mention-people';

afterEach(() => vi.restoreAllMocks());

it('lists the workspace members for "@", named by their name or else their address, read once', async () => {
  const client = new CloudClient({origin:'http://localhost:9000'});
  const request = vi.spyOn(client, 'request').mockResolvedValue({members:[
    {id:'u1', name:'Camille Martin', email:'camille@example.com', role:'member'},
    {id:'u2', name:'', email:'enzo@example.com', role:'admin'},
  ]});
  const list = mentionPeople(client, 'atelier');
  expect(await list()).toEqual([
    {id:'u1', name:'Camille Martin', email:'camille@example.com'},
    {id:'u2', name:'enzo@example.com', email:'enzo@example.com'},
  ]);
  await list();
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith('/api/workspaces/atelier/members');
});

it('asks again after a failure instead of keeping it', async () => {
  const client = new CloudClient({origin:'http://localhost:9000'});
  const request = vi.spyOn(client, 'request').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({members:[]});
  const list = mentionPeople(client, 'atelier');
  await expect(list()).rejects.toThrow('offline');
  expect(await list()).toEqual([]);
  expect(request).toHaveBeenCalledTimes(2);
});
