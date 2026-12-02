// @vitest-environment jsdom
import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,describe,expect,it} from 'vitest';
import {DisplayZoneContext,displayTimestamp,useDisplayTime,validDisplayZone} from './v2-timezone';

afterEach(cleanup);
const at='2026-11-01T05:30:00Z';
function Timestamp(){const when=useDisplayTime();return <span>{when(at)}</span>;}
describe('workspace display time',()=>{
 it('validates timezone input and does not guess invalid dates',()=>{
  expect(validDisplayZone('Asia/Kolkata')).toBe(true);
  expect(validDisplayZone('America/New_York')).toBe(true);
  expect(validDisplayZone('invalid/zone')).toBe(false);
  expect(validDisplayZone('+05:30')).toBe(false);
  expect(displayTimestamp('invalid','UTC')).toBe('—');
 });
 it('shows DST repeated times with distinct offsets and preserves the instant',()=>{
  const a=displayTimestamp(at,'America/New_York'),b=displayTimestamp('2026-11-01T06:30:00Z','America/New_York');
  expect(a).toContain('01:30:00 GMT-4');
  expect(b).toContain('01:30:00 GMT-5');
  expect(displayTimestamp(at,'Asia/Kolkata')).toContain('11:00:00 GMT+5:30');
 });
 it('updates mounted children on owner preference changes',()=>{
  const {rerender}=render(<DisplayZoneContext.Provider value="UTC"><Timestamp/></DisplayZoneContext.Provider>);
  expect(screen.getByText(/05:30:00 GMT/)).toBeTruthy();
  rerender(<DisplayZoneContext.Provider value="Asia/Kolkata"><Timestamp/></DisplayZoneContext.Provider>);
  expect(screen.getByText(/11:00:00 GMT\+5:30/)).toBeTruthy();
 });
});
