# V2 product implementation and qualification

Implementation: C01-V2-UIUX-REDESIGN-72, PR #34 (draft). Integration baseline fca717c022c0009d048484a2343ca88a76df2441. Qualified dashboard/LuCI source 1a71f5519352ee64c88d6e03367c6cca51f44366. No backend schema, native agent, dependency, credential, hosted environment or router changes.

## Implemented product surfaces

| Surface | Implementation |
|---|---|
| Home | Independent probe, receipt and maintenance states; measured rates, available memory and pressure; single current-cycle billing preview; explicit five-incident read. |
| Network | Internet/probe/traffic, Wi-Fi, SQM, interface/service subsections; selected bounded detail; Wi-Fi link rate vs PHY distinction; scoped troubleshooting presets. |
| Usage | Period/current billing cycle, daily dates bounded to today, separately selected archive; exact arithmetic and coverage retained. |
| System | Available managed RAM/pressure; service cgroup, process-group and individual-task views; kernel, filesystem, firmware, inventory and selected history. |
| Activity | Separate incident, log and diagnostic lanes; incident category/state filters, retained time context and scoped returns. |
| Explore | Single history and explicit 2–3 metric rollup comparison, common cursor/viewport, pagination and missing data disclosure, export, boot and selected detail histories. |
| Settings | Connection, display, alert rules/notifications, data/privacy; guarded original operations; focused reporting evidence. |
| LuCI | Status, Connection, Collection & privacy, Support; native forms, local access, existing save/reset and RPC semantics. |

Legacy hashes intentionally retain compatible views, rather than silently changing the meaning of existing bookmarks. Detail components still reuse shared validated collector renderers. These are deliberate compatibility choices, not claims of complete component extraction.

## Verified local and remote evidence

- TypeScript and production-profile builds passed.
- Dashboard unit tests: 203/203, 33 test files.
- Browser suite: desktop 3/3 plus mobile/tablet/320px 9/9, all production-profile at qualified source above. Includes actual new navigation, one overview + one billing preview, incident opt-in, overview sharing across live domains, synchronized viewport/cursor without reads, adding a third track with one additional read. Existing safety and historical oracles retained.
- LuCI native health/presets/legacy browser fixtures: all three viewports passed. The older fixture previously failed on renamed navigation labels; corrected selectors without deleting behavioral assertions.
- Exact source GitHub CI run 47359783555: required repository checks passed, including application, desktop/mobile, historical dashboard/database, native core/runtime, postgres, router management/lifecycle/remaining and LuCI.
- Actual synthetic render screenshots and detailed test logs: private local reviews/native-team/agent-07/uiux-72/product-refined/ and sibling product-refined logs. Mobile Home dark screenshot inspected: three health categories and first vital pair fit initial 390px screen.
- Earlier expanded browser run hit duplicate incident category option text in the legacy view; corrected scope, reran all four viewports. Chart selections now track observation identity, not row position.

## Performance comparison

Matched local production builds; fixture only, no provider or hardware measurements. Same pinned shared dependencies, baseline above. Equivalent retained Overview/History benchmark uses explicit hashes on both builds; benchmark script updated for renamed navigation. Three alternating pairs, 360-row chart, 90 metric switches per variant. Not a measurement of new Home LCP/CLS or real-world INP.

| Metric | Baseline | Candidate |
|---|---:|---:|
| Initial JS gzip closure (bytes) | 199033 | 206288 |
| Overview + history JS gzip (bytes) | 209695 | 218291 |
| All JS gzip (bytes) | 269686 | 284843 |
| Login to visible CPU, median ms | 834.44 | 832.45 |
| Open historical chart, median ms | 807.36 | 806.62 |
| Local metric switch, median ms | 17.05 | 18.76 |
| Local metric switch, p95 ms | 21.31 | 23.36 |
| Ten visible minutes live/inventory reads | 10/1 | 10/1 |

Initial compressed JS +3.65% meets +5% target. Total JS +5.62% includes lazy new views. All measured response counts and fixture JSON/gzip bytes identical in matched legacy workload. Metric switching modestly slower but well below 200ms local interaction target. The product Home explicitly budgets a billing preview and optional incidents; do not conflate it with the retained-view workload. Raw benchmark evidence in product-refined-bundle-viewer.json.

## Remaining qualification / limits

Main product journeys are implemented and regression-tested, but the full normative design acceptance checklist is not certified complete. In particular the benchmark above is three matched pairs rather than five and uses equivalent legacy views; dedicated default-Home cold/warm throttled LCP/CLS, CSS/LuCI resource budgets, exhaustive matched before/after screenshots of every subsection and state, twelve individually timed journeys, manual screen-reader/200% zoom walkthrough, and all reviewer findings on the final documentation/benchmark head remain outstanding. Some product detail views intentionally use existing validated technical tables instead of a complete component-level extraction. No real owner usability study, hosted cost observation, or physical router resource measurement was performed. Whole-client WAN attribution, exact driver memory ownership, unavailable external autorate telemetry and unobserved outage duration remain data-contract limitations; no invented values.

Do not merge or deploy without owner approval. This record distinguishes tested implementation from outstanding qualification.

## Owner-directed visual refinement (2026-12-04)

The owner removed the hard UI asset-size budget. Earlier benchmark figures remain historical evidence; the former 5% compressed JavaScript gate is superseded. Preserve correctness, efficient cloud reads, local-router constraints and normal responsiveness.

This pass adds a more differentiated visual hierarchy, native icons, compact mobile actions, independent CPU/RAM gauges, exact billing breakdown, and Home-session observation plots. Session plots use only the existing owner_overview result, retain at most 60 points per metric within the last 30 minutes of confirmed snapshots, clear on device/producer/policy identity change, and do not interpolate or persist. A compact waiting state is shown before a metric has two observations. History deep links retain the selected chart direction; no extra query is issued solely for a chart metric switch. Comparison tracks plot both WAN directions, retain independent contributing counts, and expose exact byte records. Shared chart axes select enough precision to distinguish ticks. Settings theme/timezone controls are functional. LuCI places recovery actions ahead of runtime detail and explicitly displays bounded pending-record count and oldest age alongside (not inferred from) allocated spool.

No new dependencies, schema, native collection, live environment or router changes are required. Acceptance still requires review of exact-head CI, actual owner usability feedback and manual assistive technology testing. Earlier measurements and browser evidence are not claims about the new head until rerun.

## Comprehensive refinement pass (2026-12-04)

The next pass covers every top-level product surface and retains the original
read, mutation, privacy and accounting contracts. No new dependency or API
endpoint is required.

| Surface | Refinement and qualification |
|---|---|
| Home | Existing session plots and independent health evidence retained; reporting reuses the same health-state presentation. |
| Network | Compact traffic, interface and queue evidence tables retain exact counters in disclosure; reported CAKE delays are not WAN RTT or inferred autorate state. |
| System | Service memory is readable in binary units; full counters retained; shrinking live lists preserve the ability to reset filters. |
| Usage | Daily chart selection is local and keyboard operable, with independent direction coverage; quota progress uses integer accounting and does not claim remaining ISP allowance. |
| Activity | Incident counts and category/state filters apply to returned records only; technical metadata remains available. Log severity names and diagnostic request states are human-readable. Ambiguous diagnostic retries retain the same job identity. |
| Explore | Existing synchronized comparison, exact records, time presets and history deep links remain supported. |
| Settings | Device identity can be copied; recovery guidance is separated from enrollment and destructive operations. Notification status remains independent of delivery availability. |
| Reporting | Summary distinguishes valid observations, unknowns, disabled policy and attention; filtering is local. Paused, failed, hidden and resumed reads cannot establish fresh status from the retained snapshot. |
| LuCI | Mobile navigation and local actions use compact responsive layout. The Node management fixture now models appendChild without removing enrollment assertions. |

Validation for this pass: 389/389 repository unit tests in 54 files; TypeScript
and production-profile build; 11/11 LuCI Python tests; native-health, presets,
and router-browser LuCI fixtures at desktop/mobile/narrow widths. The dashboard
browser suite includes all product routes, dark/light axe audits, keyboard
interactions, exact accounting, local-filter read boundaries, 320px reflow and
automated enlarged-content checks of retained routes. Exact run results and
screenshots are in the private local qualification directory.

Real-router and hosted validation, owner usability feedback, manual assistive
technology testing and complete historical visual/latency benchmarking are
not certified by synthetic tests. The old hard UI bundle budget remains
superseded. Preserve collection limits and efficient cloud reads. No merge,
deployment, or real device operations are authorized by this refinement.

## Data-first and recovery refinement (2026-12-04)

- Billing periods lead with recorded totals, then period and ledger controls. The selector retains focus across pending and failed ledger reads; no previous-ledger total is presented as the new ledger.
- Daily history leads with its own reported day values; the monthly evidence and export remain available in a separate disclosure. Seven recent days are shown initially with an explicit full-range option, an independent date inspector, fixed full-range scale and a bounded exact table. Local inspection/expansion performs no extra reads.
- Loaded comparisons show the requested investigation before their editable range/metric configuration. A connectivity-only entry initializes a second distinct track. Reporting collector counts act as local filters, with clear selected-state and reset controls.
- Phone navigation uses two readable rows. Visual inspection rejected an overly compact seven-column variant that wrapped labels.
- LuCI groups identity-preserving binding and recovery separately from creating a new identity. Existing RPC calls, destination checks, permissions and saved-configuration rules are unchanged.

Local validation: 390/390 repository unit tests (54 files); typecheck and production-profile build; 12/12 dashboard browser tests (four viewport profiles, both themes, four workers); 11/11 focused Python LuCI tests; all three LuCI browser fixture suites across desktop/mobile/narrow. The earlier exact-head run 47373452459 passed all 13 jobs. Final new-head remote CI must be checked independently. Actual synthetic screenshot evidence and logs remain in the private qualification directory; manual screen-reader testing and real-owner usability/physical-router and hosted validation are not established by fixtures.

Matched static production asset sizes against original integration fca717c, bytes gzip: initial JS 199033 → 212512; overview + history JS 209695 → 224882; all JS 269686 → 296287; CSS 15783 → 21462; LuCI 29507 → 31103. No new dependency or endpoint. These are compressed asset measurements, not latency or router RAM measurements. Earlier matched cold-Home timing evidence remains historical, not a claim about this head. Owner removed the hard UI asset-size gate; preserve efficient reads and native resource safeguards.

## Context-preserving and narrow-screen refinement (2026-12-04)

- Selected SQM and service history returns to the originating Network/System section; Reporting returns to its originating surface. Existing owner/device guards and legacy history behavior remain.
- Domain detail headers explicitly identify retained server reads. Connectivity presents one table of captured outcomes, distinguishing unavailable tests, failed target reachability and absent observations; exact sample counts remain accessible.
- Primary radio, process-group, CPU-task, core and filesystem tables adapt to phone widths. Narrow domain action labels retain whole words. Log search gives named severity, clock-quality labels and a responsive record layout, with exact export and bounded continuation unchanged.
- Daily chart windows explain when recent days contain no attributed traffic but older loaded observations exist.

The prior head ab42a2f passed all 13 workflow jobs (47376155042). This pass locally passed 391/391 units (54 files), typecheck, production build and 12/12 production browser cases across desktop, tablet, mobile and 320px (both themes, four workers). The new browser regression exercises a selected SQM history round trip without a selected-history read on entry. Final screenshots were inspected after removing a redundant probe summary and correcting narrow action wrapping. The phone connectivity view trades some vertical space for readable labeled fields rather than horizontally scrolling the primary table. LuCI source is unchanged from the preceding fully qualified head.

Matched static gzip measurements against fca717c: initial JS 199033 -> 212565 bytes, all JS 269686 -> 296649, CSS 15783 -> 21575, LuCI 29507 -> 31103. Incremental initial JS over ab42a2f: 53 bytes. No new dependency, API endpoint, periodic read or native collector. This is not a new matched runtime benchmark. Manual assistive-technology use, owner task testing and physical/hosted acceptance are not established. Final remote CI must be checked against the new head.
