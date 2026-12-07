// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {URL as NodeURL} from 'node:url';
import {readPreference,writePreference,applyTheme,persistTheme,readTheme} from './v2-preferences';
afterEach(()=>localStorage.clear());
it('ignores V1 settings and persists only fresh V2 preferences',()=>{
 localStorage.setItem('nicx:theme',JSON.stringify('light'));
 expect(readPreference('theme','dark')).toBe('dark');
 writePreference('theme','dark');
 expect(readPreference('theme','light')).toBe('dark');
 expect(localStorage.getItem('nicx:theme')).toBe(JSON.stringify('light'));
});


it.each([null,'null','true','{}','"system"','invalid','"dark"','"light"'])('resolves stored appearance %s safely',raw=>{
 if(raw===null)localStorage.removeItem('nicx-v2:theme');
 else localStorage.setItem('nicx-v2:theme',raw);
 expect(readTheme()).toBe(raw==='"light"'?'light':'dark');
});

it('uses the default when browser storage is unavailable',()=>{
 const get=vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new Error('Unavailable');});
 try{expect(readTheme()).toBe('dark');}finally{get.mockRestore();}
});

it('synchronizes root, browser metadata and V2 storage on appearance change',()=>{
 const meta=document.createElement('meta');
 meta.name='theme-color';meta.dataset.light='#f1f3f5';meta.dataset.dark='#101113';
 document.head.append(meta);
 try{
  persistTheme('light');
  expect(document.documentElement.dataset.theme).toBe('light');
  expect(meta.content).toBe('#f1f3f5');
  expect(readTheme()).toBe('light');
  applyTheme('dark');
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(meta.content).toBe('#101113');
  expect(readTheme()).toBe('light');
 }finally{meta.remove();delete document.documentElement.dataset.theme;}
});

it.each([null,'null','false','{}','"system"','invalid','"dark"','"light"'])('early local script and mounted resolver agree for %s',raw=>{
 const source=readFileSync(new NodeURL('../../public/theme.js',import.meta.url),'utf8');
 const meta=document.createElement('meta');
 meta.name='theme-color';meta.dataset.light='#f1f3f5';meta.dataset.dark='#101113';
 document.head.append(meta);
 if(raw===null)localStorage.removeItem('nicx-v2:theme');
 else localStorage.setItem('nicx-v2:theme',raw);
 try{
  runInNewContext(source,{document,localStorage});
  expect(document.documentElement.dataset.theme).toBe(readTheme());
  expect(meta.content).toBe(meta.dataset[readTheme()]);
 }finally{meta.remove();delete document.documentElement.dataset.theme;}
});
