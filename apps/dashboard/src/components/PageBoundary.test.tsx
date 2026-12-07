// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {useEffect} from 'react';
import {PageBoundary} from './PageBoundary';
afterEach(()=>{cleanup();vi.restoreAllMocks();});
it('recovers on a route change without remounting healthy children',()=>{
 vi.spyOn(console,'error').mockImplementation(()=>{});
 const mounted=vi.fn();
 function Child({fail=false}:{fail?:boolean}){useEffect(()=>{mounted();},[]);if(fail)throw Error('fixture');return <p>Healthy content</p>;}
 const {rerender}=render(<PageBoundary resetKey="Home"><Child/></PageBoundary>);
 rerender(<PageBoundary resetKey="System"><Child/></PageBoundary>);
 expect(mounted).toHaveBeenCalledTimes(1);
 rerender(<PageBoundary resetKey="Network"><Child fail/></PageBoundary>);
 expect(screen.getByRole('heading',{name:'Section could not load'})).toBeTruthy();
 rerender(<PageBoundary resetKey="Home"><Child/></PageBoundary>);
 expect(screen.getByText('Healthy content')).toBeTruthy();
});

it('announces scoped failures and warns before a full reload',()=>{
 vi.spyOn(console,'error').mockImplementation(()=>{});
 function Broken():never{throw Error('fixture private detail');}
 const {unmount}=render(<PageBoundary resetKey="test"><Broken/></PageBoundary>);
 expect(screen.getByRole('alert')).toHaveFocus();
 expect(screen.getByRole('alert')).toHaveTextContent('Try another workspace section');
 expect(screen.getByText('Reloading the entire application may discard unsaved local work.')).toBeTruthy();
 expect(screen.queryByText('fixture private detail')).toBeNull();
 expect(screen.getByRole('button',{name:'Reload application'})).toBeTruthy();
 unmount();
 render(<PageBoundary workspace><Broken/></PageBoundary>);
 expect(screen.getByRole('heading',{name:'Workspace could not load'})).toBeTruthy();
 expect(screen.getByRole('alert')).toHaveFocus();
 expect(screen.getByRole('alert')).not.toHaveTextContent('Try another workspace section');
});
