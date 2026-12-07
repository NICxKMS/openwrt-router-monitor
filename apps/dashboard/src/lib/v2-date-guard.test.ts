import {describe,expect,it} from 'vitest';
import {validOffsetInstant} from './v2-date-guard';

describe('strict offset-bearing owner source timestamps',()=>{
 it('preserves valid Gregorian leap-day, timezone offsets, and six-digit SQL microseconds',()=>{
  for(const value of [
   '2024-02-29T00:00:00+05:30','2024-03-01T23:59:59.123456-08:00',
   '2026-12-06T18:00:00Z','2000-02-29T00:00:00.000001+00:00',
  ])expect(validOffsetInstant(value)).toBe(true);
 });
 it('rejects nonexistent civil dates, missing or illegal offsets and malformed inputs',()=>{
  for(const value of [
   '2026-02-30T18:00:00Z','2026-04-31T01:00:00+05:30','1900-02-29T00:00:00Z',
   '2026-12-06T18:00:00','2026-12-06T18:00:00+24:00',
   '2026-12-06T18:00:00+00:60','2026-13-06T18:00:00Z','2026-12-06T25:00:00Z',
   '2026-12-06 18:00:00Z','not-a-time',null,0,[],
  ])expect(validOffsetInstant(value)).toBe(false);
 });
});
