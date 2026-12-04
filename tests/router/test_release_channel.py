"""Pure local release-channel policy tests; no network or credential access."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / 'openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/channel.sh'


class ReleaseChannel(unittest.TestCase):
    def invoke(self, body, *args):
        shell = ([os.environ['NICX_BUSYBOX'], 'ash']
                 if os.environ.get('NICX_BUSYBOX') else ['sh'])
        return subprocess.check_output(
            shell + ['-c', '. "$1"; shift; ' + body, 'fixture', str(HELPER), *args],
            text=True, timeout=5).strip()

    def test_canonical_versions(self):
        cases = {
            '2.0.0_alpha0-r1': 'alpha beta https://beta.router.nicx.me',
            '2.0.0_alpha1-r1': 'alpha beta https://beta.router.nicx.me',
            '2.0.0_beta1-r1': 'beta beta https://beta.router.nicx.me',
            '2.0.0_beta999999999-r1': 'beta beta https://beta.router.nicx.me',
            '2.0.0-r1': 'stable production https://router.nicx.me',
            '2.12.34-r1': 'stable production https://router.nicx.me',
            '2.3.4_beta2-r1': 'beta beta https://beta.router.nicx.me',
        }
        for version, expected in cases.items():
            with self.subTest(version=version):
                self.assertEqual(self.invoke(
                    'channel_parse_version "$1" && printf "%s %s %s" "$release_channel" "$target_environment" "$expected_origin"',
                    version), expected)

    def test_unsupported_and_malformed_versions(self):
        for version in ('', '2.0.0', '2.0.0_alpha-r1', '2.0.0_beta0-r1',
                        '2.0.0_alpha01-r1', '2.0.0_beta01-r1', '2.0.0_beta1-r2',
                        '2.0.0_beta1000000000-r1', '2.0.0_rc1-r1', '1.0.0-r1',
                        '2.0.0_beta1-r1\n', ' 2.0.0-r1', '2.0.0_beta1-r1;echo',
                        '2.0.0_beta１-r1', '2.01.0-r1', '2.0.00-r1',
                        '2.0.0.1-r1', '3.0.0-r1', '2.1000000000.0-r1'):
            with self.subTest(version=version):
                self.assertEqual(self.invoke(
                    'channel_parse_version "$1" && echo accepted || printf "%s:%s:%s" "$release_channel" "$target_environment" "$expected_origin"',
                    version), 'unknown:unknown:')

    def test_config_state_is_read_only(self):
        beta = 'https://beta.router.nicx.me'
        prod = 'https://router.nicx.me'
        for version, protocol, enabled, origin, device, expected in [
            ('2.0.0_alpha0-r1', '2', '0', '', '', 'needs_binding'),
            ('2.0.0_beta1-r1', '2', '1', beta, 'existing', 'configured'),
            ('2.0.0_alpha2-r1', '2', '1', beta, 'existing', 'configured'),
            ('2.0.0-r1', '2', '1', beta, 'existing', 'switch_required'),
            ('2.0.0-r1', '2', '0', beta, 'existing', 'switch_required'),
            ('2.0.0_beta1-r1', '2', '0', prod, 'existing', 'switch_required'),
            ('2.0.0_beta1-r1', '2', '0', 'https://custom.example', 'existing', 'switch_required'),
            ('2.0.0-r1', '2', '1', prod, 'existing', 'configured'),
            ('2.0.0-r1', '2', '1', '', 'existing', 'invalid_config'),
            ('2.0.0_beta1-r1', '1', '0', '', '', 'invalid_config'),
            ('2.0.0_beta1-r1', '2', '', '', '', 'invalid_config'),
            ('unsupported', '2', '1', beta, 'existing', 'unknown'),
        ]:
            with self.subTest(version=version, enabled=enabled, origin=origin):
                self.assertEqual(self.invoke(
                    'channel_parse_version "$1" || :; shift; channel_config_state "$@"',
                    version, protocol, enabled, origin, device), expected)

    def test_native_and_shell_version_grammar_agree(self):
        src = ROOT / 'openwrt/nicx-telemetry/src'
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            program = work / 'channel-test.c'
            binary = work / 'channel-test'
            program.write_text(r"""
#define _GNU_SOURCE
#include "release-channel.h"
#include <stdio.h>
int main(int argc, char **argv) {
    if (argc == 4 && !strcmp(argv[1], "identity"))
        return nv_environment_body_matches(argv[2], argv[3], strlen(argv[3])) ? 0 : 1;
    if (argc == 3)
        return nv_channel_version_matches(argv[2], argv[1]) ? 0 : 1;
    if (argc != 2) return 2;
    const char *origin = nv_channel_origin(argv[1]);
    puts(origin ? origin : "unknown");
    return 0;
}
""")
            subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror',
                            '-Wconversion', '-Wshadow', '-Wpedantic',
                            '-I', str(src), str(program), '-o', str(binary)],
                           check=True, timeout=20)
            cases = ('2.0.0_alpha0-r1', '2.9.10_alpha1-r1',
                     '2.0.0_beta1-r1', '2.1.1_beta42-r1', '2.0.0-r1',
                     '2.999999999.999999999-r1', '2.0.0_beta0-r1',
                     '2.1.01-r1', '2.01.1-r1', '2.1.1-r2', '2.1.1_rc1-r1',
                     '2.0.0_beta01-r1', '2.0.0_beta1-r1\n',
                     '2.0.0_alpha1000000000-r1', '2.0.0_beta１-r1', '')
            for version in cases:
                with self.subTest(version=version):
                    shell = self.invoke(
                        'channel_parse_version "$1" && printf "%s" "$expected_origin" || echo unknown',
                        version)
                    native = subprocess.check_output([str(binary), version],
                                                     text=True, timeout=5).strip()
                    self.assertEqual(native, shell)
            for environment, body, valid in [
                ('beta', '{"schema_version":2,"environment":"beta"}', True),
                ('production', '{"schema_version":2,"environment":"production"}', True),
                ('beta', '{"schema_version":2,"environment":"production"}', False),
                ('production', '{"schema_version":2,"environment":"beta"}', False),
                ('beta', '{"schema_version":"2","environment":"beta"}', False),
                ('beta', '{"schema_version":2,"environment":"beta","extra":0}', False),
                ('beta', '{"schema_version":2,"environment":"beta","environment":"production"}', False),
                ('beta', '{"schema_version":2,"environment":"beta"}\n', False),
                ('beta', '{"environment":"beta"}', False),
                ('unknown', '{"schema_version":2,"environment":"beta"}', False),
                ('beta', '', False),
            ]:
                with self.subTest(environment=environment, body=body):
                    result = subprocess.run([str(binary), 'identity', environment,
                                             body], timeout=5)
                    self.assertEqual(result.returncode, 0 if valid else 1)
            # File validation: no symlink, wrong mode, malformed or mismatched
            # identity. A normal unprivileged test user is not a package owner.
            marker = work / 'version'
            marker.write_text('2.0.0_beta1-r1\n')
            marker.chmod(0o644)
            self.assertEqual(subprocess.run([str(binary), '2.0.0_beta1-r1',
                                             str(marker)], timeout=5).returncode,
                             0 if os.geteuid() == 0 else 1)
            for content in ('2.0.0-r1\n', '2.0.0_beta1-r1',
                            '2.0.0_beta1-r1\n\n'):
                marker.write_text(content)
                self.assertEqual(subprocess.run([str(binary), '2.0.0_beta1-r1',
                                                 str(marker)], timeout=5).returncode, 1)
            marker.write_text('2.0.0_beta1-r1\n')
            marker.chmod(0o666)
            self.assertEqual(subprocess.run([str(binary), '2.0.0_beta1-r1',
                                             str(marker)], timeout=5).returncode, 1)
            marker.chmod(0o644)
            link = work / 'alias'
            link.symlink_to(marker)
            self.assertEqual(subprocess.run([str(binary), '2.0.0_beta1-r1',
                                             str(link)], timeout=5).returncode, 1)

    def test_management_channel_policy(self):
        beta = 'https://beta.router.nicx.me'
        production = 'https://router.nicx.me'
        device = '11111111-1111-4111-8111-111111111111'
        other = '22222222-2222-4222-8222-222222222222'
        cases = [
            ('2.0.0_beta1-r1', 'bind_v2', '', '', '0', beta, device, '', ''),
            ('2.0.0_alpha1-r1', 'test', beta, device, '1', beta, device, '', ''),
            ('2.0.0-r1', 'test', beta, device, '0', beta, device, '', 'v2_channel_origin_mismatch'),
            ('2.0.0-r1', 'bind_v2', beta, device, '1', production, device, '', 'v2_channel_switch_required'),
            ('2.0.0-r1', 'bind_v2', beta, device, '0', production, other, '', 'v2_channel_switch_required'),
            ('2.0.0-r1', 'bind_v2', beta, device, '0', production, device, other, 'v2_channel_switch_required'),
            ('2.0.0-r1', 'enroll', beta, device, '0', production, device, '', 'v2_channel_switch_required'),
            ('2.0.0-r1', 'recover_v2', beta, device, '0', production, device, '', 'v2_channel_switch_required'),
            ('2.0.0-r1', 'bind_v2', beta, device, '0', production, device, '', ''),
            ('2.0.0_beta1-r1', 'bind_v2', production, device, '0', beta, device, '', ''),
            ('2.0.0_beta1-r1', 'bind_v2', 'https://custom.example', device, '0', beta, device, '', 'v2_channel_switch_required'),
            ('2.0.0-r1', 'bind_v2', '', '', '1', production, device, '', 'v2_channel_switch_required'),
            ('2.0.0_beta1-r1', 'bind_v2', '', '', '0', production, device, '', 'v2_channel_origin_mismatch'),
            ('unknown', 'bind_v2', '', '', '0', beta, device, '', 'v2_channel_metadata_unavailable'),
        ]
        for version, method, saved, saved_device, enabled, requested, requested_device, replacement, expected in cases:
            with self.subTest(version=version, method=method, saved=saved, enabled=enabled, requested=requested):
                self.assertEqual(self.invoke(
                    'channel_parse_version "$1" || :; shift; channel_request_error "$@"',
                    version, method, saved, saved_device, enabled, requested,
                    requested_device, replacement), expected)

    def test_management_rejects_uncommitted_or_unreadable_uci(self):
        # Local configuration-only fixture. No network, service or credentials.
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory)
            for name in ('common.sh', 'channel.sh'):
                (package/name).write_bytes(HELPER.with_name(name).read_bytes())
            (package/'version').write_text('2.0.0_beta1-r1\n')
            (package/'version').chmod(0o644)
            shell = ([os.environ['NICX_BUSYBOX'], 'ash']
                     if os.environ.get('NICX_BUSYBOX') else ['sh'])
            body = r'''
. "$NICX_LIB/common.sh"
mode=$1
uci() {
    case "$2" in
        changes)
            case "$mode" in
                pending) printf '%s\n' 'fixture.pending=1';;
                unavailable) return 1;;
                later)
                    if [ -e "$NICX_LIB/checked" ];then
                        printf '%s\n' 'fixture.pending=1'
                    else
                        : > "$NICX_LIB/checked"
                    fi;;
            esac;;
        get)
            case "$3" in
                *.endpoint) printf '%s\n' 'https://beta.router.nicx.me';;
                *.device_id) printf '%s\n' '11111111-1111-4111-8111-111111111111';;
                *.enabled) printf '%s\n' '0';;
                *) return 1;;
            esac;;
        *) return 1;;
    esac
}
channel_rpc_error test https://beta.router.nicx.me 11111111-1111-4111-8111-111111111111 ''
'''
            for mode, expected in [('clean', ''),
                                   ('pending', 'v2_channel_config_pending'),
                                   ('unavailable', 'v2_channel_config_pending'),
                                   ('later', 'v2_channel_config_pending')]:
                with self.subTest(mode=mode):
                    (package/'checked').unlink(missing_ok=True)
                    result = subprocess.check_output(
                        shell + ['-c', body, 'fixture', mode],
                        env=dict(os.environ, NICX_LIB=str(package)), text=True,
                        timeout=5)
                    self.assertEqual(result.strip(), expected)

    def test_identity_probe_uses_only_fixed_environment_without_ambient_context(self):
        # The helper is a local recorder, not the actual network executable.
        common = HELPER.with_name('common.sh')
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory)
            (package/'common.sh').write_bytes(common.read_bytes())
            probe = package/'nicx-http'
            probe.write_text("""#!/bin/sh
[ "$#" = 2 ] && [ "$1" = --environment ] &&
[ "$2" = beta ] && [ -z "${FIXTURE_SENTINEL+x}" ] &&
[ ! -e "/proc/$$/fd/8" ] && [ ! -e "/proc/$$/fd/9" ]
""")
            probe.chmod(0o755)
            shell = ([os.environ['NICX_BUSYBOX'], 'ash']
                     if os.environ.get('NICX_BUSYBOX') else ['sh'])
            for origin, expected in [
                ('https://beta.router.nicx.me', 0),
                ('https://router.nicx.me', 1),
                ('https://custom.example', 1),
            ]:
                result = subprocess.run(
                    shell + ['-c', '. "$NICX_LIB/common.sh"; '
                             'exec 8>/dev/null 9>/dev/null; channel_identity_ready "$1"; rc=$?; '
                             '[ -e "/proc/$$/fd/8" ] && [ -e "/proc/$$/fd/9" ] || exit 99; exit "$rc"',
                             'fixture', origin],
                    env=dict(os.environ, NICX_LIB=str(package),
                             FIXTURE_SENTINEL='ordinary fixture context'),
                    timeout=5)
                self.assertEqual(result.returncode, expected)
