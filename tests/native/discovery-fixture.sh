#!/bin/bash
# Private local ubus fixture only. The collector uses the signed root,
# the mock daemon may use an explicitly supplied staged dependency.
set -euo pipefail
: "${NICX_QEMU:?}" "${NICX_TARGET_ROOT:?}" "${NICX_TARGET_UBUSD:?}" "${NICX_TARGET_UBUSD_LIBDIR:?}"
bin=${1:?target discovery-test binary}
shift
mode=server
if [[ $# -ne 0 ]];then
  if [[ $# == 3 && $3 == --delayed-clock ]];then mode=slow-server;
  elif [[ $# == 2 ]];then mode=stable-server;else exit 2;fi
fi
if [[ $(id -u) != 0 && ${NICX_FIXTURE_USERNS:-} != 1 ]]; then
  exec unshare -Ur env NICX_FIXTURE_USERNS=1 bash "$0" "$bin" "$@"
fi
t=$(mktemp -d /tmp/nicx-discovery-fixture.XXXXXX)
daemon= server=
cleanup(){
  if [[ -n $server ]];then kill "$server" 2>/dev/null || :;wait "$server" 2>/dev/null || :;fi
  if [[ -n $daemon ]];then kill "$daemon" 2>/dev/null || :;wait "$daemon" 2>/dev/null || :;fi
  rm -rf -- "$t"
}
trap cleanup EXIT
mkdir "$t/acl" "$t/net" "$t/lib"
# Do not modify the signed runtime root or use staged libraries to test
# the collector. Only ubusd's extra dependency is copied.
cp "$NICX_TARGET_UBUSD_LIBDIR/libblobmsg_json.so.20261103" "$t/lib/"
for n in eth0 usb0 eth2 eth3;do
  mkdir -p "$t/net/$n/statistics"
  case $n in eth0)id=1;;usb0)id=2;;eth2)id=3;;eth3)id=4;;esac
  printf '%s\n' "$id" > "$t/net/$n/ifindex"
  printf '%s\n' "$id" > "$t/net/$n/iflink"
  printf '0\n' > "$t/net/$n/carrier_changes"
  printf '9007199254740993\n' > "$t/net/$n/statistics/rx_bytes"
  printf '0\n' > "$t/net/$n/statistics/tx_bytes"
done
touch "$t/net/dnsmasq" "$t/net/odhcpd" "$t/net/cake-autorate"
chmod 700 "$t/net/dnsmasq" "$t/net/odhcpd" "$t/net/cake-autorate"
mkdir "$t/net/42"
printf '42 (dnsmasq) S 1 2 3 4 5 6 7 8 9 10 11 0 0 0 0 0 0 0 7 0\n' > "$t/net/42/stat"
printf 'Name:\tdnsmasq\nPid:\t42\nPPid:\t1\nVmRSS:\t100 kB\n' > "$t/net/42/status"
printf 'Pss: 20 kB\nPrivate_Clean: 2 kB\nPrivate_Dirty: 3 kB\n' > "$t/net/42/smaps_rollup"
printf 'Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n eth0: 1 2 9007199254740993 4 5 6 7 8 9 10 11 12 13 14 15 16\n' > "$t/net/dev"
mkdir "$t/net/eth0/device"
printf '1\n' > "$t/net/eth0/type"
printf '1\n' > "$t/net/eth0/carrier"
printf '1000\n' > "$t/net/eth0/speed"
printf 'full\n' > "$t/net/eth0/duplex"
em=("$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH=/lib:/usr/lib)
"$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH="$t/lib:/lib:/usr/lib" "$NICX_TARGET_UBUSD" -A "$t/acl" -s "$t/bus" > "$t/daemon.log" 2>&1 &
daemon=$!
for i in $(seq 1 100);do [[ -S $t/bus ]] && break; sleep .02;done
[[ -S $t/bus ]] || { cat "$t/daemon.log";exit 1; }
"${em[@]}" "$bin" "$mode" "$t/bus" "$t/ready" > "$t/server.log" 2>&1 &
server=$!
for i in $(seq 1 100);do [[ -f $t/ready ]] && break; sleep .02;done
[[ -f $t/ready ]] || { cat "$t/server.log";exit 1; }
if [[ $mode == slow-server ]]; then
  timeout 30 "${em[@]}" "$1" "$2" "$t/bus" "$t/net" --delayed-clock
elif [[ $mode == stable-server ]]; then
  timeout 30 "${em[@]}" "$1" "$2" "$t/bus" "$t/net"
else
  timeout 10 "${em[@]}" "$bin" client "$t/bus" "$t/net"
  kill "$server"
  wait "$server" || :
  server=
  rm -f "$t/ready"
  "${em[@]}" "$bin" lan-server "$t/bus" "$t/ready" > "$t/lan-server.log" 2>&1 &
  server=$!
  for i in $(seq 1 100);do [[ -f $t/ready ]] && break; sleep .02;done
  [[ -f $t/ready ]] || { cat "$t/lan-server.log";exit 1; }
  timeout 10 "${em[@]}" "$bin" lan-client "$t/bus" "$t/net"
fi
