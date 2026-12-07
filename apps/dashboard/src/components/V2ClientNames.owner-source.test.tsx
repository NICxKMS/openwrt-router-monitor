// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import V2ClientNames from './V2ClientNames';
const {from,ownerApi}=vi.hoisted(()=>({from:vi.fn(),ownerApi:vi.fn()}));
vi.mock('../lib/client',()=>({db:{schema:()=>({from})},ownerApi}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
const owner='10000000-0000-4000-8000-000000000001',other='20000000-0000-4000-8000-000000000002';
const station='abcdeabcdeabcdeabcdeabcdeabcdeab';
function mount(rows:unknown[]){
 from.mockImplementation((table:string)=>{
  expect(table).toBe('client_names');
  const chain={select:()=>chain,eq:()=>chain,order:()=>chain,limit:()=>chain,
   abortSignal:()=>Promise.resolve({data:rows,error:null})};
  return chain;
 });
 render(<V2ClientNames device={owner} clients={[station]}/>);
}
it('refuses valid-looking other-device client name not carrying any returned source owner',async()=>{
 mount([{client_id:station,name:'Another router laptop'}]);
 expect((await screen.findByRole('alert')).textContent).toContain('Client label owner readback was not verified');
 expect(screen.queryByRole('combobox',{name:'Client to label'})).toBeNull();
 expect(ownerApi).not.toHaveBeenCalled();
});
it('refuses explicit returned foreign-device owner identity even with valid client ID and label',async()=>{
 mount([{device_id:other,client_id:station,name:'Another router laptop'}]);
 expect((await screen.findByRole('alert')).textContent).toContain('Client label owner readback was not verified');
 expect(screen.queryByRole('combobox',{name:'Client to label'})).toBeNull();
});
it('accepts known owner and shows true saved label without changing pseudonymous ID or inventing a MAC address',async()=>{
 mount([{device_id:owner,client_id:station,name:'Owner phone'}]);
 expect(await screen.findByText('1 of 256 saved labels')).toBeTruthy();
 expect(screen.getByRole('option',{name:/Owner phone/}).textContent).toContain(station);
 expect(screen.queryByRole('alert')).toBeNull();
});
it('keeps empty owner source as zero saved labels, without reporting anything was deleted',async()=>{
 mount([]);
 expect(await screen.findByText('0 of 256 saved labels')).toBeTruthy();
 expect(screen.queryByRole('alert')).toBeNull();
});
