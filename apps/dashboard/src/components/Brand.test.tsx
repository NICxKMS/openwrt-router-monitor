// @vitest-environment jsdom
import React from 'react';
import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {Brand} from './Brand';

afterEach(()=>{cleanup();vi.unstubAllEnvs();});
it.each([
 ['alpha','Beta · alpha build'],
 ['beta','Beta · beta build'],
 ['stable','Production · stable build'],
 ['unknown','Build channel unspecified'],
])('labels the %s build without claiming runtime verification',(channel,label)=>{
 vi.stubEnv('VITE_MONITOR_CHANNEL',channel);
 const {container}=render(<Brand/>);
 expect(screen.getByText(label)).toBeTruthy();
 expect(container.querySelector('.brand strong')?.textContent).toBe('Nicx Monitor');
 expect(container.querySelector('.brand-icon')?.getAttribute('aria-hidden')).toBe('true');
 expect(container.querySelector('svg')?.getAttribute('focusable')).toBe('false');
 expect(container.querySelector('svg path')?.getAttribute('d')).toBe('M7 24V8h5l12 16V8');
});
