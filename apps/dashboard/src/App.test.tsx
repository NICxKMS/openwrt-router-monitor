// @vitest-environment jsdom
import React from 'react';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const auth=vi.hoisted(()=>({getSession:vi.fn(),onAuthStateChange:vi.fn(),signInWithPassword:vi.fn()}));
const workspace=vi.hoisted(()=>({loads:0}));
vi.mock('./V2Workspace',()=>{workspace.loads++;return {default:()=> <div>Authenticated workspace fixture</div>};});
vi.mock('./lib/client',()=>({configured:true,apiUrl:'',db:{auth},ownerApi:vi.fn()}));
import App from './App';
import {PageBoundary} from './components/PageBoundary';
beforeEach(()=>{auth.getSession.mockClear();auth.onAuthStateChange.mockClear();auth.signInWithPassword.mockClear();auth.getSession.mockResolvedValue({data:{session:null},error:null});auth.onAuthStateChange.mockReturnValue({data:{subscription:{unsubscribe:vi.fn()}}});auth.signInWithPassword.mockResolvedValue({data:{session:null},error:{message:'Invalid login credentials'}});});
afterEach(()=>cleanup());
describe('private account login',()=>{it('offers password login without public registration or demo metrics',async()=>{render(<App/>);await waitFor(()=>expect(screen.getByRole('button',{name:'Sign in securely'})).toBeTruthy());expect(screen.queryByRole('button',{name:/sign up|register/i})).toBeNull();expect(screen.queryByText('Processor utilization')).toBeNull();expect(workspace.loads).toBe(0);expect(screen.getByLabelText('Password').getAttribute('type')).toBe('password');act(()=>auth.onAuthStateChange.mock.calls[0][0]('SIGNED_IN',{user:{id:'fixture-owner'}}));expect(await screen.findByText('Authenticated workspace fixture')).toBeTruthy();expect(workspace.loads).toBe(1);});it('passes credentials only to Supabase and clears the password after a rejected attempt',async()=>{render(<App/>);await waitFor(()=>expect(screen.getByLabelText('Email address')).toBeTruthy());fireEvent.change(screen.getByLabelText('Email address'),{target:{value:'owner@example.com'}});fireEvent.change(screen.getByLabelText('Password'),{target:{value:'test-password'}});fireEvent.click(screen.getByRole('button',{name:'Sign in securely'}));await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Invalid login credentials'));expect(auth.signInWithPassword).toHaveBeenCalledWith({email:'owner@example.com',password:'test-password'});expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');});});

it('loads the workspace only after a session is restored',async()=>{
  auth.getSession.mockResolvedValue({data:{session:{user:{id:'fixture-owner'}}},error:null});
  render(<App/>);
  expect(await screen.findByText('Authenticated workspace fixture')).toBeTruthy();
  expect(workspace.loads).toBe(1);
});

it('uses distinct recovery guidance when the entire workspace fails',()=>{
 const fail=()=>{throw Error('fixture load failure');};
 const Broken=fail;
 const consoleError=vi.spyOn(console,'error').mockImplementation(()=>{});
 try{
  const view=render(<PageBoundary workspace><Broken/></PageBoundary>);
  expect(screen.getByRole('alert').textContent).toContain('workspace is unavailable');
  expect(screen.getByRole('alert').textContent).not.toContain('continue using');
  view.unmount();
  render(<PageBoundary><Broken/></PageBoundary>);
  expect(screen.getByRole('alert').textContent).toContain('continue using the workspace');
 }finally{consoleError.mockRestore();}
});

it('keeps rejected login feedback local and removes it when a session begins',async()=>{
 render(<App/>);
 const email=await screen.findByLabelText('Email address');
 fireEvent.change(email,{target:{value:'fixture@example.test'}});
 fireEvent.change(screen.getByLabelText('Password'),{target:{value:'fixture-password'}});
 fireEvent.click(screen.getByRole('button',{name:'Sign in securely'}));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Invalid login credentials'));
 expect(screen.getByRole('alert').compareDocumentPosition(screen.getByRole('button',{name:'Sign in securely'}))&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(screen.queryByLabelText('Action activity')).toBeNull();
 act(()=>auth.onAuthStateChange.mock.calls[0][0]('SIGNED_IN',{user:{id:'fixture-owner'}}));
 await screen.findByText('Authenticated workspace fixture');
 expect(screen.queryByText('Invalid login credentials')).toBeNull();
});

it.each(['light','dark'] as const)('honors saved %s theme before workspace authentication',async(theme)=>{
 localStorage.setItem('nicx-v2:theme',JSON.stringify(theme));
 try{
  render(<App/>);
  expect(document.documentElement.dataset.theme).toBe(theme);
  await screen.findByRole('button',{name:'Sign in securely'});
  expect(document.documentElement.dataset.theme).toBe(theme);
 }finally{localStorage.removeItem('nicx-v2:theme');delete document.documentElement.dataset.theme;}
});

it('keeps sign-in fields explicitly associated and does not autofocus before user interaction',async()=>{
 render(<App/>);
 const email=await screen.findByLabelText('Email address');
 const password=screen.getByLabelText('Password');
 expect(screen.getByRole('heading',{level:1,name:'Sign in'})).toBeTruthy();
 expect(document.activeElement).not.toBe(email);
 expect(password.closest('label')).toBeNull();
 expect(document.querySelector('label[for="'+password.id+'"]')?.textContent).toBe('Password');
 expect(auth.signInWithPassword).not.toHaveBeenCalled();
});

it('replaces earlier session feedback with the current deliberate sign-in attempt',async()=>{
 auth.getSession.mockResolvedValue({data:{session:null},error:{message:'fixture session failure'}});
 render(<App/>);
 const email=await screen.findByLabelText('Email address');
 expect(screen.getByRole('alert').textContent).toContain('previous session check');
 expect(screen.queryByText('fixture session failure')).toBeNull();
 fireEvent.change(email,{target:{value:'fixture@example.test'}});
 fireEvent.change(screen.getByLabelText('Password'),{target:{value:'fixture-password'}});
 fireEvent.click(screen.getByRole('button',{name:'Sign in securely'}));
 await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Invalid login credentials'));
 expect(screen.queryByText(/previous session check/)).toBeNull();
});
