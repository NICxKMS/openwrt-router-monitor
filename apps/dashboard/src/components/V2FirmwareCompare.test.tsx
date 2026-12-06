import {expect,it} from 'vitest';
import {bootOptionLabel,bootDraftIssue,comparisonNumber} from './V2FirmwareCompare';
it('distinguishes same-prefix retained boot identities without inventing chronological context',()=>{
 const a={boot_id:'12345678-1111-4111-8111-111111111111',version:'v1',revision:'r1'};
 const b={...a,boot_id:'12345678-2111-4111-8111-111111111111'};
 expect(bootOptionLabel(a,[a,b])).not.toBe(bootOptionLabel(b,[a,b]));
 expect(bootOptionLabel(a,[a,b])).toContain('12345678-1');
});
it('explains unmet boot and bounded uptime prerequisites and preserves tiny nonzero means',()=>{
 expect(bootDraftIssue('','','0','60')).toContain('Choose two');
 expect(bootDraftIssue('a','a','0','60')).toContain('distinct');
 expect(bootDraftIssue('a','b','','60')).toContain('integer');
 expect(bootDraftIssue('a','b','0','3601')).toContain('one hour');
 expect(bootDraftIssue('a','b','0','3600')).toBe('');
 expect(comparisonNumber(0)).toBe('0');
 expect(comparisonNumber(.000001)).toBe('<0.001');
 expect(comparisonNumber(-.000001)).toBe('−<0.001');
});
