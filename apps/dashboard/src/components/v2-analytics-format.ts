import {decimalGB,readableBytes} from '../lib/v2-format';

// Preserve the existing GB display except where a positive amount would round to zero.
export function displayUsage(value:string|null){
 return value!==null&&BigInt(value)>0n&&BigInt(value)<5000000n?readableBytes(value):decimalGB(value);
}
