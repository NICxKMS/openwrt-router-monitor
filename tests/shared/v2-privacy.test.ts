import {describe,it,expect} from 'vitest';
import {redact,sanitizeJson,csv} from '../../packages/shared/src/index';

describe('retained shared privacy and CSV helpers',()=>{
 it('redacts fixture credentials and addresses, preserving non-sensitive fields',()=>{
  const jwt='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
  const text=redact('jwt '+jwt+' psk="fixture wifi" 192.0.2.25\nCookie: sid=fixture-cookie; refresh=fixture-refresh',false);
  for(const value of [jwt,'fixture wifi','fixture-cookie','fixture-refresh'])expect(text).not.toContain(value);
  expect(text).toContain('192.0.2.25');
  expect(redact('Authorization: Bearer abcdef password=fixture private_key=qwerty 192.0.2.1 aa:bb:cc:dd:ee:ff 2001:db8::1')).not.toMatch(/abcdef|fixture|qwerty|192\.0|aa:bb|2001:db8/);
  expect(JSON.parse(redact(JSON.stringify({password:'prefix"suffix\\end',authorization:'Basic fixture',action:'wifi update'})))).toEqual({password:'[redacted]',authorization:'[redacted]',action:'wifi update'});
  expect(JSON.parse(redact('{"cookie":"fixture value","psk":"fixture wifi","action":"keep"}'))).toEqual({cookie:'[redacted]',psk:'[redacted]',action:'keep'});
  expect(redact('detail password=plain api_key="two words" action=keep')).toBe('detail password=[redacted] api_key=[redacted] action=keep');
  expect(redact('key sb_secret_fixture')).toBe('key [credential redacted]');
 });
 it('sanitizes nested sensitive values and sensitive object keys even with address export enabled',()=>{
  const token='nxd_'+'b'.repeat(64),jwt='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
  const input={nested:{wifiPsk:'fixture',cookie:'sid=fixture',set_cookie:['fixture'],api_key:'fixture',apiKey:'fixture',API_KEY:'fixture',[token]:1,[jwt]:2,'192.0.2.3':'private',safe:0}};
  const safe={wifiPsk:'[redacted]',cookie:'[redacted]',set_cookie:'[redacted]',api_key:'[redacted]',apiKey:'[redacted]',API_KEY:'[redacted]',safe:0};
  expect(sanitizeJson(input)).toEqual({nested:safe});
  expect(sanitizeJson(input,false)).toEqual({nested:{...safe,'192.0.2.3':'private'}});
  expect(sanitizeJson(JSON.parse('{"constructor":"fixture","__proto__":{},"prototype":1,"safe":0}'))).toEqual({safe:0});
 });
 it('escapes leading spreadsheet formula operators, including after whitespace, and quotes cells',()=>{
  expect(csv([['=1+1','+1','-1','@fixture','  =1','\t+1','a"b',null,0]])).toBe("\"'=1+1\",\"'+1\",\"'-1\",\"'@fixture\",\"'  =1\",\"'\t+1\",\"a\"\"b\",\"\",\"0\"\r\n");
 });
});
