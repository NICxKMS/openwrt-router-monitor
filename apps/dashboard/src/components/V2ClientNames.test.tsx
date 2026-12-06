// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import V2ClientNames from './V2ClientNames';
const fixture=vi.hoisted(()=>({read:vi.fn(),write:vi.fn()}));
vi.mock('../lib/query',()=>({useV2Query:()=>fixture.read()}));
vi.mock('../lib/client',()=>({db:null,ownerApi:fixture.write}));
const id='a'.repeat(32),device='fixture-router';
const data=[{client_id:id,name:'Phone'}];
const query=(rows:typeof data)=>({data:rows,isCurrent:true,loading:false,refreshing:false,error:'',refreshError:''});
beforeEach(()=>{fixture.write.mockReset();fixture.read.mockReset();fixture.read.mockReturnValue(query(data));});
afterEach(cleanup);
it('never submits blank label Save as removal, including form submission',()=>{
 render(<V2ClientNames device={device} clients={[id]}/>);
 fireEvent.change(screen.getByLabelText('Client to label'),{target:{value:id}});
 const input=screen.getByLabelText('Client label');
 fireEvent.change(input,{target:{value:'   '}});
 expect((screen.getByRole('button',{name:'Save client label'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.submit(input.closest('form')!);
 expect(fixture.write).not.toHaveBeenCalled();
 expect(screen.getByText('Enter a nonblank label to save. Use Remove client label to delete an existing label.')).toBeTruthy();
});
it('keeps explicit removal separate and reports confirmed result',async()=>{
 fixture.write.mockResolvedValue({device_id:device,client_id:id,name:null});
 render(<V2ClientNames device={device} clients={[id]}/>);
 fireEvent.change(screen.getByLabelText('Client to label'),{target:{value:id}});
 fireEvent.click(screen.getByRole('button',{name:'Remove client label'}));
 await waitFor(()=>expect(screen.getByText('Label removal confirmed.')).toBeTruthy());
 expect(fixture.write).toHaveBeenCalledTimes(1);
 expect(fixture.write.mock.calls[0][1]).toEqual({expected:'Phone',name:null});
});
it('shows full selected ID and distinct current label, only saves changed nonblank text',async()=>{
 fixture.write.mockResolvedValue({device_id:device,client_id:id,name:'Tablet'});
 render(<V2ClientNames device={device} clients={[id]}/>);
 fireEvent.change(screen.getByLabelText('Client to label'),{target:{value:id}});
 expect(screen.getByText(id,{exact:true})).toBeTruthy();
 expect(screen.getByText('Reported association')).toBeTruthy();
 expect((screen.getByRole('button',{name:'Save client label'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.change(screen.getByLabelText('Client label'),{target:{value:' Tablet '}});
 fireEvent.click(screen.getByRole('button',{name:'Save client label'}));
 await waitFor(()=>expect(screen.getByText('Label saved and confirmed.')).toBeTruthy());
 expect(fixture.write.mock.calls[0][1]).toEqual({expected:'Phone',name:'Tablet'});
});
it('preserves unavailable selection as explicit context, blocks stale target submission',()=>{
 fixture.read.mockReturnValue(query([]));
 const {rerender}=render(<V2ClientNames device={device} clients={[id]}/>);
 fireEvent.change(screen.getByLabelText('Client to label'),{target:{value:id}});
 fireEvent.change(screen.getByLabelText('Client label'),{target:{value:'New label'}});
 rerender(<V2ClientNames device={device} clients={[]}/>);
 expect(screen.getByText('Unavailable in current observations and saved labels')).toBeTruthy();
 expect((screen.getByLabelText('Client to label') as HTMLSelectElement).value).toBe(id);
 fireEvent.submit(screen.getByLabelText('Client label').closest('form')!);
 expect(fixture.write).not.toHaveBeenCalled();
});
