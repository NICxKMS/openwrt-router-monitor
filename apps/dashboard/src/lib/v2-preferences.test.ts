// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {readPreference,writePreference} from './v2-preferences';
afterEach(()=>localStorage.clear());
it('ignores V1 settings and persists only fresh V2 preferences',()=>{
 localStorage.setItem('nicx:theme',JSON.stringify('light'));
 expect(readPreference('theme','dark')).toBe('dark');
 writePreference('theme','dark');
 expect(readPreference('theme','light')).toBe('dark');
 expect(localStorage.getItem('nicx:theme')).toBe(JSON.stringify('light'));
});
