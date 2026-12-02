import {it,expect} from 'vitest';
import {jsonStorageBytes,redact,sensitiveDetailKey} from '../../packages/shared/src/index';

// These primitives remain in the active V2 ingestion graph. Keep their
// direct regression coverage independent of historical V1 wire tests.
it('charges expanded numeric and UTF-8 JSONB bytes without undercounting',()=>{
 expect(jsonStorageBytes({value:1e308})).toBe(new TextEncoder().encode('{"value": '+ '1'+'0'.repeat(308)+'}').length);
 expect(jsonStorageBytes([-1.23e-30])).toBe(('[-0.'+'0'.repeat(29)+'123]').length);
 expect(jsonStorageBytes({label:'界'})).toBe(new TextEncoder().encode('{"label": "界"}').length);
});
it('redacts structured and bare credentials and address-like labels',()=>{
 const jwt='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
 const raw=redact('jwt '+jwt+' psk="private wifi" 192.0.2.25\nCookie: sid=private-cookie; refresh=other-secret',false);
 expect(raw).not.toContain(jwt);expect(raw).not.toContain('private wifi');
 expect(raw).not.toContain('private-cookie');expect(raw).not.toContain('other-secret');
 expect(raw).toContain('192.0.2.25');
 expect(JSON.parse(redact('{"cookie":"secret value","psk":"private wifi","action":"keep"}'))).toEqual({cookie:'[redacted]',psk:'[redacted]',action:'keep'});
 const text=redact('Authorization: Bearer abcdef password=secret private_key=qwerty 192.168.1.10 aa:bb:cc:dd:ee:ff 2001:db8::1');
 expect(text).not.toMatch(/abcdef|secret|qwerty|192\.168|aa:bb|2001:db8/);
 for(const key of ['api_key','apiKey','API_KEY','wifiPsk','cookie','set_cookie'])expect(sensitiveDetailKey(key)).toBe(true);
 expect(sensitiveDetailKey('uptime_s')).toBe(false);
});
