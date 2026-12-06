// @vitest-environment jsdom
import {afterEach,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {CompareControls} from './V2CompareTracks';
afterEach(cleanup);
it('keeps comparison tracks and UTC range as draft until the deliberate load',()=>{
 const load=vi.fn();
 render(<CompareControls initial={{page:'Explore',tracks:['traffic','cpu'],range:{from:'2026-11-01T00:00:00Z',to:'2026-11-02T00:00:00Z'}}} onLoad={load}/>);
 fireEvent.click(screen.getByRole('checkbox',{name:'Available memory'}));
 expect((screen.getByRole('checkbox',{name:'Temperature'}) as HTMLInputElement).disabled).toBe(true);
 expect(screen.getByText(/Deselect a track before adding another/)).toBeTruthy();
 expect(load).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText('Comparison end (UTC, exclusive)'),{target:{value:'2026-10-31T00:00'}});
 fireEvent.click(screen.getByRole('button',{name:'Load comparison'}));
 expect(screen.getByRole('alert')).toBeTruthy();
 expect(load).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText('Comparison end (UTC, exclusive)'),{target:{value:'2026-11-02T01:30'}});
 fireEvent.click(screen.getByRole('button',{name:'Load comparison'}));
 expect(load).toHaveBeenCalledExactlyOnceWith({page:'Explore',tracks:['traffic','cpu','memory'],range:{from:'2026-11-01T00:00:00.000Z',to:'2026-11-02T01:30:00.000Z'},tier:'auto'});
});
