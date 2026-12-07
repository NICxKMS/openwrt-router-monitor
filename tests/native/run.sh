#!/bin/bash
# Local/CI host checks; optional AArch64 cross-runtime checks with an
# explicitly supplied verified SDK, target development staging and root.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo="$PWD"
src="$repo/openwrt/nicx-telemetry/src"
tests="$repo/tests/native"
shard=all
if [[ ${1:-} == --shard && $# == 2 ]]; then
  shard=$2
  case "$shard" in core|runtime) ;; *) echo 'Unknown native test shard' >&2; exit 2;; esac
  shift 2
elif [[ $# != 0 && ( $# != 1 || $1 != --target ) ]]; then
  echo 'Usage: run.sh [--target | --shard core | --shard runtime]' >&2
  exit 2
fi
if [[ $shard != runtime ]]; then
  PYTHONOPTIMIZE=1 python3 "$tests/benchmark-feasibility-test.py"
fi
# Optional explicit private evidence directory for the local final gate.
# Default/CI still removes all temporary compiler artifacts on exit.
if [[ -n ${NICX_NATIVE_EVIDENCE_DIR:-} ]]; then
  [[ -d $NICX_NATIVE_EVIDENCE_DIR && ! -L $NICX_NATIVE_EVIDENCE_DIR && -O $NICX_NATIVE_EVIDENCE_DIR ]] || exit 2
  out=$(mktemp -d "$NICX_NATIVE_EVIDENCE_DIR/run.XXXXXXXX")
  echo "NATIVE_EVIDENCE=$out"
else
  out=$(mktemp -d)
  trap 'rm -rf -- "$out"' EXIT
fi
# These differential comparisons use pinned historical sources, not shipped
# shell files. The current C sources and current test scripts remain under test.
if [[ $shard != runtime ]]; then
  python3 "$tests/oracle-fixtures-test.py"
fi
oracle="$out/historical-oracle"
python3 "$tests/oracle-fixtures.py" "$repo" "$oracle"
flags=(-std=c11 -O2 -Wall -Wextra -Wpedantic -Werror -Wconversion -Wshadow -Wformat=2 -I"$src")
san=(-fsanitize=address,undefined -fno-omit-frame-pointer -g -no-pie)
cc=${CC:-gcc}
source "$tests/host-compile.sh"
fixture_clock=("$tests/fixture-clock.c" -Wl,--wrap=clock_gettime -Wl,--wrap=timerfd_settime)
export ASAN_OPTIONS=detect_leaks=1:halt_on_error=1
export UBSAN_OPTIONS=halt_on_error=1
# Host json-c headers are required in CI. A locally extracted matching
# development package may be supplied without a global installation.
if [[ -n ${NICX_HOST_JSON_C_INCLUDE:-} || -n ${NICX_HOST_JSON_C_LIB:-} ]]; then
  : "${NICX_HOST_JSON_C_INCLUDE:?host json-c include directory required}" "${NICX_HOST_JSON_C_LIB:?host json-c library required}"
  json_flags=(-isystem "$NICX_HOST_JSON_C_INCLUDE")
  json_libs=("$NICX_HOST_JSON_C_LIB")
else
  if ! pkg-config --exists json-c; then echo 'Install host libjson-c-dev or supply NICX_HOST_JSON_C_INCLUDE/LIB.' >&2; exit 2; fi
  read -r -a json_flags <<< "$(pkg-config --cflags json-c)"
  read -r -a json_libs <<< "$(pkg-config --libs json-c)"
fi
wire_sources=("$src/pressure.c" "$src/readers.c" "$src/core.c" "$src/core-wire.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/clock.c" "$src/schedule.c" "$tests/wire-test.c")

if [[ $shard != runtime ]]; then
host_cc "${flags[@]}" "${san[@]}" -DNV_FIXTURE_CLOCK_TEST -- "${fixture_clock[@]}" -o "$out/fixture-clock"
"$out/fixture-clock"
sh "$tests/procd-fixture.sh" "$repo/openwrt/nicx-telemetry/files/etc/init.d/nicx-telemetry"
host_cc "${flags[@]}" "${san[@]}" -- "$src/schedule.c" "$tests/schedule-runner.c" -o "$out/schedule"
host_cc "${flags[@]}" "${san[@]}" -- "$src/schedule.c" "$src/clock.c" "$tests/foundation.c" -Wl,--wrap=clock_gettime -o "$out/foundation"
"$out/foundation"
host_cc "${flags[@]}" "${san[@]}" -- "$src/governor.c" "$tests/governor-test.c" -lm -o "$out/governor"
"$out/governor"
host_cc "${flags[@]}" "${san[@]}" -- "$src/schedule.c" "$src/dispatch.c" "$tests/dispatch-test.c" -o "$out/dispatch"
"$out/dispatch"
runtime_sources=("$src/schedule.c" "$src/dispatch.c" "$src/clock.c" "$src/runtime.c" "$tests/runtime-test.c")
host_cc "${flags[@]}" "${san[@]}" -- "${runtime_sources[@]}" -o "$out/runtime"
"$out/runtime"
host_cc "${flags[@]}" "${san[@]}" -- "$src/schedule.c" "$src/clock.c" "$src/revision.c" "$tests/revision-test.c" -o "$out/revision"
"$out/revision"
host_cc "${flags[@]}" "${san[@]}" -- "$src/core.c" "$tests/core-test.c" -lm -o "$out/core"
"$out/core"
host_cc "${flags[@]}" "${san[@]}" -- "$src/core.c" "$src/clock.c" "$src/readers.c" "$tests/readers-test.c" -o "$out/readers"
"$out/readers"
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${wire_sources[@]}" "${json_libs[@]}" -lm -o "$out/wire"
"$out/wire" > "$out/items.jsonl"
node --import tsx "$tests/wire-validate.mts" < "$out/items.jsonl"
health_sources=("$src/core.c" "$src/health.c" "$src/spool.c" "$src/runtime.c" "$src/dispatch.c" "$src/schedule.c" "$src/clock.c" "$tests/health-coverage-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${health_sources[@]}" "${json_libs[@]}" -lm -o "$out/health-coverage"
"$out/health-coverage" > "$out/health-coverage.jsonl"
node --import tsx "$tests/health-coverage-validate.mts" < "$out/health-coverage.jsonl"
uplink_core_sources=("${wire_sources[@]:0:${#wire_sources[@]}-1}" "$tests/uplink-core-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${uplink_core_sources[@]}" "${json_libs[@]}" -lm -o "$out/uplink-core"
"$out/uplink-core" > "$out/uplink-core.jsonl"
node --import tsx "$tests/uplink-wire-validate.mts" < "$out/uplink-core.jsonl"
core_oracle_sources=("${wire_sources[@]:0:${#wire_sources[@]}-1}" "$tests/core-oracle.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${core_oracle_sources[@]}" "${json_libs[@]}" -lm -o "$out/core-oracle"
python3 "$tests/core-oracle.py" "$oracle" "$out/core-oracle" > "$out/core-oracle.jsonl"
node --import tsx "$tests/core-oracle-validate.mts" < "$out/core-oracle.jsonl"

pressure_sources=("$src/pressure.c" "$src/readers.c" "$src/core.c" "$src/core-wire.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/clock.c" "$src/schedule.c" "$tests/pressure-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${pressure_sources[@]}" "${json_libs[@]}" -lm -o "$out/pressure"
"$out/pressure" > "$out/pressure.jsonl"
node --import tsx "$tests/pressure-validate.mts" < "$out/pressure.jsonl"
# Real source-shaped mutation corpus: exact-length, nonterminated proc/kernel
# text under sanitizers. Reuse already compiled pressure objects, no extra SDK.
pressure_fault_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$tests/pressure-fault-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${pressure_fault_sources[@]}" "${json_libs[@]}" -lm -o "$out/pressure-fault"
"$out/pressure-fault" > "$out/pressure-fault.log"
cat "$out/pressure-fault.log"
task_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$tests/process-cpu-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${task_sources[@]}" "${json_libs[@]}" -lm -o "$out/tasks"
"$out/tasks" > "$out/tasks.jsonl"
node --import tsx "$tests/process-cpu-validate.mts" < "$out/tasks.jsonl"
memory_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$tests/process-memory-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${memory_sources[@]}" "${json_libs[@]}" -lm -o "$out/task-memory"
"$out/task-memory" > "$out/task-memory.jsonl"
node --import tsx "$tests/process-memory-validate.mts" < "$out/task-memory.jsonl"
routing_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$src/wireguard.c" "$tests/routing-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${routing_sources[@]}" "${json_libs[@]}" -lm -o "$out/routing"
"$out/routing" > "$out/routing.jsonl"
node --import tsx "$tests/routing-validate.mts" < "$out/routing.jsonl"
services_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$tests/services-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${services_sources[@]}" "${json_libs[@]}" -lm -o "$out/services"
"$out/services" > "$out/services.jsonl"
node --import tsx "$tests/services-validate.mts" < "$out/services.jsonl"
connectivity_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$tests/connectivity-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${connectivity_sources[@]}" "${json_libs[@]}" -lm -o "$out/connectivity"
"$out/connectivity" > "$out/connectivity.jsonl"
node --import tsx "$tests/connectivity-validate.mts" < "$out/connectivity.jsonl"
hardware_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$tests/hardware-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${hardware_sources[@]}" "${json_libs[@]}" -lm -o "$out/hardware"
"$out/hardware" > "$out/hardware.jsonl"
node --import tsx "$tests/hardware-validate.mts" < "$out/hardware.jsonl"
qdisc_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$tests/qdisc-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${qdisc_sources[@]}" "${json_libs[@]}" -lm -o "$out/qdisc"
"$out/qdisc" > "$out/qdisc.jsonl"
node --import tsx "$tests/qdisc-validate.mts" < "$out/qdisc.jsonl"
wifi_sources=("${pressure_sources[@]:0:${#pressure_sources[@]}-1}" "$src/wifi.c" "$tests/wifi-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -DNV_HOST_CRYPTO -DNDEBUG -- "${wifi_sources[@]}" "${json_libs[@]}" -lcrypto -lm -o "$out/wifi"
"$out/wifi" > "$out/wifi.jsonl"
node --import tsx "$tests/wifi-validate.mts" < "$out/wifi.jsonl"


cgroup_sources=("${wire_sources[@]:0:${#wire_sources[@]}-1}" "$tests/cgroup-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${cgroup_sources[@]}" "${json_libs[@]}" -lm -Wl,--wrap=nv_read_at -o "$out/cgroup"
python3 "$tests/cgroup-fixture.py" "$out/cgroup" > "$out/cgroup.jsonl"
node --import tsx "$tests/cgroup-validate.mts" < "$out/cgroup.jsonl"
python3 -B "$tests/test_cgroup_parity.py"
max_rich_sources=("${wire_sources[@]:0:${#wire_sources[@]}-1}" "$tests/max-rich-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${max_rich_sources[@]}" "${json_libs[@]}" -lm -o "$out/max-rich"
"$out/max-rich" > "$out/max-rich.jsonl"
node --import tsx "$tests/max-rich-validate.mts" < "$out/max-rich.jsonl"
kernel_sources=("${wifi_sources[@]:0:${#wifi_sources[@]}-1}" "$tests/kernel-memory-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -DNV_HOST_CRYPTO -- "${kernel_sources[@]}" "${json_libs[@]}" -lcrypto -lm -o "$out/kernel-memory"
python3 "$tests/kernel-memory-fixture.py" "$oracle" "$out/kernel-memory" > "$out/kernel-memory.jsonl"
node --import tsx "$tests/kernel-memory-validate.mts" < "$out/kernel-memory.jsonl"
fi

if [[ $shard != core ]]; then
spool_sources=("$src/spool.c" "$src/pressure.c" "$src/readers.c" "$src/core.c" "$src/core-wire.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/clock.c" "$src/schedule.c" "$tests/spool-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${spool_sources[@]}" "${json_libs[@]}" -lm -Wl,--wrap=readdir -o "$out/spool"
"$out/spool" > "$out/spool.json"
node --import tsx "$tests/spool-validate.mts" < "$out/spool.json"
event_sources=("${spool_sources[@]:0:${#spool_sources[@]}-1}" "$src/event.c" "$tests/event-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${event_sources[@]}" "${json_libs[@]}" -lm -o "$out/events"
"$out/events" > "$out/events.json"
node --import tsx "$tests/event-validate.mts" < "$out/events.json"

# Pinned libubox built by scripts/build-test-jshn.sh (same CI prerequisite).
: "${NICX_HOST_UBOX_PREFIX:=${NICX_TEST_STAGING:-}}"
: "${NICX_HOST_UBOX_PREFIX:?set host libubox prefix}"
status_sources=("$src/core.c" "$src/health.c" "$src/spool.c" "$src/runtime.c" "$src/dispatch.c" "$src/schedule.c" "$src/clock.c" "$src/scope.c" "$src/governor.c" "$tests/daemon-status-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -ffunction-sections -fdata-sections -Wl,--gc-sections -- "${status_sources[@]}" "${json_libs[@]}" -lm -o "$out/daemon-status"
"$out/daemon-status" > "$out/daemon-status.jsonl"
node --import tsx "$tests/daemon-status-validate.mts" < "$out/daemon-status.jsonl"
(cd "$repo/tests/router" && NICX_NATIVE_STATUS_FIXTURE="$out/daemon-status.jsonl" NICX_TEST_STAGING="$NICX_HOST_UBOX_PREFIX" python3 -m unittest -v test_envelope.Envelope.test_current_rpc_reads_actual_native_status_serializer)
reader_sources=("$src/spool.c" "$src/core.c" "$src/clock.c" "$src/schedule.c" "$src/event.c" "$src/log-reader.c" "$tests/log-reader-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -- "${reader_sources[@]}" "${json_libs[@]}" "$NICX_HOST_UBOX_PREFIX/lib/libubox.a" -lm -o "$out/reader"
timeout 10 "$out/reader" "$out/reader"
diagnostic_sources=("${spool_sources[@]:0:${#spool_sources[@]}-1}" "$src/diagnostic.c" "$src/qualcomm.c" "$src/package-inventory.c" "$src/child.c" "$tests/diagnostic-test.c")
package_sources=("$src/package-inventory.c" "$src/clock.c" "$tests/package-inventory-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${package_sources[@]}" "${json_libs[@]}" -Wl,--wrap=lstat -o "$out/package-inventory"
"$out/package-inventory"
qualcomm_sources=("$src/qualcomm.c" "$src/readers.c" "$src/core.c" "$src/clock.c" "$tests/qualcomm-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -- "${diagnostic_sources[@]}" "${json_libs[@]}" "$NICX_HOST_UBOX_PREFIX/lib/libubox.a" -lm -o "$out/diagnostic"
timeout 15 "$out/diagnostic" "$out/diagnostic" > "$out/diagnostic.jsonl"
node --import tsx "$tests/diagnostic-validate.mts" < "$out/diagnostic.jsonl"
host_cc "${flags[@]}" "${san[@]}" -- "${qualcomm_sources[@]}" -lm -o "$out/qualcomm"
python3 "$tests/qualcomm-differential.py" "$oracle" "$out/qualcomm" > "$out/qualcomm.jsonl"
node --import tsx "$tests/diagnostic-validate.mts" < "$out/qualcomm.jsonl"


loop_sources=("$src/pressure.c" "$src/runtime.c" "$src/dispatch.c" "$src/schedule.c" "$src/clock.c" "$src/core.c" "$src/core-wire.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/readers.c" "$src/loop.c" "$tests/loop-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -- "${loop_sources[@]}" "${json_libs[@]}" "$NICX_HOST_UBOX_PREFIX/lib/libubox.a" -lm -o "$out/loop"
timeout 10 "$out/loop"
timeout 10 "$out/loop" emergency
child_sources=("$src/child.c" "$src/schedule.c" "$tests/child-test.c")
host_cc "${flags[@]}" "${san[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -- "${child_sources[@]}" "$NICX_HOST_UBOX_PREFIX/lib/libubox.a" -o "$out/child"
timeout 10 "$out/child"
capture_sources=("$src/wireguard.c" "$src/qualcomm.c" "$src/package-inventory.c" "$src/capture-main.c" "$src/wifi.c" "$src/package-graph.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/pressure.c" "$src/readers.c" "$src/core.c" "$src/clock.c")
host_cc "${flags[@]}" "${san[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -DNV_CAPTURE_NO_UBUS -DNV_HOST_CRYPTO -- "${capture_sources[@]}" -o "$out/capture" -lcrypto -lm
driver_sources=("$src/governor.c" "$src/driver.c" "$src/structural.c" "$src/child.c" "$src/health.c" "$src/spool.c" "$src/runtime.c" "$src/dispatch.c" "$src/schedule.c" "$src/clock.c" "$src/core.c" "$src/readers.c" "$src/pressure.c" "$src/core-wire.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/loop.c" "$tests/driver-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -DNV_HOST_CRYPTO -- "${driver_sources[@]}" "${json_libs[@]}" -lcrypto "$NICX_HOST_UBOX_PREFIX/lib/libubox.a" -lm -o "$out/driver"
timeout 15 "$out/driver" "$out/capture" > "$out/driver.json"
node --import tsx "$tests/driver-validate.mts" < "$out/driver.json"
# libcurl/zlib transport is isolated from the collector event loop.
if [[ -n ${NICX_HOST_CURL_INCLUDE:-} || -n ${NICX_HOST_CURL_LIB:-} ]]; then
  : "${NICX_HOST_CURL_INCLUDE:?host libcurl headers required}" "${NICX_HOST_CURL_LIB:?host libcurl library required}"
  curl_flags=(-isystem "$NICX_HOST_CURL_INCLUDE")
  curl_libs=("$NICX_HOST_CURL_LIB")
else
  if ! pkg-config --exists libcurl; then echo 'Install host libcurl development headers or supply NICX_HOST_CURL_INCLUDE/LIB.' >&2; exit 2; fi
  read -r -a curl_flags <<< "$(pkg-config --cflags libcurl)"
  read -r -a curl_libs <<< "$(pkg-config --libs libcurl)"
fi
# Test-only fixed executable path; production always uses /usr/bin/wg.
host_cc "${flags[@]}" -- "$tests/wg-command-fixture.c" -o "$out/wg-fixture"
host_cc "${flags[@]}" "${san[@]}" "-DNV_WG_TEST_PATH=\"$out/wg-fixture\"" -- "$src/wireguard.c" "$src/clock.c" "$tests/wg-command-test.c" -o "$out/wg-command"
"$out/wg-command"
rich_sources=("${wire_sources[@]:0:${#wire_sources[@]}-1}" "$src/wireguard.c" "$src/adguard.c" "$tests/rich-aggregate-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" "${curl_flags[@]}" -- "${rich_sources[@]}" "${json_libs[@]}" "${curl_libs[@]}" -lm -o "$out/rich-aggregate"
"$out/rich-aggregate" > "$out/rich-aggregate.jsonl"
node --import tsx "$tests/rich-aggregate-validate.mts" < "$out/rich-aggregate.jsonl"
python3 "$tests/adguard-fixture.py" "$out/rich-aggregate"
http_common=("$src/http-protocol.c" "$src/credential.c" "$src/clock.c")
http_sources=("$src/http-main.c" "${http_common[@]}")
sender_sources=("$src/sender.c" "${http_common[@]}" "$tests/http-test.c")
recovery_sources=("$src/spool.c" "$src/core.c" "$src/clock.c" "$src/schedule.c" "$src/control-wire.c" "$src/retry.c" "$tests/recovery-test.c")
upload_sources=("$src/upload.c" "$src/sender.c" "${http_common[@]}" "$src/control-wire.c" "$src/retry.c" "$src/spool.c" "$src/core.c" "$src/core-wire.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/pressure.c" "$src/readers.c" "$src/schedule.c" "$tests/upload-test.c")
host_cc "${flags[@]}" "${san[@]}" "${curl_flags[@]}" -DNV_HTTP_FIXTURE -- "${http_sources[@]}" "${curl_libs[@]}" -lz -o "$out/http-helper"
# Compile the actual production helper without fixture-only options too.
host_cc "${flags[@]}" "${san[@]}" "${curl_flags[@]}" -- "${http_sources[@]}" "${curl_libs[@]}" -lz -o "$out/http-production"
host_cc "${flags[@]}" "${san[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -- "${sender_sources[@]}" "$NICX_HOST_UBOX_PREFIX/lib/libubox.a" -o "$out/http-test"
bash "$tests/http-fixture.sh" host "$out/http-test" "$out/http-helper"
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${recovery_sources[@]}" "${json_libs[@]}" -lm -o "$out/recovery"
"$out/recovery"
parser_fault_sources=("${recovery_sources[@]:0:${#recovery_sources[@]}-1}" "$src/event.c" "$tests/parser-fault-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${parser_fault_sources[@]}" "${json_libs[@]}" -lm -o "$out/parser-fault"
"$out/parser-fault"
struct_sources=("$src/structural.c" "$src/package-graph.c" "$src/process-memory.c" "$src/process-cpu.c" "$src/readers.c" "$src/spool.c" "$src/core.c" "$src/clock.c" "$src/schedule.c" "$tests/structural-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -DNV_HOST_CRYPTO -- "${struct_sources[@]}" "${json_libs[@]}" -lcrypto -lm -o "$out/structural"
"$out/structural" > "$out/structural.jsonl"
node --import tsx "$tests/structural-validate.mts" < "$out/structural.jsonl"
inventory_sources=("${struct_sources[@]:0:${#struct_sources[@]}-1}" "$src/inventory.c" "$src/pressure.c" "$tests/inventory-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -DNV_HOST_CRYPTO -- "${inventory_sources[@]}" "${json_libs[@]}" -lcrypto -lz -lm -o "$out/inventory"
python3 "$tests/inventory-fixture.py" "$out/inventory" > "$out/inventory.jsonl"
node --import tsx "$tests/inventory-validate.mts" < "$out/inventory.jsonl"
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -isystem "$NICX_HOST_UBOX_PREFIX/include" -- "${upload_sources[@]}" "${json_libs[@]}" "$NICX_HOST_UBOX_PREFIX/lib/libubox.a" -lm -o "$out/upload"
bash "$tests/http-fixture.sh" host "$out/upload" "$out/http-helper" upload
scope_sources=("$src/scope.c" "$src/credential.c" "$src/clock.c" "$src/core.c" "$src/spool.c" "$src/runtime.c" "$src/dispatch.c" "$src/schedule.c" "$tests/scope-test.c")
host_cc "${flags[@]}" "${san[@]}" "${json_flags[@]}" -- "${scope_sources[@]}" "${json_libs[@]}" -lm -Wl,--wrap=nv_boot_ms -o "$out/scope"
"$out/scope"
fi

if [[ ${1:-} == --target ]]; then
  : "${NICX_TARGET_CC:?cross GCC required}" "${NICX_TARGET_DEV:?target development staging required}" "${NICX_QEMU:?emulator required}" "${NICX_TARGET_ROOT:?verified runtime root required}"
  hard=(-mcpu=cortex-a53 -Os -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -pie -Wl,-z,relro,-z,now)
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/schedule.c" "$tests/schedule-runner.c" -o "$out/schedule-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/schedule.c" "$src/clock.c" "$tests/foundation.c" -Wl,--wrap=clock_gettime -o "$out/foundation-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "$src/schedule.c" "$src/config.c" "$src/clock.c" "$src/credential.c" "$src/connectivity.c" "$src/readers.c" "$src/core.c" "$tests/config-loop.c" -luci -lubox -lm -o "$out/config-target"
  em=("$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH=/lib:/usr/lib)
  "${em[@]}" "$out/foundation-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/governor.c" "$tests/governor-test.c" -lm -o "$out/governor-target"
  "${em[@]}" "$out/governor-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/schedule.c" "$src/dispatch.c" "$tests/dispatch-test.c" -o "$out/dispatch-target"
  "${em[@]}" "$out/dispatch-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "${runtime_sources[@]}" -o "$out/runtime-target"
  "${em[@]}" "$out/runtime-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/schedule.c" "$src/clock.c" "$src/revision.c" "$tests/revision-test.c" -o "$out/revision-target"
  "${em[@]}" "$out/revision-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/core.c" "$tests/core-test.c" -lm -o "$out/core-target"
  "${em[@]}" "$out/core-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/core.c" "$src/clock.c" "$src/readers.c" "$tests/readers-test.c" -o "$out/readers-target"
  "${em[@]}" "$out/readers-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${wire_sources[@]}" -ljson-c -lm -o "$out/wire-target"
  "${em[@]}" "$out/wire-target" > "$out/items-target.jsonl"
  node --import tsx "$tests/wire-validate.mts" < "$out/items-target.jsonl"
  cmp "$out/items.jsonl" "$out/items-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${pressure_sources[@]}" -ljson-c -lm -o "$out/pressure-target"
  "${em[@]}" "$out/pressure-target" > "$out/pressure-target.jsonl"
  node --import tsx "$tests/pressure-validate.mts" < "$out/pressure-target.jsonl"
  cmp "$out/pressure.jsonl" "$out/pressure-target.jsonl"
  # Compare the real target ISA against host ASan/UBSan for the exact
  # same deterministic malformed kernel-input corpus; no extra packages.
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "$src/pressure.c" "$src/readers.c" "$src/core.c" "$src/clock.c" "$tests/pressure-fault-test.c" -lm -o "$out/pressure-fault-target"
  "${em[@]}" "$out/pressure-fault-target" > "$out/pressure-fault-target.log"
  cmp "$out/pressure-fault.log" "$out/pressure-fault-target.log"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${task_sources[@]}" -ljson-c -lm -o "$out/tasks-target"
  "${em[@]}" "$out/tasks-target" > "$out/tasks-target.jsonl"
  node --import tsx "$tests/process-cpu-validate.mts" < "$out/tasks-target.jsonl"
  cmp "$out/tasks.jsonl" "$out/tasks-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${memory_sources[@]}" -ljson-c -lm -o "$out/task-memory-target"
  "${em[@]}" "$out/task-memory-target" > "$out/task-memory-target.jsonl"
  node --import tsx "$tests/process-memory-validate.mts" < "$out/task-memory-target.jsonl"
  cmp "$out/task-memory.jsonl" "$out/task-memory-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${routing_sources[@]}" -ljson-c -lm -o "$out/routing-target"
  "${em[@]}" "$out/routing-target" > "$out/routing-target.jsonl"
  node --import tsx "$tests/routing-validate.mts" < "$out/routing-target.jsonl"
  cmp "$out/routing.jsonl" "$out/routing-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${services_sources[@]}" -ljson-c -lm -o "$out/services-target"
  "${em[@]}" "$out/services-target" > "$out/services-target.jsonl"
  node --import tsx "$tests/services-validate.mts" < "$out/services-target.jsonl"
  cmp "$out/services.jsonl" "$out/services-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${connectivity_sources[@]}" -ljson-c -lm -o "$out/connectivity-target"
  "${em[@]}" "$out/connectivity-target" > "$out/connectivity-target.jsonl"
  node --import tsx "$tests/connectivity-validate.mts" < "$out/connectivity-target.jsonl"
  cmp "$out/connectivity.jsonl" "$out/connectivity-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${hardware_sources[@]}" -ljson-c -lm -o "$out/hardware-target"
  "${em[@]}" "$out/hardware-target" > "$out/hardware-target.jsonl"
  node --import tsx "$tests/hardware-validate.mts" < "$out/hardware-target.jsonl"
  cmp "$out/hardware.jsonl" "$out/hardware-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${qdisc_sources[@]}" -ljson-c -lm -o "$out/qdisc-target"
  "${em[@]}" "$out/qdisc-target" > "$out/qdisc-target.jsonl"
  node --import tsx "$tests/qdisc-validate.mts" < "$out/qdisc-target.jsonl"
  cmp "$out/qdisc.jsonl" "$out/qdisc-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" -DNDEBUG "${wifi_sources[@]}" -lmbedcrypto -ljson-c -lm -o "$out/wifi-target"
  "${em[@]}" "$out/wifi-target" > "$out/wifi-target.jsonl"
  node --import tsx "$tests/wifi-validate.mts" < "$out/wifi-target.jsonl"
  cmp "$out/wifi.jsonl" "$out/wifi-target.jsonl"


  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${kernel_sources[@]}" -lmbedcrypto -ljson-c -lm -o "$out/kernel-memory-target"
  python3 "$tests/kernel-memory-fixture.py" "$oracle" "${em[@]}" "$out/kernel-memory-target" > "$out/kernel-memory-target.jsonl"
  node --import tsx "$tests/kernel-memory-validate.mts" < "$out/kernel-memory-target.jsonl"
  cmp "$out/kernel-memory.jsonl" "$out/kernel-memory-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${max_rich_sources[@]}" -ljson-c -lm -o "$out/max-rich-target"
  "${em[@]}" "$out/max-rich-target" > "$out/max-rich-target.jsonl"
  cmp "$out/max-rich.jsonl" "$out/max-rich-target.jsonl"
  node --import tsx "$tests/max-rich-validate.mts" < "$out/max-rich-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${cgroup_sources[@]}" -ljson-c -lm -Wl,--wrap=nv_read_at -o "$out/cgroup-target"
  python3 "$tests/cgroup-fixture.py" "${em[@]}" "$out/cgroup-target" > "$out/cgroup-target.jsonl"
  node --import tsx "$tests/cgroup-validate.mts" < "$out/cgroup-target.jsonl"
  # Separate host/QEMU executions legitimately produce different source clocks.
  # Only the final source_ms + two exactly correlated uptime seconds may differ;
  # all earlier observations remain byte-identical and every other leaf strict.
  python3 -B "$tests/cgroup-parity.py" "$out/cgroup.jsonl" "$out/cgroup-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${spool_sources[@]}" -ljson-c -lm -Wl,--wrap=readdir -o "$out/spool-target"
  "${em[@]}" "$out/spool-target" > "$out/spool-target.json"
  node --import tsx "$tests/spool-validate.mts" < "$out/spool-target.json"
  cmp "$out/spool.json" "$out/spool-target.json"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${event_sources[@]}" -ljson-c -lm -o "$out/events-target"
  "${em[@]}" "$out/events-target" > "$out/events-target.json"
  node --import tsx "$tests/event-validate.mts" < "$out/events-target.json"
  cmp "$out/events.json" "$out/events-target.json"

  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" -DNV_SERVICE_FIXTURE "$src/discovery.c" "$src/service-roots.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/qdisc.c" "$src/routing-ubus.c" "$src/services-ubus.c" "$src/process-memory.c" "$src/process-cpu.c" "$src/core.c" "$src/clock.c" "$src/readers.c" "$tests/discovery-test.c" -lubus -lubox -lm -o "$out/discovery-target"
  if [[ -n ${NICX_TARGET_UBUSD:-} || -n ${NICX_TARGET_UBUSD_LIBDIR:-} ]]; then
    bash "$tests/discovery-fixture.sh" "$out/discovery-target"
    "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" -DNV_LOG_PARSE_ONLY "$src/event.c" "$src/log-feed.c" "$tests/log-feed-fixture.c" -lubus -lubox -o "$out/log-feed-fixture"
    bash "$tests/log-feed-fixture.sh" "$out/log-feed-fixture"

  else
    echo 'SKIP private ubusd integration (set NICX_TARGET_UBUSD and NICX_TARGET_UBUSD_LIBDIR)'
  fi
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${loop_sources[@]}" -ljson-c -lubox -lm -o "$out/loop-target"
  timeout 10 "${em[@]}" "$out/loop-target"
  timeout 10 "${em[@]}" "$out/loop-target" emergency
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${child_sources[@]}" -lubox -o "$out/child-target"
  timeout 10 "${em[@]}" "$out/child-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${reader_sources[@]}" -lubox -ljson-c -lm -o "$out/reader-target"
  printf '#!/bin/sh\nexec "%s" -cpu cortex-a53 -L "%s" -E LD_LIBRARY_PATH=/lib:/usr/lib "%s" "$@"\n' "$NICX_QEMU" "$NICX_TARGET_ROOT" "$out/reader-target" > "$out/reader-helper"
  chmod 700 "$out/reader-helper"
  timeout 10 "${em[@]}" "$out/reader-target" "$out/reader-helper"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${diagnostic_sources[@]}" -lubox -ljson-c -lm -o "$out/diagnostic-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${package_sources[@]}" -ljson-c -Wl,--wrap=lstat -o "$out/package-inventory-target"
  "${em[@]}" "$out/package-inventory-target"
  # The diagnostic fixture reads the O_NOFOLLOW `.package-mode` sidecar
  # relative to argv[0]. QEMU normally changes guest argv[0] to the ELF
  # path while the parent writes it for this wrapper. `-0` preserves the
  # exact wrapper-selected identity; never forward a private env selector.
  printf '#!/bin/sh\nexec "%s" -0 "%s" -cpu cortex-a53 -L "%s" -E LD_LIBRARY_PATH=/lib:/usr/lib "%s" "$@"\n' "$NICX_QEMU" "$out/diagnostic-helper" "$NICX_TARGET_ROOT" "$out/diagnostic-target" > "$out/diagnostic-helper"
  chmod 700 "$out/diagnostic-helper"
  timeout 15 "${em[@]}" "$out/diagnostic-target" "$out/diagnostic-helper" > "$out/diagnostic-target.jsonl"
  node --import tsx "$tests/diagnostic-validate.mts" < "$out/diagnostic-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" "${qualcomm_sources[@]}" -lm -o "$out/qualcomm-target"
  python3 "$tests/qualcomm-differential.py" "$oracle" "${em[@]}" "$out/qualcomm-target" > "$out/qualcomm-target.jsonl"
  node --import tsx "$tests/diagnostic-validate.mts" < "$out/qualcomm-target.jsonl"


  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${rich_sources[@]}" -ljson-c -lcurl -lm -o "$out/rich-aggregate-target"
  "${em[@]}" "$out/rich-aggregate-target" > "$out/rich-aggregate-target.jsonl"
  cmp "$out/rich-aggregate.jsonl" "$out/rich-aggregate-target.jsonl"
  python3 "$tests/adguard-fixture.py" "${em[@]}" "$out/rich-aggregate-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${capture_sources[@]}" "$src/adguard.c" "$src/discovery.c" "$src/service-roots.c" "$src/routing-ubus.c" "$src/services-ubus.c" "$src/log-feed.c" "$src/event.c" -DNV_LOG_PARSE_ONLY -lubus -lubox -lmbedcrypto -ljson-c -lcurl -lm -o "$out/capture-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${driver_sources[@]}" -lmbedcrypto -lubox -ljson-c -lm -o "$out/driver-target"
  printf '#!/bin/sh\nexec "%s" -cpu cortex-a53 -L "%s" -E LD_LIBRARY_PATH=/lib:/usr/lib "%s" "$@"\n' "$NICX_QEMU" "$NICX_TARGET_ROOT" "$out/capture-target" > "$out/helper-target"
  chmod 700 "$out/helper-target"
  timeout 15 "${em[@]}" "$out/driver-target" "$out/helper-target" > "$out/driver-target.json"
  node --import tsx "$tests/driver-validate.mts" < "$out/driver-target.json"
  if [[ -n ${NICX_TARGET_UBUSD:-} && -n ${NICX_TARGET_UBUSD_LIBDIR:-} ]]; then
    bash "$tests/discovery-fixture.sh" "$out/discovery-target" "$out/driver-target" "$out/helper-target" --delayed-clock > "$out/traffic-slow.json"
    node --import tsx "$tests/driver-validate.mts" --delayed-clock < "$out/traffic-slow.json"
  fi
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${core_oracle_sources[@]}" -ljson-c -lm -o "$out/core-oracle-target"
  python3 "$tests/core-oracle.py" "$oracle" "${em[@]}" "$out/core-oracle-target" > "$out/core-oracle-target.jsonl"
  node --import tsx "$tests/core-oracle-validate.mts" < "$out/core-oracle-target.jsonl"
  if [[ -n ${NICX_TARGET_UBUSD:-} && -n ${NICX_TARGET_UBUSD_LIBDIR:-} ]]; then
    { time bash "$tests/discovery-fixture.sh" "$out/discovery-target" "$out/driver-target" "$out/helper-target" > "$out/driver-all-target.json"; } 2> "$out/driver-all-target-timing.log"
    node --import tsx "$tests/driver-validate.mts" --traffic < "$out/driver-all-target.json"
    "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${driver_sources[@]:0:${#driver_sources[@]}-1}" "$tests/traffic-driver-test.c" -lmbedcrypto -lubox -ljson-c -lm -o "$out/traffic-driver-target"
    bash "$tests/discovery-fixture.sh" "$out/discovery-target" "$out/traffic-driver-target" "$out/helper-target" > "$out/traffic-driver-target.jsonl"
    node --import tsx "$tests/traffic-driver-validate.mts" < "$out/traffic-driver-target.jsonl"
    "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${driver_sources[@]:0:${#driver_sources[@]}-1}" "$tests/uplink-driver-test.c" -lmbedcrypto -lubox -ljson-c -lm -o "$out/uplink-driver-target"
    bash "$tests/discovery-fixture.sh" "$out/discovery-target" "$out/uplink-driver-target" "$out/helper-target" > "$out/uplink-driver-target.jsonl"
    node --import tsx "$tests/uplink-wire-validate.mts" --driver < "$out/uplink-driver-target.jsonl"
  fi

  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" -DNV_HTTP_FIXTURE "${http_sources[@]}" -lcurl -lz -o "$out/http-helper-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${http_sources[@]}" -lcurl -lz -o "$out/http-production-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${sender_sources[@]}" -lubox -o "$out/http-test-target"
  bash "$tests/http-fixture.sh" target "$out/http-test-target" "$out/http-helper-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${recovery_sources[@]}" -ljson-c -lm -o "$out/recovery-target"
  "${em[@]}" "$out/recovery-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${parser_fault_sources[@]}" -ljson-c -lm -o "$out/parser-fault-target"
  "${em[@]}" "$out/parser-fault-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${struct_sources[@]}" -lmbedcrypto -ljson-c -lm -o "$out/structural-target"
  "${em[@]}" "$out/structural-target" > "$out/structural-target.jsonl"
  node --import tsx "$tests/structural-validate.mts" < "$out/structural-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${inventory_sources[@]}" -lmbedcrypto -ljson-c -lz -lm -o "$out/inventory-target"
  python3 "$tests/inventory-fixture.py" "${em[@]}" "$out/inventory-target" > "$out/inventory-target.jsonl"
  node --import tsx "$tests/inventory-validate.mts" < "$out/inventory-target.jsonl"
  cmp "$out/inventory.jsonl" "$out/inventory-target.jsonl"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${upload_sources[@]}" -lubox -ljson-c -lm -o "$out/upload-target"
  bash "$tests/http-fixture.sh" target "$out/upload-target" "$out/http-helper-target" upload
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${scope_sources[@]}" -ljson-c -lm -Wl,--wrap=nv_boot_ms -o "$out/scope-target"
  "${em[@]}" "$out/scope-target"
  daemon_sources=("$src/qualcomm.c" "$src/diagnostic.c" "$src/event.c" "$src/log-reader.c" "$src/inventory.c" "$src/daemon.c" "$src/scope.c" "$src/config.c" "$src/driver.c" "$src/structural.c" "$src/upload.c" "$src/sender.c" "${http_common[@]}" "$src/control-wire.c" "$src/retry.c" "$src/spool.c" "$src/child.c" "$src/health.c" "$src/governor.c" "$src/runtime.c" "$src/dispatch.c" "$src/schedule.c" "$src/core.c" "$src/readers.c" "$src/pressure.c" "$src/core-wire.c" "$src/process-cpu.c" "$src/process-memory.c" "$src/service-packages.c" "$src/routing.c" "$src/services.c" "$src/connectivity.c" "$src/hardware.c" "$src/kernel-memory.c" "$src/qdisc.c" "$src/loop.c")
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${daemon_sources[@]}" "$src/daemon-main.c" -luci -lubox -ljson-c -lmbedcrypto -lz -lm -o "$out/daemon-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" -DNV_DAEMON_FIXTURE "${daemon_sources[@]}" "$tests/daemon-fixture.c" "${fixture_clock[@]}" -luci -lubox -ljson-c -lmbedcrypto -lz -lm -o "$out/daemon-fixture-target"
  # Exercise seed creation even when the host has just booted.
  seed_root=$(mktemp -d /dev/shm/nicx-seed.XXXXXX)
  if ! timeout 15 "${em[@]}" "$out/daemon-fixture-target" --seed "$seed_root"; then
    rm -rf -- "$seed_root"; exit 1
  fi
  rm -rf -- "$seed_root"
  python3 "$tests/daemon-fixture.py" "${em[@]}" "$out/daemon-fixture-target"
  python3 "$tests/daemon-online-fixture.py" "${em[@]}" "$out/daemon-fixture-target" --http "${em[@]}" "$out/http-helper-target"
  python3 "$tests/daemon-online-fixture.py" --rotate "${em[@]}" "$out/daemon-fixture-target" --http "${em[@]}" "$out/http-helper-target"
  python3 "$tests/daemon-online-fixture.py" --faults "${em[@]}" "$out/daemon-fixture-target" --http "${em[@]}" "$out/http-helper-target"
  # Optional longer local saturation/withdrawal gates; no CI startup-age
  # assumption. Use the actual signed target trust bundle plus fixture CA.
  if [[ ${NICX_NATIVE_SATURATION:-0} == 1 ]]; then
    : "${NICX_TARGET_ROOT:?}"
    export NICX_FIXTURE_CA="$NICX_TARGET_ROOT/etc/ssl/certs/ca-certificates.crt"
    test -s "$NICX_FIXTURE_CA"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${capture_sources[@]}" "$src/adguard.c" "$src/discovery.c" "$src/service-roots.c" "$src/routing-ubus.c" "$src/services-ubus.c" "$src/log-feed.c" "$src/event.c" -DNV_LOG_PARSE_ONLY -lubus -lubox -lmbedcrypto -ljson-c -lcurl -lm "${fixture_clock[@]}" -o "$out/capture-fixture-clock-target"
    python3 "$tests/daemon-online-fixture.py" --saturation "${em[@]}" "$out/daemon-fixture-target" --http "${em[@]}" "$out/http-helper-target"
    python3 "$tests/daemon-online-fixture.py" --saturation --withdraw "${em[@]}" "$out/daemon-fixture-target" --http "${em[@]}" "$out/http-helper-target"
    python3 "$tests/daemon-online-fixture.py" --saturation "${em[@]}" "$out/daemon-fixture-target" --http "${em[@]}" "$out/http-helper-target" --source-capture "${em[@]}" "$out/capture-fixture-clock-target"
  fi
  node --import tsx "$tests/schedule-differential.mts" "$repo" "$out/schedule" "$NICX_QEMU" "$out/schedule-target" "$NICX_TARGET_ROOT"
  python3 - "$out" <<'PY'
from pathlib import Path
import os,sys
p=Path(sys.argv[1])
base=b"""config telemetry 'main'
 option enabled '1'
 option protocol_version '2'
 option endpoint 'https://fixture.invalid'
 option device_id '12345678-1234-4123-8123-123456789abc'
 option logs_enabled '1'
 option diagnostics_enabled '1'
 option v2_remote_diagnostics '1'
 option v2_cpu_points '5'
 option v2_cpu_publish '60'
 option v2_wifi_enabled '0'
 option v2_memory_sample '17'
 option v2_memory_publish '71'
"""
cases={'good':base,'reload':base.replace(b"points '5'",b"points '6'").replace(b"v2_remote_diagnostics '1'",b"v2_remote_diagnostics '0'"),
 'bad-count':base+b" option v2_hardware_points '720'\n",
 'bad-oversize':base+b'#'+b'a'*16384,'bad-nul':base+b'\0',
 'bad-list':base+b" list v2_hardware_points '3'\n",
 'bad-overflow':base+b" option v2_hardware_publish '42949672960'\n",
 'bad-empty':b'', 'bad-negative':base+b" option v2_hardware_publish '-1'\n",
 'bad-leadingzero':base+b" option v2_hardware_publish '0300'\n",
 'bad-section':base.replace(b"telemetry 'main'",b"other 'main'")}
for name,data in cases.items():
 d=p/name;d.mkdir();(d/'nicx-telemetry').write_bytes(data)
d=p/'bad-symlink';d.mkdir();(d/'nicx-telemetry').symlink_to(p/'good/nicx-telemetry')
d=p/'bad-fifo';d.mkdir();os.mkfifo(d/'nicx-telemetry')
(p/'good'/'firewall').write_text("config defaults\n option flow_offloading 'yes'\n option flow_offloading_hw 'off'\n")
(p/'reload'/'firewall').write_text("config defaults\n option flow_offloading 'invalid'\n list flow_offloading_hw '1'\n")
(p/'good'/'system').write_text("config system\n option zonename 'Asia/Kolkata'\n option hostname 'private-host'\n")
(p/'good'/'sqm').write_text("config queue 'wan'\n option interface 'wan.100.200.300'\n option enabled '1'\n option download '30000'\n option upload '0'\n option qdisc 'cake'\n option script 'piece_of_cake.qos'\n"+
 "config queue\n option interface '192.168.1.1'\n list enabled '1'\n option download '1000000001'\n option upload '-1'\n"+"config queue\n"*12)

PY
  timeout 10 "${em[@]}" "$out/config-target" "$out/good" "$out/reload" "$out"/bad-*
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "$src/schedule.c" "$src/config.c" "$src/clock.c" "$src/credential.c" "$src/connectivity.c" "$src/readers.c" "$src/core.c" -DNDEBUG "$tests/config-fault-test.c" -luci -lm -o "$out/config-fault-target"
  "${em[@]}" "$out/config-fault-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "$src/schedule.c" "$src/config.c" "$src/clock.c" "$src/credential.c" "$src/connectivity.c" "$src/readers.c" "$src/core.c" "$tests/uplink-config-test.c" -luci -lm -o "$out/uplink-config-target"
  "${em[@]}" "$out/uplink-config-target"
  "$NICX_TARGET_CC" "${flags[@]}" "${hard[@]}" -isystem "$NICX_TARGET_DEV/usr/include" -L"$NICX_TARGET_DEV/usr/lib" -Wl,-rpath-link,"$NICX_TARGET_DEV/usr/lib" "${uplink_core_sources[@]}" -ljson-c -lm -o "$out/uplink-core-target"
  "${em[@]}" "$out/uplink-core-target" > "$out/uplink-core-target.jsonl"
  node --import tsx "$tests/uplink-wire-validate.mts" < "$out/uplink-core-target.jsonl"
else
  if [[ $# != 0 ]]; then echo 'Usage: run.sh [--target]' >&2; exit 2; fi
  if [[ $shard != runtime ]]; then
    node --import tsx "$tests/schedule-differential.mts" "$repo" "$out/schedule"
  fi
fi
