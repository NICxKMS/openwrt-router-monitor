"""Adversarial private same-ABI HTTP frames, using isolated fixture helper.
All credentials and descriptors are synthetic; only the existing local
TLS fixture may be contacted. Native little-endian x86/AArch64 ABI.
"""
import array
import os
import socket
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

HELPER = sys.argv[1]
ORIGIN = b"https://fixture.invalid"
DEVICE = b"12345678-1234-4123-8123-123456789abc"
TOKEN = b"nxd_" + b"a"*64
HEADER = struct.Struct("=7I254s37s69s")
REPLY = struct.Struct("=8I")
assert HEADER.size == 388 and REPLY.size == 32

def frame(*, length=2, file=True, route=3, crc=None, request_id=1):
    if crc is None:
        crc = zlib.crc32(b"ok") if file else 0
    return HEADER.pack(request_id, route, length, 0, 0, int(file), crc,
                       ORIGIN, DEVICE, TOKEN)

def run_case(data, fds=(), *, local=False):
    parent, child = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    parent.settimeout(8)
    # A small launcher duplicates only the intended socket to fd 3.
    # No preexec_fn ordering ambiguity with subprocess close_fds.
    launcher = "import os,sys;os.dup2(int(sys.argv[1]),3,inheritable=True);os.execv(sys.argv[2],[sys.argv[2]])"
    p = subprocess.Popen([sys.executable, "-c", launcher, str(child.fileno()), HELPER],
                         pass_fds=(child.fileno(),), stderr=subprocess.PIPE)
    child.close()
    try:
        ancillary = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else []
        parent.sendmsg([data], ancillary)
        if local:
            raw = parent.recv(4096)
            assert REPLY.unpack(raw) == (1, 3, 0, 0, 0, 0, 0, 0), raw
            # Invalid descriptor extent is a request-local error, not
            # permission to poison the next well-formed request.
            parent.send(frame(file=False, request_id=2) + b"ok")
            raw = parent.recv(4096)
            head = REPLY.unpack(raw[:REPLY.size])
            assert head[0:4] == (2, 0, 200, 2) and raw[REPLY.size:] == b"ok", raw
            parent.shutdown(socket.SHUT_WR)
            assert p.wait(timeout=8) == 0
        else:
            assert parent.recv(4096) == b"", "invalid private frame yielded a response"
            assert p.wait(timeout=8) == 2
    finally:
        parent.close()
        if p.poll() is None:
            p.kill()
            p.wait(timeout=5)
        err = p.stderr.read()
        p.stderr.close()
        assert not err, err

with tempfile.TemporaryDirectory(dir="/dev/shm", prefix="nicx-ipc-fault.") as ram, tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent, prefix="nicx-ipc-disk.") as disk:
    body = Path(ram)/"body"
    body.write_bytes(b"ok");body.chmod(0o600)
    ro = os.open(body, os.O_RDONLY)
    rw = os.open(body, os.O_RDWR)
    pipe, writer = os.pipe()
    outside = Path(disk)/"body"
    outside.write_bytes(b"ok");outside.chmod(0o600)
    assert subprocess.check_output(["stat","-f","-c","%T",outside],text=True).strip() != "tmpfs"
    other = os.open(outside, os.O_RDONLY)
    try:
        for data, fds in [
            (frame(), ()),
            (frame(file=False)+b"ok", (ro,)),
            (frame(), (ro, ro)),
            (frame(), (ro,)*8),
            (frame()+b"x", (ro,)),
            (frame(route=2), (ro,)),
            (frame(file=False, length=4097)+b"x"*4097, ()),
            (frame(file=False, request_id=0)+b"ok", ()),
            (frame(file=False)[:-1], ()),
        ]:
            run_case(data, fds)
        for fd in (rw, pipe, other):
            run_case(frame(), (fd,), local=True)
        run_case(frame(length=3), (ro,), local=True)
        hard = Path(ram)/"hard"
        hard.hardlink_to(body)
        run_case(frame(), (ro,), local=True)
        hard.unlink()
        body.chmod(0o644)
        run_case(frame(), (ro,), local=True)
        body.chmod(0o600)
    finally:
        for fd in (ro, rw, pipe, writer, other):
            os.close(fd)
print("PASS nine malformed IPC frames, six unsafe descriptors, subsequent verified TLS requests")
