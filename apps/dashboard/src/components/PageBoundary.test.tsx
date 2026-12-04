// @vitest-environment jsdom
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
