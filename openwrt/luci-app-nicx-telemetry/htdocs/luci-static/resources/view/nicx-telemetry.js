'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require poll';
'require uci';

var status = rpc.declare({ object: 'nicx.telemetry', method: 'status', expect: {} });
var test = rpc.declare({ object: 'nicx.telemetry', method: 'test', expect: {} });
var enroll = rpc.declare({ object: 'nicx.telemetry', method: 'enroll', params: ['endpoint', 'enrollment_token', 'name', 'protocol_version'], expect: {} });
var snapshot = rpc.declare({ object: 'nicx.telemetry', method: 'snapshot', params: ['kind'], expect: {} });
var bindV2 = rpc.declare({ object: 'nicx.telemetry', method: 'bind_v2', params: ['endpoint', 'device_id', 'token'], expect: {} });
var recoverV2 = rpc.declare({ object: 'nicx.telemetry', method: 'recover_v2', expect: {} });
var setToken = rpc.declare({ object: 'nicx.telemetry', method: 'set_token', params: ['token'], expect: {} });
var restart = rpc.declare({ object: 'nicx.telemetry', method: 'restart', expect: {} });

function actionError(error) {
    var errors = {
        diagnostics_disabled: _('Enable "Allow requested snapshots" on this page, then Save & Apply before requesting a snapshot.'),
        cloud_diagnostics_disabled: _('In dashboard Settings, enable "Permit locally enabled diagnostics", save, and wait about 30 seconds for the router to receive permission.'),
        snapshot_not_yet_available: _('Telemetry has not collected this snapshot yet. Ensure telemetry is enabled, then wait for its next collection and try again.'),
        snapshot_in_progress: _('A snapshot is already waiting or uploading. Wait for its result below before requesting another.'),
        invalid_https_origin: _('Enter the saved HTTPS Worker origin without a path or trailing slash.'),
        credentials_rejected: _('Uploads paused: verify the router credential and endpoint, then restart telemetry. Collection continues within the RAM budget.'),
        isolated_payload_discarded: _('A permanently rejected observation was discarded after server-confirmed noncommit. Usage may be incomplete.'),
        isolated_payload_requires_review: _('An isolated upload needs review. Its data is retained; no unsafe automatic deletion.'),
        permanent_or_incompatible_payload: _('Upload rejected; attempting safe batch recovery.'),
        invalid_acknowledgment: _('Server acknowledgment did not match the pending upload.'),
        rate_limited: _('Server rate or storage limit reached; retrying with backoff.'),
        transport_failed: _('Upload transport failed; retrying without changing the pending body.'),
        v2_use_dashboard_diagnostics: _('For V2, request snapshots from the dashboard after enabling local consent.'),
        v2_binding_recovery_required: _('The verified credential was saved but configuration was not committed. Use Recover saved V2 binding; do not create another device.'),
        v2_binding_unavailable: _('No usable saved V2 binding. Rotate the selected device token in the dashboard and use Bind existing V2 device.'),
        v2_binding_verification_failed: _('V2 credential verification failed. Check the origin, device ID and replacement token. Nothing was changed.'),
        local_log_consent_changed: _('Private log upload was stopped after saved logging consent changed.'),
        local_diagnostic_consent_changed: _('Private diagnostic upload was stopped after local consent changed.'),
        registration_daily_quota: _('Daily registration allowance reached. Existing identities remain retryable; wait for the next UTC day.'),
        registration_identity_quota: _('Lifetime registration ceiling reached. Preserve the existing history and seek owner recovery.'),
        registration_storage_unavailable: _('New registration is paused until storage health is refreshed.'),
        registration_storage_limit: _('New registration is paused by the storage hard limit.'),
        invalid_enrollment_token: _('Paste a valid one-use enrollment token from the dashboard.'),
        enrollment_failed: _('Enrollment was not confirmed. For V2, retry with the same unexpired code and endpoint before creating a new code. Check the connection; if the code expired or the router rebooted, use the dashboard to recover the device credential.'),
        enrollment_stop_failed: _('The router could not stop telemetry safely. Check the running status and use a fresh enrollment token to try again.'),
        v2_enrollment_config_write_failed: _('V2 enrollment could not be saved. Retry the same unexpired enrollment code and Worker origin. If expired, rotate the existing device credential in the dashboard and bind that device.'),
        v2_binding_config_write_failed: _('V2 binding could not be saved. Retry binding the same device and credential.'),
        enrollment_config_write_failed: _('The router could not save the new enrollment settings. The previous enrollment was kept. Use a fresh token to try again.'),
        enrollment_credential_write_failed: _('The router could not store the new enrollment credential. Use a fresh enrollment token to try again.'),
        enrollment_rollback_failed: _('The router could not restore its previous enrollment. Re-enroll with a fresh token before restarting telemetry.'),
        credential_operation_in_progress: _('Another credential action is running. Wait for it to finish before trying again.'),
        credential_write_failed: _('The router could not save this credential. The previous credential was kept.'),
        invalid_device_credential: _('The credential format is invalid. Paste the complete credential returned by dashboard rotation.'),
        restart_failed: _('Telemetry could not restart. Check the saved configuration and the running status above.'),
        telemetry_stopped: _('Telemetry stopped before an acknowledgment. Start it again to retry this request.'),
        request_unconfirmed: _('The router did not confirm this action. Check the connection and status before trying again.'),
        authentication_rejected: _('Credentials were rejected. Replace the rotated credential; this snapshot will retry.'),
        credentials_unavailable: _('The device credential is missing or has unsafe permissions. Repair it before retrying.'),
        upload_failed: _('The upload connection failed. Waiting for the scheduled retry.'),
        server_rate_limited: _('The server requested a pause. Waiting for the scheduled retry.'),
        diagnostic_receipt_unconfirmed: _('The server has not confirmed that this snapshot was stored. Waiting to retry.'),
        diagnostic_storage_budget: _('The server storage budget prevented saving this snapshot. Free space or adjust retention, then request a fresh snapshot.'),
        diagnostic_storage_rejected: _('The server did not store this snapshot. Check its storage settings before requesting another.'),
        not_accepted: _('The server has not accepted the snapshot. Waiting to retry.'),
        invalid_response: _('The server response could not be verified. Waiting to retry.'),
        invalid_payload_discarded: _('The server rejected this batch and it was discarded. Request a fresh snapshot after correcting the problem.'),
        privacy_policy_changed: _('This batch was discarded because the local privacy or logging policy changed.'),
        snapshot_interrupted: _('Snapshot preparation was interrupted. Request a fresh snapshot.')
    };
    if(typeof error==='string' && error.indexOf('connection_or_authentication_failed_')===0)return _('Connection test failed. Check the saved Worker origin, DNS, clock and device credential, then try again.');
    return errors[error] || error || _('No response');
}
function notify(result, success) {
    ui.addNotification(null, E('p', {}, result.ok ? success : _('Could not complete the action: ') + actionError(result.error)), result.ok ? 'info' : 'error');
}
function setActionFeedback(nodes, text, state) {
    (Array.isArray(nodes) ? nodes : [nodes]).forEach(function(node) {
        if (!node) return;
        node.textContent = text;
        node.dataset.state = state;
    });
}
function runAction(button, feedback, operation, pending, success) {
    if (button.disabled) return Promise.resolve({ok:false, ignored:true});
    button.disabled = true;
    button.classList.add('spinning');
    button.setAttribute('aria-busy', 'true');
    setActionFeedback(feedback, pending || _('Working…'), 'pending');
    return Promise.resolve().then(operation).then(function(result) {
        result = result || {ok:false, error:'request_unconfirmed'};
        var text = result.ok ? (typeof success === 'function' ? success(result) : success) : actionError(result.error);
        setActionFeedback(feedback, text, result.ok ? 'success' : 'error');
        return result;
    }).catch(function() {
        setActionFeedback(feedback, actionError('request_unconfirmed'), 'error');
        return {ok:false, error:'request_unconfirmed'};
    }).finally(function() {
        button.disabled = false;
        button.classList.remove('spinning');
        button.removeAttribute('aria-busy');
    });
}
function acceptSnapshotStatus(current, incoming, ownPending) {
    if(!incoming || !incoming.request_id)return false;
    if(!current || !current.request_id)return true;
    if(current.boot_id && incoming.boot_id && current.boot_id!==incoming.boot_id)return true;
    var currentTime=Number(current.requested_uptime_s), incomingTime=Number(incoming.requested_uptime_s);
    var hasTimes=Number.isFinite(currentTime) && Number.isFinite(incomingTime);
    if(hasTimes && incomingTime<currentTime)return false;
    if(current.request_id===incoming.request_id){
        if(['uploaded','failed'].indexOf(current.state)>=0 && ['queued','uploading','retrying'].indexOf(incoming.state)>=0)return false;
        if(Number(incoming.updated_uptime_s)<Number(current.updated_uptime_s))return false;
        return true;
    }
    // A newer server request proves the previous slot was released. Older polling
    // must not overwrite a just-confirmed local request before status catches up.
    return !ownPending || (hasTimes && incomingTime>currentTime);
}
function statusFields(s) {
    s = s || {};
    function known(v, suffix) { return v == null || v === '' ? '—' : String(v) + (suffix || ''); }
    function kib(v) { return typeof v === 'number' && v >= 0 ? Math.ceil(v / 1024) + ' KiB' : '—'; }
    if (s.protocol_version === 2) return {
        state: s.running ? _('Running · V2') : _('Stopped · V2'),
        queue: kib(s.queue_bytes) + ' / ' + kib(s.queue_limit_bytes),
        stateBudget: kib(s.state_bytes) + ' / ' + kib(s.state_limit_bytes),
        queueMaintenance: '—', scopeDiscard: '—', uploads: '—', drops: known(s.dropped_samples) + ' / —', skipped: known(s.skipped_slots), rejected: known(s.server_rejected_count),
        cadence: _('Independent stream schedules'), memory: '—', cpu: '—',
        serviceCpu: '—', serviceMemory: '—', serviceAge: '—', serviceCoverage: _('Not measured here'),
        clock: '—', pressure: _('See stream schedules and queue usage'),
        connection: s.last_error ? _('Last upload issue: ') + actionError(s.last_error) :
            s.last_ack_uptime_ms > 0 ? _('Acknowledgment at router uptime ') + Math.floor(s.last_ack_uptime_ms / 1000) + ' s' : _('No acknowledgment yet')
    };
    var discard = s.scope_discard;
    return {
        stateBudget: '—', skipped: '—', rejected: '—',
        state: s.running ? _('Running') : s.enrolled ? _('Stopped') : _('Not enrolled'),
        queue: kib(s.queue_bytes) + ' / ' + kib(s.queue_limit_bytes),
        uploads: known(s.successful_uploads) + ' / ' + known(s.failed_uploads),
        drops: known(s.dropped_items) + ' / ' + known(s.dropped_logs),
        queueMaintenance: s.queue_maintenance_failed == null ? '—' : s.queue_maintenance_failed ? _('Admission paused; retrying queue maintenance') : _('Normal'),
        scopeDiscard: discard ? [discard.queue_records,discard.pending_batch,discard.log_spool_files,discard.diagnostic_state].map(function(v){return known(v);}).join(' / ') : '—',
        cadence: known(s.effective_sample_interval, ' s') + ' / ' + known(s.effective_upload_interval, ' s'),
        memory: known(s.parent_rss_kb, ' KiB') + ' / ' + known(s.parent_peak_rss_kb, ' KiB'),
        serviceCpu: typeof s.service_cpu_pct === 'number' ? s.service_cpu_pct.toFixed(2) + '%' : '—',
        serviceMemory: s.service_memory_state === 'active' ? kib(s.service_memory_bytes) : '—',
        serviceAge: known(s.service_usage_age_s, ' s'),
        serviceCoverage: s.service_memory_state === 'active' ? _('Observed instances accounted') : s.service_memory_state === 'partial' ? _('Partial coverage') : s.service_memory_state === 'inactive' ? _('Controller inactive') : _('Not verified'),
        cpu: typeof s.parent_cpu_pct === 'number' ? s.parent_cpu_pct.toFixed(2) + '%' : '—',
        clock: !s.running ? '—' : s.clock_synced ? _('Synchronized') : _('Unverified'),
        pressure: !s.running ? '—' : s.adaptive_sampling ? _('Reduced collection: %s').format(s.pressure_reason || _('system pressure')) : _('Normal collection'),
        connection: !s.running && s.legacy_snapshot_lock ? _('Legacy snapshot lock is still present. Wait for an active snapshot to finish; if abandoned, arrange an approved reboot to clear volatile state.') : !s.running ? _('Start telemetry to upload observations.') : s.last_error ? _('Last upload issue: ') + actionError(s.last_error) : s.pending ? _('Waiting for server acknowledgment') : _('No current upload error reported')
    };
}
function makeStatusPanel(initial) {
    var labels = {
        state: _('Agent state'), queue: _('RAM queue / limit'), stateBudget: _('V2 state allocation / target'), skipped: _('Skipped slots'), rejected: _('Server-rejected observations'), uploads: _('Successful / failed uploads'),
        drops: _('Dropped items / log occurrences'), queueMaintenance: _('Queue maintenance'), scopeDiscard: _('Last scope discard: queue records / pending batch / log files / diagnostic state'), cadence: _('Sample / upload cadence'),
        memory: _('Parent RSS / peak'), cpu: _('Parent CPU share'), serviceCpu: _('Service CPU share'), serviceMemory: _('Charged service RAM'), serviceCoverage: _('Service RAM coverage'), serviceAge: _('Service observation age'), clock: _('Router clock'),
        pressure: _('Adaptive sampling'), connection: _('Upload state')
    };
    var fields = statusFields(initial), cells = {};
    var panel = E('dl', {'class':'nicx-status-grid'}, Object.keys(labels).map(function(key) {
        cells[key] = E('dd', {}, fields[key]);
        return E('div', {'class':'nicx-status-cell'}, [E('dt', {}, labels[key]), cells[key]]);
    }));
    var announcement = E('p', {'class':'nicx-status-message', 'role':'status','aria-live':'polite'}, fields.state + ' · ' + fields.connection);
    return {
        node: E('section', {'class':'cbi-section nicx-section'}, [
            E('h3', {}, _('Agent health')), panel, announcement,
            E('p', {'class':'cbi-value-description'}, _('Parent CPU and RSS exclude curl and collector children. Native service counters include descendants charged to the verified cgroup; complete memory accounting requires an active controller. Measurements update at different intervals.'))
        ]),
        update: function(result) {
            var next = statusFields(result);
            Object.keys(cells).forEach(function(key) {
                if (next[key] !== fields[key]) cells[key].textContent = next[key];
            });
            var message = next.state + ' · ' + next.connection;
            if (announcement.textContent !== message) announcement.textContent = message;
            fields = next;
        },
        unavailable: function() {
            announcement.textContent = _('Status refresh failed. The values above are from the last successful read.');
        }
    };
}

// Estimate planned work, not actual requests or bytes. Distinct deadlines
// coalesce across streams and the independent 60-second heartbeat.
function scheduleInteger(value,min,max,fallback) {
    if(value==null||value==='')return fallback;
    var raw=String(value),n=Number(raw);
    return /^(0|[1-9][0-9]*)$/.test(raw)&&Number.isInteger(n)&&n>=min&&n<=max?n:NaN;
}
function previewV2Cadence(rows,getValue) {
    var due=new Set(),attempts=0,enabled=0,invalid=[];
    for(var h=60;h<=86400;h+=60)due.add(h);
    rows.forEach(function(row){
        var key='v2_'+row[0]+'_';
        if(getValue(key+'enabled')==='0')return;
        var sample=scheduleInteger(getValue(key+'sample'),row[3],row[4],row[1]),pub=scheduleInteger(getValue(key+'publish'),15,3600,row[2]),points=scheduleInteger(getValue(key+'points'),0,720,0);
        if(!Number.isInteger(sample)||sample<row[3]||sample>row[4]||
           !Number.isInteger(pub)||pub<15||pub>3600||!Number.isInteger(points)||points<0||points>720||
           (points>0&&(pub<points*row[3]||pub>points*row[4]))){invalid.push(row[0]);return;}
        enabled++;
        attempts+=86400*(points>0?points/pub:1/sample);
        for(var t=pub;t<=86400;t+=pub)due.add(t);
    });
    return {enabled:enabled,attempts:Math.ceil(attempts),deadlines:due.size,invalid:invalid};
}

return view.extend({
    load: function() { return Promise.all([uci.load('nicx-telemetry'), status()]); },
    render: function(data) {
        var m = new form.Map('nicx-telemetry', _('Router telemetry'), _('Private router health, traffic totals and redacted system logs are sent over verified HTTPS. Queues stay in RAM and disappear on reboot. Router networking continues independently.'));
        var s = m.section(form.NamedSection, 'main', 'telemetry', _('Collection settings'));
        s.tab('connection', _('Connection'));
        s.tab('cadence', _('Collection'));
        s.tab('privacy', _('Privacy & diagnostics'));
        s.tab('probes', _('Reachability'));
        var o = s.taboption('connection', form.Flag, 'enabled', _('Enable telemetry')); o.rmempty = false;
        o = s.taboption('connection', form.Value, 'endpoint', _('Worker HTTPS origin'), _('For example https://router.example.workers.dev. No path, query string or trailing slash.'));
        o.placeholder = 'https://router.example.workers.dev';
        o.validate = function(section, value) {
            if (!value) return true;
            return /^https:\/\/[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z][a-zA-Z0-9.-]*$/.test(value) && value.indexOf('..') < 0 ? true : _('Enter an HTTPS origin with a public domain name.');
        };
        o = s.taboption('cadence', form.Flag, 'adaptive_sampling', _('Reduce collection under sustained pressure'), _('Slows collection when CPU, memory or buffer pressure persists; restores normal intervals after recovery.'));o.rmempty = false;
        o = s.taboption('connection', form.Value, 'device_id', _('Device ID')); o.readonly = true;
        o = s.taboption('connection', form.Value, 'protocol_version', _('Enrolled protocol'));o.readonly=true;o.default='1';
        s.tab('v2cadence', _('V2 stream schedules'));
        // All 17 registry rows: empty values use the compiled balanced defaults.
        // A positive point count selects count mode; zero selects interval mode.
        var scheduleRows = [
          ['cpu',10,60,5,300],['memory',10,60,5,300],['traffic',10,60,5,300],
          ['pressure',30,60,15,900],['temperature',30,60,10,900],['connectivity',30,60,15,900],
          ['wifi',30,120,30,900],['sqm',15,60,15,900],['cake_tins',60,120,60,900],
          ['process_cpu',30,60,30,1800],['process_memory',120,120,60,1800],['conntrack',30,60,15,900],
          ['routing',60,120,60,900],['services',60,120,60,1800],['hardware',300,300,120,3600],
          ['filesystem',300,300,60,3600],['agent_health',60,120,30,900]
        ];
        scheduleRows.forEach(function(row){
            var key='v2_'+row[0]+'_', label=row[0].replace(/_/g,' ');
            var enabled=s.taboption('v2cadence',form.Flag,key+'enabled',label+' — '+_('enabled'));
            enabled.default='1';enabled.rmempty=false;
            var sample=s.taboption('v2cadence',form.Value,key+'sample',label+' — '+_('sample seconds'));
            sample.datatype='range(%s,%s)'.format(row[3],row[4]);sample.placeholder=String(row[1]);sample.validate=function(section,value){return Number.isInteger(scheduleInteger(value,row[3],row[4],row[1]))?true:_('Enter a whole number without leading zeros.');};
            var publish=s.taboption('v2cadence',form.Value,key+'publish',label+' — '+_('publish seconds'));
            publish.datatype='range(15,3600)';publish.placeholder=String(row[2]);publish.validate=function(section,value){return Number.isInteger(scheduleInteger(value,15,3600,row[2]))?true:_('Enter a whole number without leading zeros.');};
            var points=s.taboption('v2cadence',form.Value,key+'points',label+' — '+_('points per window (0 = interval)'));
            points.datatype='range(0,720)';points.placeholder='0';
            points.validate=function(section,value){
                if(!value||value==='0')return true;
                var seconds=scheduleInteger(publish.formvalue(section),15,3600,row[2]),n=scheduleInteger(value,0,720,0);
                return Number.isInteger(n)&&n>0&&n<=720&&seconds>=n*row[3]&&seconds<=n*row[4] ? true : _('Point count is outside the supported interval range.');
            };
            [enabled,sample,publish,points].forEach(function(opt){opt.depends('protocol_version','2');});
        });
        [['sample_interval', _('System samples (seconds)'), 5, 300],
         ['upload_interval', _('Uploads (seconds)'), 15, 900],
         ['wifi_interval', _('Wi-Fi detail (seconds)'), 15, 900],
         ['process_interval', _('Process memory (seconds)'), 30, 1800],
         ['detail_interval', _('Extended detail (seconds)'), 60, 3600],
         ['buffer_kb', _('Maximum RAM buffer (KiB)'), 1024, 2048]].forEach(function(item) {
            var opt = s.taboption('cadence', form.Value, item[0], item[1]); opt.datatype = 'range(%s,%s)'.format(item[2], item[3]); opt.rmempty = false;
        });
        o = s.taboption('privacy', form.Flag, 'logs_enabled', _('Export redacted system logs'));o.rmempty = false;
        o = s.taboption('privacy', form.ListValue, 'log_severity', _('Log threshold'));o.depends('logs_enabled','1');
        [['0',_('Emergency')],['1',_('Alert')],['2',_('Critical')],['3',_('Error')],['4',_('Warning')],['5',_('Notice')],['6',_('Information')],['7',_('Debug')]].forEach(function(item) {o.value(item[0],item[1]);});
        o = s.taboption('privacy', form.Flag, 'privacy_addresses', _('Include addresses in log messages'), _('Off by default. Wi-Fi client IDs remain salted hashes. DNS queries, URLs and credential-bearing messages are always suppressed.'));o.rmempty = false;
        o = s.taboption('privacy', form.Flag, 'diagnostics_enabled', _('Allow requested snapshots'), _('Requires permission here and in the dashboard. Cached summaries, installed packages or explicit Qualcomm read-only hardware snapshots. No arbitrary files, commands or debugfs changes.'));o.rmempty = false;
        o = s.taboption('privacy', form.Flag, 'v2_remote_diagnostics', _('Allow V2 dashboard diagnostic requests'), _('Requires Allow requested snapshots above; only fixed read-only snapshot types.'));o.default='0';o.depends('protocol_version','2');
        o = s.taboption('probes', form.Flag, 'probes_enabled', _('Optional internet reachability checks'), _('Two bounded IPv4/IPv6 and gateway pings plus a fixed DNS lookup every 30 seconds. ICMP filtering can look like packet loss.'));o.rmempty = false;
        o = s.taboption('probes', form.Value, 'probe_ipv4', _('IPv4 probe address'));o.datatype = 'ip4addr';o.depends('probes_enabled','1');
        o = s.taboption('probes', form.Value, 'probe_ipv6', _('IPv6 probe address'));o.datatype = 'ip6addr';o.depends('probes_enabled','1');
        o = s.taboption('privacy', form.Flag, 'adguard_stats_enabled', _('Export AdGuard Home aggregate statistics'), _('Optional numeric one-hour DNS statistics only, no domains or client addresses. Local HTTP loopback listener required. If protected, configure a root-only adguard.netrc file using SSH; do not disable authentication.'));o.rmempty = false;o.default = '0';
        o = s.taboption('privacy', form.Value, 'adguard_stats_port', _('AdGuard Home local HTTP port'));o.datatype = 'range(1,65535)';o.default = '3000';o.depends('adguard_stats_enabled','1');


        var previewFeedback=E('p',{'class':'cbi-value-description','role':'status','aria-live':'polite'},_('Estimate planned V2 work using current form values.'));
        var previewButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            var preview=previewV2Cadence(scheduleRows,function(key){
                var options=m.lookupOption(key,'main');
                if(options&&options[0]&&typeof options[0].formvalue==='function'){
                    var value=options[0].formvalue('main');
                    if(value!=null)return String(value);
                }
                return uci.get('nicx-telemetry','main',key);
            });
            previewFeedback.textContent=preview.invalid.length?
                _('Correct invalid schedules: ')+preview.invalid.join(', '):
                _('%s enabled streams; approximately %s planned observations/day; %s distinct publication or heartbeat deadlines/day. Actual uploads may differ due to coalescing, retries, splits, skips and pressure.').format(preview.enabled,preview.attempts,preview.deadlines);
        }},_('Preview V2 schedule workload'));
        var schedulePreview=E('section',{'class':'cbi-section nicx-section'},[
            E('h3',{},_('V2 schedule estimate')),previewButton,previewFeedback
        ]);

        var health = makeStatusPanel(data[1]);
        function feedbackNode() { return E('p', {'class':'cbi-value-description', 'role':'status', 'aria-live':'polite'}, ''); }
        function actionRow(label, operation, pending, success) {
            var feedback = feedbackNode();
            var button = E('button', {'type':'button', 'class':'cbi-button cbi-button-action', 'click':function() {
                return runAction(button, feedback, operation, pending, success);
            }}, label);
            return {button:button, feedback:feedback, row:E('div', {'class':'nicx-action'}, [button,feedback])};
        }
        var enrollFeedback = feedbackNode();
        var enrollButton = E('button', {'type':'button','class':'cbi-button cbi-button-action','click':function() {
            var endpointInput = E('input', {'class':'cbi-input-text','type':'url','value':uci.get('nicx-telemetry','main','endpoint') || '', 'aria-label':_('Worker HTTPS origin')});
            var nameInput = E('input', {'class':'cbi-input-text','type':'text','value':'','maxlength':'64','placeholder':'Home router','aria-label':_('Device name')});
            var tokenInput = E('input', {'class':'cbi-input-text','type':'password','autocomplete':'off','maxlength':'128','aria-label':_('One-use enrollment token')});
            var protocolInput = E('select', {'class':'cbi-input-select','value':'1','aria-label':_('Telemetry protocol')},[
                E('option',{'value':'1'},_('V1 stable')),E('option',{'value':'2'},_('V2 experimental'))
            ]);
            var modalFeedback = feedbackNode();
            var cancel = E('button', {'type':'button','class':'cbi-button','click':function() {
                tokenInput.value='';ui.hideModal();setActionFeedback(enrollFeedback,_('Enrollment cancelled.'),'cancelled');
            }},_('Cancel'));
            var submit = E('button', {'type':'button','class':'cbi-button cbi-button-positive','click':function() {
                var submittedOrigin = endpointInput.value, submittedName = nameInput.value, submittedProtocol=Number(protocolInput.value||1);
                if (!submittedName.trim()) {
                    setActionFeedback(modalFeedback,_('Enter a device name before enrolling.'),'error');
                    if (nameInput.focus) nameInput.focus();
                    return Promise.resolve();
                }
                var token = tokenInput.value;tokenInput.value='';cancel.disabled=true;enrollButton.disabled=true;
                return runAction(submit,[modalFeedback,enrollFeedback],function() {
                    return enroll(submittedOrigin,token,submittedName,submittedProtocol).finally(function(){token='';});
                },_('Enrolling router…'),function(result) {
                    return result.restart_required ? _('Enrollment saved. Restart telemetry to use the new device ID.') : (result.restarted ? _('Router enrolled; telemetry restarted with the new device ID.') : _('Router enrolled. Enable telemetry and Save & Apply to start.'));
                }).then(function(result) {
                    if(result.ok) {
                        uci.set('nicx-telemetry','main','endpoint',submittedOrigin);
                        uci.set('nicx-telemetry','main','device_id',result.device_id);
                        uci.set('nicx-telemetry','main','protocol_version',String(submittedProtocol));
                        ['endpoint','device_id','protocol_version'].forEach(function(key) {
                            var option=m.lookupOption(key,'main')[0];
                            var widget=option && option.getUIElement('main');
                            if(widget)widget.setValue(key==='endpoint'?submittedOrigin:key==='device_id'?result.device_id:String(submittedProtocol));
                        });
                        updateDiagnosticProtocol(String(submittedProtocol));
                        ui.hideModal();
                    }
                }).finally(function(){cancel.disabled=false;enrollButton.disabled=false;});
            }},_('Enroll'));
            ui.showModal(_('Connect this router'),[
                E('p',{},_('Create a short-lived enrollment token in the dashboard. The device credential is stored privately and never displayed.')),
                E('label',{},[_('Telemetry protocol'),protocolInput]),E('label',{},[_('Worker origin'),endpointInput]),E('label',{},[_('Device name'),nameInput]),E('label',{},[_('One-use token'),tokenInput]),
                modalFeedback,E('div',{'class':'right'},[cancel,submit])
            ]);
        }},_('Enroll router'));
        var testAction=actionRow(_('Test connection'),test,_('Testing saved HTTPS connection and credentials…'),_('Connection verified: HTTPS and device authentication succeeded.'));
        var restartAction=actionRow(_('Restart telemetry'),restart,_('Restarting telemetry using saved settings…'),_('Restart completed. The status above will confirm whether telemetry is running.'));
        var tokenFeedback=feedbackNode();
        var tokenButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            var tokenInput=E('input',{'type':'password','autocomplete':'off','maxlength':'128','class':'cbi-input-text','aria-label':_('New device credential')});
            var modalFeedback=feedbackNode();
            var cancel=E('button',{'type':'button','class':'cbi-button','click':function(){tokenInput.value='';ui.hideModal();setActionFeedback(tokenFeedback,_('Credential replacement cancelled.'),'cancelled');}},_('Cancel'));
            var submit=E('button',{'type':'button','class':'cbi-button cbi-button-positive','click':function(){
                var token=tokenInput.value;tokenInput.value='';cancel.disabled=true;tokenButton.disabled=true;
                return runAction(submit,[modalFeedback,tokenFeedback],function(){return setToken(token).finally(function(){token='';});},_('Saving the new credential…'),function(result){return result.restart_required?_('Credential saved; restart telemetry.'):_('Credential saved. Check the running status and connection.');})
                    .then(function(result){if(result.ok)ui.hideModal();})
                    .finally(function(){cancel.disabled=false;tokenButton.disabled=false;});
            }},_('Replace credential'));
            ui.showModal(_('Replace device credential'),[E('p',{},_('Paste the credential returned by dashboard rotation. The router ID is kept.')),tokenInput,modalFeedback,E('div',{'class':'right'},[cancel,submit])]);
        }},_('Replace rotated credential'));
        function applyV2Binding(result) {
            if (!result.ok) return;
            ['endpoint','device_id','protocol_version'].forEach(function(key) {
                var value=key==='protocol_version'?'2':result[key];
                uci.set('nicx-telemetry','main',key,value);
                var option=m.lookupOption(key,'main')[0];
                var widget=option && option.getUIElement('main');
                if(widget)widget.setValue(value);
            });
            updateDiagnosticProtocol('2');
        }
        var bindFeedback=feedbackNode();
        var bindButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            var origin=E('input',{'class':'cbi-input-text','type':'url','value':uci.get('nicx-telemetry','main','endpoint')||'','aria-label':_('Existing device Worker origin')});
            var device=E('input',{'class':'cbi-input-text','type':'text','maxlength':'36','aria-label':_('Existing device ID')});
            var secret=E('input',{'class':'cbi-input-text','type':'password','autocomplete':'off','maxlength':'68','aria-label':_('Replacement V2 token')});
            var feedback=feedbackNode();
            var cancel=E('button',{'type':'button','class':'cbi-button','click':function(){secret.value='';ui.hideModal();}},_('Cancel'));
            var submit=E('button',{'type':'button','class':'cbi-button cbi-button-positive','click':function(){
                var token=secret.value;secret.value='';cancel.disabled=true;bindButton.disabled=true;
                return runAction(submit,[feedback,bindFeedback],function(){return bindV2(origin.value,device.value,token).finally(function(){token='';});},_('Verifying and binding existing device…'),function(result){return result.restart_required?_('Binding saved; restart telemetry.'):_('Existing device binding saved.');})
                  .then(function(result){if(result.ok){applyV2Binding(result);ui.hideModal();}})
                  .finally(function(){cancel.disabled=false;bindButton.disabled=false;});
            }},_('Verify and bind'));
            ui.showModal(_('Bind existing V2 device'),[E('p',{},_('Rotate the selected device token in the dashboard first. This keeps its existing cloud identity and history; no new cloud device is created.')),E('label',{},[_('Worker origin'),origin]),E('label',{},[_('Device ID'),device]),E('label',{},[_('Replacement token'),secret]),feedback,E('div',{'class':'right'},[cancel,submit])]);
        }},_('Bind existing V2 device'));
        var recoveryFeedback=feedbackNode();
        var recoveryButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            return runAction(recoveryButton,[recoveryFeedback],recoverV2,_('Verifying saved V2 credential and recovering configuration…'),function(result){return result.restart_required?_('Binding recovered; restart telemetry.'):_('Saved V2 binding recovered.');}).then(applyV2Binding);
        }},_('Recover saved V2 binding'));
        var snapshotNode=feedbackNode();
        snapshotNode.textContent=_('No snapshot requested in this session.');
        var snapshotBoot=null, snapshotBusy=false, ownSnapshotActive=false, latestSnapshot=null, snapshotButtons=[], snapshotFeedback={};
        function syncSnapshotButtons(){snapshotButtons.forEach(function(button){button.disabled=snapshotBusy;});}
        function showSnapshot(meta){
            if(!acceptSnapshotStatus(latestSnapshot,meta,ownSnapshotActive))return;
            if(latestSnapshot && latestSnapshot.request_id!==meta.request_id)ownSnapshotActive=false;
            latestSnapshot=meta;
            snapshotBusy=['queued','uploading','retrying'].indexOf(meta.state)>=0;
            if(!snapshotBusy)ownSnapshotActive=false;
            var messages={queued:_('Queued locally; waiting for the next upload.'),uploading:_('Uploading snapshot…'),retrying:_('Waiting to retry: ')+actionError(meta.reason),uploaded:_('Uploaded and accepted by the server.'),failed:_('Snapshot failed: ')+actionError(meta.reason)};
            var text=(meta.kind || _('Snapshot'))+': '+(messages[meta.state] || _('Waiting for status.'));
            snapshotNode.title=meta.request_id;
            setActionFeedback(snapshotNode,text,meta.state);
            if(snapshotFeedback[meta.kind])setActionFeedback(snapshotFeedback[meta.kind],text,meta.state);
            syncSnapshotButtons();
        }
        function showSnapshotStatus(result){
            if(result.boot_id && result.boot_id!==snapshotBoot){
                if(snapshotBoot){
                    latestSnapshot=null;ownSnapshotActive=false;snapshotBusy=false;
                    snapshotNode.title='';
                    setActionFeedback(snapshotNode,_('No snapshot requested since the router restarted.'),'');
                    Object.keys(snapshotFeedback).forEach(function(kind){setActionFeedback(snapshotFeedback[kind],'','');});
                    syncSnapshotButtons();
                }
                snapshotBoot=result.boot_id;
            }
            showSnapshot(result.snapshot);
        }
        var snapshots=E('div',{'class':'nicx-action-grid'},['memory','network','wifi','packages','edma','ppe'].map(function(kind){
            var names={memory:_('Memory'),network:_('Interfaces'),wifi:_('Wi-Fi'),packages:_('Installed packages'),edma:_('Qualcomm EDMA'),ppe:_('Qualcomm PPE')};
            var feedback=feedbackNode();snapshotFeedback[kind]=feedback;
            var button=E('button',{'type':'button','class':'cbi-button','click':function(){
                if(snapshotBusy)return;
                var requestBoot=snapshotBoot;
                return runAction(button,feedback,function(){
                    snapshotBusy=true;syncSnapshotButtons();
                    return snapshot(kind);
                },_('Requesting snapshot…'),_('Queued locally. Waiting for the upload result below.')).then(function(result){
                    if(result.ignored)return;
                    if(result.ok){
                        if(snapshotBoot && result.boot_id && snapshotBoot!==result.boot_id)return;
                        ownSnapshotActive=true;showSnapshot(result);
                    }
                    else if(requestBoot===snapshotBoot){ownSnapshotActive=false;snapshotBusy=result.error==='snapshot_in_progress';}
                }).finally(syncSnapshotButtons);
            }},_('Snapshot: ')+names[kind]);
            snapshotButtons.push(button);return E('div',{'class':'nicx-action'},[button,feedback]);
        }));
        showSnapshotStatus(data[1]);
        // Poll only while visible; the ordinary view needs at most one read per
        // ten seconds. Active snapshot requests retain five-second feedback.
        var idlePolls=0;
        poll.add(function(){
            if (typeof document !== 'undefined' && document.hidden) return Promise.resolve();
            if (!snapshotBusy && ++idlePolls % 2 !== 0) return Promise.resolve();
            return status().then(function(result){health.update(result);updateDiagnosticProtocol(result.protocol_version||uci.get('nicx-telemetry','main','protocol_version')||'1');showSnapshotStatus(result);}).catch(function(){health.unavailable();});
        },5);
        var controls=E('section',{'class':'cbi-section nicx-section'},[
            E('h3',{},_('Connect and manage')),
            E('p',{'class':'cbi-value-description'},_('Enroll using a code from the web dashboard, then test the saved connection. Credentials are never shown here.')),
            E('div',{'class':'nicx-action-grid'},[
                E('div',{'class':'nicx-action'},[enrollButton,enrollFeedback]),testAction.row,restartAction.row,
                E('div',{'class':'nicx-action'},[tokenButton,tokenFeedback]),E('div',{'class':'nicx-action'},[bindButton,bindFeedback]),E('div',{'class':'nicx-action'},[recoveryButton,recoveryFeedback])
            ]),
            E('p',{'class':'cbi-value-description'},_('Save & Apply settings before restarting. Test connection verifies the saved HTTPS origin and device credential, not ISP speed.'))
        ]);
        var localDiagnostic=E('div',{},[
            E('p',{'class':'cbi-value-description'},_('Request a bounded local snapshot. Its final state appears here after cloud acknowledgment. Local and dashboard permission are required.')),
            snapshots,snapshotNode
        ]);
        var cloudDiagnostic=E('p',{'class':'cbi-value-description'},_('For V2, enable Allow requested snapshots and Allow V2 dashboard diagnostic requests in Privacy & diagnostics, Save & Apply, restart telemetry, and request a snapshot from the dashboard Diagnostics page.'));
        function updateDiagnosticProtocol(protocol){
            var v2=String(protocol)==='2';
            localDiagnostic.style.display=v2?'none':'';
            cloudDiagnostic.style.display=v2?'':'none';
            if(v2){snapshotBusy=false;ownSnapshotActive=false;}
        }
        var diagnostic=E('section',{'class':'cbi-section nicx-section'},[E('h3',{},_('Requested snapshots')),localDiagnostic,cloudDiagnostic]);
        updateDiagnosticProtocol(uci.get('nicx-telemetry','main','protocol_version')||data[1].protocol_version||'1');
        return m.render().then(function(node){
            return E('div', {'class':'nicx-monitor'}, [
                E('link', {'rel':'stylesheet','href':L.resource('nicx-telemetry.css')}),
                health.node,controls,node,schedulePreview,diagnostic
            ]);
        });
    }
});
