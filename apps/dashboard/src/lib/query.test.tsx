// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {useV2Query} from './query';
type Result={data:string|null;error:{message:string}|null};
const ok=(data:string):Result=>({data,error:null});
const fail=(message:string):Result=>({data:null,error:{message}});
function deferred(){let resolve!:(v:Result)=>void;const promise=new Promise<Result>(r=>{resolve=r;});return {resolve,promise};}
afterEach(()=>{cleanup();vi.restoreAllMocks();});
it('retains same-scope failure and accepted evidence until the retry really succeeds',async()=>{
 const pending=deferred(),query=vi.fn().mockResolvedValueOnce(ok('accepted')).mockResolvedValueOnce(fail('read failed')).mockReturnValueOnce(pending.promise);
 const {result,rerender}=renderHook(({refresh})=>useV2Query(query,['device-a'],[refresh]),{initialProps:{refresh:0}});
 await waitFor(()=>expect(result.current.data).toBe('accepted'));
 const readAt=result.current.refreshedAt;
 rerender({refresh:1});
 await waitFor(()=>expect(result.current.refreshError).toContain('read failed'));
 act(()=>result.current.retry());
 await waitFor(()=>expect(result.current.retrying).toBe(true));
 expect(result.current.refreshError).toContain('read failed');
 expect(result.current.data).toBe('accepted');
 expect(result.current.refreshedAt).toBe(readAt);
 expect(result.current.refreshing).toBe(true);
 await act(async()=>pending.resolve(ok('new accepted')));
 await waitFor(()=>expect(result.current.data).toBe('new accepted'));
 expect(result.current.refreshError).toBe('');
 expect(result.current.retrying).toBe(false);
 expect(query).toHaveBeenCalledTimes(3);
});
it('retains initial failure during retry and does not transfer it or late results to a new scope',async()=>{
 const old=deferred(),next=deferred(),query=vi.fn().mockResolvedValueOnce(fail('initial read failed')).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
 const {result,rerender}=renderHook(({device})=>useV2Query(query,[device]),{initialProps:{device:'a'}});
 await waitFor(()=>expect(result.current.error).toContain('initial read failed'));
 act(()=>result.current.retry());
 await waitFor(()=>expect(result.current.retrying).toBe(true));
 expect(result.current.error).toContain('initial read failed');
 expect(result.current.loading).toBe(false);
 rerender({device:'b'});
 await waitFor(()=>expect(query).toHaveBeenCalledTimes(3));
 expect(result.current.error).toBe('');
 expect(result.current.data).toBeNull();
 expect(result.current.loading).toBe(true);
 expect(result.current.retrying).toBe(false);
 await act(async()=>old.resolve(ok('late old result')));
 expect(result.current.data).toBeNull();
 await act(async()=>next.resolve(ok('new scope')));
 await waitFor(()=>expect(result.current.data).toBe('new scope'));
});
