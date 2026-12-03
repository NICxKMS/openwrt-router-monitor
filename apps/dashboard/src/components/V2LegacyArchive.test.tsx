// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {ImportedRecordText} from './V2LegacyArchive';
afterEach(cleanup);
it('renders original numeric lexical values and markup as literal text',()=>{
 const record='{"rx_bytes_delta":18446744073709551615,"coverage_s":0.00000000100,"message":"<b>literal</b>"}';
 const {container}=render(<ImportedRecordText record={record}/>);
 expect(screen.getByLabelText('Exact original telemetry record').textContent).toBe(record);
 expect(container.querySelector('b')).toBeNull();
});
