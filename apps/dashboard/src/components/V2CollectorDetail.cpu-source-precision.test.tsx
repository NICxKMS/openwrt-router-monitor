// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import {V2CollectorDetail} from './V2CollectorDetail';

// Numeric projection of UI05 measured JIDU native C /proc/stat two-second source.
// User/private native sample excluded; scheduler counters here are harmless mock
// placeholders. Every displayed CPU mode value is original native C output.
const originalCpu = {
  "cpu": {
    "core_limit": 16,
    "core_modes": {
      "cpu0": [
        0.0,
        0.0,
        0.0,
        99.0,
        0.0,
        0.5,
        0.5,
        0.0,
        0.0,
        0.0
      ],
      "cpu1": [
        0.0,
        0.0,
        0.0,
        100.0,
        0.0,
        0.0,
        0.0,
        0.0,
        0.0,
        0.0
      ],
      "cpu2": [
        0.0,
        0.0,
        0.0,
        99.5,
        0.0,
        0.0,
        0.5,
        0.0,
        0.0,
        0.0
      ],
      "cpu3": [
        0.0,
        0.0,
        0.0,
        100.0,
        0.0,
        0.0,
        0.0,
        0.0,
        0.0,
        0.0
      ]
    },
    "cores": {
      "cpu0": 1.0,
      "cpu1": 0.0,
      "cpu2": 0.5,
      "cpu3": 0.0
    },
    "cpu_pct": 0.376,
    "modes": {
      "guest": 0.0,
      "guest_nice": 0.0,
      "idle": 99.624,
      "iowait": 0.0,
      "irq": 0.125,
      "nice": 0.0,
      "softirq": 0.251,
      "steal": 0.0,
      "system": 0.0,
      "user": 0.0
    },
    "observed_cores": 4,
    "scheduler": {
      "ctxt": "0",
      "intr": "0",
      "processes": "0",
      "procs_blocked": "0",
      "procs_running": "0",
      "softirq": "0"
    },
    "window_s": 2.0
  }
} as const;
afterEach(cleanup);
it('does not round original measured 0.125 IRQ, 0.251 softirq or 99.624 idle percent to invented 2-digit values',()=>{
 render(<V2CollectorDetail stream="cpu" detail={originalCpu}/>);
 const t=within(screen.getByRole('table',{name:'Aggregate CPU time distribution (%)'}));
 expect(within(t.getByRole('row',{name:/^irq /})).getByText('0.125')).toBeTruthy();
 expect(within(t.getByRole('row',{name:/^softirq /})).getByText('0.251')).toBeTruthy();
 expect(within(t.getByRole('row',{name:/^idle /})).getByText('99.624')).toBeTruthy();
 const cores=within(screen.getByRole('table',{name:'CPU utilization by core (%)'}));
 expect(within(cores.getByRole('row',{name:/cpu1/})).getByText('0')).toBeTruthy();
 expect(within(cores.getByRole('row',{name:/cpu3/})).getByText('0')).toBeTruthy();
 expect(screen.getByText(/CPU percentages.*at most three decimal places/)).toBeTruthy();
});
it('does not render sub-thousandth nonzero CPU as measured zero',()=>{
 const c=JSON.parse(JSON.stringify(originalCpu));
 c.cpu.modes.irq=0.0008;
 render(<V2CollectorDetail stream="cpu" detail={c}/>);
 const t=within(screen.getByRole('table',{name:'Aggregate CPU time distribution (%)'}));
 expect(within(t.getByRole('row',{name:/^irq /})).getByText('<0.001')).toBeTruthy();
});

it('keeps missing aggregate utilization unknown even when per-core and mode readings are valid',()=>{
 const c=JSON.parse(JSON.stringify(originalCpu));
 c.cpu.cpu_pct=null;
 render(<V2CollectorDetail stream="cpu" detail={c}/>);
 expect(screen.getByText(/Reported aggregate CPU busy share: Not reported\./)).toBeTruthy();
 expect(screen.queryByText(/Not reported %/)).toBeNull();
 const cores=within(screen.getByRole('table',{name:'CPU utilization by core (%)'}));
 expect(within(cores.getByRole('row',{name:/cpu0/})).getByText('1')).toBeTruthy();
 const modes=within(screen.getByRole('table',{name:'Aggregate CPU time distribution (%)'}));
 expect(within(modes.getByRole('row',{name:/^irq /})).getByText('0.125')).toBeTruthy();
});
