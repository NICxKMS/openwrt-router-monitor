"""Historical shell envelope and shared management RPC fixtures using host jshn; no hardware or cloud."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
LIB = ROOT/'openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry'
STAGING = Path(os.environ.get('NICX_TEST_STAGING', ROOT.parent/'openwrt/staging_dir/host'))
from historical_collectors import materialize_library, materialize_snapshot_rpc

# Explicit historical shell fixture cases; new tests default to current source.
HISTORICAL_LEGACY_MANAGEMENT_CASES = frozenset({
    'test_rpc_enroll_accepts_created_and_private_credential_rotation',
    'test_rpc_enroll_restores_old_enrollment_after_local_failure',
    'test_rpc_enroll_cannot_replace_credential_if_service_refuses_to_stop',
    'test_rpc_rotation_reports_failed_replacement_and_cleans_temp',
    'test_bound_credential_rejects_wrong_origin_or_device',
})

HISTORICAL_SNAPSHOT_CASES = frozenset({
    'test_network_snapshot_reads_complete_cache_during_refresh',
    'test_qualcomm_local_snapshot_uses_fixed_sources_and_permissions',
    'test_rpc_snapshot_rejects_corrupt_cached_json',
    'test_rpc_snapshot_uuid_and_second_request_rejection',
    'test_rpc_status_returns_router_uptime_and_preserves_cached_fields',
})

HISTORICAL_SHELL_CASES = frozenset({
    'test_agent_refuses_second_owner_before_first_publishes_pid',
    'test_critical_log_survives_notice_storm',
    'test_critical_log_evicts_full_notice_group_map',
    'test_log_reader_counts_failed_publication_without_reusing_stale_chunk',
    'test_log_drop_counter_rename_failure_does_not_stop_reader',
    'test_log_stream_spool_is_bounded_and_redacted',
    'test_process_cpu_direct_scan_rank_and_failure_reset',
    'test_process_cpu_coverage_distinguishes_baseline_zero_and_activity',
    'test_package_graph_cache_matches_content_and_running_owners',
    'test_package_graph_unchanged_reports_are_throttled_but_changes_are_immediate',
    'test_package_graph_small_database_is_not_cached',
    'test_ack_recovery_replays_absolute_count_and_cleanup',
    'test_seal_recovery_removes_only_committed_selection',
    'test_legacy_address_privacy_opt_in_cannot_enable_export',
    'test_routing_status_distinguishes_interface_state_and_private_wg_handshakes',
    'test_adguard_aggregate_loopback_auth_privacy_and_failure',
    'test_connectivity_disabled_is_timestamped_and_failed_probe_is_unknown',
    'test_wifi_capture_kills_term_resistant_command',
    'test_connectivity_records_measured_loss_and_rtt_without_running_network',
    'test_sealed_replay_is_identical_and_contains_wire_fields',
    'test_package_dependency_cache_invalidates_on_membership_and_apk_changes',
    'test_diagnostic_only_batch_can_be_sealed_without_metric_or_log',
    'test_enqueue_empty_source_and_trim_failure',
    'test_oversized_and_empty_legacy_queue_records_do_not_block_valid_records',
    'test_valid_record_deferred_for_batch_space_is_not_discarded',
    'test_batch_selection_keeps_limits_order_and_multiline_records',
    'test_empty_queue_record_does_not_block_later_uploads',
    'test_batch_budget_includes_inventory_snapshot_and_preserves_health_sample',
    'test_state_scope_is_endpoint_and_device_bound_and_preserves_sequence',
    'test_snapshot_guard_is_exclusive_and_releases_on_exit',
    'test_device_only_scope_change_clears_previous_observations',
    'test_unverified_legacy_scope_is_discarded_but_active_snapshot_blocks_switch',
    'test_failed_seal_keeps_queue_and_snapshot_for_retry',
    'test_collector_timestamps_all_interfaces_in_one_sweep',
    'test_network_discovery_failure_is_not_an_absent_uplink',
    'test_network_failed_scan_clears_stale_deltas_and_partial_baseline',
    'test_live_host_collectors_produce_bounded_sample',
    'test_device_tree_memory_reports_sizes_without_addresses',
    'test_cpu_frequency_and_softirqs_use_fixture_roots',
    'test_sockstat_exposes_summary_and_udplite_counters',
    'test_memory_wire_marker_requires_complete_numeric_gauges',
    'test_slow_detail_is_sparse_on_subsequent_samples',
    'test_cpu_timestamp_precedes_slow_network_and_oversize_detail_is_not_retried_forever',
    'test_memory_activity_is_sparse_and_adaptive',
    'test_capabilities_distinguish_compiled_inactive_and_unknown',
    'test_pressure_reuses_same_memory_values_as_sample',
    'test_each_sample_reports_local_and_adaptive_collection_cadence',
    'test_router_timezone_is_reported_and_invalid_values_are_rejected',
    'test_oversized_detail_fallback_keeps_collection_cadence',
    'test_adaptive_sampling_has_hysteresis_and_hard_bounds',
    'test_status_counts_upload_attempts_and_labels_parent_only_usage',
    'test_status_exposes_service_accounting_separately_from_parent',
    'test_busy_workers_keep_due_deadlines_and_resume_after_completion',
    'test_heavy_worker_scheduler_prioritizes_older_deadline',
    'test_worker_health_counts_completed_runs_and_nonzero_exits',
    'test_qdisc_worker_retains_agent_lock_until_completion',
    'test_worker_health_includes_running_waiting_and_unrecorded_runs',
    'test_worker_health_observes_real_child_and_completion',
    'test_worker_health_rejects_malformed_timestamp',
    'test_atomic_enqueue_copy_failure_does_not_publish_partial_record',
    'test_critical_upload_cooldown_preserves_pending_and_backoff',
    'test_gzip_negotiation_and_plain_retry_preserve_pending_body',
    'test_background_upload_does_not_block_collection_and_acknowledges',
    'test_wifi_uses_private_client_ids_and_omits_with_unsafe_salt',
    'test_sqm_config_worker_does_not_retain_old_configuration_on_failure',
    'test_sqm_config_metadata_repeats_only_on_change_or_heartbeat',
    'test_service_resource_observation_after_sample_is_deferred',
    'test_dense_sparse_detail_respects_expanded_storage_budget',
    'test_large_sparse_groups_get_a_turn_under_continuous_contention',
    'test_immediately_evicted_sample_retains_sparse_observation',
    'test_failed_sample_publication_retains_sparse_observations',
    'test_qdisc_snapshot_after_header_is_deferred',
    'test_cake_tins_worker_reuses_capture_and_observes_slow_cadence',
    'test_qdisc_rounded_backlog_uses_matching_structured_counter',
    'test_qdisc_worker_reports_current_rate_and_failure_without_stale_data',
    'test_steering_reads_masks_and_only_allowlisted_irq_rows',
    'test_wifi_client_intervals_are_anonymous_and_reset_after_failed_dump',
    'test_link_errors_read_standard_counters_without_guessing_ethernet_speed',
    'test_wifi_interval_report_remains_bounded_with_24_clients',
    'test_wifi_failed_station_dump_is_not_zero',
    'test_http_success_requires_positive_acceptance',
    'test_firewall_policy_presence_is_distinct_from_daemon_running',
    'test_service_status_distinguishes_confirmed_states_from_failed_check',
    'test_adblock_status_uses_allowlisted_procd_state',
    'test_absent_wifi_fields_remain_absent_and_known_zero_is_preserved',
    'test_snapshot_progress_waits_for_matching_positive_ack',
    'test_snapshot_requires_explicit_matching_storage_receipt',
    'test_snapshot_failed_discard_and_status_attachment',
    'test_log_import_uses_one_sequence_and_atomic_publication',
    'test_failed_log_publication_counts_drop_and_preserves_other_records',
    'test_permanent_payload_failure_is_counted_and_unblocks_queue',
    'test_log_disable_purges_staging_queue_and_pending',
    'test_cloud_diagnostic_permission_is_required_for_batch',
    'test_cleanup_waits_for_transport_descendants',
    'test_cleanup_stops_root_if_process_enumeration_fails',
})

@unittest.skipUnless((STAGING/'bin/jshn').exists(), 'requires native jshn from local OpenWrt host staging')
class Envelope(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.state = Path(self.temp.name)
        self.bin = self.state/'bin';self.bin.mkdir()
        self.lib = getattr(self, 'reference_lib', LIB)
        if not hasattr(self, 'reference_lib') and self._testMethodName in HISTORICAL_SHELL_CASES:
            self.lib = materialize_library(ROOT, self.state / 'historical-library')
        self.rpc_path = ROOT/'openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry'
        if self._testMethodName in HISTORICAL_SNAPSHOT_CASES | HISTORICAL_LEGACY_MANAGEMENT_CASES:
            self.lib = materialize_library(ROOT, self.state / 'historical-snapshot-library')
            self.rpc_path = materialize_snapshot_rpc(ROOT, self.state / 'historical-snapshot-rpc')
        self.env = dict(os.environ, NICX_STATE=str(self.state), NICX_CONFIG_DIR=str(self.state/'config'), NICX_LIB=str(self.lib), NICX_JSHN=str(STAGING/'share/libubox/jshn.sh'), NICX_AGENT_LIBRARY_ONLY='1', PATH=str(self.bin)+':'+str(STAGING/'bin')+':'+os.environ['PATH'])
        self.env['LD_LIBRARY_PATH'] = str(STAGING/'lib')
        self.write_tool('jsonfilter', r'''#!/usr/bin/env python3
import json,sys,re
args=sys.argv[1:];data=json.load(open(args[args.index('-i')+1])) if '-i' in args else (json.loads(args[args.index('-s')+1]) if '-s' in args else json.load(sys.stdin))
query=args[args.index('-e')+1]
keys=re.findall(r'\.([a-zA-Z0-9_-]+)|\["([^"]+)"\]',query)
for match in keys:
    key=match[0] or match[1]
    if key not in data:sys.exit(0)
    data=data[key]
if data is not None: print(json.dumps(data,separators=(',',':')) if isinstance(data,(dict,list,bool)) else data)
''')
        self.write_tool('uci', '#!/bin/sh\nexit 1\n')
        self.write_tool('ubus', '#!/bin/sh\necho \'{"l3_device":"lo","model":"Fixture router","kernel":"6.18","release":{"version":"fixture"}}\'\n')

    def write_tool(self,name,body):
        p=self.bin/name;p.write_text(body);p.chmod(0o755)

    def shell(self,body):
        """Historical shell assertions require an explicitly selected reference."""
        self.assertNotEqual(self.lib, LIB, 'historical shell fixture not selected')
        self.assertEqual(self.env['NICX_LIB'], str(self.lib))
        return self._shell(body)

    def current_shell(self,body):
        """Current-source assertion; never substitute the historical library."""
        self.assertEqual(self.lib, LIB)
        self.assertEqual(self.env['NICX_LIB'], str(LIB))
        return self._shell(body, current=True)

    def _shell(self,body,*,current=False):
        env = self.env.copy()
        # Current management assertions use only the retained helper and
        # jshn; historical assertions continue to use their pinned agent.
        prelude = ('. "$NICX_LIB/common.sh"; . "$NICX_JSHN"; '
                   if current else '. "$NICX_LIB/agent.sh"; ')
        result=subprocess.run(([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix']) + ['-c',prelude+'init_state; device_id=11111111-1111-4111-8111-111111111111; '+body],env=env,text=True,capture_output=True)
        self.assertEqual(result.returncode,0,result.stderr)
        return result.stdout

    def test_current_v2_configuration_policy(self):
        self.assertEqual(self.lib, LIB)
        shell = ([os.environ['NICX_BUSYBOX'], 'ash']
                 if os.environ.get('NICX_BUSYBOX') else ['sh'])
        cases = [
            ('', '', '0', 'v2_fresh_configuration_required'),
            ('1', 'configured', '1', 'v2_fresh_configuration_required'),
            ('9', '', '0', 'v2_fresh_configuration_required'),
            ('2', '', '1', 'v2_binding_requires_disabled'),
            ('2', '', '', 'v2_binding_requires_disabled'),
            ('2', '', '0', ''),
            ('2', 'configured', '0', ''),
            ('2', 'configured', '1', ''),
        ]
        for protocol, device, enabled, expected in cases:
            with self.subTest(protocol=protocol, device=device, enabled=enabled):
                result = subprocess.run(shell + ['-c', r'''
. "$NICX_LIB/common.sh"
uget() {
    case "$1" in
        protocol_version) printf '%s' "$FIXTURE_PROTOCOL";;
        device_id) printf '%s' "$FIXTURE_DEVICE";;
        enabled) printf '%s' "$FIXTURE_ENABLED";;
    esac
}
v2_configuration_error
'''], env=dict(self.env, FIXTURE_PROTOCOL=protocol,
                    FIXTURE_DEVICE=device, FIXTURE_ENABLED=enabled),
                    capture_output=True, text=True, timeout=5, check=True)
                self.assertEqual(result.stdout.strip(), expected)

    def test_current_fixture_never_implicitly_materializes_historical_shell(self):
        from unittest.mock import patch
        self.assertEqual(self.lib, LIB)
        self.assertEqual(self.rpc_path, ROOT/'openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry')
        with patch.object(self, '_shell', return_value='current') as run:
            with self.assertRaisesRegex(AssertionError, 'historical shell fixture not selected'):
                self.shell('fixture-only')
            run.assert_not_called()
            self.assertEqual(self.current_shell('fixture-only'), 'current')
            run.assert_called_once_with('fixture-only', current=True)
        for name in ('historical-library', 'historical-snapshot-library',
                     'historical-snapshot-rpc'):
            self.assertFalse((self.state/name).exists(), name)
        # Check fresh default setup itself, not merely the shell call.
        fixture = Envelope('test_current_fixture_never_implicitly_materializes_historical_shell')
        self.addCleanup(fixture.doCleanups)
        with patch(__name__+'.materialize_library') as library, patch(
                __name__+'.materialize_snapshot_rpc') as rpc:
            fixture.setUp()
            library.assert_not_called()
            rpc.assert_not_called()
        self.assertEqual(fixture.lib, LIB)
        self.assertEqual(fixture.rpc_path, self.rpc_path)
        self.assertEqual(fixture.env['NICX_LIB'], str(LIB))
        self.assertEqual(self.current_shell('printf "%s" "$LIB"'), str(LIB))
        self.assertEqual(self.current_shell(
            'if command -v collect_sample >/dev/null 2>&1; then echo unexpected; else echo absent; fi'
        ).strip(), 'absent')

    def test_process_cpu_direct_scan_rank_and_failure_reset(self):
        proc=self.state/'proc';proc.mkdir()
        def write(idle,delta,replace_pid=False):
            (proc/'stat').write_text(f'cpu 100 0 50 {idle} 0 0 0 0\n'+'cpu0 1 2 3 4 5 6 7 8\n')
            for pid in range(100,116):
                folder=proc/str(pid);folder.mkdir(exist_ok=True)
                fields=['S']+['0']*19
                fields[11]=str(100+(pid-99)*delta)
                fields[19]='2' if replace_pid and pid==115 else '1'
                (folder/'stat').write_text(f'{pid} (task{pid}) '+ ' '.join(fields)+'\n')
        def scan(extra=''):
            return self.shell(extra+'\ncollect_process_cpu "$STATE/proc";cat "$STATE/process-cpu.input"').splitlines()
        write(800,0)
        vanished=proc/'116';vanished.mkdir();(vanished/'stat').symlink_to(vanished/'missing')
        self.assertEqual(scan(),[])
        write(900,1,True)
        self.assertEqual(scan(),[f'{pid-99:.3f} {pid} task{pid}' for pid in range(114,106,-1)])
        # A failed scan may have created both partial output and state.
        self.assertEqual(scan('timeout(){ echo partial > "$STATE/process-cpu.previous.new";echo partial;return 124; }'),[])
        self.assertFalse((self.state/'process-cpu.previous').exists())
        self.assertFalse((self.state/'process-cpu.previous.new').exists())
        write(1000,2)
        self.assertEqual(scan(),[])
        write(1100,3)
        self.assertEqual(scan(),[f'{pid-99:.3f} {pid} task{pid}' for pid in range(115,107,-1)])
        (proc/'stat').write_text('malformed aggregate\n')
        self.assertEqual(scan(),[])
        self.assertFalse((self.state/'process-cpu.previous').exists())

    def test_process_cpu_coverage_distinguishes_baseline_zero_and_activity(self):
        proc=self.state/'proc';proc.mkdir();task=proc/'101';task.mkdir()
        def sample(idle,ticks,start=10):
            (proc/'stat').write_text(f'cpu 100 0 50 {idle} 0 0 0 0\n')
            fields=['S']+['0']*19
            fields[11]=str(ticks);fields[19]=str(start)
            (task/'stat').write_text('101 (fixture) '+' '.join(fields)+'\n')
            return json.loads(self.shell('process_cpu_coverage_file="$STATE/cpu-coverage";collect_process_cpu "$STATE/proc";cat "$STATE/cpu-coverage"'))
        self.assertEqual(sample(800,100)['status'],'baseline_unavailable')
        zero=sample(900,100)
        self.assertEqual((zero['status'],zero['matched'],zero['active'],zero['reported']),('observed',1,0,0))
        active=sample(1000,110)
        self.assertEqual((active['matched'],active['active'],active['reported']),(1,1,1))
        self.assertEqual(sample(1100,2,20)['status'],'no_comparable_tasks')

    def test_package_graph_cache_matches_content_and_running_owners(self):
        db=self.state/'installed'
        roots=self.state/'service-roots'
        cache=self.state/'package-dependencies.cache'
        text='P:pkg-a\nV:1.0-r1\nD:pkg-b\n\nP:pkg-b\nV:1.0-r1\n\nP:pkg-c\nV:1.0-r1\n'+'R:fixture\n'*14000+'\n'
        db.write_text(text)
        roots.write_text('100 a pkg-a-1.0-r1\n101 b pkg-b-1.0-r1\n102 c pkg-c-1.0-r1\n')
        def collect(extra=''):
            return json.loads(self.shell(extra+'\ncollect_package_dependencies "$STATE/installed"; cat "$STATE/packages.json"'))
        initial=collect()
        self.assertTrue(cache.is_file())
        self.assertTrue((self.state/'packages.dirty').is_file())
        a=lambda data:next(x for x in data['package_dependencies'] if x['package']=='pkg-a-1.0-r1')
        self.assertEqual(a(initial)['running_dependencies'],['pkg-b-1.0-r1'])
        fail_parser='timeout(){ case "$*" in *package-dependencies.awk*) return 1;; esac;command timeout "$@"; }'
        roots.write_text('200 a pkg-a-1.0-r1\n201 b pkg-b-1.0-r1\n202 c pkg-c-1.0-r1\n')
        self.assertEqual(collect(fail_parser),initial)
        # Same byte length and preserved mtime do not allow a stale graph.
        before=db.stat()
        db.write_text(text.replace('D:pkg-b','D:pkg-c'))
        os.utime(db,ns=(before.st_atime_ns,before.st_mtime_ns))
        self.assertEqual(db.stat().st_size,before.st_size)
        updated=collect()
        self.assertEqual(a(updated)['running_dependencies'],['pkg-c-1.0-r1'])
        roots.write_text('200 a pkg-a-1.0-r1\n201 b pkg-b-1.0-r1\n')
        self.assertEqual(a(collect())['running_dependencies'],[])
        roots.write_text('200 a pkg-a-1.0-r1\n202 c pkg-c-1.0-r1\n')
        self.assertEqual(collect(fail_parser),{'package_dependencies':[],'package_dependency_omitted':None})
        self.assertFalse(cache.exists())
        self.assertEqual(a(collect())['running_dependencies'],['pkg-c-1.0-r1'])
        db.unlink()
        self.assertEqual(collect(),{'package_dependencies':[],'package_dependency_omitted':None})
        self.assertFalse(cache.exists())

    def test_package_graph_unchanged_reports_are_throttled_but_changes_are_immediate(self):
        (self.state/'installed').write_text('P:pkg-a\nV:1.0-r1\nD:pkg-b\n\nP:pkg-b\nV:1.0-r1\n\n')
        (self.state/'service-roots').write_text('100 a pkg-a-1.0-r1\n200 b pkg-b-1.0-r1\n')
        result=self.shell(r"""
uptime_now(){ uptime="$now"; }
check(){ collect_package_dependencies "$STATE/installed"; if [ -f "$STATE/packages.dirty" ];then echo published;else echo skipped;fi; }
now=100;check
# Suppression must not remove an unsent report.
now=160;check
rm -f "$STATE/packages.dirty"
now=220;check
now=399;check
now=400;check
rm -f "$STATE/packages.dirty"
# A changed running package set bypasses the heartbeat.
printf '100 a pkg-a-1.0-r1\n' > "$STATE/service-roots"
now=460;check
rm -f "$STATE/packages.dirty"
# A failed source replaces an existing valid graph immediately.
rm "$STATE/installed"
now=470;check
rm -f "$STATE/packages.dirty"
now=480;check
# Reset/restart or monotonic rollback forces publication.
now=10;check
""")
        self.assertEqual(result.splitlines(),['published','published','skipped','skipped','published','published','published','skipped','published'])

    def test_package_graph_small_database_is_not_cached(self):
        (self.state/'installed').write_text('P:pkg-a\nV:1.0-r1\n\n')
        (self.state/'service-roots').write_text('100 a pkg-a-1.0-r1\n')
        data=json.loads(self.shell('collect_package_dependencies "$STATE/installed"; cat "$STATE/packages.json"'))
        self.assertEqual(data['package_dependencies'][0]['package'],'pkg-a-1.0-r1')
        self.assertFalse((self.state/'package-dependencies.cache').exists())
    def test_ack_recovery_replays_absolute_count_and_cleanup(self):
        self.shell(r'''echo 12 > "$STATE/dropped";echo 7 > "$STATE/ack.target"
        echo '{}' > "$STATE/pending";echo 5 > "$STATE/pending.drops";echo '{}' > "$STATE/snapshot.pending"
        recover_ack || exit 1;recover_ack || exit 1
        [ "$(cat "$STATE/dropped")" = 7 ] && [ ! -e "$STATE/pending" ] && [ ! -e "$STATE/snapshot.pending" ]''')
        self.shell(r'''echo 7 > "$STATE/ack.target";echo 7 > "$STATE/dropped"
        recover_ack || exit 1;[ "$(cat "$STATE/dropped")" = 7 ]''')

    def test_seal_recovery_removes_only_committed_selection(self):
        self.shell(r'''echo '{}' > "$STATE/queue/0000000001.s";echo '{}' > "$STATE/queue/0000000002.s"
        printf '%s\n' "$STATE/queue/0000000001.s" > "$STATE/selected"
        recover_sealed_selection || exit 1;[ -f "$STATE/queue/0000000001.s" ] || exit 2
        echo '{}' > "$STATE/pending";recover_sealed_selection || exit 1;recover_sealed_selection || exit 1
        [ ! -e "$STATE/queue/0000000001.s" ] && [ -f "$STATE/queue/0000000002.s" ] && [ -f "$STATE/pending" ]''')

    def test_legacy_address_privacy_opt_in_cannot_enable_export(self):
        output=self.shell('uget(){ [ "$1" != privacy_addresses ] || echo 1; };load_config;echo "$privacy_addresses"')
        self.assertEqual(output.strip(),'0')

    def test_routing_status_distinguishes_interface_state_and_private_wg_handshakes(self):
        key='A'*43+'='
        fixture={'interface':[
            {'interface':'wan','proto':'dhcp','up':True,'pending':False,'available':True,'uptime':123,'l3_device':'eth0','route':[{'target':'0.0.0.0','mask':0,'nexthop':'192.0.2.1'}]},
            {'interface':'wan6','proto':'dhcpv6','up':False,'pending':True,'available':True,'l3_device':'eth0'},
            {'interface':'wg0','proto':'wireguard','up':True,'pending':False,'available':True,'uptime':55,'l3_device':'wg0','data':{'private_key':'secret-never-upload'}},
            {'interface':'backup','proto':'dhcp','up':True,'route':[{'target':'::','mask':0,'nexthop':'2001:db8::1'}]},
            {'interface':'lan','proto':'static','up':True,'l3_device':'br-lan','ipv4-address':[{'address':'192.0.2.5'}]}
        ]}
        self.write_tool('ubus',"#!/bin/sh\ncat <<'EOF'\n"+json.dumps(fixture)+"\nEOF\n")
        self.write_tool('wg',"#!/bin/sh\n[ \"$*\" = 'show wg0 latest-handshakes' ] || exit 1\nprintf '%s\\n' '"+key+" 1700000000' '"+'B'*43+"= 0'\n")
        def collect():
            output=self.shell('clock_now(){ clock_synced=false; };collect_routing_status;cat "$STATE/routing-status.json"')
            for private in (key,'secret-never-upload','192.0.2.1','192.0.2.5','2001:db8::1'):
                self.assertNotIn(private,output)
            self.assertFalse(list(self.state.glob('routing.*')))
            return json.loads(output)['routing_status']
        report=collect()
        self.assertEqual(report['status'],'observed')
        self.assertEqual(report['total_interfaces'],4)
        by={row['interface']:row for row in report['rows']}
        self.assertTrue(by['wan']['default_ipv4'])
        self.assertFalse(by['wan']['default_ipv6'])
        self.assertTrue(by['wan6']['pending'])
        self.assertFalse(by['wan6']['up'])
        self.assertNotIn('default_ipv4',by['wan6'])
        self.assertTrue(by['backup']['default_ipv6'])
        self.assertEqual(by['wg0']['handshake_status'],'observed')
        self.assertEqual((by['wg0']['peers'],by['wg0']['peers_ever_handshaken'],by['wg0']['peers_never_handshaken']),(2,1,1))
        self.assertNotIn('youngest_handshake_age_s',by['wg0'])
        self.write_tool('wg','#!/bin/sh\nexit 1\n')
        self.assertEqual(next(r for r in collect()['rows'] if r['interface']=='wg0')['handshake_status'],'query_failed')
        self.write_tool('ubus','#!/bin/sh\nexit 1\n')
        self.assertEqual(collect(),{'status':'query_failed','total_interfaces':0,'rows':[]})

    def test_adguard_aggregate_loopback_auth_privacy_and_failure(self):
        from http.server import BaseHTTPRequestHandler, HTTPServer
        from threading import Thread
        import base64
        requests=[]
        fixture={'status':200,'body':{'num_dns_queries':100,'num_blocked_filtering':25,'avg_processing_time':0.0125,'top_clients':[{'192.0.2.1':100}],'top_queried_domains':[{'private.example':100}]}}
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                requests.append((self.path,self.headers.get('Authorization')))
                self.send_response(fixture['status'])
                if fixture['status']==302:self.send_header('Location','http://127.0.0.1:'+str(self.server.server_port)+'/redirect')
                self.end_headers()
                self.wfile.write(json.dumps(fixture['body']).encode())
        server=HTTPServer(('127.0.0.1',0),Handler)
        thread=Thread(target=server.serve_forever,daemon=True);thread.start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        self.env['FIXTURE_AGH_PORT']=str(server.server_port)
        config=self.state/'config';config.mkdir()
        auth=config/'adguard.netrc';auth.write_text('machine 127.0.0.1 login fixture password local-secret\n');auth.chmod(0o600)
        def collect(enabled=1):
            output=self.shell(f"""uget(){{ case "$1" in adguard_stats_enabled)echo {enabled};;adguard_stats_port)echo "$FIXTURE_AGH_PORT";;esac; }}
collect_adguard_stats;cat "$STATE/adguard-stats.json" """)
            for private in ('private.example','192.0.2.1','local-secret','top_clients','top_queried_domains'):
                self.assertNotIn(private,output)
            self.assertFalse((self.state/'adguard-private.new').exists())
            return json.loads(output)['adguard_stats']
        self.assertEqual(collect(0),{'status':'disabled'})
        self.assertEqual(requests,[])
        report=collect()
        self.assertEqual(report,{'queries':100,'blocked_filtering':25,'requested_window_s':3600,'blocked_pct':25,'average_processing_ms':12.5,'status':'observed'})
        self.assertEqual(requests,[('/control/stats?recent=3600000','Basic '+base64.b64encode(b'fixture:local-secret').decode())])
        auth.chmod(0o644)
        self.assertEqual(collect(),{'status':'invalid_configuration'})
        self.assertEqual(len(requests),1)
        auth.chmod(0o600)
        fixture['status']=302
        self.assertEqual(collect(),{'status':'query_failed'})
        self.assertEqual(len(requests),2)
        fixture['status']=401
        self.assertEqual(collect(),{'status':'authentication_required'})
        fixture['status']=200
        fixture['body']={'num_dns_queries':0,'num_blocked_filtering':0,'avg_processing_time':0}
        self.assertEqual(collect(),{'queries':0,'blocked_filtering':0,'requested_window_s':3600,'status':'observed'})
        fixture['body']['num_blocked_filtering']=1
        self.assertEqual(collect(),{'status':'invalid_response'})
        fixture['body']={'num_dns_queries':1,'num_blocked_filtering':0,'top_clients':['x'*40000]}
        self.assertEqual(collect(),{'status':'query_failed'})

    def test_connectivity_disabled_is_timestamped_and_failed_probe_is_unknown(self):
        self.write_tool('ping','#!/bin/sh\nexit 2\n')
        output=self.shell(r"""
uptime_now(){ uptime=20; }
collect_connectivity;cat "$STATE/connectivity.json"
uget(){ case "$1" in probes_enabled)echo 1;;esac; }
# Use the fixture explicitly instead of a BusyBox applet; do not contact network.
timeout(){ printf '%s\n' 'ping: permission denied';return 2; }
collect_connectivity;cat "$STATE/connectivity.json"
""")
        first,end=json.JSONDecoder().raw_decode(output);second=json.loads(output[end:])
        self.assertEqual(first['connectivity_uptime_s'],20)
        self.assertEqual(first['connectivity']['reason'],'optional probes disabled')
        ipv4=second['connectivity']['ipv4']
        self.assertFalse(ipv4['available'])
        self.assertNotIn('reachable',ipv4)
        self.assertNotIn('loss_pct',ipv4)
        self.assertEqual(ipv4['observation_uptime_s'],20)

    @unittest.skipUnless(os.environ.get('NICX_BUSYBOX'), 'requires native BusyBox timeout')
    def test_wifi_capture_kills_term_resistant_command(self):
        # Run the actual BusyBox timeout applet against a single local process
        # that ignores TERM. The collector must return unavailable, then recover.
        self.write_tool('timeout', '#!/bin/sh\nexec "'+os.environ['NICX_BUSYBOX']+'" timeout "$@"\n')
        self.write_tool('iw', '#!/usr/bin/env python3\nimport signal,time\nsignal.signal(signal.SIGTERM,signal.SIG_IGN)\nprint("partial",flush=True)\ntime.sleep(30)\n')
        started=time.monotonic()
        result=self.shell(r"""
wifi_capture 8192 dev && exit 40
cat "$STATE/iw.status"
""")
        self.assertLess(time.monotonic()-started,7)
        self.assertNotEqual(result.strip(),'0')
        self.write_tool('iw', '#!/bin/sh\nprintf "%s\\n" "complete"\n')
        self.assertIn('complete',self.shell('wifi_capture 8192 dev || exit 41;cat "$STATE/iw.raw"'))

    def test_connectivity_records_measured_loss_and_rtt_without_running_network(self):
        self.write_tool('ping','#!/bin/sh\nexit 2\n')
        output=self.shell(r"""
uget(){ case "$1" in probes_enabled)echo 1;;esac; }
uptime_now(){ uptime=20; }
timeout(){
    [ "$1" = -k ] && [ "$2" = 1 ] || return 2
    case "$4" in
        ping)printf '%s\n' '2 packets transmitted, 1 packets received, 50% packet loss' 'round-trip min/avg/max = 20.0/20.0/20.0 ms';return 1;;
        *)return 2;;
    esac
}
collect_connectivity;cat "$STATE/connectivity.json"
""")
        probe=json.loads(output)['connectivity']['ipv4']
        self.assertTrue(probe['available'])
        self.assertTrue(probe['reachable'])
        self.assertEqual((probe['packets_sent'],probe['packets_received'],probe['loss_pct'],probe['latency_ms']),(2,1,50,20))
        self.assertNotIn('jitter_ms',probe)

    def test_sealed_replay_is_identical_and_contains_wire_fields(self):
        output=self.shell('''device_id=11111111-1111-4111-8111-111111111111;boot_id=22222222-2222-4222-8222-222222222222
printf '%s\\n' '{"seq":1,"uptime_s":10,"observed_at":null,"cpu_pct":null,"load1":0,"mem_total_kb":100,"mem_available_kb":50,"temp_c":null,"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/item"
enqueue s "$STATE/item";seal_batch;cat "$STATE/pending";echo;seal_batch;cat "$STATE/pending"''')
        lines=[line for line in output.splitlines() if line]
        # Body is multi-line because source records retain trailing newline.
        decoder=json.JSONDecoder();first,end=decoder.raw_decode(output);second=json.loads(output[end:])
        self.assertEqual(first,second)
        self.assertEqual(first['schema_version'],1)
        self.assertEqual(len(first['samples']),1)
        self.assertIsNone(first['samples'][0]['observed_at'])
        self.assertEqual(first['logs'],[])
        self.assertEqual(list((self.state/'queue').glob('*')),[])

    def test_package_dependency_cache_invalidates_on_membership_and_apk_changes(self):
        installed=self.state/'apk-installed'
        installed.write_text('P:package-a\nV:1.0-r1\nD:package-b\n\nP:package-b\nV:1.0-r1\n\n')
        installed.write_text(installed.read_text()+'\n'*140000)
        roots=self.state/'service-roots'
        roots.write_text('10 a package-a-1.0-r1\n20 b package-b-1.0-r1\n')
        # BusyBox ash may prefer its own timeout applet over a PATH fixture.
        command='timeout(){ case "$*" in *package-dependencies.awk*)echo scan >> "$STATE/package-scans";;esac; /usr/bin/timeout "$@"; };collect_package_dependencies "$STATE/apk-installed";cat "$STATE/packages.json"'
        original=json.loads(self.shell(command))
        self.assertEqual(len((self.state/'package-scans').read_text().splitlines()),1)
        roots.write_text('99 b package-b-1.0-r1\n55 a package-a-1.0-r1\n')
        self.assertEqual(json.loads(self.shell(command)),original)
        self.assertEqual(len((self.state/'package-scans').read_text().splitlines()),1)
        roots.write_text('55 a package-a-1.0-r1\n')
        report=json.loads(self.shell(command))
        self.assertEqual(len(report['package_dependencies']),1)
        self.assertEqual(report['package_dependencies'][0]['running_dependencies'],[])
        self.assertEqual(len((self.state/'package-scans').read_text().splitlines()),2)
        installed.write_text(installed.read_text().replace('D:package-b','D:missing-dependency'))
        changed=json.loads(self.shell(command))
        self.assertEqual(changed['package_dependencies'][0]['unresolved_references'],1)
        self.assertEqual(len((self.state/'package-scans').read_text().splitlines()),3)
        installed.unlink()
        self.assertIsNone(json.loads(self.shell(command))['package_dependency_omitted'])
        self.assertFalse((self.state/'package-dependencies.cache').exists())

    def test_diagnostic_only_batch_can_be_sealed_without_metric_or_log(self):
        (self.state/'snapshot').write_text(json.dumps({'request_id':'11111111-1111-4111-8111-111111111111','kind':'memory','snapshot':{}})+'\n')
        body=json.loads(self.shell('boot_id=22222222-2222-4222-8222-222222222222;diagnostics_enabled=1;remote_diagnostics_enabled=1;seal_batch || exit 41;cat "$STATE/pending"'))
        self.assertEqual(body['samples'],[])
        self.assertEqual(body['logs'],[])
        self.assertEqual(body['diagnostics']['kind'],'memory')
        self.assertTrue((self.state/'snapshot.pending').exists())
        self.assertFalse((self.state/'snapshot').exists())

    def test_enqueue_empty_source_and_trim_failure(self):
        output=self.shell(r'''touch "$STATE/item"
if enqueue s "$STATE/item";then exit 41;fi
test "$(cat "$STATE/dropped")" = 1 || exit 42
echo '{}' > "$STATE/item"
trim_queue(){ return 1; }
enqueue s "$STATE/item" || exit 43
ls "$STATE/queue"
''')
        self.assertEqual(len(output.splitlines()),1)

    def test_oversized_and_empty_legacy_queue_records_do_not_block_valid_records(self):
        queue=self.state/'queue';queue.mkdir()
        (queue/'0000000001.s').write_text(json.dumps({'seq':1,'detail':'x'*46000}))
        (queue/'0000000002.s').write_text('')
        (queue/'0000000003.s').write_text(json.dumps({'seq':3}))
        (queue/'0000000004.c').write_text(json.dumps({'seq':4,'message':'x'*46000}))
        (queue/'0000000005.c').write_text(json.dumps({'seq':5}))
        body=json.loads(self.shell('boot_id=22222222-2222-4222-8222-222222222222;seal_batch || exit 41;cat "$STATE/pending"'))
        self.assertEqual([r['seq'] for r in body['samples']],[3])
        self.assertEqual([r['seq'] for r in body['logs']],[5])
        self.assertEqual(body['dropped_samples'],3)
        self.assertEqual(list(queue.iterdir()),[])

    def test_valid_record_deferred_for_batch_space_is_not_discarded(self):
        queue=self.state/'queue';queue.mkdir()
        for i in (1,2,3):
            (queue/f'{i:010}.s').write_text(json.dumps({'seq':i,'detail':'x'*30000}))
        body=json.loads(self.shell('boot_id=22222222-2222-4222-8222-222222222222;seal_batch || exit 41;cat "$STATE/pending"'))
        self.assertEqual([r['seq'] for r in body['samples']],[1,2])
        self.assertEqual(body['dropped_samples'],0)
        self.assertTrue((queue/'0000000003.s').exists())

    def test_batch_selection_keeps_limits_order_and_multiline_records(self):
        queue=self.state/'queue';queue.mkdir()
        for i in range(1,15):
            (queue/f'{i:010}.s').write_text(json.dumps({'seq':i},indent=1)+'\n')
        for i in range(15,125):
            (queue/f'{i:010}.l').write_text(json.dumps({'seq':i})+'\n')
        for i in range(125,130):
            (queue/f'{i:010}.c').write_text(json.dumps({'seq':i})+'\n')
        body=json.loads(self.shell('boot_id=22222222-2222-4222-8222-222222222222;seal_batch || exit 41;cat "$STATE/pending"'))
        self.assertEqual([s['seq'] for s in body['samples']],list(range(1,13)))
        self.assertEqual([s['seq'] for s in body['logs']],list(range(125,130))+list(range(15,110)))
        self.assertEqual(len(list(queue.iterdir())),17)

    def test_empty_queue_record_does_not_block_later_uploads(self):
        queue=self.state/'queue';queue.mkdir()
        (queue/'0000000001.s').touch()
        (queue/'0000000002.s').write_text('{"seq":2}\n')
        (queue/'0000000003.c').touch()
        (queue/'0000000004.c').write_text('{"seq":4}\n')
        output=self.shell('boot_id=22222222-2222-4222-8222-222222222222;seal_batch || exit 41;cat "$STATE/pending"')
        data=json.loads(output)
        self.assertEqual([r['seq'] for r in data['samples']],[2])
        self.assertEqual([r['seq'] for r in data['logs']],[4])
        self.assertEqual((self.state/'dropped').read_text().strip(),'2')
        self.assertEqual((self.state/'pending.drops').read_text().strip(),'2')
        self.assertEqual(list(queue.iterdir()),[])

    def test_batch_budget_includes_inventory_snapshot_and_preserves_health_sample(self):
        # Realistic large nested objects plus a sustained critical-log burst.
        payload={'rows':[{'name':f'field{i}','value':'x'*50} for i in range(150)]}
        (self.state/'inventory.json').write_text(json.dumps(payload,separators=(',',':'))+'\n')
        (self.state/'snapshot').write_text(json.dumps({'kind':'memory','data':payload},separators=(',',':'))+'\n')
        queue=self.state/'queue';queue.mkdir()
        for i in range(1,5):
            (queue/f'{i:010}.s').write_text(json.dumps({'seq':i,'detail':payload},separators=(',',':'))+'\n')
        for i in range(5,105):
            (queue/f'{i:010}.c').write_text(json.dumps({'seq':i,'message':'x'*950},separators=(',',':'))+'\n')
        output=self.shell('boot_id=22222222-2222-4222-8222-222222222222;diagnostics_enabled=1;remote_diagnostics_enabled=1;seal_batch;cat "$STATE/pending"')
        body=json.loads(output)
        self.assertEqual(body['samples'][0]['seq'],1)
        self.assertTrue(body['logs'])
        self.assertIn('inventory',body);self.assertIn('diagnostics',body)
        self.assertLess(len((self.state/'pending').read_bytes()),96*1024)
        self.assertLessEqual(len(body['logs']),100)
        self.assertEqual(len(list(queue.iterdir()))+len(body['samples'])+len(body['logs']),104)
        self.assertEqual(len({r['seq'] for r in body['samples']}),len(body['samples']))

    def test_state_scope_is_endpoint_and_device_bound_and_preserves_sequence(self):
        output=self.shell(r"""
endpoint=https://stable.example.com
bind_state_scope || exit 41
echo 42 > "$STATE/sequence"
echo '{}' > "$STATE/queue/0000000042.s"
echo '{}' > "$STATE/pending"
echo '{}' > "$STATE/logs/fixture.ready"
echo '{}' > "$STATE/qdisc.json";: > "$STATE/qdisc.dirty"
echo '{}' > "$STATE/snapshot-status.json"
bind_state_scope || exit 42
test -s "$STATE/pending" && test -s "$STATE/queue/0000000042.s" || exit 43
endpoint=https://beta.example.com
bind_state_scope || exit 44
test ! -e "$STATE/pending" && test ! -e "$STATE/qdisc.json" && test ! -e "$STATE/qdisc.dirty" && test ! -e "$STATE/snapshot-status.json" || exit 45
test ! -e "$STATE/queue/0000000042.s" || exit 46
cat "$STATE/sequence";cat "$STATE/scope";cat "$STATE/scope-discard";cat "$STATE/dropped"
""")
        self.assertEqual(output.splitlines(),['42','https://beta.example.com','11111111-1111-4111-8111-111111111111','1 1 1 1','0'])

    def test_snapshot_guard_is_exclusive_and_releases_on_exit(self):
        self.shell(r"""
(
    snapshot_guard || exit 41
    if (snapshot_guard);then exit 42;fi
) || exit 43
(snapshot_guard) || exit 44
test -f "$STATE/snapshot.guard" || exit 45
""")

    def test_device_only_scope_change_clears_previous_observations(self):
        output=self.shell(r"""
endpoint=https://stable.example.com
bind_state_scope || exit 41
echo 42 > "$STATE/sequence"
echo '{}' > "$STATE/queue/0000000042.s"
echo '{}' > "$STATE/pending"
echo '{}' > "$STATE/qdisc.json";: > "$STATE/qdisc.dirty"
echo '{}' > "$STATE/snapshot-status.json"
device_id=22222222-2222-4222-8222-222222222222
bind_state_scope || exit 42
test ! -e "$STATE/pending" && test ! -e "$STATE/qdisc.json" && test ! -e "$STATE/qdisc.dirty" && test ! -e "$STATE/snapshot-status.json" || exit 43
test ! -e "$STATE/queue/0000000042.s" || exit 44
cat "$STATE/sequence";cat "$STATE/scope"
""")
        self.assertEqual(output.splitlines(),['42','https://stable.example.com','22222222-2222-4222-8222-222222222222'])

    def test_unverified_legacy_scope_is_discarded_but_active_snapshot_blocks_switch(self):
        output=self.shell(r"""
endpoint=https://stable.example.com
echo 10 > "$STATE/sequence"
echo "$device_id" > "$STATE/device_id"
echo '{}' > "$STATE/pending"
mkdir "$STATE/snapshot.lock"
if bind_state_scope;then exit 41;fi
test -s "$STATE/pending" || exit 42
rmdir "$STATE/snapshot.lock"
bind_state_scope || exit 43
test ! -e "$STATE/pending" || exit 44
cat "$STATE/sequence"
""")
        self.assertEqual(output.strip(),'10')

    def test_failed_seal_keeps_queue_and_snapshot_for_retry(self):
        for fault in ('part_write', 'selector_timeout', 'body_write', 'rename'):
            with self.subTest(fault=fault):
                self.env['NICX_SEAL_FAULT']=fault
                output=self.shell('''device_id=11111111-1111-4111-8111-111111111111;boot_id=22222222-2222-4222-8222-222222222222
diagnostics_enabled=1;remote_diagnostics_enabled=1
echo '{}' > "$STATE/snapshot";echo '{}' > "$STATE/queue/0000000001.s"
mv() {
    case "$NICX_SEAL_FAULT:$1" in
        rename:*/pending.new)return 1;;
    esac
    command mv "$@"
}
cat() {
    case "$NICX_SEAL_FAULT:$1" in
        body_write:*/logs.part)printf '{';return 1;;
    esac
    command cat "$@"
}
timeout() {
    case "$NICX_SEAL_FAULT:$*" in
        part_write:*batch-select.awk*)printf '{' >> "$STATE/pending.new";return 1;;
        selector_timeout:*batch-select.awk*)printf '{' >> "$STATE/pending.new";return 124;;
    esac
    command timeout "$@"
}
if seal_batch;then exit 41;fi
test -s "$STATE/queue/0000000001.s" && test -s "$STATE/snapshot" && test ! -e "$STATE/pending" || exit 42
NICX_SEAL_FAULT=;seal_batch || exit 43
command cat "$STATE/pending"
rm -f "$STATE/pending" "$STATE/snapshot.pending"
''')
                self.assertEqual(json.loads(output)['diagnostics'],{})
                self.assertEqual(json.loads(output)['samples'],[{}])

    def test_collector_timestamps_all_interfaces_in_one_sweep(self):
        output=self.shell('''ud=0
uptime_now() { ud=$((ud+1));uptime=$ud; }
collect_network
printf '%s\n' "$ud"
''')
        self.assertEqual(output.strip(),'1')

    def test_network_discovery_failure_is_not_an_absent_uplink(self):
        self.write_tool('ubus',"""#!/bin/sh
case "$2" in
 network.interface.wan)echo '{"l3_device":"lo","up":true}';;
 network.interface.usbwan)case "$FIXTURE_USB" in missing)exit 4;;down)echo '{"up":false}';;broken)echo '{"up":true}';;*)exit 7;;esac;;
 *)exit 4;;
esac
""")
        result=self.shell(r"""
uptime_now(){ uptime=${now:-10}; }
for scenario in missing down timeout timeout broken missing;do
 export FIXTURE_USB="$scenario"
 now=$((${now:-0}+10))
 collect_network
 cat "$STATE/network.json"
done
""")
        readings=[json.loads(line) for line in result.splitlines()]
        self.assertEqual(len(readings),6)
        self.assertIsNone(readings[0]['rx_bytes_delta'])
        self.assertIsNotNone(readings[1]['rx_bytes_delta'])
        for reading in readings[2:5]:
            self.assertIsNone(reading['rx_bytes_delta'])
            self.assertIsNotNone(reading['interfaces'][0]['rx_delta'])
        self.assertIsNotNone(readings[5]['rx_bytes_delta'])

    def test_network_failed_scan_clears_stale_deltas_and_partial_baseline(self):
        previous={'interfaces':[], 'rx_bytes_delta':42, 'tx_bytes_delta':7, 'elapsed_s':10}
        (self.state/'network.json').write_text(json.dumps(previous))
        (self.state/'network.previous').write_text('lo wan 1 10 100 200\n')
        output=self.shell(r"""
awk(){
    case "$*" in *network.awk*)printf 'partial' > "$STATE/network.previous.new";printf 'partial';return 1;;esac
    command awk "$@"
}
collect_network
cat "$STATE/network.json"
""")
        self.assertEqual(json.loads(output),{'interfaces':[], 'rx_bytes_delta':None, 'tx_bytes_delta':None, 'elapsed_s':None})
        self.assertFalse((self.state/'network.previous').exists())
        self.assertFalse((self.state/'network.previous.new').exists())

    def test_live_host_collectors_produce_bounded_sample(self):
        output=self.shell('collect_detail;collect_processes;collect_wifi;collect_connectivity; for i in 1 2 3 4 5; do collect_sample;cat "$STATE/sample";done')
        decoder=json.JSONDecoder();samples=[]
        while output.strip():
            sample,end=decoder.raw_decode(output.lstrip());samples.append(sample);output=output.lstrip()[end:]
        sample=samples[0]
        self.assertGreater(sample['mem_total_kb'],0)
        self.assertIsNone(sample['cpu_pct'])
        self.assertIsNone(sample['observed_at'])
        cpu = sample['detail']['cpu']
        self.assertIsInstance(cpu['cores'], dict)
        self.assertRegex(cpu['scheduler']['ctxt'], r'^\d+$')
        self.assertNotIn('cpu_pct', cpu)
        self.assertTrue(any('processes' in row['detail'] for row in samples))
        for row in samples:
            self.assertLess(len(json.dumps(row['detail']).encode()),16384)

    def test_device_tree_memory_reports_sizes_without_addresses(self):
        root = self.state/'devicetree'
        config = Path(self.env['NICX_CONFIG_DIR'])
        config.mkdir()
        salt = config/'privacy-salt'
        salt.write_text('a'*64+'\n')
        salt.chmod(0o600)
        region = root/'reserved-memory'/'qcom,q6@4b000000'
        second = root/'reserved-memory'/'qcom,q6@4e000000'
        memory = root/'memory@40000000'
        disabled = root/'reserved-memory'/'unused@4f000000'
        for node in (region, second, memory, disabled):
            node.mkdir(parents=True)
        for node in (root, region.parent):
            for name in ('#address-cells', '#size-cells'):
                (node/name).write_bytes(bytes.fromhex('00000002'))
        (memory/'device_type').write_bytes(b'memory\0')
        (memory/'reg').write_bytes(bytes.fromhex('00000000400000000000000020000000'))
        (region/'reg').write_bytes(bytes.fromhex('000000004b0000000000000002b00000'))
        (region/'no-map').touch()
        (second/'reg').write_bytes(bytes.fromhex('000000004e0000000000000000100000'))
        (disabled/'reg').write_bytes(bytes.fromhex('000000004f0000000000000000100000'))
        (disabled/'status').write_bytes(b'disabled\0')
        result = json.loads(self.shell('json_init; collect_device_tree_memory "$STATE/devicetree"; json_dump'))
        ids = [entry.pop('id') for entry in result['reservations']]
        self.assertEqual(len(set(ids)), 2)
        for key in ids:
            self.assertRegex(key, r'^reservation-[a-f0-9]{16}$')
            self.assertNotIn('4b000000', key)
            self.assertNotIn('4e000000', key)
        self.assertEqual(result, {
            'dt_ram_bytes': 512*1024*1024,
            'reservations': [
                {'name': 'qcom,q6', 'bytes': 43*1024*1024, 'no_map': True},
                {'name': 'qcom,q6', 'bytes': 1024*1024},
            ],
        })

        earlier = region.parent/'a-new-node@42000000'
        earlier.mkdir()
        (earlier/'reg').write_bytes(bytes.fromhex('00000000420000000000000000100000'))
        result = json.loads(self.shell('json_init; collect_device_tree_memory "$STATE/devicetree"; json_dump'))
        self.assertEqual([entry['id'] for entry in result['reservations'][1:]], ids)
        salt.write_text('b'*64+'\n')
        result = json.loads(self.shell('json_init; collect_device_tree_memory "$STATE/devicetree"; json_dump'))
        self.assertTrue(set(entry['id'] for entry in result['reservations'][1:]).isdisjoint(ids))
        salt.chmod(0o644)
        result = json.loads(self.shell('json_init; collect_device_tree_memory "$STATE/devicetree"; json_dump'))
        self.assertTrue(all('id' not in entry for entry in result['reservations']))


    def test_cpu_frequency_and_softirqs_use_fixture_roots(self):
        proc = self.state/'fixture-proc'
        proc.mkdir()
        (proc/'softirqs').write_text('CPU0 CPU1\nNET_RX: 2 11\nTIMER: 0 0\n')
        policy = self.state/'fixture-sys/devices/system/cpu/cpufreq/policy7'
        policy.mkdir(parents=True)
        (policy/'scaling_cur_freq').write_text('1200000\n')
        (policy/'scaling_min_freq').write_text('600000\n')
        (policy/'scaling_max_freq').write_text('unavailable\n')
        detail = json.loads(self.shell('json_init; collect_cpu_diagnostics "$STATE/fixture-proc" "$STATE/fixture-sys"; json_dump'))
        self.assertEqual(detail, {
            'cpu_frequency': [{'policy': 'policy7', 'scaling_cur_freq': 1200000, 'scaling_min_freq': 600000}],
            'cpu_softirq': {'NET_RX': '13', 'TIMER': '0'},
        })

    def test_sockstat_exposes_summary_and_udplite_counters(self):
        proc = self.state/'fixture-proc'
        (proc/'net').mkdir(parents=True)
        (proc/'meminfo').write_text('MemTotal: 1024 kB\n')
        (proc/'net'/'sockstat').write_text('sockets: used 6\nUDPLITE: inuse 2 mem 5\nUNKNOWN: inuse 1\n')
        detail = json.loads(self.shell('json_init; collect_memory_diagnostics "$STATE/fixture-proc" "$STATE/fixture-sys"; json_dump'))
        self.assertEqual(detail['sockets'], {'used': 6, 'UDPLITE': {'inuse': 2, 'mem': 5}})

    def test_memory_wire_marker_requires_complete_numeric_gauges(self):
        # Replace only the memory parser input with a deterministic proc fixture.
        keys={'mem_total_kb':444272,'mem_available_kb':0,'mem_free_kb':100,'cached_kb':200,'slab_kb':300,'sreclaimable_kb':100,'sunreclaim_kb':200}
        def collect(info):
            (self.state/'memory-fixture').write_text(json.dumps(info,separators=(',',':'))+'\n')
            return json.loads(self.shell(r"""
awk(){ case "$*" in *memory.awk*/proc/meminfo)cat "$STATE/memory-fixture";;*)command awk "$@";;esac; }
collect_network(){ uptime_now; printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/network.json"; }
collect_sample;cat "$STATE/sample"
"""))
        full=collect(keys)
        self.assertEqual(full['detail']['meminfo'],{'_from_sample_columns':True})
        self.assertEqual({key:full[key] for key in keys},keys)
        for partial in ({**keys,'mem_available_kb':None},{k:v for k,v in keys.items() if k!='cached_kb'}):
            sample=collect(partial)
            self.assertEqual(sample['detail']['meminfo'],partial)
            self.assertEqual({key:sample[key] for key in partial},partial)

    def test_slow_detail_is_sparse_on_subsequent_samples(self):
        output=self.shell('collect_detail;collect_processes;collect_wifi;collect_connectivity;for i in 1 2 3 4 5;do collect_sample;cat "$STATE/sample";done')
        decoder=json.JSONDecoder();samples=[]
        while output.strip():
            row,end=decoder.raw_decode(output.lstrip());samples.append(row);output=output.lstrip()[end:]
        first=samples[0];sample=samples[-1]
        self.assertEqual(sum('processes' in row['detail'] for row in samples),1)
        self.assertIn('scheduler', first['detail']['cpu'])
        self.assertEqual(set(sample['detail']),{'cpu','cpu_uptime_s','meminfo','cadence','router_timezone'})
        self.assertLess(len(json.dumps(sample).encode()),4500)
        self.assertIn('scheduler',sample['detail']['cpu'])
        self.assertIn('window_s',sample['detail']['cpu'])
        self.assertLessEqual(sample['detail']['cpu_uptime_s'],sample['uptime_s'])

    def test_cpu_timestamp_precedes_slow_network_and_oversize_detail_is_not_retried_forever(self):
        output=self.shell(r"""fixture_uptime=100
uptime_now(){ uptime=$fixture_uptime; }
collect_network() {
    fixture_uptime=101;uptime_now
    awk 'BEGIN{printf "{\"interfaces\":[";for(i=0;i<12;i++)printf "%s{\"name\":\"fixture%d\",\"role\":\"other\",\"rx_bytes\":\"100000000000\",\"tx_bytes\":\"100000000000\",\"rx_delta\":null,\"tx_delta\":null,\"elapsed_s\":null,\"reset\":true}",i?",":"",i;print "],\"rx_bytes_delta\":null,\"tx_bytes_delta\":null,\"elapsed_s\":null}"}' > "$STATE/network.json"
}
awk 'BEGIN{printf "{\"oversize\":\"";for(i=0;i<12400;i++)printf "x";print "\"}"}' > "$STATE/detail.json"
test "$(wc -c < "$STATE/detail.json")" -le 12500 || exit 42
: > "$STATE/detail.dirty"
collect_sample;cat "$STATE/sample"
test ! -e "$STATE/detail.dirty" && printf 'not-retried\n'
""")
        sample,end=json.JSONDecoder().raw_decode(output)
        self.assertEqual(sample['detail']['cpu_uptime_s'],100)
        self.assertEqual(sample['uptime_s'],101)
        self.assertNotIn('oversize',sample['detail'])
        self.assertIn('not-retried',output[end:])

    def test_memory_activity_is_sparse_and_adaptive(self):
        output=self.shell(r"""
uptime_now(){ uptime=$fixture_uptime; }
collect_network(){ printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/network.json"; }
for fixture_uptime in 10 20 40 50 70 100;do
    adaptive_active=0;[ "$fixture_uptime" -lt 50 ] || adaptive_active=1
    collect_sample;cat "$STATE/sample"
done
""")
        decoder=json.JSONDecoder();reports=[]
        while output.strip():
            sample,end=decoder.raw_decode(output.lstrip());output=output.lstrip()[end:]
            if 'memory_activity' in sample['detail']:reports.append(sample['detail']['memory_activity'])
        self.assertEqual([r['uptime_s'] for r in reports],[10,40,100])
        self.assertEqual([r['window_s'] for r in reports],[None,30,60])

    def test_capabilities_distinguish_compiled_inactive_and_unknown(self):
        proc=self.state/'fixture-proc';cg=self.state/'fixture-cg'
        for directory in (proc/'self',proc/'pressure',proc/'sys'/'kernel',proc/'sys'/'vm',cg/'services'):
            directory.mkdir(parents=True)
        (self.state/'kernel-flags').write_text('PROC_PAGE_MONITOR y\nPSI n\nMEMCG y\nTASK_DELAY_ACCT y\nMEM_ALLOC_PROFILING y\n')
        (proc/'self'/'smaps_rollup').write_text('Pss: 10 kB\n')
        (proc/'sys'/'kernel'/'task_delayacct').write_text('0\n')
        (proc/'sys'/'vm'/'mem_profiling').write_text('0\n')
        (cg/'cgroup.controllers').write_text('cpu memory\n')
        (cg/'services'/'cgroup.subtree_control').write_text('\n')
        command='collect_kernel_capabilities "$STATE/fixture-proc" "$STATE/fixture-cg"'
        result=json.loads(self.shell(command+';cat "$STATE/kernel-capabilities.json"'))
        caps=result['kernel_capabilities']
        self.assertEqual(caps['pss'],{'compiled':'y','state':'active'})
        self.assertEqual(caps['psi']['state'],'not_compiled')
        self.assertEqual(caps['task_delay']['state'],'inactive')
        self.assertEqual(caps['scheduler_stats']['state'],'unknown')
        self.assertEqual(caps['allocation_profiling']['state'],'inactive')
        self.assertEqual(caps['service_memory']['state'],'inactive')
        self.shell('rm -f "$STATE/kernel-capabilities.dirty";'+command)
        self.assertFalse((self.state/'kernel-capabilities.dirty').exists())
        (proc/'sys'/'kernel'/'task_delayacct').write_text('1\n')
        changed=json.loads(self.shell(command+';cat "$STATE/kernel-capabilities.json"'))
        self.assertEqual(changed['kernel_capabilities']['task_delay']['state'],'active')
        self.assertTrue((self.state/'kernel-capabilities.dirty').exists())

    def test_pressure_reuses_same_memory_values_as_sample(self):
        output=self.shell(r"""
pressure_update(){ printf '%s %s\n' "$2" "$3"; }
collect_sample;cat "$STATE/sample"
""")
        observed,body=output.split('\n',1)
        sample=json.loads(body)
        self.assertEqual(list(map(int,observed.split())),[sample['mem_available_kb'],sample['mem_total_kb']])

    def test_each_sample_reports_local_and_adaptive_collection_cadence(self):
        output=self.shell('''sample_interval=120;effective_sample_interval=120;detail_interval=300;adaptive_active=0
collect_sample;cat "$STATE/sample"
adaptive_active=1;effective_sample_interval=300
collect_sample;cat "$STATE/sample"
''')
        normal,end=json.JSONDecoder().raw_decode(output)
        adaptive=json.loads(output[end:])
        self.assertEqual(normal['detail'].get('cadence'),{'sample_s':120,'connectivity_s':30,'detail_s':300,'upload_s':60})
        self.assertEqual(adaptive['detail'].get('cadence'),{'sample_s':300,'connectivity_s':60,'detail_s':600,'upload_s':60})

    def test_router_timezone_is_reported_and_invalid_values_are_rejected(self):
        sample=json.loads(self.shell("uci() { printf '%s\\n' 'Asia/Kolkata'; }; collect_router_timezone; collect_sample;cat \"$STATE/sample\""))
        self.assertEqual(sample['detail']['router_timezone'],'Asia/Kolkata')
        sample=json.loads(self.shell("uci() { printf '%s\\n' 'bad zone'; }; collect_router_timezone; collect_sample;cat \"$STATE/sample\""))
        self.assertIsNone(sample['detail']['router_timezone'])

    def test_oversized_detail_fallback_keeps_collection_cadence(self):
        (self.state/'detail.json').write_text(json.dumps({'oversized':'x'*16000}))
        (self.state/'detail.dirty').touch()
        sample=json.loads(self.shell('sample_interval=120;effective_sample_interval=120;detail_interval=3600;adaptive_active=1;collect_sample;cat "$STATE/sample"'))
        self.assertEqual(sample['detail'].get('cadence'),{'sample_s':120,'connectivity_s':60,'detail_s':3600,'upload_s':60})
        self.assertNotIn('oversized',sample['detail'])

    def test_adaptive_sampling_has_hysteresis_and_hard_bounds(self):
        output=self.shell('''sample_interval=10;adaptive_sampling=1
pressure_update 95 300 1000 0 100000
pressure_update 95 300 1000 0 100000
pressure_update 95 300 1000 0 100000
echo "$adaptive_active:$effective_sample_interval"
n=0;while [ "$n" -lt 6 ];do pressure_update 20 300 1000 0 100000;n=$((n+1));done
echo "$adaptive_active:$effective_sample_interval"
sample_interval=200;pressure_update 99 300 1000 0 100000;pressure_update 99 300 1000 0 100000;pressure_update 99 300 1000 0 100000
echo "$adaptive_active:$effective_sample_interval"
adaptive_sampling=0;pressure_update 99 1 1000 99000 100000
echo "$adaptive_active:$effective_sample_interval"
''')
        self.assertEqual(output.splitlines(),['1:30','0:10','1:300','0:200'])

    def test_status_counts_upload_attempts_and_labels_parent_only_usage(self):
        self.write_tool('curl','''#!/usr/bin/env python3
import os,sys
from pathlib import Path
a=sys.argv[1:];s=Path(os.environ['NICX_STATE'])
Path(a[a.index('--output')+1]).write_text((s/'reply').read_text())
print('200',end='')
''')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        output=self.shell('''credential="$STATE/credential";endpoint=https://fixture.workers.dev;sample_interval=10;upload_interval=30;retry_delay=0;logs_enabled=1;privacy_addresses=0;clock_synced=false
echo '{}' > "$STATE/pending";echo 0 > "$STATE/pending.drops"
echo '{"accepted":false}' > "$STATE/reply";upload_batch
echo '{"accepted":true}' > "$STATE/reply";upload_batch
write_status;cat "$STATE/status.json"
collect_worker_health;cat "$STATE/monitor-health.json"
''')
        status,end=json.JSONDecoder().raw_decode(output)
        health=json.loads(output[end:])['monitor_health']
        self.assertEqual(health['attempted_body_bytes'],6)
        self.assertEqual(health['acknowledged_body_bytes'],3)
        self.assertEqual(status['failed_uploads'],1);self.assertEqual(status['successful_uploads'],1)
        self.assertGreaterEqual(float(status['status_uptime_s']),float(status['last_success_uptime_s']))
        self.assertGreater(status['parent_rss_kb'],0);self.assertGreaterEqual(status['parent_peak_rss_kb'],status['parent_rss_kb'])
        self.assertIsNone(status['parent_cpu_pct']);self.assertIn('parent only',status['usage_scope'])

    def test_status_exposes_service_accounting_separately_from_parent(self):
        output=self.shell(r"""
sample_interval=10;upload_interval=30;retry_delay=0;logs_enabled=0;privacy_addresses=0
uptime_now(){ uptime=100; }
printf '80 0.5 2 4096 partial\n' > "$STATE/agent-usage"
write_status;cat "$STATE/status.json"
: > "$STATE/agent-usage"
write_status;cat "$STATE/status.json"
""")
        first,end=json.JSONDecoder().raw_decode(output)
        second=json.loads(output[end:])
        self.assertEqual(first['service_cpu_pct'],0.5)
        self.assertEqual(first['service_memory_bytes'],4096)
        self.assertEqual(first['service_memory_state'],'partial')
        self.assertEqual(first['service_usage_age_s'],20)
        self.assertNotIn('service_cpu_pct',second)
        self.assertIn('parent_rss_kb',second)

    def test_busy_workers_keep_due_deadlines_and_resume_after_completion(self):
        self.shell(r"""
now=100
next_detail=1000;next_process=1000;next_qdisc=1000
next_wifi=90;next_probe=95
detail_pid=;process_pid=;qdisc_pid=;wifi_pid=101;probe_pid=102
wifi_interval=30;adaptive_active=0
child_alive(){ case "$1" in 101|102)return 0;;*)return 1;;esac; }
observe_worker(){ printf '%s\n' "$1" >> "$STATE/started"; }
schedule_workers
test "$next_wifi" -eq 90 && test "$next_probe" -eq 95 || exit 40
test ! -e "$STATE/started" || exit 41
wifi_pid=;probe_pid=;now=101
schedule_workers
wait "$wifi_pid";wait "$probe_pid"
test "$next_wifi" -eq 131 && test "$next_probe" -eq 131 || exit 42
test "$(sort "$STATE/started" | tr '\n' ' ')" = 'probe wifi ' || exit 43
""")

    def test_heavy_worker_scheduler_prioritizes_older_deadline(self):
        self.shell(r"""
now=100
next_detail=99;next_process=90;next_wifi=1000;next_probe=1000;next_qdisc=1000
detail_pid=;process_pid=;wifi_pid=;probe_pid=;qdisc_pid=
detail_interval=300;process_interval=60;adaptive_active=0
child_alive(){ [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }
observe_worker(){ printf '%s\n' "$1" >> "$STATE/started"; }
schedule_workers
test "$next_process" -eq 160 && test "$next_detail" -eq 99 || exit 40
wait "$process_pid"
now=101;adaptive_active=1
schedule_workers
wait "$detail_pid"
test "$next_detail" -eq 701 || exit 41
test "$(tr '\n' ' ' < "$STATE/started")" = 'process detail ' || exit 42
""")

    def test_worker_health_counts_completed_runs_and_nonzero_exits(self):
        output=self.shell(r"""
fixture_time=10
uptime_now(){ uptime=$fixture_time; }
fixture_ok(){ fixture_time=12;return 0; }
fixture_bad(){ fixture_time=17;return 7; }
observe_worker wifi fixture_ok
observe_worker wifi fixture_bad
attempted_body_bytes=200;acknowledged_body_bytes=100
collect_worker_health;cat "$STATE/monitor-health.json"
""")
        report=json.loads(output)['monitor_health']
        self.assertEqual(report['workers'],[{'name':'wifi','completed':2,'exit_failures':1,'exit_code':7,'started_uptime_s':10,'finished_uptime_s':17,'state':'unknown','next_due_uptime_s':None,'launched':None,'unrecorded_runs':None}])
        self.assertEqual(report['attempted_body_bytes'],200)
        self.assertEqual(report['acknowledged_body_bytes'],100)

    def test_qdisc_worker_retains_agent_lock_until_completion(self):
        self.shell(r"""
exec 9>> "$STATE/agent.lock"
flock -n 9 || exit 41
fixture_qdisc(){
    : > "$STATE/worker-started"
    for attempt in $(seq 1 100);do
        [ ! -f "$STATE/worker-release" ] || return 0
        sleep 0.02
    done
    return 1
}
observe_worker qdisc fixture_qdisc & worker=$!
for attempt in $(seq 1 100);do
    [ ! -f "$STATE/worker-started" ] || break
    sleep 0.02
done
[ -f "$STATE/worker-started" ] || exit 42
# The parent releases its descriptor while the worker is still active.
exec 9>&-
exec 8>> "$STATE/agent.lock"
if flock -n 8;then : > "$STATE/worker-release";wait "$worker";exit 43;fi
: > "$STATE/worker-release"
wait "$worker" || exit 44
flock -n 8 || exit 45
""")

    def test_worker_health_includes_running_waiting_and_unrecorded_runs(self):
        output=self.shell(r"""
uptime_now(){ uptime=100; }
detail_launches=1;detail_pid=101;next_detail=400
process_launches=2;process_pid=102;next_process=90
wifi_launches=3;wifi_pid=;next_wifi=130
probe_launches=0;probe_pid=;next_probe=108
qdisc_launches=1;qdisc_pid=;next_qdisc=99
child_alive(){ case "$1" in 101|102)return 0;;*)return 1;;esac; }
printf '%s\n' '1 0 20 21 0' > "$STATE/worker-process"
printf '%s\n' '2 1 60 62 7' > "$STATE/worker-wifi"
printf '%s\n' 'invalid record' > "$STATE/worker-qdisc"
collect_worker_health;cat "$STATE/monitor-health.json"
""")
        workers={r['name']:r for r in json.loads(output)['monitor_health']['workers']}
        self.assertEqual(len(workers),5)
        self.assertEqual((workers['detail']['state'],workers['detail']['completed'],workers['detail']['unrecorded_runs']),('running',0,0))
        self.assertEqual((workers['process']['state'],workers['process']['unrecorded_runs']),('running',0))
        self.assertEqual((workers['wifi']['state'],workers['wifi']['unrecorded_runs'],workers['wifi']['exit_code']),('waiting',1,7))
        self.assertEqual((workers['probe']['state'],workers['probe']['launched'],workers['probe']['exit_code']),('waiting',0,None))
        self.assertEqual((workers['qdisc']['state'],workers['qdisc']['completed'],workers['qdisc']['unrecorded_runs']),('due',None,None))
        self.assertEqual(workers['qdisc']['next_due_uptime_s'],99)

    def test_worker_health_observes_real_child_and_completion(self):
        output=self.shell(r"""
wifi_launches=1;next_wifi=100000000
fixture_wait(){
    local attempt=0
    while [ ! -e "$STATE/release-worker" ] && [ "$attempt" -lt 100 ];do
        sleep 0.05;attempt=$((attempt+1))
    done
    test -e "$STATE/release-worker"
}
observe_worker wifi fixture_wait & wifi_pid=$!
collect_worker_health;cat "$STATE/monitor-health.json"
: > "$STATE/release-worker"
wait "$wifi_pid" || exit 40
collect_worker_health;cat "$STATE/monitor-health.json"
""")
        decoder=json.JSONDecoder()
        first,end=decoder.raw_decode(output)
        second=json.loads(output[end:])
        self.assertEqual(first['monitor_health']['workers'][0]['state'],'running')
        self.assertEqual(first['monitor_health']['workers'][0]['unrecorded_runs'],0)
        completed=second['monitor_health']['workers'][0]
        self.assertEqual((completed['completed'],completed['exit_code'],completed['unrecorded_runs']),(1,0,0))

    def test_worker_health_rejects_malformed_timestamp(self):
        output=self.shell(r"""
wifi_launches=1;next_wifi=100000000
printf '%s\n' '1 0 10.2.3 12 0' > "$STATE/worker-wifi"
collect_worker_health;cat "$STATE/monitor-health.json"
""")
        worker=json.loads(output)['monitor_health']['workers'][0]
        self.assertIsNone(worker['completed'])
        self.assertIsNone(worker['exit_code'])
        self.assertIsNone(worker['started_uptime_s'])
        self.assertIsNone(worker['unrecorded_runs'])

    def test_atomic_enqueue_copy_failure_does_not_publish_partial_record(self):
        output=self.shell(r"""
printf 'complete' > "$STATE/item"
cp(){ printf 'partial' > "$2";return 1; }
enqueue s "$STATE/item" && exit 42
cat "$STATE/dropped"
""")
        self.assertEqual(output.strip(),'1')
        self.assertEqual(list((self.state/'queue').iterdir()),[])

    def test_rpc_status_returns_router_uptime_and_preserves_cached_fields(self):
        (self.state/'lock').mkdir()
        (self.state/'lock'/'pid').write_text(str(os.getpid())+'\n')
        (self.state/'status.json').write_text(json.dumps({'running':True,'status_uptime_s':'10','last_success_uptime_s':'9','snapshot':{'request_id':'fixture','state':'uploaded'}}))
        result=self.rpc('status',{})
        self.assertTrue(result['running'])
        self.assertEqual(result['status_uptime_s'],'10')
        self.assertEqual(result['last_success_uptime_s'],'9')
        self.assertEqual(result['snapshot']['state'],'uploaded')
        self.assertGreater(float(result['router_uptime_s']),10)
        (self.state/'status.json').write_text('{invalid')
        self.assertEqual(self.rpc('status',{})['error'],'local_state_unavailable')

    def test_current_native_rpc_methods_and_offline_status(self):
        shell = ([os.environ['NICX_BUSYBOX'], 'ash']
                 if os.environ.get('NICX_BUSYBOX') else ['bash', '--posix'])
        result = subprocess.run(shell + [str(self.rpc_path), 'list'],
                                env=self.rpc_environment(), text=True, capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        methods = json.loads(result.stdout)
        self.assertEqual(set(methods), {'status', 'test', 'restart', 'set_token',
                                       'bind_v2', 'recover_v2', 'enroll'})
        # Existing stale cache metadata must not be projected while offline.
        (self.state/'snapshot-status.json').write_text('{"state":"uploaded"}')
        status = self.rpc('status', {})
        self.assertFalse(status['running'])
        self.assertNotIn('snapshot', status)
        self.assertNotIn('legacy_snapshot_lock', status)
        self.assertEqual(status['protocol_version'], 0)
        self.assertNotIn('native', status)
        self.write_tool('uci', '#!/bin/sh\necho 2\n')
        status = self.rpc('status', {})
        self.assertFalse(status['running'])
        self.assertEqual(status['protocol_version'], 2)
        self.assertTrue(status['native'])

    def test_current_status_live_owner_missing_or_corrupt_cache_is_unavailable(self):
        self.write_tool('uci', '''#!/bin/sh
case "$3" in
  *.protocol_version) echo 2;;
  *.enabled) echo 1;;
  *.endpoint) echo https://beta.router.nicx.me;;
  *.device_id) echo 11111111-1111-4111-8111-111111111111;;
  *) exit 1;;
esac
''')
        (self.state/'lock').mkdir()
        owner=self.state/'lock'/'pid'
        owner.write_text(str(os.getpid())+'\n')
        cache=self.state/'status.json'
        for contents in (None, '{invalid'):
            if contents is not None:
                cache.write_text(contents)
            result=self.rpc('status', {})
            self.assertEqual(result.get('error'), 'local_state_unavailable')
            self.assertNotIn('running', result)
        cache.write_text(json.dumps({'running': True, 'native': True, 'protocol_version': 2}))
        self.assertTrue(self.rpc('status', {})['running'])
        owner.unlink()
        self.assertFalse(self.rpc('status', {})['running'])

    def test_current_rpc_reads_actual_native_status_serializer(self):
        # The native runner sets this to output of unchanged daemon.c
        # status_write(), not manually authored RPC test JSON.
        source=os.environ.get('NICX_NATIVE_STATUS_FIXTURE')
        if not source:
            self.skipTest('native status fixture is exercised by tests/native/run.sh')
        native=[json.loads(line) for line in Path(source).read_text().splitlines()]
        self.assertEqual(len(native),2)
        self.write_tool('uci', '''#!/bin/sh
case "$3" in
  *.protocol_version) echo 2;;
  *.enabled) echo 1;;
  *.endpoint) echo https://beta.router.nicx.me;;
  *.device_id) echo 12345678-1234-4123-8123-123456789abc;;
  *) exit 1;;
esac
''')
        (self.state/'lock').mkdir()
        (self.state/'lock'/'pid').write_text(str(os.getpid())+'\n')
        for measured in native:
            (self.state/'status.json').write_text(json.dumps(measured))
            actual=self.rpc('status', {})
            for field in ('running','native','protocol_version','boot_id',
                          'device_id','producer_id','applied_policies',
                          'collector_attempts','queue_record_count',
                          'queue_oldest_age_ms','last_ack_uptime_ms',
                          'state_bytes','state_limit_bytes','skipped_slots',
                          'destination_identity_verified','last_error'):
                self.assertEqual(actual[field], measured[field], field)
            self.assertGreater(float(actual['router_uptime_s']),0)
            self.assertEqual(actual['channel_state'],'configured')
            self.assertEqual(actual['release_channel'],'beta')

    def test_current_channel_status_reports_mismatched_saved_origin_without_network(self):
        # Use the exact current RPC and package-shaped fixture; no credential,
        # transport, live service or host configuration is used.
        self.write_tool('uci', '''#!/bin/sh
case "$3" in
  *.protocol_version) echo 2;;
  *.enabled) echo 0;;
  *.endpoint) echo https://router.nicx.me;;
  *.device_id) echo 11111111-1111-4111-8111-111111111111;;
  *) exit 1;;
esac
''')
        self.write_tool('curl', '#!/bin/sh\nexit 99\n')
        status=self.rpc('status', {})
        self.assertEqual(status['release_channel'], 'beta')
        self.assertEqual(status['target_environment'], 'beta')
        self.assertEqual(status['expected_origin'], 'https://beta.router.nicx.me')
        self.assertEqual(status['channel_state'], 'switch_required')
        self.assertFalse(status['running'])
        self.assertFalse(status['enrolled'])
        self.assertFalse(status['destination_identity_verified'])

    def test_critical_upload_cooldown_preserves_pending_and_backoff(self):
        output=self.shell('''echo '{}' > "$STATE/queue/000000001.c"
last_success=100.5;retry_delay=0;upload_pid=''
critical_upload_due 115 && echo yes || echo no
critical_upload_due 116 && echo yes || echo no
retry_delay=5;critical_upload_due 120 && echo yes || echo no
retry_delay=0;echo '{}' > "$STATE/pending";critical_upload_due 120 && echo yes || echo no
rm -f "$STATE/pending";upload_pid=123;critical_upload_due 120 && echo yes || echo no
upload_pid='';rm -f "$STATE/queue/000000001.c";critical_upload_due 120 && echo yes || echo no
''')
        self.assertEqual(output.splitlines(),['no','yes','no','no','no','no'])

    def test_gzip_negotiation_and_plain_retry_preserve_pending_body(self):
        self.write_tool('curl',"""#!/usr/bin/env python3
import os,sys,gzip
from pathlib import Path
a=sys.argv[1:];s=Path(os.environ['NICX_STATE'])
body=Path(a[a.index('--data-binary')+1][1:]).read_bytes()
ctype=a[a.index('--header')+1]
if ctype.endswith('application/gzip'): body=gzip.decompress(body)
assert body==(s/'expected').read_bytes()
with (s/'encodings').open('a') as f:f.write(ctype+'\\n')
Path(a[a.index('--output')+1]).write_text((s/'reply').read_text())
print((s/'code').read_text().strip(),end='')
""")
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        payload=json.dumps({'fixture':'repetitive telemetry '*200})+'\n'
        (self.state/'expected').write_text(payload)
        output=self.shell(r"""
credential="$STATE/credential";endpoint=https://fixture.workers.dev
prepare(){ cp "$STATE/expected" "$STATE/pending";echo 0 > "$STATE/pending.drops"; }
prepare;echo '{"accepted":true,"telemetry_encoding":"gzip"}' > "$STATE/reply";echo 200 > "$STATE/code";upload_batch
test "$telemetry_gzip" = 1 || exit 10
prepare;echo '{}' > "$STATE/reply";echo 415 > "$STATE/code";upload_batch
cmp "$STATE/pending" "$STATE/expected" || exit 11
test "$telemetry_gzip" = 0 || exit 12
test ! -e "$STATE/pending.gz" || exit 13
echo '{"accepted":true}' > "$STATE/reply";echo 200 > "$STATE/code";upload_batch
test ! -e "$STATE/pending" || exit 14
# A later successful compressed upload contributes only acknowledged savings.
prepare;echo '{"accepted":true,"telemetry_encoding":"gzip"}' > "$STATE/reply";upload_batch
prepare;upload_batch
test ! -e "$STATE/pending.gz" || exit 15
cat "$STATE/encodings"
echo "$attempted_body_bytes:$acknowledged_body_bytes:$acknowledged_body_bytes_saved"
""")
        lines=output.splitlines()
        self.assertEqual(lines[:5],['Content-Type: application/json','Content-Type: application/gzip','Content-Type: application/json','Content-Type: application/json','Content-Type: application/gzip'])
        attempted,accepted,saved=map(int,lines[5].split(':'))
        self.assertEqual(accepted+saved,4*len(payload))
        self.assertGreater(saved,0)
        self.assertGreater(attempted,accepted)
        self.assertLess(attempted,5*len(payload))

    def test_background_upload_does_not_block_collection_and_acknowledges(self):
        self.write_tool('curl', '''#!/usr/bin/env python3
import json,os,sys,time
from pathlib import Path
s=Path(os.environ['NICX_STATE']);limit=time.monotonic()+5
while not (s/'release').exists() and time.monotonic()<limit:time.sleep(.01)
a=sys.argv[1:];Path(a[a.index('--output')+1]).write_text('{"accepted":true,"config":{"sample_interval":20}}')
print('200',end='')
''')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        output=self.shell('''credential="$STATE/credential";endpoint=https://fixture.workers.dev;sample_interval=10;local_sample_interval=10
printf '{}\\n' > "$STATE/pending";echo 0 > "$STATE/pending.drops"
(upload_transport) & pid=$!
collect_sample
kill -0 "$pid" || exit 10
test -f "$STATE/pending" || exit 11
: > "$STATE/release";wait "$pid";finish_upload
test ! -e "$STATE/pending" || exit 12
echo "interval=$sample_interval"
''')
        self.assertIn('interval=20',output)
        self.assertTrue(list((self.state/'queue').glob('*.s')))

    def test_wifi_uses_private_client_ids_and_omits_with_unsafe_salt(self):
        config=self.state/'config';config.mkdir();salt=config/'privacy-salt';salt.write_text('e'*64+'\n');salt.chmod(0o600)
        self.env['NICX_CONFIG_DIR']=str(config)
        self.write_tool('iw','''#!/bin/sh
case "$*" in
 dev)printf 'phy#0\\n\\tInterface wlan0\\n';;
 'reg get')echo 'country IN: DFS-UNSET';;
 'dev wlan0 info')echo 'channel 36 (5180 MHz), width: 80 MHz, center1: 5210 MHz';;
 'dev wlan0 station dump')printf 'Station aa:bb:cc:dd:ee:ff (on wlan0)\\n\\tsignal: -51 dBm\\n\\trx bytes: 9007199254740993\\n\\ttx bytes: 10\\n\\ttx retries: 2\\n\\ttx failed: 0\\n\\trx bitrate: 600 MBit/s\\n\\ttx bitrate: 600 MBit/s\\n';;
 'dev wlan0 survey dump')printf 'frequency: 5180 MHz [in use]\\nchannel active time: 1000 ms\\nchannel busy time: 120 ms\\nnoise: -95 dBm\\n';;
esac
''')
        output=self.shell('collect_wifi;cat "$STATE/wifi.json"')
        wifi=json.loads(output)['wifi'];radio=wifi['radios'][0]
        self.assertEqual(wifi['country'],'IN');self.assertEqual(radio['frequency'],5180)
        self.assertEqual(radio['clients'][0]['rx_bytes'],'9007199254740993')
        self.assertEqual(len(radio['clients'][0]['client_id']),32)
        self.assertNotIn('aa:bb:cc:dd:ee:ff',output)
        salt.chmod(0o644)
        output=self.shell('collect_wifi;cat "$STATE/wifi.json"')
        self.assertEqual(json.loads(output)['wifi']['radios'][0]['clients'],[])
        salt.chmod(0o600)
        for value in ('', 'e'*64, 'x'*64+'\n', 'abcd\n'):
            with self.subTest(value=value):
                salt.write_text(value)
                output=self.shell('collect_wifi;cat "$STATE/wifi.json"')
                radio=json.loads(output)['wifi']['radios'][0]
                self.assertEqual(radio['stations'],1)
                self.assertEqual(radio['clients'],[])

    def test_sqm_config_worker_does_not_retain_old_configuration_on_failure(self):
        self.write_tool('uci',"""#!/bin/sh
case "$*" in
 '-q show sqm') printf "sqm.wan=queue\\nsqm.wan.interface='wan'\\nsqm.wan.upload='27000'\\n";;
 *) exit 1;;
esac
""")
        a=json.loads(self.shell('collect_sqm_config;cat "$STATE/sqm-config.json"'))
        self.assertEqual(a['sqm_config_status'],'observed')
        self.assertEqual(a['sqm_config']['queues'][0]['egress_kbps'],27000)
        self.write_tool('uci','#!/bin/sh\nexit 1\n')
        b=json.loads(self.shell('collect_sqm_config;cat "$STATE/sqm-config.json"'))
        self.assertIsNone(b['sqm_config'])
        self.assertEqual(b['sqm_config_status'],'query_failed')
        self.assertFalse((self.state/'sqm-config.raw').exists())

    def test_sqm_config_metadata_repeats_only_on_change_or_heartbeat(self):
        self.write_tool('uci',"""#!/bin/sh
case "$*" in
 '-q show sqm') printf "sqm.wan=queue\\nsqm.wan.interface='wan'\\nsqm.wan.upload='27000'\\n";;
 *) exit 1;;
esac
""")
        result=self.shell(r"""
uptime_now(){ uptime="$now"; }
check(){ collect_sqm_config; if [ -f "$STATE/sqm-config.dirty" ];then echo published;else echo skipped;fi; }
now=100;check
now=400;check
rm -f "$STATE/sqm-config.dirty"
now=700;check
now=1899;check
now=1900;check
rm -f "$STATE/sqm-config.dirty"
printf '#!/bin/sh\nexit 1\n' > "$STATE/bin/uci"
now=1910;check
rm -f "$STATE/sqm-config.dirty"
now=1920;check
now=10;check
""")
        self.assertEqual(result.splitlines(),['published','published','skipped','skipped','published','published','skipped','published'])

    def test_service_resource_observation_after_sample_is_deferred(self):
        output=self.shell(r"""
uptime_now(){ uptime=$fixture_uptime; }
collect_network(){ printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/network.json"; }
printf '%s\n' '{"service_resources":{"rows":[]},"service_resources_uptime_s":11}' > "$STATE/service-resources.json"
: > "$STATE/service-resources.dirty"
fixture_uptime=10;collect_sample;cat "$STATE/sample"
test -e "$STATE/service-resources.dirty" || exit 42
fixture_uptime=20;collect_sample;cat "$STATE/sample"
test ! -e "$STATE/service-resources.dirty" || exit 43
""")
        first,end=json.JSONDecoder().raw_decode(output)
        self.assertNotIn('service_resources',first['detail'])
        self.assertEqual(json.loads(output[end:])['detail']['service_resources_uptime_s'],11)

    def test_dense_sparse_detail_respects_expanded_storage_budget(self):
        dense={"dense":[[0]*28 for _ in range(200)]}
        raw=json.dumps(dense,separators=(',',':'))
        self.assertLess(len(raw),12500)
        self.assertGreater(len(json.dumps(dense)),16384)
        (self.state/'packages.json').write_text(raw+'\n')
        (self.state/'packages.dirty').touch()
        output=self.shell(r"""
awk(){
    case "$*" in
        *cpu.awk*) printf '%s\n' '{"cpu_pct":null,"cores":{}}';;
        *memory.awk*) printf '%s\n' '{"mem_total_kb":409600,"mem_free_kb":100000,"mem_available_kb":200000,"cached_kb":50000,"slab_kb":30000,"sreclaimable_kb":10000,"sunreclaim_kb":20000}';;
        *) command awk "$@";;
    esac
}
collect_memory_activity(){ :; }
collect_softnet(){ :; }
collect_network(){ printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/network.json"; }
collect_sample;cat "$STATE/sample"
""")
        data=json.loads(output)
        self.assertLessEqual(len(output.encode('utf-8'))-3+len(raw[1:-1])+4,13500)
        self.assertGreater(len(json.dumps(dense).encode('utf-8')),16384)
        self.assertNotIn('dense',data['detail'])
        self.assertLess(len(json.dumps(data['detail']).encode()),16384)

    def test_large_sparse_groups_get_a_turn_under_continuous_contention(self):
        # Every group would fit alone, but not all together. Keep earlier
        # producers continuously dirty, and ensure the last group gets a turn.
        groups=('monitor-health','qdisc','kernel-capabilities','memory-activity',
                'softnet','detail','process','service-resources','wifi',
                'connectivity','sqm-config','adguard-stats','cake-tins','link-errors','routing-status','hardware','steering','packages')
        for name in groups:
            (self.state/f'{name}.json').write_text(json.dumps({name:'x'*8500},separators=(',',':'))+'\n')
        output=self.shell(r"""
uptime_now(){ uptime=100; }
collect_network(){ printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/network.json"; }
echo 100 > "$STATE/memory-activity.last"
for i in $(seq 1 18);do
    for part in monitor-health qdisc kernel-capabilities memory-activity softnet detail process service-resources wifi connectivity sqm-config adguard-stats cake-tins link-errors routing-status hardware steering packages;do
        : > "$STATE/$part.dirty"
    done
    collect_sample;cat "$STATE/sample"
done
""")
        samples=[]
        decoder=json.JSONDecoder()
        while output.strip():
            sample,end=decoder.raw_decode(output.lstrip())
            samples.append(sample)
            self.assertLessEqual(len(output.lstrip()[:end].encode()),13510)
            output=output.lstrip()[end:]
        self.assertEqual(len(samples),18)
        for name in groups:
            self.assertTrue(any(name in s['detail'] for s in samples),name)
        self.assertTrue(all(len(json.dumps(s['detail']).encode())<=16384 for s in samples))
        self.assertTrue(all(len(json.dumps(s,separators=(',',':')).encode())<=13510 for s in samples))

    def test_immediately_evicted_sample_retains_sparse_observation(self):
        self.shell(r"""
printf '%s\n' '{"qdiscs":[],"qdisc_status":"observed","qdisc_uptime_s":1}' > "$STATE/qdisc.json"
: > "$STATE/qdisc.dirty"
printf '%04000d' 1 > "$STATE/item"
enqueue c "$STATE/item" || exit 40
queue_limit=$(queue_bytes)
collect_sample
test -e "$STATE/qdisc.dirty" && test ! -e "$STATE/qdisc.consuming" || exit 41
test -f "$STATE/queue/0000000001.c" || exit 42
test "$(cat "$STATE/dropped")" -eq 1 || exit 43
""")

    def test_failed_sample_publication_retains_sparse_observations(self):
        self.shell(r"""
printf '%s\n' '{"qdiscs":[],"qdisc_status":"observed","qdisc_uptime_s":1}' > "$STATE/qdisc.json"
: > "$STATE/qdisc.dirty"
enqueue(){ return 1; }
collect_sample
test -e "$STATE/qdisc.dirty" && test ! -e "$STATE/qdisc.consuming" || exit 42
""")

    def test_qdisc_snapshot_after_header_is_deferred(self):
        output=self.shell(r"""
uptime_now(){ uptime=$fixture_uptime; }
collect_network(){ printf '%s\n' '{"interfaces":[],"rx_bytes_delta":null,"tx_bytes_delta":null,"elapsed_s":null}' > "$STATE/network.json"; }
printf '%s\n' '{"qdiscs":[],"qdisc_status":"observed","qdisc_uptime_s":11}' > "$STATE/qdisc.json"
: > "$STATE/qdisc.dirty"
fixture_uptime=10;collect_sample;cat "$STATE/sample"
test -e "$STATE/qdisc.dirty" || exit 42
fixture_uptime=20;collect_sample;cat "$STATE/sample"
test ! -e "$STATE/qdisc.dirty" || exit 43
""")
        decoder=json.JSONDecoder();first,end=decoder.raw_decode(output)
        second=json.loads(output[end:])
        self.assertNotIn('qdisc_uptime_s',first['detail'])
        self.assertEqual(second['detail']['qdisc_uptime_s'],11)

    def test_cake_tins_worker_reuses_capture_and_observes_slow_cadence(self):
        self.write_tool('tc',"""#!/bin/sh
printf 'qdisc cake 1: dev wan root bandwidth 25Mbit\\n Sent 12 bytes 1 pkt\\n Tin 0\\n pkts 1\\n marks 0\\n'
printf 'x\\n' >> "$NICX_STATE/tc-calls"
""")
        def observe(t):
            return json.loads(self.shell(f'uptime_now(){{ uptime={t}; }};collect_qdiscs;cat "$STATE/cake-tins.json"'))
        first=observe(10)
        self.assertEqual(first['cake_tins']['queues'][0]['tins'][0]['ecn_marks'],'0')
        self.assertEqual(observe(25),first)
        self.assertEqual(observe(70)['cake_tins_uptime_s'],70)
        self.assertEqual((self.state/'tc-calls').read_text().splitlines(),['x']*3)
        self.write_tool('tc','#!/bin/sh\nexit 1\n')
        self.assertIsNone(observe(130)['cake_tins'])

    def test_qdisc_rounded_backlog_uses_matching_structured_counter(self):
        self.write_tool('tc',r"""#!/bin/sh
case "$*" in
 '-s qdisc show') printf 'qdisc fq_codel 1: dev wan root\n Sent 123 bytes 4 pkt\n backlog 1Kb 2p\n';;
 '-j -s qdisc show') cat "$NICX_STATE/structured-fixture";;
 *) exit 1;;
esac
""")
        row={'kind':'fq_codel','dev':'wan','handle':'1:','root':True,'bytes':123,'packets':4,'backlog':1025,'qlen':2}
        def observe(value):
            (self.state/'structured-fixture').write_text(json.dumps(value))
            return json.loads(self.shell('collect_qdiscs;cat "$STATE/qdisc.json"'))['qdiscs'][0]
        observed=observe([row])
        self.assertEqual((observed['backlog_bytes'],observed['backlog_packets']),('1025','2'))
        for value in ([{**row,'packets':5}],[{**row,'backlog':'1025'}],[row,row],[]):
            self.assertIsNone(observe(value)['backlog_bytes'])

    def test_qdisc_worker_reports_current_rate_and_failure_without_stale_data(self):
        self.write_tool('tc', """#!/bin/sh
case "$*" in
 '-s qdisc show') printf 'qdisc cake 1: dev wan root bandwidth 25Mbit\\n Sent 12 bytes 1 pkt\\n';;
 *) exit 99;;
esac
""")
        observed=json.loads(self.shell('collect_qdiscs;cat "$STATE/qdisc.json"'))
        self.assertEqual(observed['qdisc_status'],'observed')
        self.assertEqual(observed['qdiscs'][0]['bandwidth_bps'],25000000)
        self.assertEqual((self.state/'qdisc.interval').read_text().strip(),'15')
        self.write_tool('tc','#!/bin/sh\nexit 1\n')
        failed=json.loads(self.shell('collect_qdiscs;cat "$STATE/qdisc.json"'))
        self.assertIsNone(failed['qdiscs'])
        self.assertEqual(failed['qdisc_status'],'query_failed')
        self.assertEqual((self.state/'qdisc.interval').read_text().strip(),'60')
        self.write_tool('tc','#!/bin/sh\nexit 0\n')
        empty=json.loads(self.shell('collect_qdiscs;cat "$STATE/qdisc.json"'))
        self.assertEqual(empty['qdiscs'],[])
        self.assertEqual(empty['qdisc_status'],'observed')

    def test_steering_reads_masks_and_only_allowlisted_irq_rows(self):
        proc=self.state/'proc';sys=self.state/'sys'
        for irq in ('101','55'):
            folder=proc/'irq'/irq;folder.mkdir(parents=True)
            (folder/'smp_affinity_list').write_text('0-3\n')
            (folder/'effective_affinity_list').write_text('2\n')
        queue=sys/'class/net/br-lan/queues/rx-0';queue.mkdir(parents=True)
        (queue/'rps_cpus').write_text('0\n')
        queue=sys/'class/net/eth0/queues/tx-0';queue.mkdir(parents=True)
        (queue/'xps_cpus').write_text('f\n')
        queue=sys/'class/net/eth0/queues/rx-0';queue.mkdir(parents=True)
        (queue/'rps_cpus').write_text('invalid\n')
        (self.state/'irq.json').write_text('{"irq_rows":[{"irq":101,"action":"DP_EXT_IRQ"}]}\n')
        output=json.loads(self.shell('collect_steering "$STATE/proc" "$STATE/sys"'))['steering']
        self.assertEqual(output['irqs'],[{'irq':101,'smp_affinity_list':'0-3','effective_affinity_list':'2'}])
        self.assertEqual(output['queue_files_seen'],3)
        self.assertEqual(output['queue_files_reported'],2)
        self.assertEqual(output['queues'][0]['rps_cpus'],'0')
        self.assertEqual(output['queues'][1]['xps_cpus'],'f')

    def test_wifi_client_intervals_are_anonymous_and_reset_after_failed_dump(self):
        config=self.state/'config';config.mkdir();salt=config/'privacy-salt'
        salt.write_text('e'*64+'\n');salt.chmod(0o600)
        sys=self.state/'sys';iface=sys/'class/net/wlan0';iface.mkdir(parents=True)
        (iface/'ifindex').write_text('5\n')
        self.write_tool('iw', """#!/bin/sh
case "$*" in
 dev) printf 'phy#0\\n\\tInterface wlan0\\n';;
 'dev wlan0 station dump') cat "$NICX_STATE/fixture-station";[ ! -e "$NICX_STATE/fail" ];;
esac
""")
        def station(age,rx,tx,retries,failed):
            (self.state/'fixture-station').write_text(f'Station aa:bb:cc:dd:ee:ff (on wlan0)\n\tconnected time: {age} seconds\n\trx bytes: {rx}\n\ttx bytes: {tx}\n\ttx retries: {retries}\n\ttx failed: {failed}\n')
        def sample(t):
            output=self.shell(f'uptime_now(){{ uptime={t}; }};collect_wifi "$STATE/sys";cat "$STATE/wifi.json"')
            self.assertNotIn('aa:bb:cc:dd:ee:ff',output)
            self.assertNotIn('aa:bb:cc:dd:ee:ff',(self.state/'stations.previous').read_text())
            return json.loads(output)['wifi']['radios'][0]
        station(100,9007199254740993,100,5,1)
        first=sample(10)['clients'][0];self.assertNotIn('interval_s',first)
        station(130,9007199254741000,120,7,1)
        second=sample(40)['clients'][0]
        self.assertEqual(second['interval_s'],30)
        self.assertEqual([second[k] for k in ('rx_bytes_delta','tx_bytes_delta','tx_retries_delta','tx_failed_delta')],['7','20','2','0'])
        (self.state/'fail').touch()
        self.assertFalse(sample(70)['stations_available'])
        (self.state/'fail').unlink()
        station(190,9007199254741010,130,9,2)
        self.assertNotIn('interval_s',sample(100)['clients'][0])

    def test_link_errors_read_standard_counters_without_guessing_ethernet_speed(self):
        proc=self.state/'proc/net';proc.mkdir(parents=True)
        sys=self.state/'sys/class/net'
        for name in ('wan','br-lan','wlan0'):
            base=sys/name;base.mkdir(parents=True)
            (base/'type').write_text('1\n')
            (base/'carrier').write_text('1\n')
            (base/'speed').write_text('1000\n')
            (base/'duplex').write_text('full\n')
        (sys/'wan/device').mkdir();(sys/'wlan0/device').mkdir();(sys/'wlan0/phy80211').mkdir()
        header='Inter-| Receive | Transmit\n face | bytes packets errs drop fifo frame compressed multicast | bytes packets errs drop fifo colls carrier compressed\n'
        line=': 100 2 3 4 5 6 7 8 900 10 11 12 13 14 15 16\n'
        (proc/'dev').write_text(header+''.join(name+line for name in ('lo','wan','br-lan','wlan0')))
        def report():
            return json.loads(self.shell('collect_link_errors "$STATE/proc" "$STATE/sys";cat "$STATE/link-errors.json"'))['link_errors']
        observed=report()
        self.assertEqual(observed['total_interfaces'],3)
        wan,bridge,wifi=observed['rows']
        self.assertEqual((wan['speed_mbps'],wan['duplex'],wan['rx_errors'],wan['tx_carrier_errors']),(1000,'full','3','15'))
        self.assertNotIn('speed_mbps',bridge);self.assertNotIn('speed_mbps',wifi)
        (sys/'wan/carrier').write_text('0\n')
        down=report()['rows'][0];self.assertFalse(down['carrier']);self.assertNotIn('speed_mbps',down)
        (proc/'dev').write_text(header+'wan: 1 2 broken\n')
        self.assertEqual(report(),{'status':'query_failed'})

    def test_wifi_interval_report_remains_bounded_with_24_clients(self):
        config=self.state/'config';config.mkdir();salt=config/'privacy-salt'
        salt.write_text('e'*64+'\n');salt.chmod(0o600)
        iface=self.state/'sys/class/net/wlan0';iface.mkdir(parents=True)
        (iface/'ifindex').write_text('5\n')
        self.write_tool('iw',"""#!/bin/sh
case "$*" in
 dev) printf 'phy#0\\n\\tInterface wlan0\\n';;
 'dev wlan0 station dump') cat "$NICX_STATE/fixture-stations";;
esac
""")
        def collect(t,age,delta):
            (self.state/'fixture-stations').write_text(''.join(
                f'Station 02:00:00:00:00:{i:02x} (on wlan0)\n\tconnected time: {age} seconds\n\tsignal: -55 dBm\n\trx bytes: {9007199254740993+delta}\n\ttx bytes: {9007199254740993+delta}\n\ttx retries: {3000000000+delta}\n\ttx failed: {1000000000+delta}\n\trx bitrate: 866.7 MBit/s 80MHz VHT-MCS 9 VHT-NSS 2 short GI\n\ttx bitrate: 1200.9 MBit/s 80MHz HE-MCS 11 HE-NSS 2 HE-GI 0\n' for i in range(25)))
            return self.shell(f'uptime_now(){{ uptime={t}; }};collect_wifi "$STATE/sys";cat "$STATE/wifi.json"')
        collect(10,100,0)
        output=collect(40,130,10)
        radio=json.loads(output)['wifi']['radios'][0]
        self.assertEqual(radio['stations'],25)
        self.assertEqual(len(radio['clients']),24)
        self.assertTrue(all(c['rx_bytes_delta']=='10' and c['tx_retries_delta']=='10' for c in radio['clients']))
        self.assertEqual(sum(c.get('rx_phy')=='VHT/MCS9/NSS2/80MHz/short-GI' and c.get('tx_phy')=='HE/MCS11/NSS2/80MHz/GI0' for c in radio['clients']),8)
        self.assertEqual(json.loads(output)['wifi']['phy_detail_reported'],8)
        self.assertLess(len(output.encode()),12500)
        output=self.shell('for i in 1 2 3;do collect_sample;cat "$STATE/sample";done')
        decoder=json.JSONDecoder();samples=[]
        while output.strip():
            sample,end=decoder.raw_decode(output.lstrip());samples.append(sample);output=output.lstrip()[end:]
        self.assertTrue(any('wifi' in sample['detail'] for sample in samples))
        for sample in samples:self.assertLess(len(json.dumps(sample['detail']).encode()),16384)

    def test_wifi_failed_station_dump_is_not_zero(self):
        self.write_tool('iw', """#!/bin/sh
case "$*" in
 dev) printf 'phy#0\\n\\tInterface wlan0\\n';;
 'dev wlan0 station dump') printf 'Station aa:bb:cc:dd:ee:ff\\n'; exit 1;;
esac
""")
        radio=json.loads(self.shell('collect_wifi;cat "$STATE/wifi.json"'))['wifi']['radios'][0]
        self.assertFalse(radio['stations_available'])
        self.assertNotIn('stations',radio)
        self.assertEqual(radio['clients'],[])

    def test_http_success_requires_positive_acceptance(self):
        self.write_tool('curl', '''#!/usr/bin/env python3
import sys,json,os
from pathlib import Path
a=sys.argv[1:];s=Path(os.environ['NICX_STATE']);(s/'args.json').write_text(json.dumps(a))
Path(a[a.index('--output')+1]).write_text('{"accepted":false}')
print('200',end='')
''')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        output=self.shell('credential="$STATE/credential"; endpoint=https://fixture.workers.dev; echo "{}" > "$STATE/pending"; upload_batch; test -s "$STATE/pending" || exit 1; echo retained')
        self.assertIn('retained',output)
        self.assertNotIn('a'*64,(self.state/'args.json').read_text())
        self.assertFalse((self.state/'auth').exists())

    def rpc_environment(self):
        """Return the same package-shaped context for every current RPC invocation."""
        env=self.env.copy()
        if self.rpc_path == ROOT/'openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry':
            # A private package-shaped fixture with exact current helpers.
            # It is owned by the test process, as installed metadata is
            # owned by root in the production init/rpcd context.
            import shutil
            package=Path(self.temp.name)/'current-package'
            if not package.exists():
                package.mkdir()
                for name in ('common.sh','channel.sh'):
                    shutil.copyfile(LIB/name,package/name)
                (package/'version').write_text('2.0.0_beta1-r1\n')
                (package/'version').chmod(0o644)
                # Token-free identity probe is an explicit local fixture,
                # never a request to the real canonical host.
                probe=package/'nicx-http'
                probe.write_text('#!/bin/sh\n[ "$#" = 2 ] && [ "$1" = --environment ] && [ "$2" = beta ] && printf 1\n')
                probe.chmod(0o755)
            env['NICX_LIB']=str(package)
        return env

    def rpc(self, method, payload):
        shell=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        result=subprocess.run(shell+[str(self.rpc_path),'call',method],input=json.dumps(payload)+'\n',
                              env=self.rpc_environment(),text=True,capture_output=True,timeout=15)
        self.assertEqual(result.returncode,0,result.stderr)
        return json.loads(result.stdout)

    def setup_enrollment(self):
        config=self.state/'config'
        config.mkdir()
        self.env['NICX_CONFIG_DIR']=str(config)
        self.env['NICX_SERVICE_SCRIPT']=str(self.bin/'telemetry-service')
        self.write_tool('uci', """#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
root=Path(os.environ['NICX_STATE']);args=sys.argv[1:];fault=os.environ.get('NICX_UCI_FAULT')
config=root/'uci.json'
settings=json.loads(config.read_text())
if args==['-q','changes','nicx-telemetry']:
    sys.exit(0)
if args[0]=='-q':
    value=settings.get(args[2].rsplit('.',1)[1])
    if value is None:sys.exit(1)
    print(value)
    sys.exit()
delta=Path(args[1])/'settings.json'
staged=json.loads(delta.read_text()) if delta.exists() else {}
if args[2]=='set':
    key,value=args[3].split('=',1);key=key.rsplit('.',1)[1]
    if fault==key:sys.exit(1)
    staged[key]=value;delta.write_text(json.dumps(staged))
    if fault=='kill_stage' and key=='protocol_version':
        import signal
        os.kill(os.getppid(),signal.SIGKILL)
        sys.exit(1)
elif args[2]=='commit':
    if fault=='commit':sys.exit(1)
    if fault=='kill_before_commit':
        import signal
        os.kill(os.getppid(),signal.SIGKILL)
        sys.exit(1)
    if fault=='snapshot_on_commit':
        snapshot=Path(os.environ['NICX_RPCD_SNAPSHOT_DIR'])/'nicx-telemetry'
        snapshot.write_text(json.dumps(settings))
    settings.update(staged);config.write_text(json.dumps(settings))
    if fault=='kill_after_commit':
        import signal
        os.kill(os.getppid(),signal.SIGKILL)
        sys.exit(1)
else:sys.exit(1)
""")
        self.write_tool('telemetry-service', """#!/bin/sh
set -e
printf '%s\n' "$1" >> "$NICX_STATE/service-calls"
case "$1" in
    stop)
        read -r old_token < "$NICX_CONFIG_DIR/token"
        printf '%s\n' "$old_token" > "$NICX_STATE/token-at-stop"
        [ "${NICX_STOP_FAULT:-0}" = 0 ] || exit 1
        kill -TERM "$(cat "$NICX_STATE/fake-agent-pid")";;
    start)
        read -r new_token < "$NICX_CONFIG_DIR/token"
        printf '%s\n' "$new_token" > "$NICX_STATE/token-at-start";;
esac
""")
        self.write_tool('curl', """#!/usr/bin/env python3
import sys,json,os
from pathlib import Path
args=sys.argv[1:]
root=Path(os.environ['NICX_STATE'])
(root/'enrollment-request.json').write_text(Path(args[args.index('--data-binary')+1][1:]).read_text())
Path(args[args.index('--output')+1]).write_text(json.dumps({
    'device_id':'11111111-1111-4111-8111-111111111111','token':'c'*64
}))
print('201',end='')
""")
        prior={'endpoint':'https://old.workers.dev','device_id':'22222222-2222-4222-8222-222222222222','enabled':'1'}
        if self.rpc_path == ROOT/'openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry':
            prior['protocol_version'] = '2'
            prior['endpoint'] = 'https://beta.router.nicx.me'
        (self.state/'uci.json').write_text(json.dumps(prior))
        with (config/'token').open('w') as token_file:
            token_file.write('a'*64+'\n')
        (config/'token').chmod(0o600)
        origin='https://beta.router.nicx.me' if self.rpc_path == ROOT/'openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry' else 'https://fixture.workers.dev'
        return config,prior,{'endpoint':origin,'enrollment_token':'e'*64,'name':'Fixture'}

    def fake_agent(self):
        process=subprocess.Popen(['sh','-c',r'''exec 9>> "$NICX_STATE/agent.lock"
flock -n 9 || exit 1
echo $$ > "$NICX_STATE/fake-agent-pid"
exec sleep 60
'''],env=self.env)
        def cleanup():
            if process.poll() is None:process.terminate()
            process.wait(timeout=5)
        self.addCleanup(cleanup)
        deadline=time.monotonic()+5
        while not (self.state/'fake-agent-pid').exists() and time.monotonic()<deadline:
            time.sleep(.01)
        self.assertIsNone(process.poll())
        self.assertTrue((self.state/'fake-agent-pid').exists())
        return process

    def test_rpc_enroll_accepts_created_and_private_credential_rotation(self):
        config,prior,payload=self.setup_enrollment()
        agent=self.fake_agent()
        result=self.rpc('enroll',payload)
        self.assertTrue(result['ok'],result)
        self.assertTrue(result['restarted'],result)
        self.assertEqual((config/'token').read_text().splitlines(),['c'*64,payload['endpoint'],result['device_id']])
        self.assertEqual(json.loads((self.state/'enrollment-request.json').read_text())['model'],'Fixture router')
        self.assertEqual((config/'token').stat().st_mode & 0o777,0o600)
        self.assertEqual((self.state/'service-calls').read_text().splitlines(),['stop','start'])
        self.assertEqual((self.state/'token-at-stop').read_text().strip(),'a'*64)
        self.assertEqual((self.state/'token-at-start').read_text().strip(),'c'*64)
        self.assertEqual(agent.wait(timeout=5),-15)
        rotated=self.rpc('set_token',{'token':'d'*64})
        self.assertTrue(rotated['ok'],rotated)
        self.assertEqual((config/'token').read_text().splitlines(),['d'*64,payload['endpoint'],result['device_id']])
        self.assertNotIn('d'*64,str(rotated))

    def test_rpc_v2_enrollment_commits_protocol_with_credential(self):
        import hashlib
        config,prior,payload=self.setup_enrollment()
        self.write_tool('curl', """#!/usr/bin/env python3
import sys,json,os
from pathlib import Path
args=sys.argv[1:]
assert args[-1].endswith('/api/v2/devices/enroll')
root=Path(os.environ['NICX_STATE'])
body=json.loads(Path(args[args.index('--data-binary')+1][1:]).read_text())
assert 'token' not in body
expected=root/'enrollment-request.json'
if expected.exists():assert json.loads(expected.read_text())==body
else:expected.write_text(json.dumps(body))
if os.environ.get('NICX_LOST_ENROLLMENT')=='1':sys.exit(28)
Path(args[args.index('--output')+1]).write_text(json.dumps({
    'device_id':body['device_id'],'protocol_version':2
}))
print('201',end='')
""")
        payload.update(protocol_version=2,enrollment_token='nxe_'+'e'*64)
        self.env['NICX_LOST_ENROLLMENT']='1'
        self.assertEqual(self.rpc('enroll',payload),{'ok':False,'error':'enrollment_failed'})
        attempt=self.state/'enrollment-attempt'
        self.assertEqual(attempt.stat().st_mode & 0o777,0o600)
        _,_,candidate_id,candidate_token=attempt.read_text().split()
        self.assertRegex(candidate_token,r'^nxd_[a-f0-9]{64}$')
        body=json.loads((self.state/'enrollment-request.json').read_text())
        self.assertEqual(body['device_id'],candidate_id)
        self.assertEqual(body['credential_hash'],hashlib.sha256(candidate_token.encode()).hexdigest())
        self.assertNotIn(candidate_token,json.dumps(body))
        self.assertNotIn(payload['enrollment_token'],attempt.read_text())
        self.env.pop('NICX_LOST_ENROLLMENT')
        self.env['NICX_UCI_FAULT']='protocol_version'
        self.assertEqual(self.rpc('enroll',payload),{'ok':False,'error':'v2_enrollment_config_write_failed'})
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        self.assertEqual((config/'token').read_text().strip(),'a'*64)
        self.assertEqual(attempt.read_text().split()[-1],candidate_token)
        self.env.pop('NICX_UCI_FAULT')
        result=self.rpc('enroll',payload)
        self.assertTrue(result['ok'],result)
        self.assertEqual(result['device_id'],candidate_id)
        self.assertEqual((config/'token').read_text().splitlines(),[candidate_token,payload['endpoint'],candidate_id])
        self.assertFalse(attempt.exists())
        self.assertEqual(json.loads((self.state/'uci.json').read_text())['protocol_version'],'2')

    def test_v2_existing_binding_verifies_before_write_and_recovers_failed_commit(self):
        config,prior,payload=self.setup_enrollment()
        device='11111111-1111-4111-8111-111111111111'
        candidate='nxd_'+'d'*64
        self.write_tool('curl', """#!/usr/bin/env python3
import os,sys,json
from pathlib import Path
a=sys.argv[1:]
assert a[-1]=='https://beta.router.nicx.me/api/v2/credential-check'
assert json.loads(Path(a[a.index('--data-binary')+1][1:]).read_text())=={'device_id':'11111111-1111-4111-8111-111111111111'}
assert 'nxd_'+'d'*64 in Path(a[a.index('--config')+1]).read_text()
assert 'nxd_'+'d'*64 not in ' '.join(a)
Path(a[a.index('--output')+1]).write_text(json.dumps({'ok':os.getenv('NICX_DENY_BIND')!='1','protocol_version':2}))
print('200',end='')
""")
        bind={'endpoint':payload['endpoint'],'device_id':device,'token':candidate}
        # A previous interrupted credential operation may leave private RAM
        # files. Only its reserved directory can be reclaimed under the lock.
        abandoned=self.state/'credential-work'
        abandoned.mkdir(mode=0o700)
        (abandoned/'auth').write_text('fixture')
        unrelated=self.state/'rpc.unrelated'
        unrelated.mkdir()
        (unrelated/'sentinel').write_text('keep')
        (config/'salt.next').write_text('incomplete fixture')
        self.env['NICX_DENY_BIND']='1'
        self.assertEqual(self.rpc('bind_v2',bind),{'ok':False,'error':'v2_binding_verification_failed'})
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        self.assertEqual((config/'token').read_text(),'a'*64+'\n')
        self.env.pop('NICX_DENY_BIND')
        self.env['NICX_UCI_FAULT']='commit'
        self.assertEqual(self.rpc('bind_v2',bind),{'ok':False,'error':'v2_binding_recovery_required'})
        self.assertEqual((config/'token').read_text().splitlines(),[candidate,payload['endpoint'],device])
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        self.assertFalse((self.state/'service-calls').exists())
        self.env.pop('NICX_UCI_FAULT')
        self.env['NICX_DENY_BIND']='1'
        self.assertEqual(self.rpc('recover_v2',{}),{'ok':False,'error':'v2_binding_verification_failed'})
        self.env.pop('NICX_DENY_BIND')
        result=self.rpc('recover_v2',{})
        self.assertTrue(result['ok'],result)
        self.assertEqual(result['device_id'],device)
        self.assertEqual(result['endpoint'],payload['endpoint'])
        self.assertNotIn(candidate,str(result))
        self.assertEqual(json.loads((self.state/'uci.json').read_text())['protocol_version'],'2')
        self.assertEqual(list(config.glob('token.*')),[])
        self.assertFalse(abandoned.exists())
        self.assertFalse((config/'salt.next').exists())
        self.assertEqual((unrelated/'sentinel').read_text(),'keep')
        abandoned.symlink_to(unrelated,target_is_directory=True)
        self.assertEqual(self.rpc('recover_v2',{}),{'ok':False,'error':'local_state_unavailable'})
        self.assertEqual((unrelated/'sentinel').read_text(),'keep')
        abandoned.unlink()
        self.assertTrue(self.rpc('recover_v2',{})['ok'])
        self.env['NICX_DENY_BIND']='1'
        self.assertEqual(self.rpc('set_token',{'token':candidate}),{'ok':False,'error':'v2_binding_verification_failed'})
        self.assertEqual((config/'token').read_text().splitlines(),[candidate,payload['endpoint'],device])
        self.env.pop('NICX_DENY_BIND')
        self.assertTrue(self.rpc('set_token',{'token':candidate})['ok'])


    def test_v2_native_active_scope_fences_binding_and_preserves_pending(self):
        config,prior,payload=self.setup_enrollment()
        device='11111111-1111-4111-8111-111111111111'
        endpoint=payload['endpoint']
        token='nxd_'+'d'*64
        boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        producer='33333333-3333-3333-3333-333333333333'
        ns=self.state/'native-v2';ns.mkdir(mode=0o700)
        active=ns/'active';active.mkdir(mode=0o700)
        manifest=active/'scope'
        original=f'nicx-native-v2\n{endpoint}\n{device}\n{boot}\n{producer}\n'
        manifest.write_text(original);manifest.chmod(0o600)
        spool=active/'spool';spool.mkdir(mode=0o700)
        pending=spool/'pending-body';pending.write_bytes(b'fixture immutable pending')
        self.write_tool('curl', """#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
a=sys.argv[1:]
root=Path(os.environ['NICX_STATE'])
(root/'credential-check-called').touch()
assert a[-1].endswith('/api/v2/credential-check')
Path(a[a.index('--output')+1]).write_text(json.dumps({'ok':True,'protocol_version':2}))
print('200',end='')
""")
        bind={'endpoint':endpoint,'device_id':device,'token':token}
        conflict={'ok':False,'error':'v2_active_scope_conflict'}
        self.assertEqual(self.rpc('bind_v2',{**bind,'device_id':prior['device_id']}),conflict)
        self.assertEqual(self.rpc('bind_v2',{**bind,'endpoint':'https://router.nicx.me'}),conflict)
        self.assertEqual(self.rpc('enroll',{**payload,'protocol_version':2,'enrollment_token':'nxe_'+'e'*64}),conflict)
        self.assertFalse((self.state/'credential-check-called').exists())
        self.assertFalse((self.state/'service-calls').exists())
        self.assertEqual((config/'token').read_text(),'a'*64+'\n')
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        for damaged in (original+'extra\n',original.replace(boot,producer),original.replace('nicx-native-v2','wrong')):
            manifest.write_text(damaged)
            self.assertEqual(self.rpc('bind_v2',bind),conflict)
        manifest.write_text(original)
        hard=active/'manifest-hard';os.link(manifest,hard)
        self.assertEqual(self.rpc('bind_v2',bind),conflict)
        hard.unlink()
        self.assertFalse((self.state/'credential-check-called').exists())
        result=self.rpc('bind_v2',bind)
        self.assertTrue(result['ok'],result)
        self.assertEqual((config/'token').read_text().splitlines(),[token,endpoint,device])
        self.assertEqual(manifest.read_text(),original)
        self.assertEqual(pending.read_bytes(),b'fixture immutable pending')
        self.assertTrue(self.rpc('set_token',{'token':token})['ok'])
        credential=config/'token';contents=credential.read_text()
        credential.write_text(contents+'extra\n')
        self.assertEqual(self.rpc('recover_v2',{}),{'ok':False,'error':'v2_binding_unavailable'})
        credential.write_text(contents)
        hard=config/'token-hard';os.link(credential,hard)
        self.assertEqual(self.rpc('recover_v2',{}),{'ok':False,'error':'v2_binding_unavailable'})
        hard.unlink()
        self.assertTrue(self.rpc('recover_v2',{})['ok'])
        self.assertEqual(pending.read_bytes(),b'fixture immutable pending')

    def test_confirmed_v2_successor_recovery_preserves_scope_until_commit(self):
        # Use real tmpfs for the retirement boundary; fixture executables
        # remain in the original executable temp directory.
        ram=tempfile.TemporaryDirectory(dir='/dev/shm')
        self.addCleanup(ram.cleanup)
        self.state=Path(ram.name)
        self.env.update(NICX_STATE=str(self.state),NICX_CONFIG_DIR=str(self.state/'config'))
        config,prior,payload=self.setup_enrollment()
        old=prior['device_id'];new='11111111-1111-4111-8111-111111111111'
        endpoint=prior['endpoint'];token='nxd_'+'d'*64
        prior.update(protocol_version='2',enabled='0')
        (self.state/'uci.json').write_text(json.dumps(prior))
        config.chmod(0o700)
        (config/'token').write_text('nxd_'+'a'*64+'\n'+endpoint+'\n'+old+'\n')
        active=self.state/'native-v2/active'
        active.parent.mkdir(mode=0o700);active.mkdir(mode=0o700)
        boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        manifest=active/'scope'
        manifest.write_text(f'nicx-native-v2\n{endpoint}\n{old}\n{boot}\n33333333-3333-3333-3333-333333333333\n')
        manifest.chmod(0o600)
        spool=active/'spool';spool.mkdir(mode=0o700)
        pending=spool/'pending-body';pending.write_bytes(b'old immutable batch')
        self.write_tool('curl', """#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
a=sys.argv[1:]
root=Path(os.environ['NICX_STATE'])
(root/'check-called').touch()
assert a[-1].endswith('/api/v2/credential-check')
assert json.loads(Path(a[a.index('--data-binary')+1][1:]).read_text())=={'device_id':'11111111-1111-4111-8111-111111111111'}
Path(a[a.index('--output')+1]).write_text(json.dumps({'ok':os.getenv('NICX_DENY_BIND')!='1','protocol_version':2}))
print('200',end='')
""")
        bind={'endpoint':endpoint,'device_id':new,'token':token}
        confirmed={**bind,'replace_device_id':old}
        conflict={'ok':False,'error':'v2_active_scope_conflict'}
        self.assertEqual(self.rpc('bind_v2',bind),conflict)
        self.assertEqual(self.rpc('bind_v2',{**bind,'replace_device_id':'33333333-3333-3333-3333-333333333333'}),conflict)
        (self.state/'uci.json').write_text(json.dumps({**prior,'enabled':'1'}))
        self.assertEqual(self.rpc('bind_v2',confirmed),conflict)
        (self.state/'uci.json').write_text(json.dumps(prior))
        # A disabled setting may still be the unconfirmed result of an
        # rpcd apply. Its predecessor snapshot must fence replacement.
        snapshots=self.state/'snapshot-files';snapshots.mkdir()
        self.env['NICX_RPCD_SNAPSHOT_DIR']=str(snapshots)
        snapshot=snapshots/'nicx-telemetry';snapshot.write_text('fixture predecessor enabled=1')
        original_token=(config/'token').read_bytes()
        self.assertEqual(self.rpc('bind_v2',confirmed),conflict)
        self.assertEqual((config/'token').read_bytes(),original_token)
        self.assertEqual(pending.read_bytes(),b'old immutable batch')
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        snapshot.unlink()
        self.assertFalse((self.state/'check-called').exists())
        self.env['NICX_DENY_BIND']='1'
        self.assertEqual(self.rpc('bind_v2',confirmed),{'ok':False,'error':'v2_binding_verification_failed'})
        self.env.pop('NICX_DENY_BIND')
        self.assertEqual(pending.read_bytes(),b'old immutable batch')
        self.env['NICX_UCI_FAULT']='commit'
        self.assertEqual(self.rpc('bind_v2',confirmed),{'ok':False,'error':'v2_binding_recovery_required'})
        self.env.pop('NICX_UCI_FAULT')
        self.assertEqual(pending.read_bytes(),b'old immutable batch')
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        self.assertEqual((config/'token').read_text().splitlines(),[token,endpoint,new])
        self.assertEqual(self.rpc('recover_v2',{}),conflict)
        # A rollback snapshot that appears during commit must also fence
        # retirement. Recovery may continue only after the snapshot clears.
        self.env['NICX_UCI_FAULT']='snapshot_on_commit'
        self.assertEqual(self.rpc('recover_v2',{'replace_device_id':old}),
                         {'ok':False,'error':'v2_binding_recovery_required'})
        self.env.pop('NICX_UCI_FAULT')
        self.assertEqual(json.loads((self.state/'uci.json').read_text())['device_id'],new)
        self.assertEqual(pending.read_bytes(),b'old immutable batch')
        self.assertEqual((config/'token').read_text().splitlines(),[token,endpoint,new])
        self.assertEqual(self.rpc('recover_v2',{'replace_device_id':old}),conflict)
        # Simulate rpcd restoring its predecessor config before clearing the
        # snapshot. The retained successor credential permits explicit retry.
        (self.state/'uci.json').write_text(snapshot.read_text())
        snapshot.unlink()
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        # Model the completion of a queued rpcd apply at the synchronous
        # read barrier; retirement must wait for the backend to settle.
        self.write_tool('ubus', '''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
root=Path(os.environ['NICX_STATE'])
settings=json.loads((root/'uci.json').read_text())
assert sys.argv[1:6]==['-t','2','call','uci','get']
assert json.loads(sys.argv[6])==dict(config='nicx-telemetry',section='main',option='device_id')
if os.environ.get('NICX_TEST_RPCD_BUSY')=='1' and settings['device_id']=='11111111-1111-4111-8111-111111111111':
    (root/'snapshot-files/nicx-telemetry').write_text((root/'prior-config').read_text())
if os.environ.get('NICX_TEST_RPCD_BUSY')=='fail':
    sys.exit(1)
print(json.dumps({'value':settings['device_id']}))
''')
        (self.state/'prior-config').write_text(json.dumps(prior))
        self.env['NICX_TEST_RPCD_BUSY']='fail'
        self.assertEqual(self.rpc('recover_v2',{'replace_device_id':old}),conflict)
        self.assertEqual(pending.read_bytes(),b'old immutable batch')
        self.env['NICX_TEST_RPCD_BUSY']='1'
        self.assertEqual(self.rpc('recover_v2',{'replace_device_id':old}),
                         {'ok':False,'error':'v2_binding_recovery_required'})
        self.env.pop('NICX_TEST_RPCD_BUSY')
        self.assertEqual(pending.read_bytes(),b'old immutable batch')
        self.assertTrue(snapshot.exists())
        (self.state/'uci.json').write_text(snapshot.read_text());snapshot.unlink()
        # A killed recovery after committing config, before retiring scope,
        # must preserve predecessor bytes and remain explicitly recoverable.
        self.env['NICX_UCI_FAULT']='kill_after_commit'
        rpc=ROOT/'openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry'
        shell=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        proc=subprocess.run(shell+[str(rpc),'call','recover_v2'],input=json.dumps({'replace_device_id':old})+'\n',
                            env=self.rpc_environment(),text=True,capture_output=True,timeout=15)
        self.assertNotEqual(proc.returncode,0)
        self.env.pop('NICX_UCI_FAULT')
        self.assertEqual(pending.read_bytes(),b'old immutable batch')
        self.assertEqual(json.loads((self.state/'uci.json').read_text())['device_id'],new)
        self.assertEqual(self.rpc('recover_v2',{}),conflict)
        # Legacy pending is outside this explicitly confirmed native reset.
        legacy=self.state/'pending';legacy.write_bytes(b'legacy evidence')
        result=self.rpc('recover_v2',{'replace_device_id':old})
        self.assertTrue(result['ok'],result);self.assertTrue(result['scope_replaced'])
        self.assertFalse(active.exists())
        self.assertEqual(legacy.read_bytes(),b'legacy evidence')
        self.assertFalse((self.state/'credential-work').exists())
        self.assertFalse((self.state/'service-calls').exists())
        result=self.rpc('recover_v2',{})
        self.assertTrue(result['ok'],result);self.assertFalse(result['scope_replaced'])
        self.assertEqual((config/'token').read_text().splitlines(),[token,endpoint,new])

    def test_v2_connection_check_requires_native_binding_and_positive_reply(self):
        config,prior,payload=self.setup_enrollment()
        config.chmod(0o700)
        prior.update(protocol_version='2')
        (self.state/'uci.json').write_text(json.dumps(prior))
        token=config/'token';secret='nxd_'+'b'*64
        bound=secret+'\n'+prior['endpoint']+'\n'+prior['device_id']+'\n'
        token.write_text(bound)
        self.write_tool('curl', """#!/usr/bin/env python3
import os,sys,json
from pathlib import Path
a=sys.argv[1:]
assert not any('nxd_' in x for x in a)
assert not any('nxd_' in x for x in os.environ.values())
reply={'ok':os.getenv('NICX_DENY_BIND')!='1','protocol_version':2}
if os.getenv('NICX_WRONG_TYPE')=='1':reply={'ok':'1','protocol_version':'2'}
Path(a[a.index('--output')+1]).write_text(json.dumps(reply))
print('200',end='')
""")
        self.assertTrue(self.rpc('test',{})['ok'])
        self.env['NICX_WRONG_TYPE']='1'
        self.assertEqual(self.rpc('test',{}),{'ok':False,'error':'v2_binding_verification_failed'})
        self.env.pop('NICX_WRONG_TYPE')
        self.env['NICX_DENY_BIND']='1'
        self.assertEqual(self.rpc('test',{}),{'ok':False,'error':'v2_binding_verification_failed'})
        self.env.pop('NICX_DENY_BIND')
        for damaged in (bound+'extra\n',bound.replace(prior['device_id'],'11111111-1111-4111-8111-111111111111')):
            token.write_text(damaged)
            self.assertEqual(self.rpc('test',{}),{'ok':False,'error':'credential_missing_or_unsafe_permissions'})
        token.write_text(bound)
        for origin in ('https://a.-bad.example','https://a.bad-.example','https://a.'+'b'*64+'.example'):
            self.assertEqual(self.rpc('bind_v2',{'endpoint':origin,'device_id':prior['device_id'],'token':secret}),
                             {'ok':False,'error':'invalid_input'})

    def test_v2_binding_rechecks_native_scope_under_agent_lock(self):
        config,prior,payload=self.setup_enrollment()
        device='11111111-1111-4111-8111-111111111111'
        token='nxd_'+'d'*64
        self.write_tool('curl', """#!/usr/bin/env python3
import json,sys
from pathlib import Path
a=sys.argv[1:]
Path(a[a.index('--output')+1]).write_text(json.dumps({'ok':True,'protocol_version':2}))
print('200',end='')
""")
        # A real fixture process owns the agent lock and only publishes
        # its competing journal in response to the service stop request.
        agent_code = r"""
import fcntl,json,os,signal
from pathlib import Path
root=Path(os.environ['NICX_STATE'])
with (root/'agent.lock').open('a') as lock:
    fcntl.flock(lock,fcntl.LOCK_EX)
    def stop(*_):
        settings=json.loads((root/'uci.json').read_text())
        ns=root/'native-v2';ns.mkdir(mode=0o700)
        active=ns/'active';active.mkdir(mode=0o700)
        boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        manifest=active/'scope'
        manifest.write_text('nicx-native-v2\n'+settings['endpoint']+'\n'+settings['device_id']+'\n'+boot+'\n33333333-3333-3333-3333-333333333333\n')
        manifest.chmod(0o600)
        spool=active/'spool';spool.mkdir(mode=0o700)
        (spool/'pending-body').write_bytes(b'old producer bytes')
        raise SystemExit(0)
    signal.signal(signal.SIGTERM,stop)
    (root/'fake-agent-pid').write_text(str(os.getpid()))
    while True:signal.pause()
"""
        agent=subprocess.Popen(['python3','-c',agent_code],env=self.env)
        def cleanup():
            if agent.poll() is None:agent.kill()
            agent.wait(timeout=5)
        self.addCleanup(cleanup)
        deadline=time.monotonic()+5
        while not (self.state/'fake-agent-pid').exists() and time.monotonic()<deadline:
            time.sleep(.01)
        self.assertIsNone(agent.poll())
        self.assertTrue((self.state/'fake-agent-pid').exists())
        result=self.rpc('bind_v2',{'endpoint':payload['endpoint'],'device_id':device,'token':token})
        self.assertEqual(result,{'ok':False,'error':'v2_active_scope_conflict'})
        self.assertEqual((config/'token').read_text(),'a'*64+'\n')
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        self.assertEqual((self.state/'native-v2/active/spool/pending-body').read_bytes(),b'old producer bytes')
        self.assertEqual(agent.wait(timeout=5),0)
        self.assertEqual((self.state/'service-calls').read_text().splitlines(),['stop','start'])
        self.assertEqual(list(config.glob('token.*')),[])

    def test_v2_binding_sigkill_before_publish_and_on_both_sides_of_config_commit(self):
        import signal
        config,prior,payload=self.setup_enrollment()
        device='11111111-1111-4111-8111-111111111111'
        candidate='nxd_'+'d'*64
        bound=[candidate,payload['endpoint'],device]
        self.write_tool('curl',"""#!/usr/bin/env python3
import sys,json
from pathlib import Path
a=sys.argv[1:]
assert a[-1]=='https://beta.router.nicx.me/api/v2/credential-check'
assert json.loads(Path(a[a.index('--data-binary')+1][1:]).read_text())=={'device_id':'11111111-1111-4111-8111-111111111111'}
assert 'nxd_'+'d'*64 in Path(a[a.index('--config')+1]).read_text()
Path(a[a.index('--output')+1]).write_text('{"ok":true,"protocol_version":2}')
print('200',end='')
""")
        binding={'endpoint':payload['endpoint'],'device_id':device,'token':candidate}
        rpc=ROOT/'openwrt/nicx-telemetry/files/usr/libexec/rpcd/nicx.telemetry'
        shell=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        for fault in ('kill_stage','kill_before_commit','kill_after_commit'):
            with self.subTest(fault=fault):
                (self.state/'uci.json').write_text(json.dumps(prior))
                (config/'token').write_text('a'*64+'\n')
                (config/'token').chmod(0o600)
                (self.state/'service-calls').unlink(missing_ok=True)
                result=subprocess.run(shell+[str(rpc),'call','bind_v2'],input=json.dumps(binding)+'\n',
                    env={**self.rpc_environment(),'NICX_UCI_FAULT':fault},text=True,capture_output=True,timeout=15)
                self.assertEqual(result.returncode,-signal.SIGKILL,result.stderr)
                self.assertNotIn(candidate,result.stdout+result.stderr)
                self.assertFalse((self.state/'service-calls').exists())
                if fault=='kill_stage':
                    # Existing binding wasn't replaced; only verified retry
                    # of the new binding may publish it.
                    self.assertEqual((config/'token').read_text(),'a'*64+'\n')
                    self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
                    self.assertEqual((config/'token.v2-next').read_text().splitlines(),bound)
                    self.assertTrue(self.rpc('bind_v2',binding)['ok'])
                else:
                    self.assertEqual((config/'token').read_text().splitlines(),bound)
                    if fault=='kill_before_commit':
                        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
                        self.current_shell('load_config; make_curl_config "$STATE/auth" && exit 99; exit 0')
                    else:
                        self.assertEqual(json.loads((self.state/'uci.json').read_text())['device_id'],device)
                    self.assertTrue(self.rpc('recover_v2',{})['ok'])
                self.assertEqual((config/'token').read_text().splitlines(),bound)
                self.assertEqual(json.loads((self.state/'uci.json').read_text())['protocol_version'],'2')
                self.assertFalse((self.state/'credential-work').exists())
                self.assertFalse((config/'token.v2-next').exists())
                self.assertEqual((self.state/'service-calls').read_text().splitlines(),['start'])

    def test_rpc_enroll_restores_old_enrollment_after_local_failure(self):
        config,prior,payload=self.setup_enrollment()
        for error in ('device_id','commit'):
            with self.subTest(error=error):
                self.env['NICX_UCI_FAULT']=error
                result=self.rpc('enroll',payload)
                self.assertEqual(result,{'ok':False,'error':'enrollment_config_write_failed'})
                self.assertEqual((config/'token').read_text().strip(),'a'*64)
                self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
                self.assertEqual(list(config.glob('token.*')),[])

    def test_rpc_enroll_cannot_replace_credential_if_service_refuses_to_stop(self):
        config,prior,payload=self.setup_enrollment()
        self.env['NICX_STOP_FAULT']='1'
        agent=self.fake_agent()
        result=self.rpc('enroll',payload)
        self.assertEqual(result,{'ok':False,'error':'enrollment_stop_failed'})
        self.assertEqual((config/'token').read_text().strip(),'a'*64)
        self.assertEqual(json.loads((self.state/'uci.json').read_text()),prior)
        self.assertIsNone(agent.poll())

    def test_rpc_rotation_reports_failed_replacement_and_cleans_temp(self):
        config,_,_=self.setup_enrollment()
        credential=config/'token';credential.rename(config/'saved')
        credential.mkdir()
        result=self.rpc('set_token',{'token':'d'*64})
        self.assertEqual(result,{'ok':False,'error':'credential_write_failed'})
        self.assertTrue(credential.is_dir())
        self.assertEqual(list(config.glob('token.*')),[])

    def test_bound_credential_rejects_wrong_origin_or_device(self):
        config,prior,payload=self.setup_enrollment()
        self.assertTrue(self.rpc('enroll',payload)['ok'])
        self.shell('''load_config
make_curl_config "$STATE/auth" || exit 51
rm -f "$STATE/auth"
enrolled_endpoint=$endpoint
endpoint=https://old.workers.dev
if make_curl_config "$STATE/auth";then exit 52;fi
endpoint=$enrolled_endpoint;device_id=22222222-2222-4222-8222-222222222222
if make_curl_config "$STATE/auth";then exit 53;fi
test ! -e "$STATE/auth"
''')

    def test_agent_refuses_second_owner_before_first_publishes_pid(self):
        agent=self.fake_agent()
        (self.state/'lock').mkdir()
        self.shell('''if (main);then exit 54;fi
test -d "$STATE/lock" && test ! -e "$STATE/lock/pid"
''')
        agent.terminate()
        agent.wait(timeout=5)
        self.shell('''if (main);then exit 55;fi
test ! -e "$STATE/lock"
''')

    def test_firewall_policy_presence_is_distinct_from_daemon_running(self):
        self.write_tool('nft','#!/bin/sh\nprintf \'%s\\n\' "$*" > "$NICX_STATE/nft.args"\nexit 0\n')
        detail=json.loads(self.shell('collect_detail;cat "$STATE/detail.json"'))
        self.assertIs(detail['services'].get('firewall'),True)
        self.assertEqual((self.state/'nft.args').read_text().strip(),'list table inet fw4')
        self.write_tool('nft','#!/bin/sh\necho "Error: No such file or directory" >&2\nexit 1\n')
        detail=json.loads(self.shell('collect_detail;cat "$STATE/detail.json"'))
        self.assertIs(detail['services'].get('firewall'),False)
        self.write_tool('nft','#!/bin/sh\necho "Operation not permitted" >&2\nexit 1\n')
        detail=json.loads(self.shell('collect_detail;cat "$STATE/detail.json"'))
        self.assertIn('firewall',detail['services'])
        self.assertIsNone(detail['services']['firewall'])

    def test_service_status_distinguishes_confirmed_states_from_failed_check(self):
        self.write_tool('ubus', """#!/bin/sh
case "$NICX_SERVICE_STATUS" in
    failed) printf '{}\n';exit 1;;
    missing) printf '{}\n';;
    *) printf '{"dnsmasq":{"instances":{"main":{"running":%s}}}}\n' "$NICX_SERVICE_STATUS";;
esac
""")
        self.write_tool('jsonfilter', """#!/usr/bin/env python3
import json,sys
status=json.load(sys.stdin)['dnsmasq']['instances']['main']['running']
print('true' if status else 'false')
""")
        for case,expected in (('true','true'),('false','false'),('missing','false'),('failed','unknown')):
            with self.subTest(case=case):
                self.env['NICX_SERVICE_STATUS']=case
                output=self.shell('procd_service_status dnsmasq || echo unknown')
                self.assertEqual(output.strip(),expected)

    def test_adblock_status_uses_allowlisted_procd_state(self):
        for status,expected in [('statusSuccess',True),('statusStopped',False),('statusFail',False),('statusDownloading',None),('unknown-new-version',None)]:
            payload={'adblock-fast':{'data':{'status':status,'message':'private token=sensitive','errors':[{'info':'private.example'}]}}}
            self.write_tool('ubus',"#!/bin/sh\ncat <<'EOF'\n"+json.dumps(payload)+'\nEOF\n')
            detail=json.loads(self.shell('collect_detail;cat "$STATE/detail.json"'))
            self.assertIn('adblock-fast',detail['services'])
            self.assertIs(detail['services']['adblock-fast'],expected,status)
            self.assertNotIn('sensitive',json.dumps(detail))
            self.assertNotIn('private.example',json.dumps(detail))

    def test_absent_wifi_fields_remain_absent_and_known_zero_is_preserved(self):
        config=self.state/'config';config.mkdir();salt=config/'privacy-salt';salt.write_text('e'*64+'\n');salt.chmod(0o600)
        self.env['NICX_CONFIG_DIR']=str(config)
        self.write_tool('iw','''#!/bin/sh
case "$*" in
 dev)printf 'phy#0\\n\\tInterface wlan0\\n';;
 'dev wlan0 station dump')printf 'Station aa:bb:cc:dd:ee:ff (on wlan0)\\n\\tsignal: -50 dBm\\n\\trx bytes: 0\\nStation aa:bb:cc:dd:ee:00 (on wlan0)\\n';;
esac
''')
        radio=json.loads(self.shell('collect_wifi;cat "$STATE/wifi.json"'))['wifi']['radios'][0]
        self.assertEqual(radio['signal_avg_dbm'],-50)
        self.assertEqual(radio['clients'][0]['rx_bytes'],'0')
        self.assertNotIn('tx_bytes',radio['clients'][0])
        self.assertEqual(set(radio['clients'][1]),{'client_id'})

    def test_snapshot_progress_waits_for_matching_positive_ack(self):
        self.write_tool('curl','''#!/usr/bin/env python3
import os,sys,time
from pathlib import Path
s=Path(os.environ['NICX_STATE']);(s/'started').touch();limit=time.monotonic()+5
while not (s/'release').exists() and time.monotonic()<limit:time.sleep(.01)
a=sys.argv[1:];Path(a[a.index('--output')+1]).write_text((s/'reply').read_text())
print('200',end='')
''')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        output=self.shell('''credential="$STATE/credential";endpoint=https://fixture.workers.dev
request=11111111-1111-4111-8111-111111111111
snapshot_create "$request" memory
echo '{"request_id":"11111111-1111-4111-8111-111111111111"}' > "$STATE/snapshot.pending"
echo '{}' > "$STATE/pending";echo 0 > "$STATE/pending.drops";echo '{"accepted":false}' > "$STATE/reply"
(upload_transport) & transport_job=$!
n=0;while [ ! -f "$STATE/started" ] && [ "$n" -lt 100 ];do sleep .01;n=$((n+1));done
jsonfilter -i "$STATE/snapshot-status.json" -e '@.state'
: > "$STATE/release";wait "$transport_job";finish_upload
jsonfilter -i "$STATE/snapshot-status.json" -e '@.state'
echo '{"accepted":true,"diagnostics_accepted":true,"diagnostics_request_id":"11111111-1111-4111-8111-111111111111"}' > "$STATE/reply";upload_batch
jsonfilter -i "$STATE/snapshot-status.json" -e '@.state'
# A restart/duplicate transport cannot turn a confirmed upload back into in-flight.
snapshot_mark uploading '' "$request"
jsonfilter -i "$STATE/snapshot-status.json" -e '@.state'
# An old acknowledgment must not mark another request as uploaded.
snapshot_create 22222222-2222-4222-8222-222222222222 wifi
snapshot_mark uploaded '' "$request"
jsonfilter -i "$STATE/snapshot-status.json" -e '@.state'
''')
        self.assertEqual(output.splitlines(),['uploading','retrying','uploaded','uploaded','queued'])

    def test_snapshot_requires_explicit_matching_storage_receipt(self):
        self.write_tool('curl','''#!/usr/bin/env python3
import os,sys
from pathlib import Path
s=Path(os.environ['NICX_STATE']);a=sys.argv[1:]
Path(a[a.index('--output')+1]).write_text((s/'reply').read_text());print('200',end='')
''')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        request='11111111-1111-4111-8111-111111111111'
        cases=[
            ({'accepted':True,'diagnostics_accepted':True,'diagnostics_request_id':request},'uploaded','removed'),
            ({'accepted':True,'diagnostics_accepted':False,'diagnostics_request_id':request,'diagnostics_reason':'storage_budget'},'failed','removed'),
            ({'accepted':True},'retrying','retained'),
            ({'accepted':True,'diagnostics_accepted':True,'diagnostics_request_id':'22222222-2222-4222-8222-222222222222'},'retrying','retained'),
            ({'accepted':True,'diagnostics_accepted':1,'diagnostics_request_id':request},'retrying','retained'),
        ]
        for response,expected_state,expected_pending in cases:
            (self.state/'reply').write_text(json.dumps(response))
            output=self.shell('''credential="$STATE/credential";endpoint=https://fixture.workers.dev
request=11111111-1111-4111-8111-111111111111;snapshot_create "$request" memory
echo '{"request_id":"11111111-1111-4111-8111-111111111111"}' > "$STATE/snapshot.pending"
echo '{}' > "$STATE/pending";echo 0 > "$STATE/pending.drops"
upload_batch
cat "$STATE/snapshot-status.json"
if [ -s "$STATE/pending" ];then echo retained;else echo removed;fi
''')
            lines=output.splitlines();meta=json.loads(lines[0])
            self.assertEqual(meta['state'],expected_state,response);self.assertEqual(lines[1],expected_pending,response)
            if expected_state=='failed':self.assertEqual(meta['reason'],'diagnostic_storage_budget')
            if expected_state=='retrying':self.assertEqual(meta['reason'],'diagnostic_receipt_unconfirmed')

    def test_qualcomm_local_snapshot_uses_fixed_sources_and_permissions(self):
        import re
        fixture_root=self.state/'hardware-fixture'
        fixture_root.mkdir()
        stats=fixture_root/'edma/stats';stats.mkdir(parents=True)
        for kind,target in [('edma',stats),('ppe',fixture_root)]:
            parts=re.split(r'^--- (\w+) ---\s*$',(ROOT/'tests/router/fixtures/qualcomm'/f'{kind}.txt').read_text(),flags=re.M)
            for name,body in zip(parts[1::2],parts[2::2]):
                (target/name).write_text(body)
        # Inject only the test library path, never a request-selected path.
        fixture_lib=self.state/'fixture-lib';fixture_lib.mkdir()
        for path in self.lib.iterdir():
            if path.name!='qualcomm-snapshot.sh':(fixture_lib/path.name).symlink_to(path)
        original=(self.lib/'qualcomm-snapshot.sh').read_text()
        (fixture_lib/'qualcomm-snapshot.sh').write_text(original.replace('/sys/kernel/debug/ppe',str(fixture_root)))
        self.lib=fixture_lib
        self.env['NICX_LIB']=str(fixture_lib)
        self.write_tool('uci','#!/bin/sh\necho 1\n')
        (self.state/'status.json').write_text('{"cloud_diagnostics_enabled":false}')
        rpc=self.rpc_path
        shell=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        def request(kind):
            result=subprocess.run(shell+[str(rpc),'call','snapshot'],input=json.dumps({'kind':kind})+'\n',env=self.env,text=True,capture_output=True,timeout=25)
            self.assertEqual(result.returncode,0,result.stderr)
            return json.loads(result.stdout)
        self.assertEqual(request('ppe')['error'],'cloud_diagnostics_disabled')
        self.assertFalse((self.state/'snapshot').exists())
        (self.state/'status.json').write_text('{"cloud_diagnostics_enabled":true}')
        self.assertEqual(request('../ppe')['error'],'unsupported_snapshot')
        reply=request('edma');self.assertTrue(reply['ok'],reply)
        payload=json.loads((self.state/'snapshot').read_text())
        self.assertEqual(payload['kind'],'edma')
        self.assertEqual(payload['request_id'],reply['request_id'])
        self.assertEqual(len(payload['snapshot']['sources']['tx_ring_stats']['rows']),48)
        self.assertLess(len(json.dumps(payload).encode()),16384)
        self.assertEqual(request('ppe')['error'],'snapshot_in_progress')
        (self.state/'snapshot').unlink();(self.state/'snapshot-status.json').unlink()
        (fixture_root/'parse').unlink()
        (fixture_root/'vlan_rx').write_text('X'*40000)
        reply=request('ppe');self.assertTrue(reply['ok'],reply)
        payload=json.loads((self.state/'snapshot').read_text())
        self.assertEqual(payload['kind'],'ppe')
        sources=payload['snapshot']['sources']
        self.assertEqual(sources['parse']['status'],'unavailable')
        self.assertEqual(sources['vlan_rx']['status'],'read_failed_or_oversize')
        self.assertEqual(sources['qm']['rows'][0]['index'],0)
        self.assertFalse(list(self.state.glob('qualcomm.*')))
        self.assertFalse(list(self.state.glob('qualcomm-source.*')))

    def test_rpc_snapshot_uuid_and_second_request_rejection(self):
        self.write_tool('uci','#!/bin/sh\necho 1\n')
        self.shell('echo \'{"cloud_diagnostics_enabled":true}\' > "$STATE/status.json";echo \'{"memory":{}}\' > "$STATE/detail.json"')
        rpc=self.rpc_path
        shell=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        def request():
            result=subprocess.run(shell+[str(rpc),'call','snapshot'],input='{"kind":"memory"}\n',env=self.env,text=True,capture_output=True)
            self.assertEqual(result.returncode,0,result.stderr);return json.loads(result.stdout)
        first=request();self.assertTrue(first['ok']);self.assertEqual(first['state'],'queued')
        self.assertEqual(json.loads((self.state/'snapshot').read_text())['request_id'],first['request_id'])
        self.assertEqual(json.loads((self.state/'snapshot-status.json').read_text())['request_id'],first['request_id'])
        second=request();self.assertFalse(second['ok']);self.assertEqual(second['error'],'snapshot_in_progress')
        self.assertEqual(json.loads((self.state/'snapshot').read_text())['request_id'],first['request_id'])

    def test_network_snapshot_reads_complete_cache_during_refresh(self):
        self.write_tool('uci','#!/bin/sh\necho 1\n')
        previous={'interfaces':[], 'rx_bytes_delta':None, 'tx_bytes_delta':None, 'elapsed_s':None}
        (self.state/'status.json').write_text('{"cloud_diagnostics_enabled":true}')
        (self.state/'network.json').write_text(json.dumps(previous))
        shell=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        # Pause after the collector opens its output, before awk writes it.
        # A concurrent RPC must still see the previously committed cache.
        collector=subprocess.Popen(shell+['-c','''
. "$NICX_LIB/agent.sh"
awk() {
    case "$*" in *network.awk*)
        : > "$STATE/network-refresh-started"
        while [ ! -e "$STATE/network-refresh-release" ];do sleep .01;done;;
    esac
    command awk "$@"
}
collect_network
'''],env=self.env,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        try:
            deadline=time.monotonic()+5
            while not (self.state/'network-refresh-started').exists() and time.monotonic()<deadline:
                time.sleep(.01)
            self.assertTrue((self.state/'network-refresh-started').exists(),'collector did not reach refresh barrier')
            rpc=self.rpc_path
            result=subprocess.run(shell+[str(rpc),'call','snapshot'],input='{"kind":"network"}\n',env=self.env,text=True,capture_output=True,timeout=5)
            self.assertTrue(json.loads(result.stdout)['ok'],result.stdout)
            try:
                snapshot=json.loads((self.state/'snapshot').read_text())
            except json.JSONDecodeError:
                self.fail('snapshot RPC queued incomplete JSON during network refresh')
            self.assertEqual(snapshot['snapshot'],previous)
        finally:
            (self.state/'network-refresh-release').touch()
            stdout,stderr=collector.communicate(timeout=5)
        self.assertEqual(collector.returncode,0,stderr)

    def test_rpc_snapshot_rejects_corrupt_cached_json(self):
        self.write_tool('uci','#!/bin/sh\necho 1\n')
        (self.state/'status.json').write_text('{"cloud_diagnostics_enabled":true}')
        rpc=self.rpc_path
        shell=([os.environ['NICX_BUSYBOX'],'ash'] if os.environ.get('NICX_BUSYBOX') else ['bash','--posix'])
        for cache in ('', 'null', '[]', '{"interfaces":['):
            with self.subTest(cache=cache):
                (self.state/'network.json').write_text(cache)
                result=subprocess.run(shell+[str(rpc),'call','snapshot'],input='{"kind":"network"}\n',env=self.env,text=True,capture_output=True,timeout=5)
                response=json.loads(result.stdout)
                self.assertFalse(response['ok'],'corrupt cache must not enter the upload queue')
                self.assertEqual(response['error'],'snapshot_not_yet_available')
                self.assertFalse((self.state/'snapshot').exists())
                self.assertFalse((self.state/'snapshot-status.json').exists())

    def test_snapshot_failed_discard_and_status_attachment(self):
        self.write_tool('curl', '#!/usr/bin/env python3\nimport sys\na=sys.argv[1:]\nopen(a[a.index("--output")+1],"w").write("{}")\nprint("400",end="")\n')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        output=self.shell('''credential="$STATE/credential";endpoint=https://fixture.workers.dev
request=11111111-1111-4111-8111-111111111111;snapshot_create "$request" memory
echo '{"request_id":"11111111-1111-4111-8111-111111111111"}' > "$STATE/snapshot.pending"
echo '{"samples":[{}],"logs":[]}' > "$STATE/pending";echo 0 > "$STATE/pending.drops"
upload_batch
echo '{"running":true}' > "$STATE/base";attach_snapshot_status "$STATE/base"
''')
        status=json.loads(output)
        self.assertTrue(status['running']);self.assertEqual(status['snapshot']['state'],'failed')
        self.assertEqual(status['snapshot']['reason'],'invalid_payload_discarded')
        self.assertFalse((self.state/'pending').exists())

    def test_log_import_uses_one_sequence_and_atomic_publication(self):
        self.shell(r"""
printf '%s\n' '{"severity":2,"service":"kernel","message":"critical"}' '{"severity":5,"service":"daemon","message":"notice"}' '{"severity":9}' 'not json' > "$STATE/logs/1.ready"
echo 100 > "$STATE/sequence"
import_logs
test ! -e "$STATE/logitem" && test ! -e "$STATE/logs/1.ready" || exit 41
""")
        queue=self.state/'queue'
        self.assertEqual(sorted(p.name for p in queue.iterdir()),['0000000101.c','0000000102.l'])
        self.assertEqual(json.loads((queue/'0000000101.c').read_text())['seq'],101)
        self.assertEqual(json.loads((queue/'0000000102.l').read_text())['seq'],102)
        self.assertEqual((self.state/'sequence').read_text().strip(),'102')
        self.assertEqual((self.state/'dropped').read_text().strip(),'2')

    def test_failed_log_publication_counts_drop_and_preserves_other_records(self):
        self.shell(r"""
printf '%s\n' '{"severity":2,"message":"failed"}' '{"severity":5,"message":"retained"}' > "$STATE/logs/1.ready"
mv(){ case "$1" in *.c.new)return 1;;esac;command mv "$@"; }
import_logs
test ! -e "$STATE/queue/0000000001.c.new" || exit 41
""")
        self.assertEqual([p.name for p in (self.state/'queue').iterdir()],['0000000002.l'])
        self.assertEqual((self.state/'dropped').read_text().strip(),'1')

    def test_critical_log_survives_notice_storm(self):
        (self.state/'logs').mkdir()
        data=('Wed Nov 25 10:00:00 2026 daemon.notice daemon: storm\n'*100)+ 'Wed Nov 25 10:00:01 2026 kern.crit kernel: OOM killed worker\n__NICX_TICK__\n'
        args=([os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk'])
        r=subprocess.run(args+['-v','stream=1','-v',f'spool={self.state}/logs','-v','uptime=10','-v','threshold=5','-v','budget=100','-f',str(self.lib/'logs.awk')],input=data,text=True,capture_output=True)
        self.assertEqual(r.returncode,0,r.stderr)
        rows=[json.loads(row) for p in (self.state/'logs').glob('*.ready') for row in p.read_text().splitlines()]
        self.assertTrue(any('OOM' in row['message'] for row in rows))
        self.assertLessEqual(sum(row['count'] for row in rows),100)
        self.assertEqual(rows[0]['severity'],2)

    def test_permanent_payload_failure_is_counted_and_unblocks_queue(self):
        self.write_tool('curl', '#!/usr/bin/env python3\nimport sys\na=sys.argv[1:]\nopen(a[a.index("--output")+1],"w").write("{}")\nprint("400",end="")\n')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        output=self.shell('''credential="$STATE/credential";endpoint=https://fixture.workers.dev
printf '{"samples":[{},{}],"logs":[{}]}\\n' > "$STATE/pending";echo 0 > "$STATE/pending.drops"
upload_batch
test ! -e "$STATE/pending" || exit 12
cat "$STATE/dropped"
''')
        self.assertEqual(output.strip(),'3')

    def test_log_disable_purges_staging_queue_and_pending(self):
        output=self.shell('''echo '{}' > "$STATE/queue/000000001.c";echo '{}' > "$STATE/queue/000000002.l"
echo '{}' > "$STATE/queue/000000003.s";echo '{}' > "$STATE/logs/1.ready"
echo '{"samples":[{}],"logs":[{}]}' > "$STATE/pending";echo 0 > "$STATE/pending.drops"
purge_logs
find "$STATE/queue" -type f
cat "$STATE/dropped"
test ! -s "$STATE/pending" && test ! -e "$STATE/logs/1.ready"
''')
        self.assertNotIn('.c',output);self.assertNotIn('.l',output);self.assertIn('.s',output)
        self.assertEqual(output.splitlines()[-1],'4')

    def test_cloud_diagnostic_permission_is_required_for_batch(self):
        output=self.shell('''device_id=11111111-1111-4111-8111-111111111111;boot_id=22222222-2222-4222-8222-222222222222
diagnostics_enabled=1;remote_diagnostics_enabled=0
echo '{}' > "$STATE/snapshot";echo '{}' > "$STATE/queue/000000001.s"
seal_batch;cat "$STATE/pending"
''')
        self.assertNotIn('diagnostics',json.loads(output))
        self.assertTrue((self.state/'snapshot').exists())

    def test_cleanup_waits_for_transport_descendants(self):
        self.write_tool('curl','''#!/usr/bin/env python3
import os,time
from pathlib import Path
s=Path(os.environ['NICX_STATE']);(s/'transport.pid').write_text(str(os.getpid()))
time.sleep(20)
(s/'late-writer').write_text('bad')
''')
        cred=self.state/'credential';cred.write_text('a'*64+'\nhttps://fixture.workers.dev\n11111111-1111-4111-8111-111111111111\n');cred.chmod(0o600)
        self.shell('''credential="$STATE/credential";endpoint=https://fixture.workers.dev
echo '{}' > "$STATE/pending"
(upload_transport) & upload_pid=$!
n=0;while [ ! -s "$STATE/transport.pid" ] && [ "$n" -lt 100 ];do sleep .01;n=$((n+1));done
test -s "$STATE/transport.pid" || exit 20
terminate_children
rm -f "$STATE/auth"
''')
        pid=int((self.state/'transport.pid').read_text())
        deadline = time.monotonic() + 1
        while True:
            try:
                stat = Path(f'/proc/{pid}/stat').read_text()
            except (FileNotFoundError, ProcessLookupError):
                break
            if stat.rsplit(') ', 1)[1].split()[0] == 'Z':
                break
            if time.monotonic() >= deadline:
                self.fail(f'Transport process {pid} is still alive after cleanup')
            time.sleep(.01)
        self.assertFalse((self.state/'late-writer').exists())
        self.assertFalse((self.state/'auth').exists())

    def test_cleanup_stops_root_if_process_enumeration_fails(self):
        self.shell('''sleep 20 & child=$!
awk() { return 1; }
terminate_roots "$child"
kill -0 "$child" 2>/dev/null && exit 1
:''')

    def test_critical_log_evicts_full_notice_group_map(self):
        (self.state/'logs').mkdir()
        data=''.join(f'Wed Nov 25 10:00:00 2026 daemon.notice daemon: storm{i}\n' for i in range(12))+ 'Wed Nov 25 10:00:01 2026 kern.crit kernel: OOM killed worker\n__NICX_TICK__\n'
        args=([os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk'])
        r=subprocess.run(args+['-v','stream=1','-v',f'spool={self.state}/logs','-v','uptime=10','-v','threshold=5','-v','budget=100','-f',str(self.lib/'logs.awk')],input=data,text=True,capture_output=True)
        self.assertEqual(r.returncode,0,r.stderr)
        rows=[json.loads(row) for p in (self.state/'logs').glob('*.ready') for row in p.read_text().splitlines()]
        self.assertEqual(len(rows),12)
        self.assertTrue(any('OOM' in row['message'] for row in rows))

    def test_log_reader_counts_failed_publication_without_reusing_stale_chunk(self):
        (self.state/'logs').mkdir()
        self.write_tool('mv', '#!/bin/sh\ncase "$1" in */current.tmp) if [ ! -e "'+str(self.state)+'/failed-once" ];then : > "'+str(self.state)+'/failed-once";exit 1;fi;;esac\nexec /bin/mv "$@"\n')
        data=('Wed Nov 25 10:00:00 2026 daemon.err test: first\n'*3+'__NICX_TICK__\n'+
              'Wed Nov 25 10:00:05 2026 daemon.err test: second\n'*2+'__NICX_TICK__\n')
        args=([os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk'])
        result=subprocess.run(args+['-v','stream=1','-v',f'spool={self.state}/logs','-v',f'dropfile={self.state}/log-dropped','-v','threshold=5','-f',str(self.lib/'logs.awk')],env=self.env,input=data,text=True,capture_output=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual((self.state/'log-dropped').read_text().strip(),'3')
        self.assertFalse((self.state/'logs/current.tmp').exists())
        rows=[json.loads(row) for p in (self.state/'logs').glob('*.ready') for row in p.read_text().splitlines()]
        self.assertEqual([(r['message'],r['count']) for r in rows],[('second',2)])

    def test_log_drop_counter_rename_failure_does_not_stop_reader(self):
        (self.state/'logs').mkdir()
        self.write_tool('mv', '#!/bin/sh\ncase "$1" in */log-dropped.new) if [ ! -e "'+str(self.state)+'/failed-once" ];then : > "'+str(self.state)+'/failed-once";exit 1;fi;;esac\nexec /bin/mv "$@"\n')
        data='Wed Nov 25 10:00:00 2026 daemon.err test: first\n__NICX_TICK__\nWed Nov 25 10:00:05 2026 daemon.err test: second\n__NICX_TICK__\n'
        args=([os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk'])
        result=subprocess.run(args+['-v','stream=1','-v',f'spool={self.state}/logs','-v',f'dropfile={self.state}/log-dropped','-v','threshold=5','-f',str(self.lib/'logs.awk')],env=self.env,input=data,text=True,capture_output=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertTrue((self.state/'failed-once').exists())
        self.assertTrue((self.state/'log-dropped').exists())
        rows=[json.loads(row) for p in (self.state/'logs').glob('*.ready') for row in p.read_text().splitlines()]
        self.assertEqual(sorted(r['message'] for r in rows),['first','second'])

    def test_log_stream_spool_is_bounded_and_redacted(self):
        data='Wed Nov 25 10:00:00 2026 daemon.err hostapd: peer 10.1.2.3 aa:bb:cc:dd:ee:ff failed\n'*1000+'__NICX_TICK__\n'
        (self.state/'logs').mkdir()
        r=subprocess.run(([os.environ['NICX_BUSYBOX'],'awk'] if os.environ.get('NICX_BUSYBOX') else ['awk']) + ['-v','stream=1','-v',f'spool={self.state}/logs','-v','uptime=10','-v','threshold=5','-v','budget=100','-f',str(self.lib/'logs.awk')],input=data,text=True,capture_output=True)
        self.assertEqual(r.returncode,0,r.stderr)
        paths=list((self.state/'logs').glob('*.ready'))
        self.assertEqual(len(paths),1)
        log=json.loads(paths[0].read_text());self.assertEqual(log['count'],100)
        self.assertNotIn('10.1.2.3',log['message']);self.assertNotIn('aa:bb',log['message'])
        self.assertLess(paths[0].stat().st_size,16384)

if __name__=='__main__':unittest.main()
