import '@testing-library/jest-dom/vitest';
// @vitest-environment jsdom
import React from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {ActionButton,ActionForm,ActionProvider,ActionSubmit,retainActionState,type ActionState} from './Actions';
import {copyText} from '../lib/async';
function deferred<T>() {let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});
describe('real action feedback',()=>{
 it('shows pending immediately, blocks duplicate work and keeps confirmed success visible',async()=>{const result=deferred<void>(),work=vi.fn(()=>result.promise);render(<ActionProvider><ActionButton onAction={work} pendingLabel="Saving the name…" successMessage="Router name saved.">Save name</ActionButton></ActionProvider>);fireEvent.click(screen.getByRole('button',{name:'Save name'}));const pending=screen.getByRole('button',{name:'Saving the name…'});expect(pending).toBeDisabled();fireEvent.click(pending);expect(within(screen.getByLabelText('Action activity')).getByText('Saving the name…')).toBeTruthy();await waitFor(()=>expect(work).toHaveBeenCalledTimes(1));await act(async()=>result.resolve());expect(screen.getByRole('button',{name:'Save name'})).toBeEnabled();expect(within(screen.getByLabelText('Action activity')).getByText('Router name saved.')).toBeTruthy();});
 it('keeps errors nearby and retains the previous error while retrying',async()=>{const first=deferred<void>(),retry=deferred<void>(),work=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);render(<ActionProvider><ActionButton onAction={work} pendingLabel="Saving…" successMessage="Saved.">Save</ActionButton></ActionProvider>);fireEvent.click(screen.getByRole('button',{name:'Save'}));await act(async()=>first.reject(new Error('Connection interrupted. Refresh before retrying.')));expect(screen.getByRole('status').textContent).toContain('Refresh before retrying.');fireEvent.click(screen.getByRole('button',{name:'Save'}));expect(screen.getByLabelText('Action activity').textContent).toContain('Previous attempt: Connection interrupted.');await act(async()=>retry.resolve());expect(screen.getByLabelText('Action activity').textContent).toContain('Saved.');expect(screen.getByLabelText('Action activity').textContent).not.toContain('Previous attempt:');});
 it('reports clipboard rejection without claiming that the credential was copied',async()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:vi.fn().mockRejectedValue(new DOMException('Write permission denied','NotAllowedError'))}});render(<ActionProvider><ActionButton onAction={()=>copyText('private fixture')} pendingLabel="Copying…" successMessage="Copied to clipboard.">Copy</ActionButton></ActionProvider>);fireEvent.click(screen.getByRole('button',{name:'Copy'}));await waitFor(()=>expect(screen.getByRole('status').textContent).toContain('Select the text and copy it manually.'));expect(screen.queryByText('Copied to clipboard.')).toBeNull();expect(screen.getByLabelText('Action activity').textContent).not.toContain('private fixture');});
 it('disables every field and submit while a form request is pending',async()=>{const result=deferred<void>(),work=vi.fn(()=>result.promise);render(<ActionProvider><ActionForm pending="Creating enrollment…" success="Enrollment created." onSubmit={work}><label>Name<input required defaultValue="Home"/></label><ActionSubmit pendingLabel="Creating…">Create</ActionSubmit></ActionForm></ActionProvider>);fireEvent.click(screen.getByRole('button',{name:'Create'}));expect(screen.getByLabelText('Name')).toBeDisabled();expect(screen.getByRole('button',{name:'Creating…'})).toBeDisabled();await waitFor(()=>expect(work).toHaveBeenCalledTimes(1));await act(async()=>result.resolve());expect(screen.getByLabelText('Name')).toBeEnabled();expect(screen.getByLabelText('Action activity').textContent).toContain('Enrollment created.');});
 it('treats a deadline as unconfirmed completion rather than a false failure or success',async()=>{vi.useFakeTimers();const result=deferred<void>();render(<ActionProvider><ActionButton onAction={()=>result.promise} pendingLabel="Saving…" successMessage="Saved.">Save</ActionButton></ActionProvider>);fireEvent.click(screen.getByRole('button',{name:'Save'}));await act(async()=>{await vi.advanceTimersByTimeAsync(20001);});expect(screen.getByRole('status').textContent).toContain('Could not confirm completion');expect(screen.getByRole('status').textContent).toContain('Refresh to check the result before retrying');expect(screen.queryByText('Saved.')).toBeNull();});
});

it('bounds completed action feedback without evicting pending operations',()=>{
 let states:Record<string,ActionState>={inFlight:{status:'pending',message:'Working',updatedAt:0}};
 for(let i=1;i<=100;i++)states=retainActionState(states,'a'+i,{status:'success',message:'Done',updatedAt:i});
 expect(Object.keys(states)).toHaveLength(41);
 expect(states.inFlight.status).toBe('pending');
 expect(states.a100.message).toBe('Done');
 expect(states.a1).toBeUndefined();
});

it('compacts completed notifications without discarding older messages',async()=>{
 render(<ActionProvider>
  <ActionButton onAction={()=>undefined} successMessage="First saved" actionKey="first">First</ActionButton>
  <ActionButton onAction={()=>undefined} successMessage="Second saved" actionKey="second">Second</ActionButton>
  <ActionButton onAction={()=>undefined} successMessage="Third saved" actionKey="third">Third</ActionButton>
 </ActionProvider>);
 const activity=within(screen.getByLabelText('Action activity'));
 for(const [name,message] of [['First','First saved'],['Second','Second saved'],['Third','Third saved']]){
  fireEvent.click(screen.getByRole('button',{name}));
  await waitFor(()=>expect(activity.getByText(message)).toBeTruthy());
 }
 expect(activity.getAllByText('Confirmed')).toHaveLength(1);
 fireEvent.click(activity.getByRole('button',{name:'Show 2 more updates'}));
 expect(activity.getAllByText('Confirmed')).toHaveLength(3);
 expect(activity.getByText('First saved')).toBeTruthy();
 fireEvent.click(activity.getByRole('button',{name:'Show fewer updates'}));
 expect(activity.getAllByText('Confirmed')).toHaveLength(1);
});

it('keeps attention visible ahead of concurrent work and announces a compacted result',async()=>{
 const a=deferred<void>(),b=deferred<void>(),c=deferred<void>();
 render(<ActionProvider>
  <ActionButton actionKey="a" onAction={()=>a.promise} pendingLabel="Working A" successMessage="A done">A</ActionButton>
  <ActionButton actionKey="b" onAction={()=>b.promise} pendingLabel="Working B" successMessage="B done">B</ActionButton>
  <ActionButton actionKey="c" onAction={()=>c.promise} pendingLabel="Working C" successMessage="C done">C</ActionButton>
 </ActionProvider>);
 for(const name of ['A','B','C'])fireEvent.click(screen.getByRole('button',{name}));
 await act(async()=>a.reject(new Error('Fixture needs review')));
 const activity=within(screen.getByLabelText('Action activity'));
 expect(activity.getByText('Fixture needs review')).toBeTruthy();
 expect(activity.getByText(/1 need attention · 2 in progress/)).toBeTruthy();
 await act(async()=>b.resolve());
 expect(screen.getByRole('status').textContent).toContain('B done');
 expect(activity.getByText('Fixture needs review')).toBeTruthy();
 const dismiss=activity.getByRole('button',{name:/Dismiss attention feedback/});
 dismiss.focus();fireEvent.click(dismiss);
 expect(activity.queryByText('Fixture needs review')).toBeNull();
 expect(document.activeElement).not.toBe(document.body);
 await act(async()=>c.resolve());
});
