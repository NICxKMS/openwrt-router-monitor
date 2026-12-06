// @vitest-environment jsdom
import {afterEach,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import V2CompareTracks,{CompareControls,trackScalarLabel} from './V2CompareTracks';
import {useState} from 'react';
import type {ViewIntent} from '../lib/v2-view-intent';
const trackState=vi.hoisted(()=>({memory:'error' as 'error'|'loading'|'ready'}));
vi.mock('../lib/query',()=>({useV2Query:(_query:unknown,scope:unknown[])=>{const state=scope[1]==='memory'?trackState.memory:'ready';return {data:state==='ready'?{rows:[],range_truncated:false,revision:'1',retention_epoch:'1'}:null,isCurrent:state==='ready',loading:state==='loading',error:state==='error'?'Fixture track unavailable':'',refreshing:false,refreshError:'',refreshedAt:'2026-12-01T00:00:00Z',retry:()=>{}};}}));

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

it('keeps a same-range edit open while a new track fails, then collapses only after acceptance',()=>{
 trackState.memory='error';
 const initial:ViewIntent={page:'Explore',tracks:['traffic','cpu'],range:{from:'2026-11-01T00:00:00.000Z',to:'2026-11-02T00:00:00.000Z'},tier:'auto'};
 function Harness(){const [intent,setIntent]=useState(initial);return <V2CompareTracks id="fixture" intent={intent} manual={0} onLoad={setIntent} onBack={()=>{}} onEvents={()=>{}}/>;}
 const view=render(<Harness/>);
 const summary=screen.getByText('Edit comparison range or metrics'),details=summary.parentElement as HTMLDetailsElement;
 details.open=true;
 fireEvent.click(screen.getByRole('checkbox',{name:'Available memory'}));
 fireEvent.click(screen.getByRole('button',{name:'Load comparison'}));
 expect(details.open).toBe(true);
 expect(screen.getByText('Fixture track unavailable')).toBeTruthy();
 trackState.memory='loading';view.rerender(<Harness/>);
 expect(details.open).toBe(true);
 trackState.memory='ready';view.rerender(<Harness/>);
 expect(details.open).toBe(false);
});
it('does not collapse an editor if the user starts another draft while a track is pending',()=>{
 trackState.memory='loading';
 const initial:ViewIntent={page:'Explore',tracks:['traffic','cpu'],range:{from:'2026-11-01T00:00:00.000Z',to:'2026-11-02T00:00:00.000Z'},tier:'auto'};
 function Harness(){const [intent,setIntent]=useState(initial);return <V2CompareTracks id="fixture" intent={intent} manual={0} onLoad={setIntent} onBack={()=>{}} onEvents={()=>{}}/>;}
 const view=render(<Harness/>);
 const details=screen.getByText('Edit comparison range or metrics').parentElement as HTMLDetailsElement;details.open=true;
 fireEvent.click(screen.getByRole('checkbox',{name:'Available memory'}));
 fireEvent.click(screen.getByRole('button',{name:'Load comparison'}));
 fireEvent.change(screen.getByLabelText('Comparison end (UTC, exclusive)'),{target:{value:'2026-11-03T00:00'}});
 trackState.memory='ready';view.rerender(<Harness/>);
 expect(details.open).toBe(true);
 expect((screen.getByLabelText('Comparison end (UTC, exclusive)') as HTMLInputElement).value).toBe('2026-11-03T00:00');
});

it('keeps tiny nonzero track means distinct from zero and missing',()=>{
 expect(trackScalarLabel(.0001,'%')).toBe('0.0001 %');
 expect(trackScalarLabel(-.0001,'%')).toBe('-0.0001 %');
 expect(trackScalarLabel(0,'%')).toBe('0 %');
 expect(trackScalarLabel(null,'%')).toBe('Not reported');
});
