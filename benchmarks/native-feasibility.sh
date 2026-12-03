#!/bin/sh
# Same 128 source samples, 16-row queue and verified HTTPS requests as C.
# Separate curl processes model the existing shell upload path.
set -eu
root=$1 url=$2 ca=$3 bb=$4
case "$url" in https://127.0.0.1:*) ;; *) exit 2 ;; esac
i=0; body=
while [ "$i" -lt 128 ]; do
    row=$("$bb" awk -v sample="$i" '
        FILENAME ~ /\/stat$/ && $1=="cpu" {
            ticks=0;for(j=2;j<=9;j++)ticks+=$j;havecpu=1
        }
        $1=="MemTotal:" {total=$2;havetotal=1}
        $1=="MemAvailable:" {available=$2;haveavailable=1}
        FILENAME ~ /\/loadavg$/ {load=$1;haveload=1}
        END {
            if(!(havecpu&&havetotal&&haveavailable&&haveload))exit 1
            printf "[%d,%.0f,%.0f,%.0f,%.2f]",sample,ticks,total,available,load
        }' "$root/$i/stat" "$root/$i/meminfo" "$root/$i/loadavg")
    if [ -z "$body" ]; then body="[$row"; else body="$body,$row"; fi
    [ "${#body}" -lt 8191 ]
    if [ "$i" -eq 0 ]; then printf 'first\n'; fi
    if [ "$((i%16))" -eq 15 ]; then
        reply=$(curl --proto '=https' --noproxy '*' --cacert "$ca" --connect-timeout 1 --max-time 3 --fail --silent --show-error --data-binary "$body]" "$url")
        [ "$reply" = ok ];body=
    fi
    i=$((i+1))
    "$bb" sleep 0.02
done
printf 'done\n'
