# Read-only JIDU6111 firmware and optional-package source qualification

**Current status: tool tested offline, not executed against the physical router.** This is a narrowly scoped *evidence collection* aid for UI-00's later authorized session; it cannot authorize installation, change channel bindings, prove a telemetry source's numerical value or replace the physical runtime/rollback and hosted Beta release gates.

## Explicit owner-approved invocation

From the repository root, only after UI-00 authorizes the specific device and the SSH host key is already pinned:

```sh
python3 -B scripts/router-readonly-qualification.py --router 192.168.1.1
```

The private LAN address above is **an example, not a discovered router address**. Supply the verified target's literal RFC1918 IPv4 address. The tool never discovers/scans LAN devices, auto-installs a host key, falls back to passwords or prompts for credentials. SSH is `BatchMode=yes`, `StrictHostKeyChecking=yes`, `UpdateHostKeys=no`, `ClearAllForwardings=yes`, `ControlMaster=no`, with short timeouts and a fixed small set of read-only commands. **The host's SSH config is not inherited:** `-F /dev/null`, `ProxyJump=none`, `ProxyCommand=none`, and `PermitLocalCommand=no` force a direct connection, even if the host normally routes this IP through a bastion. Standard pre-existing `known_hosts` is still used. Output is streamed with a hard byte cap and a child-process kill on overflow or timeout; private SSH stderr is discarded, never stored or printed. No service/restart, package install, UCI write, file modification, network probe or telemetry upload is performed on the router. SSH itself is the only intended connection.

JSON is printed on stdout; raw SSH/ubus output, hostname, device/client IDs, credentials, keys, IP address, error stderr, full installed package inventory and source file contents are **never printed**. Do not paste or publish raw router console transcripts as substitute evidence.

## What counts as proof

- **Identity:** exact board name `jiorouter,ax6000-jidu6111`, **exact** `ubus system board` target `qualcommbe/ipq95xx`, `aarch64_cortex-a53` APK architecture and syntactically valid `uname -r` are mandatory. A mismatched identity blocks immediately.
- **ROM firmware provenance:** `/rom/etc/jidu6111-build` must contain `source_commit=<40 lowercase hex>` and `build_id=<32 lowercase hex>` with no extra content. Missing/unreadable/malformed marker remains `unavailable`, never an invented legacy identity.
- **Firmware signing trust:** on-device **public-key files** under `/etc/apk/keys` are SHA-256 hashed and only hashes are emitted. This is the SHA of the installed *file bytes*, **not** the DER public-key fingerprint used for some offline signing tests. UI-00 must independently compare with the matching firmware release key. Key source absence does not mean the firmware trusts the provisional test-key APKs.
- **Installed packages:** a successful offline-only full `apk query --from installed` returning validated JSON, unique names, valid versions/architectures and an installed `kernel` package matching `uname -r` is needed before any selected package can be called `not_installed`. **Additionally, before and after the query** a separately read-only SHA-256 checksum and `P:` record count of the installed APK DB must match exactly, and the full query result count must equal that raw DB count. Neither the DB contents nor its SHA are emitted. A filtered but syntactically valid kernel-only response cannot prove optional-package absence against a larger raw DB. On a missing, truncated, invalid, duplicated or kernel-mismatched inventory, **every selected package is `unknown`**. It never labels a failed query as an empty package list.
- **Native/LuCI pairing:** both installed `nicx-telemetry` and `luci-app-nicx-telemetry` must have the exact same installed version. A version mismatch or only one installed member is explicitly `BLOCKED_MONITOR_PACKAGE_PAIR_INCOHERENT`. Native must use `aarch64_cortex-a53` and LuCI `noarch`.
- **Optional packages:** selected categories include AdGuard Home, SQM/autorate, adblock-fast, DoH proxy, WireGuard, zram and bandwidth monitoring. Separately named backend and LuCI packages are checked independently: `nlbwmon` vs `luci-app-nlbwmon`, `qosify` vs `luci-app-qosify`, `cake-autorate` service package name vs SQM packages. CAKE autorate and SQM configuration path read access are also reported separately as `readable_not_validated`, never as a running service, configured shaper, valid CAKE rate, or evidence of an installed backend. A valid complete inventory alone proves package presence/absence; it does **not** prove the service is running, enabled, accurate, configured, or supported by this kernel.
- **Measurement source access:** fixed path read-access probes for meminfo, softnet, three PSI streams, conntrack, native status.json and APK DB emit only `readable_not_validated` or `unavailable`. **Readable does not mean validated measurement; inaccessible/missing does not mean a measured zero, nor does it prove any package is absent.**

The output's `release_gate` is at most `IDENTITY_OBSERVED_NOT_DEPLOYMENT_APPROVED`: it is **never** `READY`, `DEPLOYABLE` or a claim of signed final firmware. Physical service lifecycle, installed candidate, signed final paired APKs, true router sampling, host resources, target kernel PPE/EDMA and hosted Beta ownership/receipt checks remain separately required.

## Verified offline before any physical use

```sh
python3 -B -m unittest -v scripts.tests.test_router_readonly_qualification
```

The mocked suite covers host key/passphrase restrictions, credential/stderr suppression, source bounds, JSON tampering, missing firmware marker, board/arch mismatch, optional-feature absence vs unknown, package pair version mismatch, SSH failures and source access/measurement status.

The query parser was also exercised against a **real signed 39-package OpenWrt APK database** installed into a disposable non-root directory with network/package hooks disabled (including the actual signed kernel package). The actual OpenWrt v3 `apk query --from installed` JSON parsed successfully, correctly identifying the installed monitoring pair and selected absent optional packages in **that synthetic root only**. Source evidence: `monitor-ui-rebuild-team/deep-review/data-integrity-r24/ui05/read-only-apk-real-query-r24.log`. Nothing about that fixture proves what is installed on the user's physical JIDU.

Do **not** run the package-installing helper `scripts/install-packages.py` for a read-only qualification session; this inspector intentionally provides no package-write actions.
