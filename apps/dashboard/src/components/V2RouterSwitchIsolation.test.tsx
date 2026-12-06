// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {Credentials,type RegisterLeaveCheck} from './V2Management';

const {ownerApi}=vi.hoisted(()=>({ownerApi:vi.fn()}));
vi.mock('../lib/client',()=>({ownerApi,db:null}));
vi.mock('./EnvironmentGuidance',()=>({
 EnvironmentGuidance:()=>null,
 useEnvironmentVerification:()=>({credentialsBlocked:false}),
}));
// Keep the *real* router-name editor, unlike the lightweight parent-only tests.
// Client-name queries are unrelated and explicitly keyed separately.
vi.mock('./V2ClientNames',async importOriginal=>{
 const actual=await importOriginal<typeof import('./V2ClientNames')>();
 return {...actual,default:()=>null};
});
const a='10000000-0000-4000-8000-000000000001';
const b='10000000-0000-4000-8000-000000000002';
const registerLeaveCheck:RegisterLeaveCheck=()=>()=>{};
const callbacks={registerLeaveCheck,onLock:vi.fn(),onRefresh:vi.fn(),onRemoved:vi.fn(),onRenamed:vi.fn()};
afterEach(()=>{cleanup();vi.resetAllMocks();});

it('actually remounts router rename controls across device A → B → A without carrying an unsaved draft or mutation',()=>{
 const view=render(<Credentials id={a} deviceName="Router A" section="connection" {...callbacks}/>);
 fireEvent.click(screen.getByRole('button',{name:'Rename router'}));
 const draft=screen.getByRole('textbox',{name:'Router name'}) as HTMLInputElement;
 fireEvent.change(draft,{target:{value:'Private unsaved A draft'}});
 expect(draft.value).toBe('Private unsaved A draft');
 view.rerender(<Credentials id={b} deviceName="Router B" section="connection" {...callbacks}/>);
 expect(screen.getAllByText('Router B').length).toBeGreaterThan(0);
 expect(screen.queryByRole('textbox',{name:'Router name'})).toBeNull();
 expect(screen.queryByDisplayValue('Private unsaved A draft')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Rename router'}));
 expect((screen.getByRole('textbox',{name:'Router name'}) as HTMLInputElement).value).toBe('Router B');
 view.rerender(<Credentials id={a} deviceName="Router A" section="connection" {...callbacks}/>);
 expect(screen.queryByRole('textbox',{name:'Router name'})).toBeNull();
 expect(screen.queryByDisplayValue('Private unsaved A draft')).toBeNull();
 expect(ownerApi).not.toHaveBeenCalled();
 expect(callbacks.onRenamed).not.toHaveBeenCalled();
});
