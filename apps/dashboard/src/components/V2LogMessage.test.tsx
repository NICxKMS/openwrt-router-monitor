// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {afterEach,it,expect,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {copyText} from '../lib/async';
import {V2LogMessage} from './V2LogMessage';
vi.mock('../lib/async',()=>({copyText:vi.fn()}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('copies only the exact displayed message on explicit request',async()=>{
 const message='fixture message\nsecond line [redacted]';
 vi.mocked(copyText).mockResolvedValue(undefined);
 render(<V2LogMessage message={message}/>);
 expect(copyText).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Copy message'}));
 await screen.findByText('Message copied.');
 expect(copyText).toHaveBeenCalledExactlyOnceWith(message);
});
it('reports clipboard failure honestly and does not copy absent data',async()=>{
 vi.mocked(copyText).mockRejectedValue(new Error('fixture clipboard unavailable'));
 const {rerender}=render(<V2LogMessage message="fixture"/>);
 fireEvent.click(screen.getByRole('button',{name:'Copy message'}));
 await screen.findByRole('alert');
 expect(screen.queryByText('Message copied.')).toBeNull();
 rerender(<V2LogMessage key="absent" message={null}/>);
 expect(screen.getByText('Not reported')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Copy message'})).toBeNull();
});

it('distinguishes an empty retained message from unavailable evidence',()=>{
 const {rerender}=render(<V2LogMessage message=""/>);
 expect(screen.getByText('Empty retained message')).toBeTruthy();
 expect(screen.queryByRole('button')).toBeNull();
 rerender(<V2LogMessage message={undefined}/>);
 expect(screen.getByText('Not reported')).toBeTruthy();
 expect(copyText).not.toHaveBeenCalled();
});
it('does not show an earlier copy receipt for a changed message',async()=>{
 let complete!:()=>void;
 vi.mocked(copyText).mockImplementation(()=>new Promise<void>(resolve=>{complete=resolve;}));
 const {rerender}=render(<V2LogMessage message="first" context="fixture A"/>);
 const copy=screen.getByRole('button',{name:'Copy message — fixture A'});
 fireEvent.click(copy);
 expect(copy).toBeDisabled();
 fireEvent.click(copy);
 expect(copyText).toHaveBeenCalledTimes(1);
 rerender(<V2LogMessage message="second" context="fixture B"/>);
 await act(async()=>complete());
 expect(screen.getByText('second')).toBeTruthy();
 expect(screen.queryByText('Message copied.')).toBeNull();
 expect(screen.getByRole('button',{name:'Copy message — fixture B'})).toBeEnabled();
});

it('keeps a long retained message in a native disclosure with exact text and explicit copy',async()=>{
 const message='Long fixture: '+('  exact line\n'.repeat(40));
 vi.mocked(copyText).mockResolvedValue(undefined);
 const {container}=render(<V2LogMessage message={message}/>);
 const detail=container.querySelector('details')!;
 expect(detail.open).toBe(false);
 expect(detail.querySelector('.ui04-exact-log-text')?.textContent).toBe(message);
 expect(copyText).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Copy message'}));
 await screen.findByText('Message copied.');
 expect(copyText).toHaveBeenCalledExactlyOnceWith(message);
});
