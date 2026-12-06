// @vitest-environment jsdom
import React from 'react';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {Button,Input,Card,Empty,QueryState,Notice} from './primitives';

afterEach(cleanup);
it('preserves the native non-submit default and explicit submit override',()=>{
 render(<form><Button>Inspect</Button><Button type="submit">Save</Button></form>);
 expect(screen.getByRole('button',{name:'Inspect'}).getAttribute('type')).toBe('button');
 expect(screen.getByRole('button',{name:'Save'}).getAttribute('type')).toBe('submit');
});
it('keeps class output for current named CSS callers and native variants',()=>{
 const variants=[['default','primary'],['outline','btn-outline'],['ghost','ghost'],['destructive','destructive']] as const;
 const extras=[undefined,'activity-expand sm','product-icon-link','ops-health-link','ui04-copy-log','analytics-history','monitor-settings ui04-management','billing-card analytics-billing product-billing-card'];
 for(const [variant,css] of variants)for(const className of extras){
  const view=render(<Button variant={variant} className={className}>Inspect</Button>);
  // The previous class helper was checked against all 32 combinations.
  expect(screen.getByRole('button').className).toBe(className ? 'button '+css+' '+className : 'button '+css);
  view.unmount();
 }
});
it('keeps native field labels, values and readonly state',()=>{
 render(<label>Reported value<Input type="text" value="18446744073709551615" readOnly className="mono"/></label>);
 const field=screen.getByRole('textbox',{name:'Reported value'}) as HTMLInputElement;
 expect(field.value).toBe('18446744073709551615');
 expect(field.readOnly).toBe(true);
 expect(field.className).toBe('input mono');
});
it('keeps explicit card anchors and permits appropriate heading depth',()=>{
 const {container}=render(<Card title="Evidence" anchor="Retained evidence" headingLevel={3}>Result</Card>);
 expect(screen.getByRole('heading',{name:'Evidence',level:3})).toBeTruthy();
 expect(container.querySelector('section')?.id).toBe('section-retained-evidence');
 expect(container.querySelector('section')?.getAttribute('tabindex')).toBe('-1');
});
it('renders a deliberate title-less action and neutral contextual empty state',()=>{
 render(<Card action={<Button>Inspect</Button>}><Empty title="No retained records">Choose another range.</Empty><Empty/></Card>);
 expect(screen.getByRole('button',{name:'Inspect'})).toBeTruthy();
 expect(screen.getByText('No retained records')).toBeTruthy();
 expect(screen.getByText('Choose another range.')).toBeTruthy();
 expect(screen.getByText('No results to display')).toBeTruthy();
 expect(screen.queryByText(/first observation/)).toBeNull();
});
it('keeps blocking errors separate from retained refresh errors and retry scope',()=>{
 const retry=vi.fn();
 const view=render(<QueryState loading={false} error="Read unavailable" subject="router inventory" retry={retry}>Fixture result</QueryState>);
 expect(screen.getByRole('alert').textContent).toContain('Could not load router inventory');
 expect(screen.queryByText('Fixture result')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Retry this section'}));expect(retry).toHaveBeenCalledOnce();
 view.rerender(<QueryState loading={false} refreshError="Read unavailable" refreshing subject="router inventory" retry={retry}>Fixture result</QueryState>);
 expect(screen.getByRole('alert').textContent).toContain('Showing the last successful results.');
 expect(screen.getByText('Fixture result')).toBeTruthy();
 expect((screen.getByRole('button',{name:'Retrying this section…'}) as HTMLButtonElement).disabled).toBe(true);
 view.rerender(<QueryState loading={false} refreshing subject="router inventory" retry={retry}>Fixture result</QueryState>);
 expect(screen.getByText('Refreshing router inventory · showing the last successful results.')).toBeTruthy();
 expect(screen.queryByRole('alert')).toBeNull();
});
it('keeps static notices out of live regions',()=>{
 render(<Notice>Fixture guidance.</Notice>);
 expect(screen.getByText('Fixture guidance.').tagName).toBe('P');
 expect(screen.queryByRole('alert')).toBeNull();
});

it('preserves a blocking error and disables repeat retry while the hook retries',()=>{
 const retry=vi.fn();
 const view=render(<QueryState loading={false} error="Read unavailable" subject="router inventory" retry={retry}>Fixture result</QueryState>);
 fireEvent.click(screen.getByRole('button',{name:'Retry this section'}));
 view.rerender(<QueryState loading error="Read unavailable" retrying subject="router inventory" retry={retry}>Fixture result</QueryState>);
 expect(screen.getByRole('alert').textContent).toContain('Read unavailable');
 expect(screen.getByText('Retry in progress.')).toBeTruthy();
 expect((screen.getByRole('button',{name:'Retrying this section…'}) as HTMLButtonElement).disabled).toBe(true);
 expect(screen.queryByText('Fixture result')).toBeNull();
 expect(retry).toHaveBeenCalledTimes(1);
 view.rerender(<QueryState loading={false} subject="router inventory" retry={retry}>Fixture result</QueryState>);
 expect(screen.queryByRole('alert')).toBeNull();
 expect(screen.getByText('Fixture result')).toBeTruthy();
});
