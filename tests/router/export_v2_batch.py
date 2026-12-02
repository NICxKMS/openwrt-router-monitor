"""Export historical shell V2 observations for the shared wire integration test."""
import json
from test_v2_agent import V2Agent
fixture=V2Agent('test_native_core_collectors_produce_v2_envelope')
fixture.setUp()
try:
    fixture.shell(r'''
device_id=00000000-0000-4000-8000-000000000001
boot_id=00000000-0000-4000-8000-000000000002
v2_init || exit 60
printf 'cpu 60000 12 4096 k\nmemory 60000 12 1024 k\ntraffic 60000 12 4096 a\nwifi 120000 8 12288 n\nstructural 60000 8 16384 n\n' > "$STATE/limits"
v2_capture cpu || exit 61
v2_capture memory || exit 62
v2_capture traffic || exit 63
v2_capture_slow wifi && v2_finish_slow wifi || exit 64
v2_structural_emit timezone '{"zone":"Asia/Kolkata"}' || exit 65
v2_now;now_ms=$((now_ms+120000));v2_seal || exit 66
''')
    print(json.dumps(json.loads((fixture.state/'pending').read_text()),separators=(',',':')))
finally:
    fixture.doCleanups()
