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
if [[ $scenario == http ]];then
  PYTHONOPTIMIZE=1 python3 "$(dirname "$0")/$scenario-server.py" "$t" > "$t/server.log" 2>&1 &
else
  python3 "$(dirname "$0")/$scenario-server.py" "$t" > "$t/server.log" 2>&1 &
fi
server=$!
for i in $(seq 1 100);do [[ -s $t/port ]] && break;sleep .03;done
[[ -s $t/port ]] || { cat "$t/server.log";exit 1; }
port=$(cat "$t/port")
if [[ $scenario == http ]];then
  python3 - "$t/cert.pem" "$port" <<'FIXTURE'
import http.client, ssl, sys
ctx = ssl.create_default_context(cafile=sys.argv[1])
ctx.check_hostname = False  # Local generated fixture cert, not a production endpoint.
def check(body, headers, expected):
    with_conn = http.client.HTTPSConnection("127.0.0.1", int(sys.argv[2]), context=ctx, timeout=5)
    try:
        with_conn.request("POST", "/api/v2/telemetry", body, headers)
        response = with_conn.getresponse()
        assert response.status == expected, response.status
        response.read()
    finally:
        with_conn.close()
auth = {"Authorization": "Bearer nxd_" + "a"*64}
check(b"ok", {}, 401)
check(b"ok", {**auth, "Content-Length": "invalid"}, 400)
check(b"", {**auth, "Content-Length": "0"}, 400)
check(b"not gzip", {**auth, "Content-Type": "application/gzip"}, 400)
check(b"ok", auth, 200)
print("PASS optimized HTTPS fixture rejects invalid requests")
FIXTURE
fi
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
