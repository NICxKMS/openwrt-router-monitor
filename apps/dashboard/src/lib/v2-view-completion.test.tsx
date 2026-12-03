// @vitest-environment jsdom
import {cleanup,renderHook} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useViewCompletion} from './v2-view-completion';
afterEach(cleanup);

it('keeps a mounted view completion valid across ordinary rerenders',()=>{
 const current=vi.fn(),detached=vi.fn();
 const view=renderHook(()=>useViewCompletion(current,detached));
 const complete=view.result.current;
 view.rerender();
 complete('result');
 expect(current).toHaveBeenCalledExactlyOnceWith('result');
 expect(detached).not.toHaveBeenCalled();
});

it('limits a detached view completion to its non-navigating refresh',()=>{
 const current=vi.fn(),detached=vi.fn();
 const view=renderHook(()=>useViewCompletion(current,detached));
 const complete=view.result.current;
 view.unmount();
 complete('result');
 expect(current).not.toHaveBeenCalled();
 expect(detached).toHaveBeenCalledTimes(1);
});

it('does not revive an earlier view lifetime when the same view mounts again',()=>{
 const current=vi.fn(),detached=vi.fn();
 const first=renderHook(()=>useViewCompletion(current,detached));
 const old=first.result.current;
 first.unmount();
 const second=renderHook(()=>useViewCompletion(current,detached));
 old('previous visit');
 second.result.current('current visit');
 expect(current).toHaveBeenCalledExactlyOnceWith('current visit');
 expect(detached).toHaveBeenCalledTimes(1);
});
