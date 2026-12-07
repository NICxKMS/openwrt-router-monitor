// @vitest-environment jsdom
import {afterEach,it,expect} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {V2PackageInventory} from './V2PackageInventory';
import {packageInventorySnapshot,type PackageInventorySnapshot} from '@nicx/shared/v2/diagnostics';
afterEach(cleanup);
const complete:Extract<PackageInventorySnapshot,{rows:unknown}>={status:'observed',started_uptime_s:10,finished_uptime_s:11,rows:[{name:'apk-tools',version:'3.0.1-r1'},{name:'busybox',version:'1:1.37.0-r2'}],total_rows:2};
it('shows exact installed names and versions with local case-insensitive search and deterministic sorting',()=>{
 render(<V2PackageInventory snapshot={packageInventorySnapshot.parse(complete)}/>);
 const rows=()=>within(screen.getByRole('table',{name:'Reported installed package names and versions'})).getAllByRole('row').slice(1);
 expect(rows().map(x=>x.textContent)).toEqual(['apk-tools3.0.1-r1','busybox1:1.37.0-r2']);
 fireEvent.change(screen.getByLabelText('Sort reported packages'),{target:{value:'version_asc'}});
 expect(rows()[0].textContent).toContain('busybox');
 fireEvent.change(screen.getByLabelText('Search reported names or versions'),{target:{value:'BUSYBOX'}});
 expect(rows()).toHaveLength(1);expect(screen.getByText('2 reported of 2 installed packages.')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Search reported names or versions'),{target:{value:'no-match'}});
 expect(screen.getByText(/No matching rows in this complete on-demand inventory/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Clear package search'}));
 expect(rows()).toHaveLength(2);
 expect(document.activeElement).toBe(screen.getByLabelText('Search reported names or versions'));
});
it('preserves partial known counts and never interprets local filter matches as total inventory',()=>{
 render(<V2PackageInventory snapshot={{...complete,status:'observed_partial',rows:[complete.rows[1]],total_rows:3}}/>);
 expect(screen.getByText('1 reported of 3 installed packages.')).toBeTruthy();
 expect(screen.getByText(/2 installed packages were not reported/)).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Search reported names or versions'),{target:{value:'apk'}});
 expect(screen.getByText(/Search covers reported rows only/)).toBeTruthy();
 expect(screen.getByText(/partial inventory cannot establish whether a package is installed/)).toBeTruthy();
});
it('distinguishes partial unknown with no rows, coherent empty, and unavailable fallback',()=>{
 const {rerender}=render(<V2PackageInventory snapshot={{...complete,status:'observed_partial',rows:[],total_rows:null}}/>);
 expect(screen.getByText('0 reported of unknown installed packages.')).toBeTruthy();
 expect(screen.getByText(/does not establish that no packages are installed/)).toBeTruthy();
 rerender(<V2PackageInventory snapshot={{...complete,rows:[],total_rows:0}}/>);
 expect(screen.getByText('The coherent inventory reported zero installed packages.')).toBeTruthy();
 rerender(<V2PackageInventory snapshot={{status:'unavailable_or_oversize'}}/>);
 expect(screen.getByText(/No package count is known/)).toBeTruthy();
 expect(screen.queryByRole('table')).toBeNull();
});

it('uses singular omission wording for one missing package',()=>{render(<V2PackageInventory snapshot={{...complete,status:'observed_partial',total_rows:3}}/>);expect(screen.getByText(/1 installed package was not reported/)).toBeTruthy();});

it('does not turn complete snapshot search absence into a current feature-package conclusion',()=>{
 render(<V2PackageInventory snapshot={packageInventorySnapshot.parse(complete)}/>);
 fireEvent.change(screen.getByLabelText('Search reported names or versions'),{target:{value:'wireguard'}});
 expect(screen.getByText(/package name absent here was not reported as installed at capture/)).toBeTruthy();
 expect(screen.getByText(/another package or provider may supply the feature/)).toBeTruthy();
 expect(screen.getByText(/Current installation state is not verified/)).toBeTruthy();
});

it('makes the local package/version scroller discoverable without suggesting missing packages are uninstalled',()=>{
 const source=packageInventorySnapshot.parse({...complete,rows:[
  {name:'luci-app-nicx-telemetry',version:'2.1.0_alpha1-r1'},
  {name:'nicx-telemetry',version:'2.1.0_alpha1-r1'}
 ],total_rows:2});
 const {rerender}=render(<V2PackageInventory snapshot={source}/>);
 const hint=screen.getByText('Scroll the package table sideways if a name or version extends beyond the phone width.');
 expect(hint.className).toContain('ops-package-scroll-hint');
 const scroller=screen.getByRole('region',{name:'Installed packages table scroll area'});
 expect(scroller.tabIndex).toBe(0);
 expect(within(scroller).getAllByRole('columnheader')).toHaveLength(2);
 expect(within(scroller).getByRole('rowheader',{name:'luci-app-nicx-telemetry'})).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Search reported names or versions'),{target:{value:'not-a-reported-package'}});
 expect(screen.queryByText('Scroll the package table sideways if a name or version extends beyond the phone width.')).toBeNull();
 expect(screen.queryByRole('region',{name:'Installed packages table scroll area'})).toBeNull();
 expect(screen.getByText(/another package or provider may supply the feature/)).toBeTruthy();
 rerender(<V2PackageInventory snapshot={{...complete,status:'observed_partial',rows:[],total_rows:2}}/>);
 expect(screen.queryByText('Scroll the package table sideways if a name or version extends beyond the phone width.')).toBeNull();
 expect(screen.getByText(/does not establish that no packages are installed/)).toBeTruthy();
});
