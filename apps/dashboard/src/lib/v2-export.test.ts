import {describe,it,expect} from 'vitest';
import {encodeV2Export} from './v2-export';
const scope={device:'fixture',kind:'traffic',timezone:'UTC' as const,metadata:{resolution:'raw',revision:'9007199254740993'}};
const rows=[{rx:'18446744073709551615',tx:null,message:'=HYPERLINK("x")\nline',value:0},{rx:'0',value:1}];
describe('bounded V2 export',()=>{
 it('round trips all records and metadata without losing counter precision',()=>{
  expect(JSON.parse(encodeV2Export(scope,rows,'json'))).toEqual({schema_version:2,scope,records:rows});
 });
 it('encodes spreadsheet-dangerous strings and nested values as quoted JSON cells',()=>{
  const csv=encodeV2Export(scope,rows,'csv');
  expect(csv).toContain('18446744073709551615');
  expect(csv).toContain('""absent"":true');
  expect(csv).toContain('""value"":null');
  expect(csv).toContain('""value"":0');
  expect(csv.split('\r\n')).toHaveLength(3);
  expect(csv).not.toContain('\nline');
  expect(csv).not.toContain(',"=HYPERLINK');
 });
});
