# Dashboard UX and performance audit

## Problems and decisions
- The previous overview treated nearly all measurements as equal-priority cards. Put router vitals, WAN throughput and connectivity first; group related values; keep detailed observations available behind an expandable section.
- Replace the blue-grey palette with neutral graphite/indigo and light frost/indigo. Reserve green, amber and rose for semantic status; use separate blue, orange and violet chart series and theme-aware RAM composition colors; preserve explicit status labels rather than relying on color alone.
- Keep the navigation recognizable on desktop. On phones, offer a four-destination shortcut bar, compact time controls and a full navigation drawer. Modal navigation takes priority over persistent action notifications.
- Separate selected-window traffic from billing-cycle totals. Put daily and archived usage before SQM details on Network. Do not imply missing observations are zero or that historical snapshots describe current health.
- Keep authentication, error recovery, permissions, manual refresh, exports and historical ranges intact. No backend, schema, agent or device configuration changes.

## Performance
- Lazy-load the overview instead of including its code in the main entry.
- Mount extended overview details and query inventory only when expanded; select the boot associated with the observation.
- Memoize history summaries, reuse empty history, avoid unnecessary point sorting, reuse date formatting, coalesce canvas resizes and bound remembered zoom ranges to 64.
- Keep existing chart rendering and query infrastructure rather than introduce a second library.

Comparable local production builds (fixture environment, Python gzip with mtime=0) measured before the final small drawer CSS correction:

| Asset | Before (bytes, gzip) | After (bytes, gzip) |
| --- | ---: | ---: |
| Main entry JS | 38,980 | 36,741 |
| Shared stylesheet | 10,977 | 12,837 |
| Overview route | included in entry | 4,478 |
| Chart route | 193,280 | 193,466 |

The main entry JS is 5.7% smaller compressed; CSS grows for the responsive design. Shared React and Supabase chunks are unchanged. Total distributed assets grow. This is a bundle comparison, not measured page-load latency or router resource savings. The existing lazy chart chunk still exceeds the build's 500 kB uncompressed warning threshold.

## Validation and limits
Exercise both desktop and mobile authenticated fixture sessions, light/dark themes, route recovery, historical windows, action feedback, account controls, expandable information and keyboard/accessibility checks. These tests are not a manual assistive-technology audit or live production session. The redesign is intentionally frontend-only and requires no additional runtime dependencies.

## Interaction polish
- Section-scoped retry controls distinguish failed initial reads from background failures and preserve successful results.
- Keep completed action feedback bounded to 40 entries while preserving pending operations. Errors have display priority over success messages.
- Add dataset-specific export names, table labels and stable date/bucket row keys; add the latest upload rate to chart summaries.
- Improve heading semantics, mobile login keyboard behavior, existing-password compatibility, browser titles, custom-range validation, and forward history navigation (never advances past the current instant).
- Unknown service checks remain explicitly unknown, rather than treating a partially reported service inventory as fully healthy.
- Enlarge small touch controls and improve overflow, focus indicators and notification dismissal. Batch section-index DOM scanning and memoize overview history calculations.
- Verification: 152 application/Worker tests and 16 desktop/mobile browser tests passed. New tests cover local retry, retained background results and bounded action feedback. Full manual assistive-technology testing and live authenticated production review remain outstanding.

## Chart and narrow-screen refinement
- Add optional keyboard/touch-operated zoom, pan and reset controls using the existing linked ECharts zoom actions. Collapsed by default to reduce visual clutter. Reset continues to apply to the synchronized chart group.
- Give failed charts a local retry which recreates the chart instance, rather than suggesting an unrelated data refresh.
- Shorten daily axis date labels while retaining full dates and billing timezone in tooltips; increase slider height and avoid overlapping labels.
- Keep table resize observers connected across ordinary data refreshes; label horizontally scrollable table regions explicitly.
- Regression tests cover zoom/pan bounds, local chart initialization recovery, keyboard operation in real Chromium and overview reflow at 320 CSS pixels.
- 154 application/Worker tests and 16 desktop/mobile browser tests passed. No new dependencies, backend/schema changes, or runtime performance claims.

## Task-first usability pass
- Group destinations by user intent: workspace, Internet and network, system resources, troubleshooting, and management. Keep existing page routes compatible.
- Add section deep links for daily consumption, process RAM, reachability and logs. The destination section receives focus after the lazy route mounts; browser history is preserved.
- Show the current billing cycle directly on Overview, independently of a selected historical telemetry window. Share the billing query and calculation with Network. Use the existing two-minute refresh bucket, not a new subscription. An open Overview now reads the billing summary as well as its original observations; this costs an additional read per summary refresh.
- Prioritize critical and unacknowledged alerts; disclose additional alerts explicitly. Do not confuse unavailable probes with successful checks or paused browser updates with active monitoring.
- Compact mobile time controls, preserve direct pause and refresh access, make enrollment secondary when devices exist, and remove unrelated time selectors on Settings, Alerts and boot comparison.
- Place daily consumption before detailed speed charts, and paginate daily tables locally (14 rows per page). Preserve full chart datasets, exported rows, original UTC imports and incomplete-data semantics.
- Compared actual 390px Chromium screenshots before/after: first router-vitals section begins about 100px earlier in the revised layout. Browser tests also cover 320px reflow, direct section focus, back navigation, expandable mobile controls and unrelated time-control absence.
- Validation: 155 application/Worker tests, including 1,001-row pagination and historical/current billing separation; 16 desktop/mobile browser tests with automated accessibility checks. No database, router, Worker, or runtime dependency changes. Live authenticated review, manual assistive-technology testing and browser runtime profiling remain separate.

## Investigation workflow
- Inspect event opens a retained window from 90 minutes before detection to 30 minutes after (clamped to now); category-specific destinations use existing page/section links. Unknown thresholds route to logs rather than inferring a metric.
- Restore previous view preserves the originating page and historical range or live preset; capture the route synchronously before navigation to avoid a concurrent React update race. Clear investigation state on device changes or explicit new ranges.
- Current alerts and billing remain independent of historical gauges; resolved alerts do not offer acknowledgment.
- Quick log filters apply only the intended changes, preserve unrelated draft input and show applied filters. Alert ordering breaks timestamp ties by ID.
- Overview links to service memory accounting when present; otherwise process RSS. Historical daily-usage deep links choose the chart range on mount.
- Resolve review findings: billing date is part of query scope, so a rollover cannot display prior-cycle values as current; chart panning uses a small floating-point edge tolerance rather than a half-percent dead zone.
- Validation: 159 application/Worker tests and 16 desktop/mobile browser tests, including incident navigation and restoration, filter draft preservation, billing rollover, zoom edge reachability and automated accessibility checks.
- Alert detection timestamps may lag the underlying incident, retained detail can be missing, and returning restores page/range rather than every scroll position or temporary form field. No new backend queries, schema changes or dependencies.

## Focused workspace and management redesign
Two critique/implementation/browser-review cycles were performed against the previous rendered fixture UI.

- Overview was too long and mounted four independent canvas charts whether or not the user needed them. Default to one Internet-speed chart; Processor, Memory and Temperature are one-selection alternatives, with All trends restoring synchronized charts. Desktop/mobile Chromium tests verify one default chart and four in the full view. The 75% reduction is a mounted-instance count, not a CPU or memory benchmark.
- Put current billing and network checks ahead of the redundant task links. Show the highest-priority incident first (critical, warning, informational; unacknowledged first within severity), with up to three expanded and a link to all retained open alerts. Informational notices no longer use a warning-colored container.
- Turn Settings into four purpose-based categories: General, Collection & billing, Client names and Security. In-page switches preserve mounted form drafts and credential results. Defer the client-name read until its category is first opened; after that, retain its mounted query for the lifetime of the settings page. Show dirty collection settings, support explicit discard, disable unchanged collection submission, and update the saved-state indication after successful writes.
- Require an explicit second confirmation before credential rotation; cancel is disabled while that action is pending. A newly returned credential remains available on the Security panel and is signposted if another settings category is open. Credentials are not persisted. Leaving the Settings page or changing devices still ends its draft/credential session.
- A second screenshot review identified overlay obstruction by old success messages. Keep the latest success and prioritized pending/error feedback visible in a compact activity area; older updates remain accessible with an expansion control. Retain the 40-completed-entry cap, do not auto-dismiss pending actions, and report additional hidden pending/errors.
- Stretch the existing metric link over its tile, with a visible corner arrow on mobile and retained keyboard focus indicator. At the 390 CSS px fixture viewport, all four metric tiles fit above the fixed bottom navigation in the final screenshot, even with one open warning. The previous screenshot clipped the lower row. No information was removed from detailed pages.
- Validation: 161 application/Worker tests and 16 desktop/mobile Chromium browser tests; category switch/discard, confirmed rotation, notification expansion, chart selection and all-trends mode, existing historical workflows and accessibility checks. Existing chart bundle remains large; runtime profiling and live authenticated review remain separate.

## Resource diagnostics refinement
- Reordered Memory around available RAM and OOM counters, history, service and process usage, then Linux-managed accounting. Explain that available RAM estimates reclaimable headroom, that cache plus reclaimable slab is an overlapping estimate, and that OOM kills are cumulative since boot.
- Keep composition visible, but place individual RAM counters, firmware reservations, allocator/slab/swap/socket diagnostics and VM/PSI details behind native disclosures. Existing section shortcuts reveal collapsed ancestors and focus the selected card.
- Rank reported service groups by PSS automatically only if every group has full, comparable PSS; otherwise use RSS with an explicit shared-memory caveat. Keep manual sorting and search; mount child process tables only for expanded rows. Explicitly sort individual process RSS, paginate at 12 rows, and make detailed PSS/swap columns optional.
- Focus CPU/system on processor history, per-core utilization, measured task CPU and hardware health. Link to Memory rather than repeat service RAM tables; preserve low-level CPU counters in an expandable section. Replace misleading temperature-as-percentage meters with numeric Celsius readings and neutral missing states.
- Reviewed rendered desktop and mobile fixture screenshots before and after, then shortened the sort label and corrected process ranking. Unit coverage includes complete versus partial PSS, hidden raw counters, temperature semantics and optional columns; Chromium tests check native disclosure navigation/focus and expanded process rows.
- Validation: 163 application/Worker tests, 16 desktop/mobile browser tests, TypeScript and production build/preflight. Collapsed advanced diagnostic contents still exist in the DOM to support existing section navigation; subprocess tables are mounted on demand. No measured browser CPU/RAM savings are claimed.

## Network, Wi-Fi and reachability refinement
- Put combined observed daily consumption first, with a switch to original interface rows and unchanged original-record exports. Show observed-day coverage, observed byte volume and highest recorded complete-byte-pair day. Keep missing byte directions unknown; never sum overlapping interface coverage hours. Original UTC imports stay separate, not added to the local ledger.
- Use decimal GB consistently inside the billing breakdown. Preserve detailed binary-unit traffic measurements. Collapse uplink accounting and advanced queue/interface counters while retaining visible uncertainty and imported-boundary notices.
- Move connected stations before radio survey details. Default to weakest measured signal first, keep unknown signals last, add band filtering and direct navigation to the client-name settings category. The weakest-signal statistic is limited to measured reported clients, not an unweighted radio average. Cumulative association retries and byte totals are not current fault rates; PHY rates are not Internet speed tests.
- Distinguish failed probes from unavailable probes in Overview, Internet and DNS views. Failed lookup elapsed time is not successful resolution latency. Offer conservative investigation guidance for gateway, public IP and DNS failures without claiming root cause or an ISP outage. Validate station counts consistently.
- Reviewed fresh desktop Network/Internet and mobile Wi-Fi fixture screenshots. Tests exercise grouped daily data with missing directions, original interface pagination, weak/unknown signal sorting and band selection, direct client-name navigation and probe availability. No additional data fetches, database/agent changes or dependencies.

## Settings safety and record exploration
- Register a scoped navigation guard while Settings is mounted. Check unsaved router name, collection configuration, client-name inputs and pending or undismissed rotated credentials before route changes, router selection or sign-out. Use browser confirmation and beforeunload protection rather than persisting drafts or secrets. Cancelled route changes restore the last accepted hash; an explicit confirmation discards the current view. Browser-managed unload prompts remain best-effort (not guaranteed on mobile process termination).
- Disable unchanged router-name saves and provide a discard action. Keep successful save baselines distinct from pending edits.
- Compact log page summaries; leave message search and quick filters immediately available, with exact service and severity controls expandable. Add per-message copy feedback and a return-to-newest action, reset cursor state when filters are applied, and retain page-scoped exports.
- Mount diagnostic payloads only on expansion, and mount/filter package text only inside an expanded package section. Refresh keeps the same record's expanded state. Package search is local to the selected snapshot.
- Validation: 167 application/Worker tests and 16 desktop/mobile Chromium tests, including draft cancellation/restoration, unchanged-name submission prevention, deferred package content, and package filtering. TypeScript, preflight and production build passed. Browser tests use synthetic fixture data, not live device writes. Browser history after a cancelled hash change can contain a repeated current-route entry; unsaved edits are not durable storage. No backend/schema or router changes, dependencies or measured browser-resource savings.
