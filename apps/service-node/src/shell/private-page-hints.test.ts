import {describe,expect,it} from 'vitest';
import {hintKey,privateListing} from './private-page-hints.ts';

describe('Private page list',()=>{
  const page = {id:'p',parentId:'root',position:3,sealed:true,title:'confidentiel',summary:'confidentiel',
    excerpt:'confidentiel',createdBy:'confidentiel',tags:['confidentiel'],icon:'confidentiel'};
  it('narrows an opt-in to a page, workspace and agent',()=>{
    const keys = [hintKey('a','w','p'),hintKey('b','w','p'),hintKey('a','z','p'),hintKey('a','w','q')];
    expect(new Set(keys).size).toBe(4);
  });
  it('shows only a generic preset',()=>{
    const result = privateListing(page,'work');
    expect(JSON.stringify(result)).not.toContain('confidentiel');
    expect(result).toMatchObject({title:'Page privée',privateTitle:'Travail',summaryBy:'preset',sealed:true});
  });
  it('drops all free text, unknown keys and prototype properties',()=>{
    for (const k of [null,undefined,'toString','__proto__','secret',{title:'secret'}]) {
      expect(privateListing(page,k)).toEqual({id:'p',parentId:'root',position:3,sealed:true,tags:[],title:'Page privée'});
    }
  });
});
