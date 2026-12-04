# Router Monitor V2 — product design and implementation specification

**Specification:** 2026-12-04 · Owner-directed product rethink · C01-V2-UIUX-REDESIGN-72.
**Source reference:** integration fca717c022c0009d048484a2343ca88a76df2441; existing draft redesign 1cf13392facff1a29097ebd40e7799a7df181456. This document supersedes the design direction of the old dashboard-redesign.md (historical V1 discussion), not its regression evidence. Design specification, not a claim of implementation or deployment.

**Reading order:** Sections 1–19 establish the product; Appendix B records the second review and binding refinements. Use its fixed defaults and additional acceptance criteria wherever an earlier wireframe is less specific.

## 1. Executive summary

Build a personal router observability product around three modes of use: glance, understand, investigate. The owner has one JIDU6111 OpenWrt router, constrained RAM and Internet bandwidth, and uses both desktop and phone. Everyday questions must be answered without decoding collector names. Deep technical detail is essential but belongs behind purposeful paths. The selected concept is a health-first Home with durable Network, Usage, System and Activity domains, and an explicitly invoked Explore history workspace. Settings is management, not monitoring. LuCI is an offline-capable monitoring control plane.

Never promise root-cause determination, all-client WAN accounting, exact complete uptime, or all-driver memory attribution. Current V2 is authoritative. No replacement backend, native runtime, release infrastructure or new dependencies for this work.

## 2. Audit of current product

Reviewed source architecture and current draft: AGENTS.md, coordination directive/inbox/handoff/claims, docs/dashboard.md, dashboard-redesign.md, collectors.md, api.md, contracts.md, database.md, limitations.md, storage-architecture.md, router.md, router-fresh-setup.md, resource-budgets.md, v2/README.md, shared V2 schemas, selected compact SQL and route/component inventory. Existing V1 sections in old design/resource documents are historical, not V2 evidence. Current source identity verified against remote.

The current draft already introduces task categories, separate probe/receipt/cloud states, daily presets and chart inspection. Those are useful primitives, not a sufficient product architecture. Observed weaknesses:

| Surface | Actual current structure | Problem | Direction |
|---|---|---|---|
| App/SessionApp/Login/Setup | Session restore, environment setup, login, lazy workspace | Technical configuration and user sign-in risk being conflated | Separate administrator configuration failure from sign-in; no hosted secrets |
| V2Workspace | Overview, Usage, History, Logs, Diagnostics, Alerts, Settings; device selector, timezone, refresh, pause, sign-out | Seven generic destinations; heavy global controls; collection detail competes with health | Intent-oriented routes and scoped controls; one-router identity compact |
| LivePanel | Independent accepted summary, selective values, categorized collector list | Repeated freshness prose, no actionable domain home, default page still long | Short home; network/system/reporting own their detail; technical evidence drawers |
| Detail/Structure | Revision/producer-scoped detail and structural metadata | Hidden behind generic expand; config inventory separate from resources | Explicit domain-specific detail, preserve fences and lazy reads |
| V2CollectorDetail/StructuralDetail | Specialized tables, raw JSON, sorting, resource groupings, inventory | Long heterogeneous component; technical field labels and inconsistent hierarchy | Extract typed domain renderers, reusable EvidenceTable and measurement labels; raw fallback secondary |
| V2MonthlyUsage/V2DailyUsage/V2LegacyArchive | Monthly/billing, exact ledger, daily range, separate archive | Coverage explanations crowd primary amount; archive feels disconnected; period defaults independent of daily | Current cycle as default for configured preference, period navigation, coverage panel, explicit imported-history mode |
| V2History/V2PlotFrame/V2SelectedHistory/V2FirmwareCompare | Single-stream selectors, raw/rollups, scatter plots, local zoom, bounded selected-history/boot comparison | Too much range and resolution machinery; repeated metric switching; no shared investigation range | Explore with common range and bounded two/three-track comparison; domain drilldowns; preserve selected detail histories and boot controls |
| V2LogSearch/V2LogMessage | Grouped logs, raw and critical event streams, filters, exports | Separate from incidents; dense technical controls | Activity timeline with distinct incident and log tabs, explicit search and safe text |
| V2Alerts/NotificationSettings | Retained incidents, rule editing, acknowledgment, optional notifications | Detection, investigation and policy editing mixed | Incidents in Activity; rules/notification config in Settings |
| V2Diagnostics/PackageInventory | Owner-requested bounded snapshot and result | Discoverability poor; not clear why consent matters | Activity/Diagnostics plus domain-context request links, local consent explanation |
| V2ClientNames/V2RouterName | Owner-scoped naming | Settings buried; client context lost | Rename affordance in Wi-Fi detail; same owner API, settings fallback |
| V2DeviceExport/HistoryErase/DeviceErase | Explicit bounded export/confirmation/fencing | Routine settings mixed with sensitive deletion | Dedicated Data & privacy subsection, no weakened confirmations |
| EnvironmentGuidance/Actions/PageBoundary/ui primitives | Environment verification, async actions, error/loading surfaces | Generic messages; density and focus vary | Consistent state semantics, safe scopes, reuse existing behavior |
| LuCI JS/CSS | Overview, Connection, Settings (Service, Collection, privacy, reachability, schedules), Diagnostics | Overview repeats controls; connection and configuration boundaries unclear; many stream fields | Local status + staged connection + configuration + support; keep native Save & Apply |
| lib/query, history cache/range, view intent, timezone, export, archive, release-channel | Existing safeguards | New route structure can accidentally break fences or hidden-tab polling | Reuse rather than rewrite; add route adapters and explicit query ownership |

Latest prior draft checks: application/native/database/LuCI successful, desktop/mobile browser failed. Do not treat previous green results as current acceptance. Review exact failure before code changes. Audit is source/fixture based; not a live owner session or complete new manual visual pass of every state.

## 3. Evidence and capability boundary

Authoritative paths: packages/shared/src/v2/{streams,wire,overview,collector-detail,billing,alerts,diagnostics,selected-history,archive}.ts; v2/schema/compact-{runtime,billing,live,history,control,ingest,reclaim}.sql; apps/worker/src/v2.ts and v2-archive.ts; native C collector source and docs/collectors.md. Only seven selected compact schema files are active. Owner direct RLS reads and Worker owner mutations remain separate from device ingress. No browser device bearer persistence.

| Question / stream | Available evidence | Limit and required UX |
|---|---|---|
| Router reporting | owner_overview receipt timestamp, active producer, 60s heartbeat, observed_at, policy and quality | >3 heartbeat periods without receipt is missing reporting, never WAN outage. No receipt after registration may mean awaiting upload. |
| Internet | connectivity detail: IPv4/IPv6/gateway/DNS available/reachable, counts/loss, latency, jitter field, observation uptime; summary only IPv4 reachability and latency | Jitter is two-probe spread, DNS may use cache, ICMP filtering possible. Coarse historical IPv4 latency and reachability only, no full loss/jitter long rollup. |
| Throughput | traffic exact decimal Rx/Tx delta, observed monotonic interval, independent combined/WAN/USB and dynamic uplinks where present | No speed test, not capacity; missing denominator means unknown. Combined complete intervals and individual scopes overlap; no additive total. No all-LAN/per-device WAN accounting. |
| Wi-Fi / clients | bounded up to 24 client detail rows total, up to 4 radios, salted IDs, owner labels, association duration, signal, PHY/link rates, cumulative counters and validated interval deltas | Association snapshot, not full inventory or historical presence; no Ethernet client discovery contract; no per-client Internet byte ledger. PHY is not throughput. Rank only comparable observed station-link intervals; show omissions and direction perspective. |
| CPU / temperature | overall CPU, load, per-core/modes/window in detail; observed temperature sensors and quality | Use actual interval; topology changes may invalidate comparisons. No arbitrary safe temperature threshold. |
| Memory / pressure / hardware | MemTotal/MemAvailable, PSI, VM events, slab, swap/zram, kernel breakdown and signed reconciliation, IRQ/softnet, steering, reservations | Linux-managed memory differs from nominal installed RAM. MemAvailable not additive with buckets; cannot attribute all Qualcomm/Wi-Fi firmware RAM to drivers. |
| Process / service / package | top 8 CPU tasks; bounded process groups/members/PSS/RSS; separately verified procd-parent cgroups and CPU window; structural package dependencies; on-demand APK inventory | Incomplete coverage explicit. Do not sum RSS, PSS and cgroup charges; shared dependency attribution unknown; dependency-only package not zero memory or a running task. Service selected history at most two names, retained raw. |
| SQM | CAKE/fq_codel qdiscs, configured sqm_config, observed bandwidth_bps, rate_mode, capacity estimate, queue backlog/counters, delay, tins; selected queue history | Kernel autorate_ingress is supported field; no generic external autorate controller feed. Cumulative drops not rates; configured vs active vs observed separate. |
| Routing / services | logical interface up/pending/default routes, link errors/carrier/speed/duplex where verified, WireGuard aggregate handshake status, service checks, optional AdGuard one-hour aggregate | No raw IP/MAC/keys, no inferred VPN traffic, no raw DNS domains; checks are partial. |
| Activity | alert_incidents latest 100 UI, open first, resolved retention bounded 90 days/1000; raw logs and critical events; reboot/OOM/allocation/ath11k alert evidence and clock quality | Detection time not necessarily fault time. Grouped logs may be absent/filtered. No canonical outage duration from silence; no dedup across evidence sources without identity. |
| Monitoring | agent_health queue, oldest age, allocation, adaptive, loss counters, per-stream coverage, cadence, current structure, cloud maintenance | Queue at capture only, not live remote memory. Omitted loss entry is not complete coverage. Distinguish service stopped vs transport delayed vs cloud scheduler. |
| Billing | monthly-usage current/previous, daily-usage max 31 calendar days, policy revision/day/timezone/quota, dynamic scope catalog, 400-day ledger | Exact attributed known totals; clock-unallocated all-retained and possible additional bytes separate, not added. End exclusive. Current vs previous may differ in elapsed time. |
| Archive | format-2 verified imported V1 manifest/pages and original time/counter provenance | Never coalesce into V2 totals or infer cutover coverage. Explicit archive mode and original export. |
| Diagnostics | request one bounded job, system/PPE/EDMA supported, 10-minute expiry, local dual consent + backend permission; retained status/result, package inventory where supported | No arbitrary command or remote networking configuration; explicit user action, no automatic requests. |

Retention contract: full observations 3 days; hourly 30 days; daily 180 days; weekly 2 years; monthly 5 years; yearly 10 years. UTC-aligned, independent retention, earlier expiry under capacity possible. Rollup streams CPU, memory, traffic, pressure, temperature, connectivity, Wi-Fi, SQM, conntrack. Remaining streams raw-only. Logs/critical/diagnostics seven-day bounded retention (caps 8000/2000/50 respectively); no guaranteed continuous history. Billing independent 400 days. SQL supports bounded 2160 rollup buckets, raw pages 400 and events pages 100 in current UI. No percentile sketches. Do not derive percentiles from means.

Cadence defaults sample/publish seconds: CPU/memory/traffic 10/60; pressure/temp/connectivity 30/60; Wi-Fi 30/120; SQM 15/60; CAKE tins 60/120; process CPU 30/60; process memory 120/120; conntrack 30/60; routing/services 60/120; hardware/filesystem 300/300; agent health 60/120. Actual applied policy and source timestamps override defaults. Adaptive protection can skip optional collection. Do not show a second-by-second animation of invented live telemetry.

## 4. External research and practical conclusions (accessed 2026-12-04)

Official sources unless noted; patterns analyzed, not copied. No claim to have operated proprietary products or performed empirical user interviews.

| Reference | Pattern to adopt | What to avoid or adapt |
|---|---|---|
| [UniFi Wi-Fi troubleshooting](https://help.ui.com/hc/en-us/articles/32064585817495-WiFi-Troubleshooting-Guide), [traffic identification](https://help.ui.com/hc/en-us/articles/12570783535383-UniFi-Gateway-Traffic-and-Device-Identification), [system logs](https://help.ui.com/hc/en-us/articles/33349041044119-UniFi-System-Logs-SIEM-Integration) | Separate wireless evidence, client views and significant connectivity events; task-oriented diagnosis | UniFi has DPI and broader controller data; no copied experience score, topology or WAN attribution |
| [MikroTik Graphing](https://help.mikrotik.com/docs/spaces/ROS/pages/22773810/Graphing), [interface stats](https://help.mikrotik.com/docs/spaces/ROS/pages/139526175/Interface%20stats%20and%20monitor-traffic) | Explicit interface scope, bits/s versus counter totals | RouterOS breadth/menus are excessive for one router; preserve counters in advanced detail |
| [OpenWrt LuCI upstream status menu](https://github.com/openwrt/luci/blob/master/modules/luci-mod-status/root/usr/share/luci/menu.d/luci-mod-status.json) | Native status, routes, logs, graphs and process sections already exist locally | Do not clone these pages or add polling collectors; integrate monitoring-specific status |
| [OPNsense Traffic](https://docs.opnsense.org/manual/reporting_traffic.html), [Insight](https://docs.opnsense.org/manual/how-tos/insight.html), [reporting settings](https://docs.opnsense.org/manual/reporting_settings.html) | Separate live rates, historical flows and collection overhead | NetFlow functionality requires real flow source; do not simulate with station counters |
| [Grafana best practices](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/best-practices/), [dashboard controls](https://grafana.com/docs/grafana/latest/visualizations/dashboards/use-dashboards/), [time series](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/visualizations/time-series/) | USE resource framework, scoped time controls, meaningful units and missing gaps | No arbitrary widget builder, dual-axis causal illusion, or default dozens of charts |
| [Netdata time controls](https://learn.netdata.cloud/docs/dashboards-and-charts/time-controls), [expanded chart analysis](https://learn.netdata.cloud/docs/dashboards-and-charts/expanded-chart-analysis), [annotations](https://learn.netdata.cloud/docs/dashboards-and-charts/chart-annotations) | Freeze analysis range, compare aligned series, show events at observed times, inspect chart detail | No automatic anomaly or root-cause model; no high-frequency collection mimic |
| [Home Assistant Sections](https://www.home-assistant.io/dashboards/sections/) | Responsive semantic sections, deliberate grouping for narrow screens | Avoid configurable card wall, drag-and-drop and endless personalization |
| [Cloudflare custom dashboards](https://developers.cloudflare.com/analytics/custom-dashboards/) | Common time/filter context across related evidence and explicit retention limits | Shared context only within investigation, not billing/settings |
| [Vercel Observability Insights](https://vercel.com/docs/observability/insights), [Observability](https://vercel.com/docs/observability) | High-level summary followed by domain-specific exploration | Do not copy enterprise team/project navigation or AI investigations |
| [NN/g progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/), [recognition over recall](https://www.nngroup.com/articles/recognition-and-recall/), [heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) | Plain task labels, expose useful next action, reduce recall, contextual help | Critical warnings not hidden; not every action behind another menu |
| [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/), [reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow), [focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum) | 320 CSS px reflow, contrast, focus visibility, keyboard and target sizing | Automated axe alone cannot establish conformance |
| [Datawrapper missing data](https://www.datawrapper.de/docs/missing-data-in-line-charts), [Linux PSI](https://docs.kernel.org/7.3/accounting/psi.html), [Web Vitals thresholds](https://web.dev/articles/defining-core-web-vitals-thresholds) | Gaps, resource contention semantics, measured perceived performance | No smoothing or inferred uptime; do not call used RAM pressure; no performance claims before measurement |

## 5. User model and design principles

Primary persona: technically competent owner of one personal router, checks phone after a slowdown and uses desktop to investigate resource usage, firmware or QoS. Secondary persona: same owner after installing/recovering monitoring, may have no Internet. Not a fleet NOC. Owner needs fast answers, evidence and useful next actions, not a dashboard editor. No actual usability interview was conducted; assumptions must be tested with owner feedback.

| Time budget | What Home must communicate |
|---|---|
| 3 seconds | Reported reachability vs reporting state, any loaded significant issue, snapshot age |
| 10 seconds | Last download/upload rate, memory headroom/CPU, latest probe latency, current-cycle recorded bytes if loaded |
| 30 seconds | Which relevant domain to open; evidence age/unknown reason; recent retained incidents if requested/loaded |
| 2 minutes | A bounded investigation with synchronized time context and a technically accurate conclusion or limitation |

Principles: evidence before conclusions; one dominant purpose per view; semantic status independent of data quality; preserve unknowns; density through rows rather than boxes; show units and time; no unsupported healthy verdict; no network-control interface masquerading as read-only monitor; no secret persistence; no unapproved live access.

## 6. Iterative design thinking — cycles 1 through 6

### Cycle 1: diverge without retaining the current layout
A. Health-first one-screen status console: vital summaries and exception links.
B. Analytics-first chart studio: fixed time range, a compact set of adjustable metric panels and table.
C. Troubleshooting-first guided workflow: choose symptoms and get evidence checklist.
D. Network-centric topology/client explorer: devices and uplinks are entry points.
E. Activity-first diary: chronological incident and event feed, with surrounding telemetry.
F. Hybrid evidence workspace: Home for glance, domain pages for interpretation, explicit Explore for correlation.

### Cycle 2: attack each
A lacks trends/slowdown explanations and can falsely reassure under missing data. B forces query decisions before everyday answers; too many parallel reads. C buries normal health and assumes users know symptoms, may become a misleading diagnostic expert system. D is attractive but current data cannot represent all clients or topology; misleading if copied from UniFi. E overweights sparse/optional events; no incident is not proof of normal operation. F could become a confusing duplicate of both domain pages and Explore, too many menus and stale cross-route cache risks.

### Cycle 3: rethink
Separate current observations from a fixed investigative time context; never a global range that changes billing or current health. Eliminate primary collector menu; move full list into Reporting evidence. Merge log and incident destinations into Activity but keep distinct datasets rather than fabricate event normalization. Move rules/notifications out of daily monitoring. Move connectivity and Wi-Fi together because real owner troubleshoots their relationship. Keep Usage separate due independent calendar and exact ledger. Make system resource task manager a domain, not a generic history filter. Keep LuCI separate because it must work offline.

### Cycle 4: complete competing concepts
| Dimension | A: Health console + drilldowns | B: Investigation studio | C: Personal evidence workspace |
|---|---|---|---|
| IA/navigation | Home, Network, Resources, Billing, Settings; events embedded | Explore, Events, Saved views, Billing, Settings | Home, Network, Usage, System, Activity; secondary Explore and Settings |
| Desktop | Compact vitals, one dominant status panel, drilldown | Aligned time series and query controls dominate | Home two-column; domains purpose-specific; Explore paired tracks |
| Mobile | Very fast status, expandable rows | Fullscreen single chart with metric selector; hard multi-series comparison | Five labeled primary shortcuts; vertical domain evidence; Explore stacks tracks |
| Journeys | One click to vitals, two/three to history | One selection to compare, multiple controls for quick health | 0–1 to daily facts, 1–2 to domain details, 2–3 to aligned comparison |
| Data visuals | Numbers, small bars, limited trend | Time series, min/max, overlays, timeline | Observations + purposeful charts, event lanes, exact tables |
| Troubleshooting | Sequential drilldowns, no common time context | Strong shared window, weak everyday context | Contextual domain evidence plus explicit fixed investigation |
| Main weakness | Manual cross-checking and unsupported status risk | High cognitive and query cost; sparse data exposes holes | Potential duplicate navigation and new route complexity |
| Complexity | Low-medium | High | Medium-high |
| Operation | Few default reads | Many simultaneous data requests unless strictly bounded | One overview plus bounded explicit domain/history reads, limited Home secondary fetches |

Heuristic evaluation (1–5, design judgment not measured user study; weights speed 25, accuracy 25, troubleshooting 20, mobile 15, cost 15): A=5/4/2/5/5 -> 4.15; B=2/4/5/2/2 -> 3.10; C=5/5/5/4/4 -> 4.70. Select C for capability and ownership fit, not ease. Keep A's glance hierarchy and B's synchronized range, reject topology-first and automated diagnosis.

### Cycle 5: adversarial review of C
Normal day: redundant header and 17 collector rows make Home tall. Slow Internet: generic chart browser forces repeated range selection. Offline: cloud page may fail completely; need local LuCI independently. High memory: used percent can be high with reclaimable cache, headline must be available RAM and PSI. Reboot: producer restart is not reboot; actual alert/boot evidence only. Heavy bandwidth: Wi-Fi deltas can include LAN and truncated rows; do not label as WAN consumers. Missing/stale: a green cached receipt is misleading; distinguish evidence state. Long range: don't offer unsupported rich series or raw pages beyond retention. Mobile: fixed bottom nav can obscure focus; show labeled shortcuts in normal flow or reserved safe area. First setup: distinguish new versus existing identity, disable before binding, avoid suggesting destructive re-enrollment. Repeated cross-links risk getting lost; preserve return context. Alert acknowledgment is not recovery. Billing period comparison can mislead if unequal elapsed days.

### Cycle 6: revised final concept and second critique
Home has exactly one summary health band, one concise vital block, separate billing preview and recent incident preview; no collector list or charts by default. Preview reads must be bounded and no extra recurring polling; user may disable/defer previews if budget fails. Domain pages expose current evidence, not history unless user requests it. Explore has one explicit common UTC window and at most three selected tracks; default no multi-fetch; raw/rollup selection per track with displayed effective bounds, no implicit join/causal score. Activity presents incidents and logs separately with common contextual range, no fabricated normalized full timeline. Settings segmented into stable subroutes, sensitive workflows remain mounted or guarded. Mobile has no duplicate nav menus, no hidden essential health. Distinguish green fresh evidence from unknown or prior producer. No claims of actual owner task timing until tested. Remaining tradeoffs: an additional billing/incident preview read on Home is valuable but must be measured; query budget gate can make them explicitly on-demand instead. Advanced history route compatibility is retained; no extra product-facing destination per collector.


## 7. Final information architecture and route contract

Use familiar words, one owner-selected router, no site hierarchy. Proposed canonical hash routes below; preserve existing #v2/Overview, History, Logs, Usage, Diagnostics, Alerts, Settings and allowlisted detail/stream/from/to/tier/compare parameters via explicit migration adapter, not arbitrary redirects. New route parser allowlists subsection, range and bounded track choices. Do not put owner IDs, credentials, free-form log queries or diagnostic payloads in URLs. Never persist auth callback fragments. Return focus to originating item; route restores accepted range on Back. Same-device/owner context required; switch clears scoped selection and cancels inflight reads.

```text
Home
Network
  Internet & traffic (default) | Wi-Fi | Traffic management | Interfaces & services
Usage
  Current/previous periods | Daily history | Imported V1 archive
System
  Resources (default) | Tasks & services | Kernel & hardware | Firmware & packages
Activity
  Incidents (default) | Logs & critical events | Diagnostics
Explore history (utility, contextual links)
  Single metric | Compare tracks | Service/queue detail | Firmware comparison
Settings
  Router & connection | Display & account | Alert rules & notifications | Data & privacy
  Reporting evidence (linked from Home, Settings and Activity)
```

Canonical routes use existing fragment convention, proposed #v2/Home, #v2/Network?section=wifi, #v2/System?section=tasks, #v2/Activity?section=logs, #v2/Explore?stream=cpu, #v2/Settings?section=data. Usage retains its canonical identity; new subsection parameter only after parser tests. Current Overview detail maps to owning domain and named detail; structural -> System/Firmware (cadence -> Reporting when directly linked). Current Logs/Alerts/Diagnostics become Activity subsections; old History maps Explore; old selected-history retains scoped context. Do not remove old bookmarks in first release. Avoid nested menus below one subsection level; only one selected section mounted unless required for guarded drafts.

Desktop: sidebar Home/Network/Usage/System/Activity, separator Explore history/Settings; compact router name and environment at top; header current context, refresh/pause only where live; account/theme in labeled popover. If only one router, render name and a small Change router action only if others exist (keep selector accessible when appropriate); no multi-tenant fiction. Phone: shallow router/read-state header, normal-flow labeled primary and utility navigation below it. No fixed bottom bar; wrap at narrow widths (Appendix B). Tablet 768–1023px: compact rail or top nav, single main column. No floating control hides focus. Back and deep link restore context.

## 8. Wireframes and page specifications

Wireframes are concrete layout targets, not screenshots or invented telemetry. Symbols [value] mean populated only by validated data. Each data state has its own layout, not arbitrary demo values.

### Home — answer “is everything OK?”

Desktop 1440px, max content width 1280px, navigation rail 192–216px:

```text
+ NICX Monitor   [router name]                         [refresh] [account] +
| Home        | Home                                     Observed [time] |
| Network     | INTERNET          ROUTER REPORTING      CLOUD SERVICE    |
| Usage       | [probe result]    [receipt state]       [maintenance]    |
| System      | [latency / age]   [last upload]         [last run]       |
| Activity    | -------------------------------------------------------- |
|             | [Specific issue(s) and next action; none loaded != none] |
| Explore     | NOW                             THIS BILLING CYCLE        |
| Settings    | Download [Mbps] Upload [Mbps]   [known GB] / [quota?]     |
|             | CPU [%]   Available RAM [MiB]   [cycle dates] [Usage >]   |
|             | PSI [state]  Temp [°C]          [coverage caveat]        |
|             | Network >          System >                              |
|             | -------------------------------------------------------- |
|             | Recent reported activity [load/retry or up to 3 items]    |
|             | [event / time / evidence]                    Activity >  |
|             | Reporting details >                                     |
+-------------+---------------------------------------------------------+
```

Phone 390px:

```text
[Router]                 [refresh] [account]
Home | Network | Usage | System | Activity
Explore | Settings
Home                 Observed [time]
Internet: [last probe] [latency / age]
Reporting: [state] [last receipt]
Cloud: [state]
[Actionable issue / unknown notice]
Download [Mbps]       Upload [Mbps]
CPU [%]               Available [MiB]
Memory pressure [state]   Temp [°C]
[Network >] [System >]
This billing cycle [known GB] [Usage >]
[coverage / dates]
Recent activity [Load incidents] [Activity >]
```

No full collector inventory, charts, raw IDs or four duplicate action buttons on Home. Connectivity summary only IPv4, label explicitly; unavailable probe = cannot establish connectivity. Fresh current valid results may use green, cached/stale cannot. Never headline “all healthy” from missing observations. Temperature display neutral unless a retained valid configured incident exists. RAM available amount is MemAvailable converted KiB->MiB; total Linux-managed memory in secondary label, no fake hardware total. Use actual interval Mbps; if missing show rate unknown and exact bytes on disclosure. If prior producer, disabled or clock uncertain show retained status in text.
Billing preview: one bounded current billing-cycle/combined-scope read per visit after overview, with explicit read time and coverage. Recent incidents load only on explicit request, capped at 3–5 returned records. See Appendix B for cycle rollover and preview budget. No extra recurring timers; refresh manually or on deliberate reentry, bounded cache, do not reuse after owner/device/erase/revoke boundary. If preview budget not met, use explicit Load buttons and honest not-loaded state. If no device, replace all with connection onboarding. If cloud offline, safe cached last accepted data only for same active session; never show expired scope or unauthenticated persisted telemetry. Local LuCI link is optional user-configured address, not guessed or automatically contacted.

### Network — distinguish ISP/router/Wi-Fi evidence

Desktop:
```text
Network                  [Current observations | Explore time range >]
Internet & traffic | Wi-Fi | Traffic management | Interfaces & services
Probe               Result            latency/loss/spread       observed
IPv4 / IPv6 / gateway / DNS [each actual available detail]
[interpretation: evidence, not cause]  [Investigate slow internet >]
Download [Mbps] Upload [Mbps]        [scope: combined / reported uplink]
[reported interval; exact bytes]     [History >]
[logical interfaces preview on demand] [SQM >] [Wi-Fi >]
```
Mobile: default probe list in stacked rows with primary result/latency; throughput pair; scope select; context links. Subsection navigation horizontal wrap or native select with accessible labels, not horizontal page overflow. Show no presumed default WAN health if link detail unavailable.

Internet & traffic uses shared overview and fetches connectivity detail on opening only, optionally traffic detail if scope chosen; do not fetch all stream details at once. Each probe has Available/Unreachable/Unknown plus observation time. Show loss only with verified packet counts, spread named two-probe spread rather than standardized jitter. Gateway reachability is not public reachability. Traffic current uses actual measured interval, separate directional values; no speed/capacity claims or fake LAN data. Show counter reset/gap as unknown. Interface rates only derived from exact deltas and validated interval. Scope selection never mutates billing policy. Explore slow Internet preset starts with traffic + connectivity and optional SQM or CPU, fixed window, clear limitations.
Wi-Fi: primary table of last observed stations with friendly name or salted identifier, radio/band, signal, association duration, interval link Rx/Tx if valid; explicit snapshot/coverage banner. Sort by strongest/weakest signal or comparable interval traffic, unknown last; show all reported radio rows and omitted counts; association snapshot not current complete device presence. Mobile rows two-line name and signal, disclose PHY, counters, retries and interval; no always-visible wide table. Client names owner API, do not send MAC/IP; can edit here or Settings, pending revision safeguards. Radio detail has frequency/width, interval busy share, survey/noise, station count and completeness. Separate PHY rate and observed link traffic. No per-client Internet ranking; show an explanatory empty feature note only where user seeks it.
Traffic management: start with reported qdiscs by interface/handle/attachment; configured SQM rates from current_structure, active bandwidth and capacity estimate only if actual observed, queue delay/backlog/drops/ECN and supported mode. Use label "Traffic management" not vendor-specific autorate screen. Show CAKE/fq_codel and kernel autorate_ingress as observed, no external controller state unless future contract. Per-tin table and selected queue comparison available, preserve selected identity/boot. No forced tuning/control actions. Counters cumulative; delta only if comparable windows exist.
Interfaces & services: routing status, up/pending/available, default routes, carrier/speed/duplex, error counts, WireGuard peer aggregate, conntrack capacity/offload flags, service checks including optional aggregate AdGuard. No offload effectiveness inference or raw addresses. Cross-link System/Tasks. Inventory only if selected.

### Usage — make data consumption a primary product

```text
Usage     [Billing cycle | Calendar month]   [Combined WAN v]
[Previous] [current period dates, timezone] [Next] [Current]
Known recorded data [GB]            [quota progress if configured]
Download [GB]    Upload [GB]         [coverage warning if applicable]
[Daily bar chart]                    [Today | 7d | 30d | custom]
[Compare previous period; actual elapsed caveat]
[Coverage & exact accounting details] [Export] [Billing settings]
[Imported V1 history: separate mode]
```

Mobile: amount, date, download/upload and quota before controls that are not relevant. One current-cycle navigation; no independent hidden daily date that implies current cycle when it is not. On explicit "Daily breakdown" request use selected local billing range if <=31 calendar days; otherwise show latest bounded 31 days with explicit label and date navigation. Today is its own timezone-local range. Chart grouped directional bars on common byte scale, gaps distinct from zero, numeric table exact bytes. For 31 days choose horizontal scrolling chart region only with accessible list/table, no page overflow. A day with no elapsed local date is not zero. Keep period revision pinned when navigating; current resets revision. Preserve dynamic scope catalog and inherited policy, combined quota never individual. Quota bar clamps visually but displays exact known amount and text when above quota; no forecast until defensible coverage model. Selected-period progress in elapsed days uses actual local calendar and excludes future; do not infer remaining ISP allowance as exact when missing. Show previous total, duration/coverage context, no percentage change by default for incomplete/non-equivalent periods. Coverage detail includes exact bytes, lower-bound unique reported wall time, possible additional boundary bytes and clock-uncertain all-retained bytes, retention/fragmentation, uncertainty adjacent to headline. V1 archive remains explicit, read-only verified manifest/pages and original UTC/provenance; never sum with V2. No query unless opened. All export scopes and revision safeguards preserved.

### System — answer “what is using my router?”

```text
System          Resources | Tasks & services | Kernel & hardware | Firmware
Available RAM [MiB of Linux total]       CPU [overall % / cores]
Pressure [PSI / source age]              Temperature [sensor °C]
[OOM / swap / reclaim evidence]          [CPU history >]
[Memory composition when opened, same snapshot basis]
Top reported service / process memory [Open task manager >]
[Kernel breakdown >] [Firmware & packages >]
```

Phone: available RAM + pressure first; CPU, per-core and temperature next; task manager direct shortcut. No "used memory" meter colored red by arbitrary threshold. Show Linux-managed total and available, explain MemAvailable includes reclaimable estimate. PSI some/full avg10, interval activity/alloc stall/OOM (boot cumulative vs delta), swap/zram separately. Kernel composition only measured mutually exclusive categories from same hardware snapshot; signed reconciliation difference shown separately, not converted into invented slice or clamped. MemAvailable is separate estimate, not component of composition. Show device-tree reservations separately from managed memory, no subtracting twice. Qualcomm details (IRQ, RPS/XPS masks, softnet, slab/allocinfo, zones, free orders, sockets, freq) in advanced collapsible panels, never write settings. Explicitly distinguish driver unobservable reservations and PSS/RSS incomplete.
Tasks & services: task-manager table with search/sort and view switch Service cgroup | Process group | Individual tasks. Service cgroup default only if usable; memory charges, peak/swap/CPU windows, coverage and verified instances; fallback to PSS only for comparable complete groups, otherwise labeled RSS. Don't combine categories. Expand member rows on demand, show package association, dependency list as metadata not attributed cost, omit counts. Per-task CPU bounded top 8, not exhaustive. Mobile compact name and primary comparable metric, expand other columns; desktop numeric right alignment, sticky headers inside labeled scroll region, local sort/filter, unknown last. Selected-service history max 2 from existing endpoint; no automatic per-process trend.
Firmware & packages: last verified inventory/capabilities, versions, configuration, dependencies; package inventory snapshot on explicit request, search locally; clearly show source boot, omissions and capture time. Firmware comparison matches retained raw uptime windows; report confounders. No package install action, no reboots or firmware flashing.

### Activity — understand what happened and what to do next

```text
Activity           Incidents | Logs & critical events | Diagnostics
[Recent / Open / Resolved] [category]         [Rules & notifications >]
[time] [incident] [open/closed] [evidence quality] [Investigate]
[time] [incident] [acknowledged?]             [details]
[bounded list / retention]
Logs: [range] [search] [severity] [service] [apply] [raw/critical]
       [grouped events, timestamp/clock quality] [next page/export]
Diagnostics: [supported kind] [request] [local consent help]
             [queued/claimed/expired/failed/completed] [result]
```

Default incidents view: latest bounded owner query, open first; local filter without additional reads, no claim all history scanned. Distinguish acknowledged and resolved; closing rule not proof recovered. Reboot event is reported boot evidence, not producer restart. Offline is missing receipt, cloud gap is scheduler state. Timestamp quality and event detection time displayed; no inferred outage interval or causal result. Investigate uses incident timestamp with supported range, preserves return context and selected billing revision when quota alert. Log lane shows routine versus critical stream, grouped count, exact search/filter and retained pagination; do not synthesize a global chronological join unless bounded complete pages and provenance make it safe. For mobile, stacked event rows, details on tap, search form collapsed except main text; keep applied filter summary. Raw text escaped and redaction caveats. Diagnostics bounded system/PPE/EDMA, no arbitrary shell; local consent and capability conditions, explicit request/cancel, lazy result, statuses not hidden; package inventory only existing supported path. No automatic capture.

### Explore history — investigation, not another general dashboard

```text
Explore                    [Frozen range: from → to] [1h 24h 3d 7d 30d]
[Scenario: Slow internet / Memory / Reboot / Custom] [Resolution: Auto]
[Track 1 Traffic (actual bounds / resolution / coverage)] [remove]
| observed points / buckets --- gap ---                     |
[Track 2 IPv4 latency (actual bounds / resolution / coverage)]
| same time-axis, different Y scale                         |
[+ Add track (max 3; explicit load)] [Events around this range >]
[Selected observation time / values] [keyboard slider + zoom/pan]
[Exact records (active track)] [export] [bookmark range]
```

Desktop align up to three separate charts by UTC x coordinate, no dual-axis overlay. Mobile stacked charts with same selected instant; one active track's numeric inspector, no hover dependency; preserve time window while switching. Default one track and no automatically fetching all scenarios. Slow Internet preset suggests traffic and latency; user confirms Load comparison; third selectable SQM/CPU/pressure/Wi-Fi. Missing raw connectivity details do not become numeric plot; use available rollups or retained detail table. Use existing per-stream raw/rollup reads, scope and snapshot fences independent; each track displays actual resolution and range, cannot claim one atomic synchronized sample. Historical frozen query not polled, explicit refresh/visibility recheck as existing retention contract. Cross-track cursors report nearest exact observation only with visible time difference; no interpolated values or implied simultaneity. Prefer fixed bounds across tracks; when tiers expand UTC bucket bounds, expose requested vs effective and do not clip partial bucket as exact. Raw pages cap 400, rollups cap 2160, events cap 100; pagination and truncation visible. Exact table and exports per track, no cross-stream fake join. Event overlay explicit separately loaded bounded incident/log list with markers at recorded detection time; if API doesn't permit matching entire range, use links rather than fake completeness. Selected service/queue raw history and firmware comparison retain own bounded selectors. No arbitrary saved dashboards or permanent server storage.

### Settings and Reporting evidence

```text
Settings: Router & connection | Display & account | Alerts | Data & privacy
Router [name] [Rename]     [environment / existing identity]
[Existing binding guidance] [Rotate credential] [Revoke access]
[Add new router] (secondary, only if genuine new identity)
[Registration capacity / successor recovery] (advanced)
Display: theme, timezone (router default), account sign out.
Alerts: rule list/editor, notification configuration/status.
Data: names (fallback), archive/export, deletion zone, privacy guidance.
Reporting: active receipt / collection policy / queue / loss / adaptive /
           cloud maintenance, current structure, per-stream technical evidence.
```

Existing credential lock, in-flight CAS retries, one-use enrollment expiration, in-memory token reveal/copy/hide, explicit revoke/erase confirmations, successor capacity and permanent retirement protections, export snapshots, rename revision checks and navigation guards remain unmodified semantically. No secrets in storage/logs/URL. On switch of Settings subsection preserve draft and credential UI or call existing leave guard; no silent unmount. Use existing account capabilities only (sign in/out; do not invent password/account deletion management). Data privacy clarifies local consent versus cloud erase; erasing history not same as deleting device. Reporting accessible from Home reporting state and Settings: last verified receipt/queue at capture, per-stream quality and source clock, applied cadence vs observation policy, cloud maintenance, adaptive and loss counters, configuration structure. No permanent all-collector list on Home. Exact timestamps and technical detail there. Initial loading, stale read, disabled, not enrolled, no consent all have separate labels.

## 9. LuCI — monitoring control plane, offline-first

Keep native LuCI view/form API, one mounted form and standard Save & Apply/Reset. No React or cloud charts; no new router package, RPC permission, network request, status read or data collector just for UI. Local status can work without cloud. Keep existing poll interval (idle every other 5s tick, active operation behavior unchanged); pause only if existing local poll permits and no verification guard is compromised.

```text
Nicx monitoring                        [Open verified dashboard]
Status | Connection | Collection & privacy | Support
Status:
  Service [enabled / running / stopped / unknown]
  Connection [saved target match / binding needed / unknown]
  Upload [last verified receipt / failure / age]
  Local buffer [allocated / pending count if known / limit]
  Protection [effective state / loss evidence]
  [Test saved connection] [Refresh status] [Troubleshoot >]
Connection:
  [Package channel / destination / verified identity]
  Existing router: [Bind existing] [Recover saved binding] [Rotate guidance]
  New router: [Enroll] (secondary)
  [Advanced predecessor/successor recovery]
Collection & privacy:
  Service enable toggle; adaptive collection; presets + effective summary
  Reachability settings / redacted logs / remote diagnostic dual consent /
  AdGuard aggregate consent / uplink mapping
  Advanced stream schedules (sample, publish, points, bounds)
  [Save & Apply] [Reset] [pending vs saved explanation]
Support:
  Local status evidence, test connection, restart telemetry only,
  requested snapshot workflow and consent, no router restart or network reset.
```

Phone: native LuCI layout, status first, 2×2 navigation if narrow, full-width primary buttons, one column workflow steps and grouped form values. Desktop: two columns only for status/evidence and actions, native forms full width. If destination unknown, no dashboard link and no credential transfer. Existing migration path: preserve identity, approved migration first, fresh credential for selected destination, bind disabled, verify saved HTTPS/identity, opt-in privacy, enable and Save & Apply, verify receipt; separate new router enrollment. Same-environment recovery and channel switch guards remain intact; do not use old credential in new environment. Test connection success proves HTTPS/device auth only, not migration/ingestion. Retain explicit disabled binding and recovery from interrupted UCI publication. No automatic action; read-only sessions disable writes and explain. Dashboard link only verified package target. No local billing approximation; link cloud Usage if available. Existing general OpenWrt status/realtime graphs/logs remain in native LuCI, do not clone.

## 10. Visual design system

Neutral low-chroma graphite light/dark system, one blue accent. Proposed tokens (validate contrast in actual theme): light background #f5f6f8, surface #ffffff, divider #d4dae3, text #17212f, secondary #4d5b6e, accent #2459ae; dark background #10151c, surface #171e28, divider #344050, text #ecf0f5, secondary #a9b6c7, accent #90b8ff. Semantic good/attention/failure/unknown colors independently validated; unknown gray, stale amber only when relevant, danger reserved for verified issue/destructive action. Do not conflate data quality with health. Label every state in text, shapes/patterns for comparisons. Chart series blue/orange/teal or distinct marker shapes; never use red/green alone. Use native system sans; base 14–15px desktop, 16 mobile forms, 12–13 secondary, h1 24/22 mobile, h2 18, numeric headline 28–32 (only important metric). Tabular numerals, right-align numeric columns, avoid monospaced whole UI. Spacing 4/8/12/16/24/32, 6px radius surfaces, no shadows except floating menu, no nested cards. Flat section headings and subtle rules. Desktop max content 1280–1440, 12-column layout for large view, two main sections rather than endless panels; mobile one column, 12–16 padding. Touch controls aim 44×44px, WCAG minimum 24×24 with exceptions only when justified. No decorative motion; reduced-motion media query, stable heights for skeletons, no spinner for ordinary background refresh. Theme/system preference from current user setting; router timezone default, account preference override. Focus outline 2px contrast, no clipped focus; standard semantic buttons/links/selects, accessible dialogs.

## 11. Visualization and interaction contracts

| Data type | Visual form | Semantics |
|---|---|---|
| Current rates, temperature, headroom | Plain numbers / paired values | Actual observation timestamp and interval, appropriate precision; exact byte table when needed |
| Raw gauges | Points; line segments only between valid comparable observations when explicit cadence and continuity establish it | Never connect across missing/unknown/producer breaks; no interpolated data |
| Rollup gauges | Points/mean line and min–max band only where actual fields exist | Show count/quality; CPU sample mean vs interval-weighted distinct; no percentile inference |
| Traffic raw interval | Rate only if validated monotonic duration; bytes as separate interval measure | Long rollups byte totals; rate of reported duration not wall-clock speed; no sum overlapping scopes |
| Billing daily/period | Directional grouped bars, optional quota progress | Decimal GB exact BigInt formatting; zero vs missing; no fake projected quota |
| Reachability | Observed state markers, not continuous uptime ribbon unless measured intervals justify | Rollup successful probe proportion is not uptime; separate missing |
| Resource composition | Horizontal measured buckets with reconciliation | No double counting; signed difference as text |
| Process/service resources | Sorted table and in-row bars | Same accounting basis, unknown last, coverage and omitted rows |
| Events | Timestamped markers/list | Detection/source time quality, no causal overlay claim |
| Firmware/selected detail comparisons | Paired observations/small multiples | Common retained uptime/identity, no interpolation/confounding claim |

Axes label unit and local display zone; UTC export and exact timestamp tooltip; time axis no overlapping ticks at narrow widths, compact units with exact inspector. Avoid forced zero for signed signal/temperature; percentage axes fixed 0–100 for percentages where meaningful, do not clip. Bars start zero; log axes opt-in only with explicit explanation; no smoothing; cap rendering at actual query bounds and optionally visual downsample preserving extrema/unknown gaps (exact table/export unchanged). Keyboard and touch inspection with range slider or list; click selected observation shows timestamp/value/count/source, focus visible. Shared chart frame must be responsive without squishing text, resize observers coalesced, memoized scale and formatters, no per-point expensive date formatter creation. No automatic animation from telemetry changes.

Time controls: current pages always current snapshot; Explore owns fixed UTC range, presets 1h/24h/3d/7d/30d/90d/365d only as supported; raw non-rollup max 3 days (events 7), custom bounds validation and exclusive end, auto resolution based on retention and bucket cap; distinguish selected requested bounds from expanded effective bucket bounds. Billing timezone/calendar independent. Allow display-local input with explicit UTC conversion only after DST ambiguity tests; until then retain labeled UTC custom input, user default display router zone. Zoom/pan local view without new query, explicit Load range to change query. History bookmarked allowlisted fields, no arbitrary URLs; same-device selection required. Pause stops browser reads, not router collection. Refresh within domain only unless explicit workspace refresh; global pause retained, state labels last accepted.

## 12. State matrix and safety

| State | Presentation and action |
|---|---|
| Loading first read | stable skeleton or compact status, no fabricated zeros; accessible status |
| Background refreshing | retain valid same-scope data, show small updating indicator, avoid layout jump |
| Initial read failed | scoped message and retry; no stale data from another scope |
| Refresh failed | same-scope last successful results visibly cached; neutral status, retry; no current claim |
| Stale / prior producer / different policy / uncertain clock | label reason and timestamp; keep evidence separate; no green or current diagnostic claim |
| Valid zero | explicit zero with unit |
| Never observed / unsupported / disabled / unavailable / skipped / partial | distinct human label plus technical details; if disabled link local configuration, no automatic enable |
| Missing router | setup choice, no dashboard filler |
| Session expired / permission denied | session recovery/login, clear scoped caches, never display prior user content |
| Retention truncation / reset | earlier data unavailable, coarser tier suggestion, restart fenced read |
| Diagnostic/credential/export/delete pending or unconfirmed | preserve in-memory state, clear retry and cancellation constraints, existing leave guard and confirmation |
| Offline LuCI / read-only | local status independently, unknown cloud state, no transfer or write when unauthorized |

Status uses freshness relative to server snapshot, and browser freshness relative to last successful fetch; a cached "recently connected" is labeled historical. Evidence quality cannot prove healthy state. No automatic diagnosis or action recommendation requiring unavailable data. Escape raw content and avoid injecting HTML. Preserve existing channel isolation, RLS, owner session and explicit consent.

## 13. Frontend architecture and backend coordination

Keep React/TypeScript/Vite, shared Zod schemas, current query cancellation/cache/route intent, exact arithmetic and owner scoped access. Split V2Workspace into shell/context, route adapter, Home, Network, System, Activity and Settings controllers. Create small typed presentation adapters (measurement/status/time/coverage) on existing contracts; avoid universal generic metric registry that hides domain semantics. Move Detail into reusable owner/revision/producer scoped hook and typed domain components; current overview shared only on active current-domain routes; do not keep all pages mounted. Reuse current Suspense/lazy modules, PageBoundary, export, archive, billing and credential state machine. Domain views own their queries and mutation guards. Route switch cancels unneeded requests; no cache reuse across owner/device, producer fences, retention generation or erase. Settings subroute must retain guarded operation state. History comparison uses existing independent useV2Query hooks, one bounded selected track per component (stable keys), explicit selection cap, independent errors. No new global state framework, chart library or service worker; no hidden background fetcher.

Backend/API changes not required for first implementation. Genuine future gaps (separate coordination with Agent03/owner; not automatic scope):
- Per-device WAN accounting, all-client discovery and historical association need new privacy-aware native and backend contract, offload correctness and storage budget; do not implement approximation. Existing station intervals satisfy observed Wi-Fi-link activity only.
- Full synchronized incident timeline across arbitrary ranges requires bounded event cursor/normalization and provenance, not necessary for first version; current Activity lanes and links suffice.
- External SQM autorate controller telemetry requires verified controller contract and native source, not guessed script names.
- Optional lightweight Home composite preview endpoint only if measured read costs justify it and owner approves; avoid gratuitous schema changes. Initial plan uses existing endpoints. No need for agent change just to render UI.
- No true provider meter, all-driver memory, long per-process history or percentile aggregation; explicit limitations.

## 14. Performance budgets and operational strategy

Baseline compare exact fca717c vs final candidate and report both previous draft and new product. Use synthetic owner fixture and local built assets; no actual hosted Beta reads or real credentials. Existing active visible-page refresh 60s; inventory 10min when known / 60s discovery; hidden tab no periodic reads; preserve. On Home initial: existing inventory + one owner_overview, at most one current-cycle monthly preview; incident preview is explicit only (counted separately); no collector_latest/current_structure/history/daily/archive/diagnostics/rules prefetch. Recurring Home only existing overview/inventory cadence; no new preview timer. On Network/System initial: one overview plus selected necessary detail (one, max two if independently justified), others on explicit opening. Existing revision-fenced detail refresh only if observation pointer changes; no structural reread for unrelated live changes. Activity only selected lane query, rules separate; no full log scans. Explore at most 3 explicit bounded tracks, no periodic fixed-range queries except existing retention recheck; active same-scope history delta behavior preserved. Cache owner/device/range/tier/revision/retention scoped, cancellation on change; no unsafe stale cache. No changes to router transport cadence, data collection, Worker cron, SQL schema or provider settings.

Acceptance targets (not claimed measurements): initial JS gzip closure <= previous exact baseline +5%; CSS budget report raw/gzip, no new large dependency; compare total assets; cold fixture LCP <=2.5s, interaction target <=200ms, CLS <=0.1 under defined local Chrome desktop/mobile CPU/network throttling, report median and range across at least 5 matched runs, lab not field INP; no regression >10% in comparable query count/bytes except explicitly budgeted Home previews; no new LuCI RPC polling, asset gzip and fixture CPU/DOM measured; exact hardware PSS/CPU deferred to authorized physical validation, no claim from emulation. Use benchmark-v2-dashboard-bundle.py and benchmark-v2-viewer.cjs where applicable, instrument request paths/count/bytes and chart interaction duration; record environment, exact refs, failures. Limit browser concurrency if WSL unstable; do not stop other agents. No provider spend increases without measured justification.

## 15. Journey walkthrough and acceptance targets

These are cognitive walkthrough estimates, not observed usability study timings. Count meaningful selections from authenticated Home, not mouse movement, and exclude network latency; actual timed test required.

| Journey | Path and intended selections | Expected answer/failure |
|---|---|---|
| 1. Router health | Home 0 | Separate probe/reporting/cloud + source age within 3s; unknown explicitly |
| 2. Slow internet | Network 1 → Investigate 1 → Load paired tracks 1 | Traffic/latency plus chosen SQM/CPU, aligned range; unavailable detail labeled, no ISP blame |
| 3. Heavy bandwidth consumer | Network → Wi-Fi (2) → sort observed link traffic (1) | Rank only comparable reported station intervals; clearly state all-client WAN attribution unavailable |
| 4. High memory | System (1) → Tasks (1) / Kernel (1) | Available RAM/PSI first; separate cgroup/PSS/RSS; missing group coverage explicit |
| 5. Current bill | Home preview (0) or Usage (1) | Recorded current-cycle bytes/date/quota, exact coverage caveat |
| 6. Overnight outage | Activity (1) → incident (1) → investigate (1) | Retained event detection and nearby range; silence not outage duration |
| 7. Reboot | Activity (1), reboot filter (1), details (1) | Actual boot evidence/clock quality; producer restart not reboot |
| 8. Compare performance | Explore (1), select tracks/load (1–2) | Fixed shared range, independent tiers, counts, no fake causal conclusion |
| 9. SQM/autorate | Network (1) → Traffic management (1) | Configured vs active/estimate/throughput; unsupported external autorate unknown |
| 10. Telemetry stopped | Home reporting (1), Reporting evidence (or direct link) | Receipt, queue at capture, adaptive, cloud state; local LuCI path if cloud unavailable |
| 11. Local setup | LuCI Status → Connection → bind or enroll → verify → collection Save & Apply → receipt | Existing vs new identity clear; no silent enable/credential reuse; recovery safe |
| 12. Phone daily use | Home/Network/Usage/System/Activity direct labels | Same facts at 320/390px, no page overflow, no hover-only interactions |

Adversarial re-evaluation: scenario 3 cannot be fully satisfied without backend support; explicitly communicate limitation rather than hide. Scenario 6/7 may have no retained event; show absence of evidence, offer bounded Logs and history; never claim nothing occurred. If offline cloud entirely unreachable, web cannot prove local health; LuCI independent. If no billing coverage, no estimated ISP total. If two compared tracks have different effective UTC buckets or missing values, no implied synchronized sample. If operation in progress, navigation guard intentionally costs extra confirmation.

## 16. Implementation phases and dependencies

Keep existing draft PR34 (<=140 changed files), normal fast-forward commits, no merge/deploy. No dependency on Alpha cutover. Baseline failing browser CI must be triaged and fixed without weakening behavior; validate exact head before further broad changes. Product spec tracked as docs/product-design-v2.md; private coordination outside Git.

P0 Evidence and contracts: document capability map; inspect exact CI logs and fix genuine pre-existing regression; establish baseline screenshot/fixture request measurements.
P1 Navigation and state: typed new route/subsection adapter, legacy bookmarks, shell mobile/desktop, state/measurement components, owner/device context and focus. Test parser, guards and no extra requests. Move current existing routes as functional placeholders only while implementing; don't delete capabilities.
P2 Home and Network: short status, vital summary, bounded previews, direct links; network domain with typed current probe/traffic/Wi-Fi/SQM/interface views, separate evidence and safe detail hooks; no all-collector default. Tests missing/stale/current, scope.
P3 Usage and System: billing primary current-cycle and explicit daily ranges, coverage, archive; task manager and resource views with exact accounting and bounded drilldown; package inventory; preserve API and tests.
P4 Activity and Explore: split incident/rule/notification UI; log/diagnostics lanes; explicit bounded comparison tracks with shared range/inspect and retention semantics, old selected-detail/firmware comparisons. Context returns and deep links.
P5 Settings and LuCI: settings segmented with guarded mutations, reporting evidence; offline local status and task-oriented forms, preserve native RPC/ACL and save semantics. No extra dependencies.
P6 Visual system consolidation: remove replaced styling/layout code only after parity; shared chart frame and state patterns; theme/reflow/keyboard/manual design review, before-after screenshots for every main page and state. No unrelated release files.
P7 Qualification: unit/typecheck/build, complete all fixtures and CI, feature map, request/bundle/runtime benchmarks, manual accessibility walkthrough, review all open findings. Draft stays draft pending owner merge authorization.

Retain (logic): shared schemas, query/cache/timezone/range, exact arithmetic, route guards, archive/export/erase, credential lifecycle, selected-history/boot comparison, all domain detail renderers until extracted, UI primitive behavior. Replace: V2Workspace monolith/LivePanel collector list, generic all-history form layout, settings monolith, LuCI status organization, CSS overrides consolidated. Split V2CollectorDetail by domain after tests. Remove only obsolete visual duplicates (duplicate header/title/actions, nested cards, collector primary menu, redundant badges); no functional API removal. Old hashes supported through adapter. Never remove tests to fit UI.

## 17. Validation and explicit acceptance criteria

- Exact source/branch checked; no unintended files, no merge/deployment/hosted reads, no router changes; PR <=140 paths, product-only docs tracked.
- Home at 390×844 and desktop 1440×900 shows the three distinct status categories and first vital pair without collector rows; at 320px allow normal scrolling and no page horizontal overflow; snapshots and uncertainty readable.
- All 17 periodic collectors + structural, logs, critical, diagnostics, alerts, selected histories, billing and archive reachable in owning domain within 1–3 meaningful actions. Feature parity checklist maps old tests/control behavior to new paths. No data semantics weakened.
- Network shows actual probe availability, signal/link counters, scoped rates; unknown/partial/truncated states tested; never imply all-device WAN traffic or ISP cause.
- Memory accounting fixture validates MemAvailable, PSI, signed reconciliation, PSS/RSS/cgroup nonadditivity, missing dependency costs. SQM fixture validates configured/active/observed/unknown distinctions. Billing tests exact uint64, zero/null, boundaries, DST, policy revisions, coverage, unallocated and archive separation.
- History tests raw/rollup tiers, retention/reset/generation, frozen vs live, bounded tracks (<=3), shared range, local zoom/inspect no extra reads, exact exports, missing gaps, mobile keyboard/touch; no fake multi-stream snapshot.
- All 12 owner journeys walked through with synthetic fixtures; record interaction counts, task time estimates vs actual stopwatch/browser evidence, limitations. No claim of real owner satisfaction without owner feedback.
- WCAG 2.2 AA target: contrast 4.5:1 normal text/3:1 large and UI; focus visible/not obscured; keyboard all controls, named landmarks, semantic headings/tables, 320 CSS px reflow and 200% text zoom, touch targets, no color-only state, reduced motion, screen-reader review (manual if available). Axe checks in both themes on every main page, loading/error/stale/empty/long table/credential confirmation; automated checks not certification.
- LuCI fixture desktop/mobile/narrow, offline/read-only, stale/invalid target, binding/rotation/recovery/successor, consent withdrawal, preset preservation, uplink validation, Save & Apply/Reset, same-device identity, no extra RPC/polling.
- Tests: pnpm --filter @nicx/dashboard typecheck/test/build, pnpm test:browser with 4 viewports and actual production profile; native LuCI health/presets; required PR CI on exact final head; preserve historical immutable oracles. Browser tests should assert user-visible outcomes and safety, update selectors only when behavior preserved. Screenshots actual rendered synthetic pages (not mockup), before fca717c / after exact final; include mobile/desktop light/dark. Record baseline + after JS/CSS, load, response/request count, chart interaction, LuCI asset and fixture overhead; disclose physical/hosted verification excluded.
- Review gate: no unresolved blocking findings, no unsupported claims, documented remaining limitations and exact checks; draft until owner approval.

## 18. Independent self-review (role-based design review, not a separate human reviewer)

Owner: Home gives evidence quickly, billing directly visible; reject extra collector menu and forced configuration. First-time user: setup explicitly distinguishes existing vs new; unknown environment blocks transfer. Technical power user: every raw collector, structural detail, IRQ/softnet, package/task and selected history accessible; no feature loss from simplifying navigation. Mobile: labeled primary routes, no mouse-dependent chart; test focus and long tables. Product designer: clear page purpose; duplicate Overview/History routes replaced, not multiple overlapping nav paths. Frontend architect: existing typed contracts/guarded state reused; route adapter and bounded tracks avoid giant framework. Network engineer: reachability, link, PHY, throughput, reporting and uptime not conflated; no per-device WAN inference. Accessibility specialist: status text + focus + touch + reflow, no automatic certification. Performance engineer: explicit preview request tradeoff, no new recurring requests, fixed windows, lazy detail; measure rather than claim. Critical reviewer: remaining risk is insufficient current evidence for definitive health and consumer ranking; show unknown honestly. Second critique resulted in one short Home, no default charts/collector list, separate Activity lanes, separate billing/time context, explicit bounded Explore load and safe local recovery. Rejected configurable dashboard, topology map, automatic root-cause diagnosis, universal score, global time filter, app-specific autorate schema, extra frontend dependencies.

## 19. Risks and limitations

Actual user feedback, final full manual visual audit, complete screen-reader testing, current CI fixes, runtime measurements and physical/hosted acceptance remain outstanding; this is an implementation-ready specification, not completed UI. Repeated prior WSL restarts interrupted browser work; preserve logs, use sequential fixtures and GitHub CI rather than assuming local stability. Existing exact latest head browser checks failed; inspect/fix before marking ready. Existing historical docs contain V1 and older V2 checkpoints; selected source takes precedence. Preview read cost and retention-limited aligned comparison are explicit tradeoffs. No actual data migration, deployment, production interaction, release or router operation authorized here. Backend additions require existing ownership coordination, not new approval for ordinary frontend work. Do not declare “best possible” or full journey usability until implementation and owner review.


## Appendix A. Independent phone wireframes and interaction decisions

These are 390px portrait content-order wireframes; 320px uses the same single-column hierarchy with wrapped labels and no page overflow. Bracketed values are contract-backed placeholders, never invented values. Common top header contains router identity, current environment and a labeled menu. Primary and utility navigation are normal-flow directly below the header. The repeated destination labels at the end of early wireframes denote available routes, not a fixed footer or a second navigation. Desktop side rail does not simply shrink into a narrow table.

### Network: Internet & traffic

```text
Network                       [menu]
[Internet & traffic v]       Observed [time]
Internet checks
IPv4        [result] [latency]
IPv6        [result] [latency]
Gateway     [result]
DNS         [result / timing]
[Evidence details v]
Download [Mbps]   Upload [Mbps]
[Reported scope v] [interval / age]
[Investigate slow internet]
Wi-Fi >   Traffic management >   Interfaces >
```

The user sees reachability, speed and next action before advanced link details. Switching subsection is not another history fetch. The full probe evidence is one bounded detail query; no live station table is fetched until Wi-Fi is opened.

### Network: Wi-Fi and traffic management

```text
Wi-Fi                        [section v]
Last station snapshot [time / coverage]
[Search names] [Sort: signal v]
[Name]        [signal] [band]
              [link rate if observed] [details]
[Name]        [unknown] [details]
[Radio details v]
[Not a complete WAN-consumer inventory]
Traffic management >
```

```text
Traffic management           [section v]
[Qdisc/interface selector]
Active [reported rate/mode]
Configured [rate if reported]
Observed throughput [link or value if available]
Queue delay [avg / peak]     Backlog [value]
[Tins v] [Counters v]
[Compare queue history]
```

A station interval-rate sort must include its direction, common accounting basis, and missing/omitted rows; do not rank absent Ethernet devices. SQM selected queue identity remains explicit.

### Usage

```text
Usage                         [menu]
[Billing cycle | Calendar month]
[scope v]
[<] [start – exclusive end] [>]
Known recorded [GB]
Download [GB]     Upload [GB]
[Known usage / configured quota]
[Coverage / clock uncertainty]
[Daily breakdown]
[Today] [7d] [30d] [Custom]
[Grouped bars, scroll region if required]
[Previous period] [Coverage detail v]
[Billing settings] [Export]
[Imported archive >]
```

The current total, dates, scope, coverage caveat and optional quota must fit ahead of detailed methodology. Only one active daily range; changing it does not change billing policy.

### System

```text
System                        [section v]
Available RAM [MiB] of [Linux total]
Pressure [PSI state / age]
[OOM / swap evidence]
CPU [overall %]    Temp [°C]
[Per-core detail v] [History >]
[Tasks & services >]
[Kernel & hardware >] [Firmware >]

Tasks & services:
[Service cgroup | Process groups | Tasks]
[Search] [Sort v] [accounting basis]
[Name] [memory] [coverage] [expand]
[Name] [memory] [coverage] [expand]
[Member details / dependency metadata]
[Selected service history]
```

No hard-to-read compressed desktop process table; each collapsed row has a useful summary and expands without fetching unrelated history. A scoped table view remains available for exact columns.

### Activity

```text
Activity
[Incidents | Logs | Diagnostics]
[Open / recent / resolved v]
[time] [category] [state]
[evidence / quality] [Investigate]
[time] [category] [state] [Details]
[Retention / latest bounded results]
[Rules & notifications >]

Logs:
[range] [Search message]
[Severity/service filters v] [Apply]
[Grouped event rows with exact time]
[Next records] [Export]
```

An incident click opens a dedicated detail/return context; it does not acknowledge the event or claim a cause. Diagnostics tab keeps request and result status in the same accessible flow.

### Explore

```text
Explore                  Frozen [time]
[Scenario v] [Range v] [Apply]
[Track 1: metric / actual tier / coverage]
[Plot, fixed x range, accessible inspector]
[Track 2: metric / actual tier / coverage]
[Plot, same requested range]
[+ Add track (max 3)]
[Inspect selected instant / observation list]
[Events around this time >]
[Exact active-track records v] [Export]
```

Mobile does not require simultaneous full-screen charts; stacked tracks share cursor context and each can expand. No hover-only tooltip, no ambiguous auto-follow while inspecting. Back returns to the incident or domain, not an arbitrary default page.

### Settings, reporting and setup

```text
Settings
Router & connection >
Display & account >
Alert rules & notifications >
Data & privacy >
Reporting evidence >

Connection:
[Selected environment / router identity]
Existing router [Bind/recover guidance]
[Rotate credential] [Revoke]
[Capacity / successor recovery v]
New router [Add] (secondary)

Reporting:
[Last receipt / source age]
[Queue at capture / adaptive / loss]
[Cloud maintenance]
[Collection quality / schedules v]
```

```text
Connect monitoring
No registered router / binding unknown
[Verified environment or blocked explanation]
Existing router
[Recover / bind original identity]
New router
[Enroll new identity]
[Why these are different v]
```

Settings subsections keep pending secure operations and drafts guarded; a shortcut is not permission to navigate away from unconfirmed writes. A session-expired state replaces rather than overlays a prior owner's content.

### LuCI phone

```text
Nicx monitoring
[Status] [Connection]
[Collection & privacy] [Support]
Service [state]  Binding [state]
Last verified upload [time / unknown]
Buffer [allocated / pending if known]
Protection [effective state]
[Test saved connection] [Refresh]
[Open verified dashboard if available]

Connection:
[Package target / current destination]
[Existing identity] [Bind / recover]
[New router] [Enroll]
[Advanced recovery v]
[Read-only / disabled requirement]
```

No hosted telemetry needed to render local state. The native Save & Apply and Reset remain available for staged collection changes; credential actions retain their own existing verification and confirmation.

## Appendix B. Second product rethink — binding refinement decisions

**Revision:** 2026-12-04, after the initial 650-line specification. This appendix is normative where it narrows or supersedes an earlier optional design. It is a design review, not implementation evidence. Source witness: a7b82366ee09ab003eff17c45fa5311387835738; integration fca717c022c0009d048484a2343ca88a76df2441. Rechecked the active query cancellation lifecycle, raw/rollup SQL bounds, billing schemas, live snapshot derivation, current workspace and LuCI saved-state guards. Do not mistake historical documentation for active contracts.

### B1. Diverge again: ideas rejected, adopted or deferred

The first concept is too easy to implement as five smaller dashboards. Challenge it as a complete product. Explore a one-page command center, symptom-led guided troubleshooting, a phone-first daily briefing, a continuous incident diary, a user-configurable widget board, and a context-preserving evidence workbench.

| Alternative | Strongest argument | Adversarial objection | Decision |
|---|---|---|---|
| Single page, all details on scroll | Everything discoverable at once | Huge page, expensive reads, poor mobile navigation, unrelated data | Reject; use a concise Home and domain routes |
| Guided symptom wizard | User does not need technical vocabulary | False authority, forced branching, frustrating for experienced owner | Adopt explicit contextual investigation presets only; no automated diagnosis |
| Daily briefing, no main charts | Quick phone glance and relevant changes | Cannot claim changes without comparable observations; no detail for troubleshooting | Adopt current evidence + reported incidents, not generated narrative or unsupported change claims |
| Activity diary as main page | Useful for overnight failures | Sparse log consent, expired records, cloud silence; no events does not imply no problem | Keep Activity as distinct domain and short on-demand Home preview |
| User-customizable dashboard | Owner can choose every metric | Maintenance, extra preferences, endless layout states, destroys task-first hierarchy | Reject widget editor; limited theme/timezone/billing preferences only |
| Evidence workbench everywhere | Shared time cursor and rich comparison | Every page becomes analytics tool, heavy query and navigation cost | Adopt explicitly invoked Explore only; current and billing pages keep their own time contexts |
| Four destinations by merging Usage and Network | Fewer navigation entries | Hides most frequent independent calendar task; billing scope is not current traffic | Retain Usage as first-class |
| Six primary destinations with separate Wi-Fi | Direct station lookup | Excess navigation for one router, duplicates Network | Keep Wi-Fi as one-click subsection from Network and relevant Home link |

Second criticism of the winner: too many layers of navigation, generic "investigate" actions, inaccurate "current" wording, ambiguous preview freshness, misleading time-series completeness, mobile footer crowding, and a plan that permits implementation choices to drift. Refine by fixing deterministic defaults below. Do not add a feature merely because another product has it.

### B2. Product defaults and layout decisions (final)

- One task per surface: Home = quick check; Network = delivery path evidence; Usage = metered recorded data; System = resource headroom and attribution; Activity = what was reported; Explore = historical comparison; Settings = change monitoring preferences and account; Reporting evidence = technical health, not another top-level navigation.
- Primary nav always five named destinations. Desktop utility links Explore and Settings are visible. Phone uses a compact two-row normal-flow navigation directly below router header, five primary labels and two utility links; **no fixed bottom bar in the first implementation**. At 320px use three columns wrapping; at 390px may fit five in one row only if minimum targets and text fit; no tiny labels. This supersedes the earlier optional fixed footer. Header and navigation scroll naturally, with a compact "Back to top" only if necessary. No nested drawers/menu plus duplicate nav.
- Each domain starts with a title and one short context line; subnav is links/buttons with aria-current, not tabs unless true tab semantics and arrow-key behavior implemented. On phone use two rows or labeled select when links cannot fit; prefer links for discoverability. All subsections deep-linkable, browser Back works. At large desktop cap content width; no stretched single-row metrics with excess whitespace.
- No separate onboarding wizard route for a registered device. When no device exists, Home becomes a connection start screen; Settings retains all existing controls. No auto-created device, no automatic LAN address, no QR setup unless supported. One router name prominently, environment "Beta" or "Stable" as quiet text from verified package/host mapping (Alpha uses Beta target; do not claim build version from environment alone).
- One dominant action per section, named for result ("Inspect last probe", "Compare traffic and latency", "View task memory", "Check reporting", "View billing"). Avoid generic "View details" without context. Exact data accessible from domain via disclosure, not a tooltip-only icon. Put important uncertainty adjacent to the value rather than in a paragraph at bottom.
- Do not add a second top-level archive or diagnostics route; retain existing legacy bookmark adapters. Keep billing policy in Usage, link from Settings without duplicate independent form. Keep alerts rules in Settings, incident acknowledgment in Activity. Client renaming lives in Wi-Fi with a fallback Client names settings subsection. A single canonical implementation for each mutation.
- Desktop and phone use same data semantics and reading order. Phone prioritizes value, status, reason, action; advanced columns become expandable details, not removed. Use browser-native inputs and dialogs with proper focus; do not build custom gestures. Horizontal scrolling only in explicitly named chart/table regions. Empty space is not inherently a problem when it improves scan speed; avoid unnecessary divider density.
- No charts or decorative status scores in default Home. No promise of current changes or trends without an actual comparison. User can request a relevant trend through Explore.

### B3. Cross-cutting evidence grammar — implement once, use everywhere

There are three independent clocks: source observation/monotonic interval, server snapshot/commit/receipt, and browser successful read time. A server response can be fresh but the observation stale; the router can report regularly but a collector unavailable. A paused browser can still have fresh-looking cached server timestamps. A local clock jump cannot be silently interpreted as old or new source data. Derive an explicit presentation object from validated values and context, not from CSS class names or a single boolean. Keep current wire enums intact.

| Axis | Values and rendering |
|---|---|
| Scope | current owner/device/generation and stream pointer; mismatch => blank/loading, no previous scope content |
| Read state | first loading, successful, refreshing, failed with retained result, failed without result, paused, browser offline hint; connectivity hint not proof |
| Observation availability | valid, partial, unavailable, unsupported, skipped, never received; disabled policy separate |
| Source freshness | within reported publication window, older, prior producer, different policy, unknown/uncertain clock |
| Evidence claim | reachable/unreachable last probe, receipt recently observed/missing, maintenance last run, measured value or no conclusion |
| Provenance | effective observation timestamp with quality, received/commit timestamp where provided, read age, applied policy and interval only in technical evidence |

Default value format: em dash with adjacent human-readable reason for unavailable; actual zero is 0 with unit. Show negative values only for meaningful signed metrics (signal, reconciliation, temperatures). Use compact visible time/age; absolute date/time and timezone in details. For ordinary readings show reasonable precision (Mbps 1–2 decimals or more when nonzero would round to zero, CPU 1 decimal, KiB converted to MiB); exact export/table preserves source. Do not round tiny nonzero to misleading zero; use “less than” threshold with exact inspector. No repeated raw IDs on Home. A compact global read-state line plus per-metric exceptional badges/text is preferable to full duplicate freshness prose for every normal metric.

Fresh favorable semantics require same scope, current producer where applicable, valid field, known clock and policy freshness, successful read and active recent browser view. Partial data may show an observed field with partial qualifier, but no overall healthy green verdict. On pause/read failure/hidden-resume/overdue read, immediately neutralize current status; display “Last reported …” and snapshot time until a valid refresh. Use elapsed time measured since successful read (monotonic session clock where feasible); if uncertain, neutral. A visibility resume must not show stale green while refreshing. No ticking request or rerender loop just for age; update age at coarse local cadence and only for visible current screen. Never treat user pausing dashboard as router paused. Server future clock/unknown timestamp => age unknown, not zero.

Action feedback: inline pending next to triggered control, success only on verified result, unconfirmed state and safe re-read/retry when uncertain, errors remain until addressed/dismissed; no global toast storm or success-only banner that hides error. Background polling should not repeatedly announce unchanged values to screen readers; announce meaningful state transition or explicit result in polite role=status, urgent actionable failures role=alert sparingly. Use focus return, native confirmation or accessible dialog, stable headings and aria-busy on updating region, not entire app. Never disable navigation globally except existing pending credential/destructive guard.

### B4. Final Home composition and adversarial states

Replace the previous three equal visual cards with compact evidence rows within a single status band (desktop columns allowed only when adequate width). The first two lines answer Internet and reporting; cloud maintenance belongs third, visually quieter when normal but promoted if delayed/unknown. A fresh failed IPv4 probe is “IPv4 probe failed”, not “Internet down”. A fresh reachable probe is “IPv4 probe reached target”, not “Internet healthy”. A missing receipt is “No recent upload received”, not “Router offline”. Cloud read failure and maintenance delay are different. For current owner no global health score or universal green state.

Home hierarchy, phone 390px: router and read state; compact nav; status band; one concise relevant issue/unknown line; paired measured rates; available RAM/PSI/CPU/temperature as four compact values; current billing amount/date/coverage; activity link/preview. On 320px allow normal scroll; acceptance requires status and first vital pair visible with readable targets, not forcing all information above the fold. On desktop put billing beside vital metrics and activity below; no three-column widget maze. Prioritize actionable issue if current evidence warrants it, but never rank severity using invented thresholds. If several verified incidents are loaded, open first with explicit count restricted to loaded records. Do not hide cloud/read-state problems behind a healthy probe.

Deterministic preview decision: Home initial budget = inventory if needed + overview + **one** billing summary once per visit (combined scope, current billing cycle), after overview; no default incident query. Label billing explicitly "Current billing cycle" even if Usage preference is calendar month; link opens matching cycle and combined scope without changing user's saved preference. If initial query cannot be justified by measured cost, default to “Load current billing cycle” button (document measured decision). Billing preview has own successful-read time, dates, policy revision and uncertainty; not a live ISP meter. When crossing returned period end while visible, invalidate and show “New cycle — refresh usage” until explicit refresh or reentry; never relabel old total as current. If cached result used after reentry, validate owner/device, mode, cycle bounds and policy revision or fetch again. Monthly API lacks computed_at; label browser successful read time, not invented server calculation time. Never show a quota unless independent policy matches scope and mode. When one byte direction absent, show known direction and combined unavailable, no synthetic lower bound presented as total.

Activity preview is user-invoked "Load recent incidents" with at most 3–5 returned records, explicit bounded query and open-first ordering; no “no issues” before query, no automatic recurring read; no use of optional log exports as prerequisite for overview. Always visible Activity link. If no incident loaded, status band is based only on overview. On user load display timestamp and “Latest reported incidents” not an exhaustive overnight summary. Home must still work if billing/incident request fails, no blocking entire page.

| Adversarial state | Expected first useful experience |
|---|---|
| Cloud inaccessible | Scoped failed-read notice, retry, no new claims from cache; local LuCI guidance (not guessed address) |
| Fresh receipt and disabled probes | Router recently reported; internet reachability not measured; link to Network/config guidance |
| Fresh probe failure and no recent receipt | Probe is historical unless freshness evidence still supports label; reporting missing; no ISP blame |
| High RAM used but available headroom | Headroom + PSI, no arbitrary red percent |
| New router/no active producer | Waiting for registration/first upload, distinguish bound from new, setup link |
| Cloud scheduler delayed but router reports | Independent maintenance issue, reporting remains separately evidenced |
| Billing rollover while open | Old period remains historical, new total unknown until fetched |
| Paused view / resume | Explicit last report, no green current until refreshed; no changed labels implying device state |

### B5. Network details — make the troubleshooting path actionable

The network page must first answer “what was measured on the path?” not display raw networking features. Group probes as local gateway, public IPv4/IPv6, DNS; show availability separately from outcome. Failure of one test is not failure of every layer. Provide noncausal conditional help only: e.g. gateway probe reachable/public probe failed => investigate public path or probe filtering; IPv4 reachable/DNS failed => inspect resolver evidence; no recent receipts => current conditions unknown, open local LuCI. Do not derive these sentences when samples are stale, partial or different times without explicit qualifiers. No invented speed test or automatic external probes. Give every probe observation timestamp and packet counts when present; show loss and two-successful-reply spread only for fields actually reported. A DNS duration from failed test is not success latency.

Throughput: default paired Rx/Tx combined latest measured interval, compact unit labels, scope detail selected explicitly. On current traffic detail support only validated fixed/dynamic uplink fields; maintain router perspective, label download/upload consistently. LAN and radio counters not added. Use exact BigInt arithmetic and monotonic duration; counter reset/identity change/missing interval means rate unavailable. Comparison presets: "Slow internet" selects traffic + IPv4 latency/reachability evidence; "Wi-Fi issue" selects Wi-Fi summary plus traffic; "Queue delay" selects SQM plus traffic; third track explicit. **No raw rich-series N+1 detail reads to populate charts**. Existing raw history projections contain numeric core fields only; other stream raw rows expose metadata and lazily read detail. For connectivity/SQM/Wi-Fi/pressure use supported hourly-or-coarser summary for numeric plot, clearly label actual granularity. If user chooses one-hour window, either show retained hourly bucket with expanded bounds or raw observation table, not synthetic fine resolution. The UI must expose this limitation before loading. Current detail remains available independently.

Wi-Fi: label "Observed Wi-Fi stations" not "Connected devices" or "All clients". Friendly names from owner-scoped lookup once per view when needed; stable salted ID fallback, no raw MAC. Show radio/band, signal, last snapshot and measured association duration (not calculated last-seen for absent clients). Partial radio and client caps are visible. No deducing offline status for missing rows. For duplicate station identity on different radio, show separate association rows with radio key; never double-count as unique clients or silently merge counters. Rank comparable interval link traffic only if actual deltas and durations present; per direction show rate, and exclude unavailable from ranking with count, not zero. If no comparable rates, default signal sort or name; link rate (PHY) separate. No automatic client-history backend requirement.

Traffic management: a qdisc is not a complete SQM controller. Display configured rate (structure) with source/producer, actual reported bandwidth, kernel autorate mode/capacity estimate, observed traffic and queue counters each with proper identity and time. If configuration and qdisc cannot be reliably matched, show separate panels instead of guessing uplink/direction. Distinguish no qdisc reported, query failed, incomplete and observed empty list. Queue delays are observed CAKE tin metrics, not end-to-end latency. Cumulative drops/backlog and ECN have appropriate labels, never loss percentage without valid denominator. Keep separate selected queue history and tins. External SQM autorate UI extension contract: only add optional fields when verified source and typed API exist; no hard-coded script assumption.

Interfaces & services: show last observed logical routing and verified carrier/link evidence separately, flag default IPv4/IPv6 routes and WireGuard aggregate only. No topology diagram; no automatic recommendation to alter firewall, offloading or routing. Kernel packet steering/IRQ evidence belongs System/Kernel with Network link. DNS aggregate view says optional service statistics, no browsing details.

### B6. Usage — prevent the most dangerous arithmetic/period mistakes

The owner cares about the monthly or ISP bill, not internal buckets. Default Usage to saved explicit mode if present; first use billing cycle if valid policy exists, otherwise calendar month with “Configure your billing cycle” link. Home always selects current combined billing mode. Avoid additional policy lookup: derive from existing summary and validated returned scope. Do not silently change selected mode when settings save or navigate. A period is identified by device, scope, mode, returned start/end instants, timezone and policy revision. Historical navigation uses returned calendar boundaries, never subtract fixed 30 days; handle start day 29–31 clamping, DST, timezone transitions and leap months. Browser time may differ from router; use returned billing bounds and explicit local dates. Display inclusive human date range if safely derived, with exact exclusive end in details/export; never subtract 24h across DST to calculate final local date.

Daily breakdown: by default explicit load of selected period calendar dates up to 31, no automatic historical fetch. If current period extends into future, request/display only elapsed dates up through current billing-zone date (include current partial day), label end exclusive and partial day; if selected historical range >31 split through user-driven bounded pages, no hidden fan-out. Today/7d/30d/custom are alternate independent view modes; show "Daily range" heading when not matching selected billing cycle. Scope/timezone changes clear stale daily data and unsaved range validation error appropriately; no old scope while new read. Date range form requires valid 1–31 dates, not elapsed millisecond duration. A skipped local calendar day (totals null) is “No elapsed local day”, not zero or no telemetry. Future day and elapsed-zero differ. Unknown bytes and actual zero remain different. If only one direction known, display that direction and unknown counterpart; combined unavailable.

Cycle comparison default shows known totals and elapsed/coverage caveats, not percent increase, not normalizing using unsupported counter history. Avoid juxtaposing full previous and partial current bars without clear elapsed-day label. No "days remaining / projected usage" unless calendar calculation is exact and label clearly elapsed calendar vs data coverage; no quota forecasting. Show progress with text "Known attributed bytes / configured quota"; if above quota visually clamp but actual ratio/text remains. Never say remaining quota exactly (ISP meter not available). Separate "possible additional boundary bytes" and "clock-uncertain bytes across all retained periods"; do not add across days/scopes or count either as certain selected total. Coverage lower bound is not uptime or bill completeness; never color high coverage as accuracy guarantee. Quota alert investigation locks original cycle/revision, if unavailable present explicit fallback current period only. Scope catalog paginated existing max 100, opaque identity labels from reported mappings if verified; inherited combined quota never applied to individual scope. No deduced names from IDs.

Archive: explicit separate view with frozen cutoff, manifest verification/provenance, bounded pages, original UTC export and retention limits. Can link from current billing period that crosses cutover without querying entire archive. No V1+V2 aggregate or first-V2 inferred gap. Avoid auto-mounting archive or loading all parts. Existing deletion/export fences remain.

### B7. System — practical task manager rather than generic metrics

Primary Resource view: available RAM in MiB of Linux-managed total, current pressure (PSI some/full with actual avg10 or other reported window), OOM/VM event evidence, CPU overall and per-core, temperature sensors; no "safe" label based on made-up thresholds. Current agent adaptive protection is evidence of agent policy, not user-tunable diagnosis threshold. Resource alerts show configured rule and detection time, not universal hardware limit. CPU percentages clearly distinguish overall normalized capacity, individual cores and cgroup core-equivalent; don't add per-core percentages to overall. Load average not CPU percentage. Temperature can have negative/unknown values; use numeric °C and sensor identity if reported; no battery-like meter. Uptime only from explicitly reported boot/monotonic fields with provenance; no receipt duration substituted. Reboot and producer replacement distinct.

Memory drilldown: MemAvailable separate estimate, managed RAM vs nominal installed hardware, exact same-snapshot nonoverlapping kernel categories only, reconciliation difference signed and not a pie slice; reservations separate, never subtract twice; no inferred proprietary firmware/driver ownership. Cache/slab reclaimability and actual contention separate. VM counters since boot vs interval deltas label correctly; null delta baseline unavailable; PSI avg10/60/300 distinct and full vs some. Zram allocated/compressed/original/swap distinct, don't combine into free RAM. IRQ/softnet/steering/frequency and conntrack events under advanced tabs/disclosures with timestamps and collection limits; no settings writes.

Tasks & services: default service cgroup view only when actual verified rows usable; otherwise process groups with explicit basis. No single combined total across cgroup/RSS/PSS. For cgroup view show active/partial/unavailable, verified instances, measured memory charges and CPU windows; parent may account descendants and kernel/file, so don't call it “application heap.” For process groups compare full PSS only when all relevant ranked rows comparable; otherwise explicit RSS shared-page caveat or separate filter for complete PSS subset. Missing PSS never treated as zero. Top CPU list limited to 8 actual reported, memory scan omitted counts visible. Group members expanded on demand, show process names/IDs only as already privacy-filtered. Package association and dependency graph are metadata; dependency-only package has “No independently attributable runtime measurement” rather than 0 RAM. Shared dependencies not allocated to every dependent. No sum of ranks claiming all RAM; omitted/unknown row count and source age. Sort by numerical basis, unknown last, maintain selected row identity across refresh only if still present; don't attach stale detail to reused PID. Service history max two verified selected names from existing contract. Package inventory separate bounded diagnostic; no automatic capture on opening System. Firmware comparison equal retained uptime windows and metrics, not matched environment proof.

### B8. Activity and Explore — timeline without false completeness

Activity default open-first bounded incident list; explicit local Open/Resolved/All filters and metric categories. Label "latest 100 returned; filters apply to loaded records" and provide current query limits. For Home preview only 3–5 returned rows. Acknowledged is separate from resolved; do not show acknowledge action for resolved unless current contract intentionally supports it and behavior documented. No rewording rule deletion as recovery. Group incidents by source category with plain timestamp, detection quality and optional resolution time. Distinct reboot, reachability, OOM, quota, missing-receipt and cloud gap events. Actual event boot ID/clock quality shown if present. No activity streak or exact outage duration from silence. User can inspect surrounding retained logs/history; if logs disabled, show that logs may not exist, never ask user to enable retroactively to recover past data. Raw log pages chronological direction and pagination clear; group counts reported, not deduced. Filter draft stays separate from applied; local search vs server search explicit. Diagnostics consent/expiry/capacity/stale producer errors, request/cancel/status/result preserve contract; no hidden automatic retry or diagnostic request when clicking a chart.

Explore interaction: a scenario opens a draft range and suggested tracks, user explicitly loads comparison; one-track direct domain link may load immediately (existing equivalent read). Keep track and time drafts separate from committed selection. Changes to one track don't refetch unchanged tracks; changing range commits all selected tracks, abort old reads, show new scope loading rather than previous result with new label. Cap 3 independent comparison tracks; the existing selected-service/queue detail API supports at most 2 selected identities. No unlimited Add. A single common requested UTC [from,to) and one common plot viewport; each track shows effective query bounds/tier and actual returned records. Mixed resolution is allowed only with prominent labels and never implied exact aligned samples; default choose common comparable tier when possible. If raw unsupported, propose summary explicitly. A bucket partly overlaps requested range: show full bucket with boundary shading and start/end inspector, not crop total/mean into a partial interval. Use common x-domain envelope if expanded; highlight original requested range. Do not falsely place rollup as instantaneous at bucket start. Display bucket interval and count; use interval markers/bands where meaningful.

Raw SQL orders oldest first, UI limit 400 (events 100); **has_more=true means only a page, not a complete requested window.** Show loaded start/end, total unknown, explicit “More observations not loaded” and next-page action. Never imply later part of plotted range is missing telemetry or use it to compare coverage. On sparse/partial pages no line across unknown region. Auto tier selection uses retention and point bounds; for fast sample policies a one-hour raw request can exceed 400. Offer shorter range or hour rollup if supported, not unbounded fetch or silently changing resolution. Rich raw stream values are not present in raw_history numeric projection; no per-row detail fan-out. Rollup raw count/valid count vs gauge count different; null mean is unknown, not zero. CPU interval-weighted mean only when actual field and duration exist, sample mean labeled otherwise. Traffic rollup exact bytes and reported interval durations are not billing or calendar attribution. Preserve BigInt exact values in tables/exports, plot approximate scaled numbers with explicit precision. Use mean/min/max only reported; no percentiles or min/max inferred from averages.

Time controls: existing relativeHistoryRange rounds to next UTC minute whereas bookmark parser rejects future end. New frozen comparison range must use a finite captured now, no future requested end; future-aligned aggregate end is effective query boundary only. Keep requested bounds in bookmarks, never serialize rounded future range as user-requested; explicit tests for near minute boundary, DST, leap year, 3-day raw limit and rollover. A frozen range does not mean immutable database snapshot; late receipts may change results, explicit refresh and existing retention/generation revalidation. Do not persist cached historical telemetry across sessions. A synchronized inspector chooses the observed time or bucket; other tracks show exact same timestamp if available, nearest observation only with displayed time offset and explicit max tolerance based on known cadence (otherwise no nearby observation), no interpolated value. Same cursor across phone stacked charts, accessible selected record list. Zoom/pan changes viewport only, no cloud reads. Event overlay opt-in, bounded and labeled; no fabricated combined incident timeline. Return from investigation restores prior route, range, filter and focus where still valid, not a full hidden DOM tree. Selected history and boot comparison retain fences.

### B9. Settings, authentication, local LuCI and failure recovery

Auth states: missing build configuration vs invalid environment vs session restoring vs expired/denied vs successful login distinct. No internal environment details or secrets beyond safe necessary config explanation. Preserve autofill/password-manager compatibility, native password fields and accessible error labels; do not force retyping on recoverable error. Authentication callback and session change clear prior owner's data and pending secrets, with existing guard on deliberate sign-out. Account preferences not device control. Display timezone router-following when verified; explicit override affects formatting only, billing policy zone independent. Fallback timezone labeled if router source unknown. Never rewrite timestamps. System/light/dark preference only if supported and persisted safely; no new personalization database.

Router connection: current identity before add-new, verified destination and environment, same-device recovery, explicit credential replacement and revocation, no plaintext persisted. Enrollment code one-use and expiry visible; do not automatically retry create on timeout without existing idempotency evidence. Capacity/successor workflow advanced and irreversible, show exact predecessor/successor and retirement implication; no routine re-enrollment suggestion. In-flight and unconfirmed CAS results preserve existing in-memory state and leave guards; no broad new credential API or logs. Export: explicit data scope and snapshot/fence, bounded page download and errors, avoid auto-download unrelated datasets. Erase/delete distinction, exact affected device and irreversible scope, existing challenge/revision and confirmation, clear cached data on success; no hidden action on navigation. Settings rules and notifications preserve independent thresholds/hysteresis/duration/gap/cooldown and consent; no reset to arbitrary recommended thresholds. No more repeated settings forms across domain pages.

LuCI: status-first and useful without internet. Use local native status only, not cloud inference. Keep single mounted form (including hidden native sections, pending drafts and uplink editor); navigation doesn't lose draft, actions requiring saved config remain blocked until Save & Apply/Reset. Never use status refresh to overwrite unsaved values. Distinguish saved, unapplied, effective runtime and verification unknown. A saved enabled flag does not prove running service; last verified receipt not HTTPS test success; queue allocated bytes not total RSS. Current target derived only from verified package mapping; if mismatch/unknown hide dashboard link and block credential transfer. Current release channel may be Alpha targeting Beta; separate version and destination. Link open external dashboard only verified origin; never autofill secret. Existing-router binding needs disabled state; recovery from interrupted publication follows existing native guard; no automatic enable or restart unless existing verified workflow and explicit action. New enrollment clearly creates identity. Advanced successor/recovery requires existing confirmations. Test connection proves HTTPS/device auth only; restart telemetry is not reboot or restart network. Support shows last local error, next safe action and manual copy of redacted status only if existing safe output; no remote commands. Existing consent controls (logs threshold, diagnostic local + remote opt-in, optional AdGuard aggregate, probes) show collection consequence and no retroactive restore. Uplink mapping labels and validation preserve exact identity; no automatic remapping. Presets preview planned sample points/day, not measured requests/bandwidth; apply to draft, undo/reset retains semantics. Advanced schedules remain discoverable with actual bounds and effective policy; no change to native sample defaults or adaptive protection. Read-only state disables all writes, not viewing evidence. Polling unchanged, no additional ubus or HTTP, no external assets. Use native LuCI colors and contrast not cloud theme override.

### B10. Design system, chart, interaction and responsive refinement

Visual priority is achieved by placement, contrast, type and proximity, not boxes. Define tokens once for semantic surface/text/divider/accent/status, use semantic color only for evidence, measured issue or destructive action; status labels always text. No ornamental chart, gradient, badge, icon-only action or excessive animation. Data-series palettes separate from semantic red/green; use patterns/markers or labels so color-independent. Validate actual light/dark foreground/background pairings including disabled/hover/focus and chart axes. Keep body readable at 200% text zoom, no fixed line heights clipping. Desktop dense table rows can be 36–44px but controls meet 24×24 CSS px target minimum or justified spacing; phone actions aim 44px. Sticky headers only within scroll container and never obscure focus; standard row actions keyboard accessible. Large numbers break gracefully, exact decimal strings in overflow regions with copy action. Use meaningful hierarchy h1->h2->h3, landmarks and skip link; navigation labels match visible text. Fix prior abbreviated button name issue by ensuring visible label in accessible name. Inputs have visible labels, units, constraint text, no placeholder-only labels; invalid values don't trigger network read. Preserve draft on validation failure.

Charts: use plain paired numbers for current, bars for exact period quantities, points for irregular raw, interval glyphs or lines only for valid continuous comparable data, min/max bands if actual fields. Never smooth, fill missing with zero, or normalize incompatible units. Axis format consistent, adaptive tick count and no clipped labels; no dual axes default, avoid stacked metrics unless truly additive. Raw traffic interval bytes not Mbps without valid duration; long time series mean and total clearly separate. Keyboard inspector can select record without hovering, touch selection not dependent on drag, buttons zoom/pan alternative. Render only bounded active tracks, stable memoized formatter/scale, no per-point expensive formatting; exact data available in table/export. For dense plots, downsample only visual representation with extrema and missing gaps preserved, label approximate display and retained table. No forced animation or auto-scroll while inspecting. W3C reflow exceptions apply to genuinely two-dimensional chart/table content, not entire dashboard; keep surrounding content reflow. Verify screen-reader status messages don't announce every refresh. Use reduced motion; preserve focus under updates and on disclosure close.

### B11. Query, cache, lifecycle and performance critique

Existing useV2Query is per-component; it cancels requests, rejects wrong scope and avoids hidden-tab polling, but **does not provide global deduplication**. Do not describe it as such. Reuse one owner-overview provider only while current-domain shell active; lazy mount only active domain and one necessary detail; pass validated result to children. If detail needs more than one read, explicitly enumerate and measure; no automatic detail refresh merely on overview's unrelated receipt changes. Use existing revision/producer pointer guard; on changed pointer abort old request, don't retain old payload under new label. Preserve timezone seeding on non-current pages only when necessary; avoid duplicate overview with same device context. Keep query caches memory-only, bounded and key owner/device, scope/range/stream/tier, producer/generation/revision/retention epoch where relevant. Do not add cross-session telemetry persistence, service worker, retries or prefetch all route data. Lazy code prefetch optional only if measured beneficial, no data prefetch. Hidden tab/pause existing lifecycle semantics remain. On explicit manual refresh only active visible relevant queries; workspace global inventory refresh still possible by explicit action. History frozen comparison manual/revalidate on resume/retention, no extra recurring poll. Need test exactly one request per logical read even on React mount/deps changes, hidden/resume races, device switch, scope change and refresh error. Reuse cache only after appropriate fence; no stale scope. Cancelled request may still reach server, measure requests not just completed responses.

Final budget table (initial logical reads beyond auth/bootstrap; inventory and timezone seed counted separately, fixture paths measured; not a promise of provider cost):

| Surface | Default data reads | Explicit additional |
|---|---|---|
| Home | 1 overview + 1 billing preview per visit, no recurring preview | capped incidents, refresh |
| Network Internet | shared 1 overview + connectivity detail | traffic scope detail, selected history |
| Wi-Fi | shared overview + Wi-Fi detail + names only as needed | rename, history |
| SQM | shared overview + SQM detail | structure config, tins, selected queue history |
| System | shared overview; selective values already available | selected CPU/memory/pressure/hardware/task detail, inventory |
| Usage | 1 monthly summary | scope catalog, daily, archive, settings save/export |
| Activity | selected incident/log/diagnostic lane only | filters/pagination/request/result |
| Explore | 1 default or up to 3 explicit selected tracks | event overlay, next page, exact detail, manual refresh |
| Settings | current subsection only | guarded mutations, status, export/erase |
| LuCI | same existing RPC/poll calls | explicit verified actions only |

Compare exact integration baseline and candidate using same machine/browser/profile, cold and warm runs separated, min/median/max or median/p95 with enough repetitions (not p95 from five runs), request count/response bytes and aborted requests, JS/CSS gzip closure/total, LCP/CLS and measured lab interaction latency (not field INP), render and memory traces where feasible. Target initial JS <= baseline +5%, no new router dependencies/polling, no extra recurring provider requests; if preview or comparison cost exceeds budget, make explicit opt-in or reduce work, not lower data correctness. Preserve free-tier constraints; no hosted test traffic. Do not confuse download bundle size with memory/CPU or real router cost. Physical resource and provider usage only later with separate authorization.

### B12. Final adversarial scenario matrix and acceptance additions

| Scenario | What would fail the design | Required test/evidence |
|---|---|---|
| Normal daily phone check | nav crowds status, unreadable type, unnecessary scrolling | 390x844 and 320 reflow; status and first vital pair visible, one action to Usage |
| Slow internet | user must choose 17 collectors or infer cause | contextual Network preset, aligned requested range, real supported fields, no N+1 detail |
| ISP/gateway/DNS failure | probes conflated, stale green | distinct valid/unavailable states and read age, conditional next action only |
| High bandwidth consumer | Wi-Fi counters presented as whole-home WAN | fixture with partial station list, duplicate ID/radio, unavailable interval; explicit limitation |
| High memory / swap / OOM | arbitrary red used RAM, double-counted PSS/cgroup | exact headroom, PSI, signed reconciliation, separate accounting, null delta |
| SQM autorate | fabricated controller status, PHY/capacity as throughput | qdisc modes, unsupported controller, mismatched structure, no causal claim |
| Billing cutoff | stale total labeled new cycle or previous comparison implies growth | boundary/31st/DST/zone, null direction, exact uint64, preview rollover, scope policy |
| Overnight silence | gap becomes outage duration, no logs means fine | retained/missing events, consent, detection timestamps, no invented incident |
| Reboot/producer restart | receipt changes imply reboot | real boot evidence vs producer, event clock, historical context |
| Long history | partial 400 page looks full; mixed tiers imply precision | has_more, effective bounds, retained floor, raw-rich no numeric plot, count/mean distinctions |
| Local setup offline | requires cloud to view local status; wrong target transfer | offline/read-only/mismatch, native form draft survives, no extra calls |
| Credential or delete interrupted | stale success, lost secret, silent unmount | existing unconfirmed/CAS/leave guard, same owner/scope, focus, cache clear |
| Accessibility | labels omit visible text, hover-only, hidden focus | both themes, named controls, 200% zoom, 320 CSS reflow, keyboard/screen-reader walkthrough |
| Performance | hidden mount or query storm | exact request trace, visibility/abort, preview caps, no extra LuCI RPC, baseline comparison |

Repeat independent role critique: owner gets immediate useful evidence without collector literacy; first-time owner can recover identity rather than enroll duplicate; power user still reaches exact data; mobile user has no footer obstruction; network engineer sees proper measurement boundaries; accessibility reviewer has concrete reflow/focus/status criteria; performance engineer sees bounded query lifecycle; release reviewer sees no scope expansion. Remaining genuine gaps cannot be solved by design: whole-device WAN attribution, standardized jitter and rich high-resolution historical projections, complete event history, exact hardware driver RAM, external autorate telemetry. Preserve these as explicitly unavailable and coordinate separately only if user value justifies operational cost.

Acceptance for new architecture is NOT simply all old tests green. Require fixture-rendered screenshots before/after of Home, each domain/subsection, Explore one/three tracks, all critical states, desktop/tablet/phone/320, both themes; manual visual comparison, interaction path counts and measured fixture timings for twelve journeys. Add regression tests for every normative edge case above, retaining existing tests; inspect exact final head CI and reviews. Real user satisfaction and live/hardware acceptance remain unmeasured. Implementation order remains P0–P7, with B decisions applied as requirements rather than optional brainstorming. No merge/deploy, backend changes or physical router operation.

### B13. References rechecked for second review

- Grafana dashboard best practices: https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/best-practices/ — focused questions, resource utilization/saturation/errors, avoid dashboard sprawl.
- Grafana time series and troubleshooting: https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/visualizations/time-series/ and https://grafana.com/docs/grafana/latest/visualizations/dashboards/troubleshoot-dashboards/ — null handling and query/render volume; our design chooses explicit gaps and bounded tracks.
- Netdata time controls and expanded analysis: https://learn.netdata.cloud/docs/dashboards-and-charts/time-controls and https://learn.netdata.cloud/docs/dashboards-and-charts/expanded-chart-analysis — stable time context and drilldown, adapted without automated root-cause claims.
- Nielsen Norman Group visibility of system status: https://www.nngroup.com/articles/visibility-system-status/ — feedback and clear state, applied to cached/current/paused states.
- W3C WCAG 2.2 reflow, focus not obscured, target size and status messages: https://www.w3.org/WAI/WCAG22/Understanding/reflow ; https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum ; https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum ; https://www.w3.org/WAI/WCAG22/Understanding/ — concrete mobile and keyboard requirements.
- Linux PSI and cgroup documentation: https://docs.kernel.org/accounting/psi.html and https://docs.kernel.org/admin-guide/cgroup-v2.html — distinguish contention, resource use and accounting scope. Actual V2 typed contracts remain authoritative.
