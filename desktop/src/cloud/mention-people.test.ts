import {afterEach, expect, it, vi} from 'vitest';
import {CloudClient} from './client';
import {mentionPeople} from './mention-people';

afterEach(() => vi.restoreAllMocks());

it('lists, for "@", the people who can read the open page', async () => {
  const client = new CloudClient({origin:'http://localhost:9000'});
  const request = vi.spyOn(client, 'request').mockResolvedValue({people:[{id:'u1', name:'Camille Martin', email:'camille@example.com'}]});
  let page = 'p1';
  const list = mentionPeople(client, 'atelier', () => page);
  expect(await list()).toEqual([{id:'u1', name:'Camille Martin', email:'camille@example.com'}]);
  expect(request).toHaveBeenLastCalledWith('/api/workspaces/atelier/pages/p1/mentionable');
  page = 'p2';
  await list();
  expect(request).toHaveBeenLastCalledWith('/api/workspaces/atelier/pages/p2/mentionable');
});

it('offers nobody when no page is open', async () => {
  const client = new CloudClient({origin:'http://localhost:9000'});
  const request = vi.spyOn(client, 'request');
  expect(await mentionPeople(client, 'atelier', () => '')()).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});
