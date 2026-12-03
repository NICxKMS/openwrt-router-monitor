// @vitest-environment jsdom
import {afterEach,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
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
