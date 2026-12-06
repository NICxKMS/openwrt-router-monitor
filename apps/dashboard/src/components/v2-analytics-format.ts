import {readableBytes} from '../lib/v2-format';
// Compatible byte totals share one adaptive SI presentation.
export function displayUsage(value:string|null){return readableBytes(value);}
