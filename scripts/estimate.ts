import {estimateUsage} from '../packages/shared/src/index';
const routers=Number(process.argv[2]??1);
const rowBytes=Number(process.argv[3]??2087);
if(!Number.isInteger(routers)||routers<1||routers>100)throw new Error('Router count must be 1–100');
if(!Number.isSafeInteger(rowBytes)||rowBytes<1||rowBytes>1000000)throw new Error('Assumed row bytes must be 1–1000000');
console.log(JSON.stringify({note:'Planning estimate only. Default row size is an older logical observation, not a measurement of current firmware or physical storage. Monthly row bytes are cumulative written logical rows, not retained size or wire usage. Excludes database baseline, rollups, logs, indexes, bloat, auth, archives and other egress.',assumedRowBytes:rowBytes,...estimateUsage({routers,sampleInterval:10,uploadInterval:60,rawDays:3,rowBytes,viewers:1})},null,2));
