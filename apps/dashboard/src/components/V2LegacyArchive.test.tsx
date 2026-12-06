// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {ArchiveRecords,ImportedRecordText} from './V2LegacyArchive';
import type {VerifiedPage} from '../lib/v2-archive';
import '@testing-library/jest-dom/vitest';
afterEach(cleanup);
it('renders original numeric lexical values and markup as literal text',()=>{
 const record='{"rx_bytes_delta":18446744073709551615,"coverage_s":0.00000000100,"message":"<b>literal</b>"}';
 const {container}=render(<><ImportedRecordText record={record} rowNumber={1}/><ImportedRecordText record={record} rowNumber={2}/></>);
 expect(screen.getByLabelText('Exact original telemetry record, row 1').textContent).toBe(record);
 expect(screen.getByLabelText('Exact original telemetry record, row 2').textContent).toBe(record);
 expect(container.querySelector('b')).toBeNull();
});

it('inspects one exact original record outside the table without parsing it',()=>{
 const first='{"count":18446744073709551615,"decimal":0.00000000100}';
 const second='{"message":"<b>literal</b>","count":0}';
 // Presentation-only fixture: this component receives already verified rows.
 const page={page:{rows:[{at:'2026-01-01T00:00:00Z',record:first},{at:'2026-01-01T00:01:00Z',record:second}]}} as unknown as VerifiedPage;
 const {container}=render(<ArchiveRecords page={page}/>);
 expect(container.querySelector('table pre')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Inspect record 1'}));
 expect(screen.getByLabelText('Exact original telemetry record, row 1').textContent).toBe(first);
 expect(screen.getByRole('button',{name:'Inspect record 1'})).toHaveAttribute('aria-pressed','true');
 fireEvent.click(screen.getByRole('button',{name:'Inspect record 2'}));
 expect(screen.getByLabelText('Exact original telemetry record, row 2').textContent).toBe(second);
 expect(screen.queryByLabelText('Exact original telemetry record, row 1')).toBeNull();
 expect(container.querySelector('b')).toBeNull();
});

it('keeps wide original fields in the named keyboard-accessible archive scroll region',()=>{
 const original='9007199254740993';
 const fields={date:'2026-11-30',interface:'eth0',role:'wan',rx_bytes:original,tx_bytes:'12.35',method:null,boundary:'2026-12-10T00:00:00.123456+00:00',original_total:'9007199254741016',correction:'23.25'};
 const page={page:{rows:[fields]}} as unknown as VerifiedPage;
 render(<ArchiveRecords page={page}/>);
 const region=screen.getByRole('region',{name:'Imported records scroll area'});
 expect(region).toHaveAttribute('tabindex','0');
 expect(region).toHaveClass('ui04-archive-table');
 expect(screen.getAllByRole('columnheader')).toHaveLength(9);
 expect(screen.getByText(original).textContent).toBe(original);
 expect(screen.getByText(fields.boundary).textContent).toBe(fields.boundary);
});
