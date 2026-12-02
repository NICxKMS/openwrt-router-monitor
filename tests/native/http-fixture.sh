#!/bin/bash
set -euo pipefail
# Arguments are fixture-only binaries. QEMU wrapper is created below.
mode=$1
testbin=$2
helper=$3
scenario=${4:-http}
t=$(mktemp -d /tmp/nicx-https-fixture.XXXXXX)
server=
cleanup(){
  if [[ -n $server ]];then kill "$server" 2>/dev/null || :;wait "$server" 2>/dev/null || :;fi
  rm -rf -- "$t"
}
trap cleanup EXIT
umask 077
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 2 -subj '/CN=fixture.invalid' -addext 'subjectAltName=DNS:fixture.invalid' -keyout "$t/key.pem" -out "$t/cert.pem" > "$t/openssl.log" 2>&1
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 2 -subj '/CN=other.invalid' -keyout "$t/other.key" -out "$t/other.pem" >> "$t/openssl.log" 2>&1
python3 "$(dirname "$0")/$scenario-server.py" "$t" > "$t/server.log" 2>&1 &
server=$!
for i in $(seq 1 100);do [[ -s $t/port ]] && break;sleep .03;done
[[ -s $t/port ]] || { cat "$t/server.log";exit 1; }
port=$(cat "$t/port")
em=()
if [[ $mode == target ]];then
  : "${NICX_QEMU:?}" "${NICX_TARGET_ROOT:?}"
  em=("$NICX_QEMU" -cpu cortex-a53 -L "$NICX_TARGET_ROOT" -E LD_LIBRARY_PATH=/lib:/usr/lib)
fi
wrapper(){
  local ca=$1
  shift
  {
    printf '#!/bin/bash\nexec '
    printf '%q ' "${em[@]}" "$helper" "$ca" "fixture.invalid:443:127.0.0.1:$port"
    printf '\n'
  } > "$t/helper"
  chmod 700 "$t/helper"
}
wrapper "$t/cert.pem"
if [[ $scenario == upload ]];then
  timeout 25 "${em[@]}" "$testbin" "$t/helper"
  exit 0
fi
timeout 30 "${em[@]}" "$testbin" "$t/helper" good
python3 "$(dirname "$0")/http-ipc-fault.py" "$t/helper"
wrapper "$t/other.pem"
timeout 15 "${em[@]}" "$testbin" "$t/helper" bad-tls
