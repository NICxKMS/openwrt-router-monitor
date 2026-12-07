'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require poll';
'require uci';

var freshUplinkConfig = rpc.declare({object:'uci',method:'get',params:['config'],expect:{values:{}}});
var status = rpc.declare({ object: 'nicx.telemetry', method: 'status', expect: {} });
var test = rpc.declare({ object: 'nicx.telemetry', method: 'test', expect: {} });
var enroll = rpc.declare({ object: 'nicx.telemetry', method: 'enroll', params: ['endpoint', 'enrollment_token', 'name', 'protocol_version'], expect: {} });
var bindV2 = rpc.declare({ object: 'nicx.telemetry', method: 'bind_v2', params: ['endpoint', 'device_id', 'token', 'replace_device_id'], expect: {} });
var recoverV2 = rpc.declare({ object: 'nicx.telemetry', method: 'recover_v2', params: ['replace_device_id'], expect: {} });
var setToken = rpc.declare({ object: 'nicx.telemetry', method: 'set_token', params: ['token'], expect: {} });
var restart = rpc.declare({ object: 'nicx.telemetry', method: 'restart', expect: {} });

function actionError(error) {
    var errors = {
        credential_missing_or_unsafe_permissions: _('The saved credential is missing, unsafe or does not match the saved connection. Replace it using Connection.'),
        router_not_enrolled: _('Connect the router before replacing its credential.'),
        snapshot_too_large: _('The cached snapshot exceeds the safe upload limit. Use the dashboard’s retained summaries instead.'),
        package_inventory_unavailable: _('No supported package inventory tool is available.'),
        local_state_unavailable: _('The agent could not access its local RAM state. Check available memory and service status.'),
        diagnostics_disabled: _('Enable "Allow requested snapshots" on this page, then Save & Apply before requesting a snapshot.'),
        cloud_diagnostics_disabled: _('In dashboard Settings, enable "Permit locally enabled diagnostics", save, and wait about 30 seconds for the router to receive permission.'),
        snapshot_not_yet_available: _('Telemetry has not collected this snapshot yet. Ensure telemetry is enabled, then wait for its next collection and try again.'),
        snapshot_in_progress: _('A snapshot is already waiting or uploading. Wait for its result below before requesting another.'),
        invalid_https_origin: _('The destination must match the installed package channel.'),
        v2_destination_binding_required: _('Destination binding is required. Verify the installed channel and use a fresh destination credential for the same device.'),
        v2_channel_metadata_unavailable: _('Installed package channel could not be verified. Check the matching telemetry and LuCI packages before retrying.'),
        v2_channel_config_pending: _('Telemetry configuration could not be verified as committed. Save & Apply or Reset pending changes, refresh status, and retry. If the error persists, check local configuration access.'),
        v2_channel_origin_mismatch: _('The requested origin does not match the installed package. Use the selected environment in Connection.'),
        v2_channel_switch_required: _('A destination switch requires disabled telemetry, the original device ID, an approved transfer and a fresh destination credential. Preserve the source queue.'),
        v2_channel_source_credential_refused: _('The retained source credential cannot be reused. Obtain a fresh credential for the same device from the selected destination.'),
        credentials_rejected: _('Uploads paused: verify the router credential and endpoint, then restart telemetry. Collection continues within the RAM budget.'),
        isolated_payload_discarded: _('A permanently rejected observation was discarded after server-confirmed noncommit. Usage may be incomplete.'),
        isolated_payload_requires_review: _('An isolated upload needs review. Its data is retained; no unsafe automatic deletion.'),
        permanent_or_incompatible_payload: _('Upload rejected; attempting safe batch recovery.'),
        invalid_acknowledgment: _('Server acknowledgment did not match the pending upload.'),
        rate_limited: _('Server rate or storage limit reached; retrying with backoff.'),
        transport_failed: _('Upload transport failed; retrying without changing the pending body.'),
        v2_use_dashboard_diagnostics: _('For V2, request snapshots from the dashboard after enabling local consent.'),
        v2_binding_recovery_required: _('The verified credential was saved, but binding did not complete. Reload LuCI to verify the committed settings. If Destination switch required is shown, keep telemetry disabled, preserve the source queue, and use Bind existing V2 device again with the same device ID and a fresh destination credential. Otherwise use Recover saved V2 binding; if replacing a predecessor, use the explicit replacement recovery with the same predecessor ID. Do not create another device.'),
        v2_active_scope_conflict: _('The retained native producer journal does not match this connection, or its identity cannot be verified. Keep the journal. Recover or rotate the existing device binding if it matches; a different identity requires the explicit disabled-telemetry replacement workflow below after reviewing the migration. Do not delete local state or keep retrying enrollment.'),
        v2_binding_requires_disabled: _('Disable telemetry in Collection & privacy and Save & Apply before initial binding or scope replacement.'),
        v2_fresh_configuration_required: _('Fresh V2 configuration required. Stop telemetry and follow the documented fresh-install configuration procedure before binding. No settings or credentials are converted.'),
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
        unapplied_settings: _('Telemetry settings have been saved but not applied. Apply or revert the pending LuCI changes before changing the connection or restarting.'),
        settings_unconfirmed: _('Could not check pending LuCI changes. Reload the page and try again.'),
        credential_operation_in_progress: _('Another credential action is running. Wait for it to finish before trying again.'),
        credential_write_failed: _('The router could not save this credential. The previous credential was kept.'),
        invalid_device_credential: _('The credential format is invalid. Paste the complete credential returned by dashboard rotation.'),
        restart_failed: _('Telemetry could not restart. Check the saved configuration and the running status above.'),
        telemetry_stopped: _('Telemetry stopped before an acknowledgment. Start it again to retry this request.'),
        request_unconfirmed: _('The router did not confirm this action. Check the connection and status before trying again.'),
        authentication_rejected: _('Credentials were rejected. Check the saved connection or replace the rotated credential.'),
        credentials_unavailable: _('The device credential is missing or has unsafe permissions. Repair it before retrying.'),
        credential_unavailable: _('The native agent cannot read a usable saved credential. Recover or bind the existing device before retrying.'),
        configuration_invalid: _('The native agent rejected its configuration. Check saved stream schedules and connection settings.'),
        local_authorization_unavailable: _('The native agent cannot confirm local upload permission. Check saved settings; no private data should be sent without permission.'),
        native_runtime_failed: _('The native agent reported a runtime failure. Check local status and service logs before restarting.'),
        upload_backoff: _('The native uploader is backing off after an unsuccessful request. The last receipt is not a new acknowledgment.'),
        transport_local_failure: _('The native transport could not complete the local upload operation. Check status and saved connection.'),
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
        if(node.textContent!==text)node.textContent = text;
        if(node.dataset.state!==state)node.dataset.state = state;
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
function finite(v) {
    if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null;
    var n=Number(v); return Number.isFinite(n)&&n>=0?n:null;
}
function ageText(seconds) {
    if(seconds===null)return _('Unknown');
    if(seconds<60)return _('%s s ago').format(Math.floor(seconds));
    if(seconds<3600)return _('%s min ago').format(Math.floor(seconds/60));
    return _('%s h ago').format(Math.floor(seconds/3600));
}
function validDeviceId(value) { return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value); }
function validOrigin(value) {
    if(typeof value!=='string'||value.length>253||value.slice(0,8)!=='https://')return false;
    var labels=value.slice(8).split('.'),last=labels[labels.length-1];
    return labels.length>=2&&/^[A-Za-z]/.test(last)&&last.toLowerCase()!=='localhost'&&labels.every(function(label){
        return label.length<=63&&!/[^A-Za-z0-9-]/.test(label)&&/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label);
    });
}
function validEnrollmentToken(value){return typeof value==='string'&&value.length===68&&/^nxe_[0-9a-f]{64}$/.test(value);}
function validDeviceToken(value){return typeof value==='string'&&value.length===68&&/^nxd_[0-9a-f]{64}$/.test(value);}
function agedStatus(s,observedAt,now) {
    if(!s)return null;
    var elapsed=Math.max(0,(now-observedAt)/1000), uptime=finite(s.router_uptime_s);
    return Object.assign({},s,{router_uptime_s:uptime===null?null:uptime+elapsed});
}
// The native RPC's stopped response is intentionally minimal: no collector
// counters are available and the native boolean may be absent. A running
// status must explicitly identify the native V2 producer.
function stoppedV2Status(s) {
    return Boolean(s&&s.protocol_version===2&&s.running===false&&(s.native===true||s.native===undefined));
}
// Treat the package-derived native status as the sole destination authority.
// Never construct a dashboard or credential destination from saved UCI alone.
function releaseTarget(s) {
    if(!s||s.protocol_version!==2||(s.native!==true&&!stoppedV2Status(s)))return null;
    var channel=s.release_channel, env=channel==='alpha'||channel==='beta'?'beta':channel==='stable'?'production':null;
    var origin=env==='beta'?'https://beta.router.nicx.me':env==='production'?'https://router.nicx.me':'';
    if(!env||s.target_environment!==env||s.expected_origin!==origin)return null;
    if(['unknown','invalid_config','needs_binding','switch_required','configured'].indexOf(s.channel_state)<0)return null;
    return {channel:channel,environment:env,origin:origin,state:s.channel_state};
}
// The daemon reports a cached, bounded token-free environment identity check.
// Only a recent running status can substantiate a positive identity claim.
function destinationIdentityText(s) {
    var t=releaseTarget(s),now=finite(s&&s.router_uptime_s),stamp=finite(s&&s.status_uptime_s);
    if(!t||t.state!=='configured'||s.running!==true||now===null||stamp===null||now+0.010000001<stamp||now-stamp>35)
        return _('Not currently verified');
    if(s.destination_identity_verified===true)return _('Verified in recent agent status (identity only)');
    if(s.destination_identity_verified===false)return _('Not verified; waiting for destination identity');
    return _('Not reported');
}
function healthState(s,config) {
    config=config||{};
    if(!s||typeof s.running!=='boolean')return {tone:'unknown',title:_('Status unavailable'),detail:_('The router did not return agent status. Settings remain available.')};
    if(s.protocol_version!==2||(s.native!==true&&!stoppedV2Status(s)))return {tone:'unknown',title:_('Native V2 status unavailable'),detail:_('Check the installed V2 package and fresh configuration. Legacy status is not displayed.')};
    var target=releaseTarget(s);
    if(target&&target.state==='switch_required')return {tone:'warn',title:_('Destination switch required'),detail:_('Uploads are blocked until the original device is bound in the selected environment. Preserve queued observations and complete the approved transfer first.')};
    if(target&&(target.state==='invalid_config'||target.state==='unknown'))return {tone:'warn',title:_('Destination not verified'),detail:_('Check package and configuration identity before starting telemetry.')};
    if(!s.running)return config.enabled==='0'?{tone:'unknown',title:_('Monitoring disabled'),detail:_('Enable telemetry in Collection & privacy and Save & Apply when ready.')}:
        s.enrolled===false?{tone:'unknown',title:_('Not connected yet'),detail:_('Bind the existing device with its freshly rotated credential in Connection.')}:
        {tone:'bad',title:_('Agent stopped'),detail:_('Check saved settings and use Restart telemetry if monitoring should be running.')};
    var now=finite(s.router_uptime_s), stamp=finite(s.status_uptime_s);
    var fresh=now!==null&&stamp!==null&&now+0.010000001>=stamp&&now-stamp<=35;
    var age=ackAgeAtCapture(s,now,stamp);
    var cadence=finite(s.effective_upload_interval)||60;
    if(now!==null&&stamp!==null&&!fresh)return {tone:'warn',title:_('Agent status is stale'),detail:_('The last local status update is old. Upload health cannot be confirmed.'),age:age};
    if(['authentication_rejected','credentials_unavailable','credential_unavailable','credentials_rejected'].indexOf(s.last_error)>=0)return {tone:'bad',title:_('Credential attention required'),detail:actionError(s.last_error),age:age};
    if(s.emergency_protection===true)return {tone:'warn',title:_('Emergency protection active'),detail:_('Collection is constrained by severe system pressure. Check router resources; configured schedules are not guaranteed.'),age:age};
    if(s.last_error)return {tone:'warn',title:_('Upload needs attention'),detail:actionError(s.last_error),age:age};
    if(target&&target.state==='configured'&&fresh&&s.destination_identity_verified===false)
        return {tone:'warn',title:_('Destination identity unverified'),detail:_('The agent is waiting for a matching environment identity before sending credentials or telemetry. A previous acknowledgment does not establish current destination identity.'),age:age};
    if(age!==null&&age>Math.max(90,cadence*3+30))return {tone:'warn',title:_('Uploads are overdue'),detail:_('The last acknowledged upload is older than expected. Test the saved connection.'),age:age};
    var queue=finite(s.queue_bytes),capacity=finite(s.queue_limit_bytes);
    if(queue!==null&&capacity>0&&queue/capacity>=0.8)return {tone:'warn',title:_('Upload buffer under pressure'),detail:_('Allocated spool is at least 80% of its limit. Allocation is not a pending-record count.'),age:age};
    if(s.adaptive_sampling===true)return {tone:'warn',title:_('Collection reduced'),detail:_('Adaptive protection is active: %s').format(s.pressure_reason||_('system pressure')),age:age};
    if(!fresh)return {tone:'unknown',title:_('Agent running · freshness unverified'),detail:_('This agent does not provide a current status timestamp. Test the saved connection to check authentication.'),age:age};
    if(validDeviceId(config.device_id)&&validDeviceId(s.device_id)&&config.device_id!==s.device_id)return {tone:'warn',title:_('Reported device does not match saved ID'),detail:_('The receipt belongs to the reported device, not necessarily the saved connection. Check Connection before relying on upload health.'),age:age};
    if(s.clock_synced===false)return {tone:'warn',title:_('Router clock unverified'),detail:_('Upload timestamps may be unavailable until the router synchronizes its clock.'),age:age};
    if(age!==null){
        // A valid upload receipt can reject individual observations. A
        // cumulative rejection count is historical, not proof of an active
        // rejection condition; never turn it into a current health alarm.
        var rejected=finite(s.server_rejected_count);
        var rejectedKnown=rejected!==null&&Number.isSafeInteger(rejected)&&rejected>0;
        return {tone:'good',title:_('Recent acknowledged upload'),detail:rejectedKnown?
            _('The monitoring server acknowledged a recent upload, but the agent reports %s cumulative server-rejected observations. Those receipts did not store their rejected items. This total does not establish whether rejection is continuing.').format(rejected.toLocaleString()):
            _('The monitoring server acknowledged a recent upload.'),age:age};
    }
    if(finite(s.last_ack_uptime_ms)>0)return {tone:'unknown',title:_('Acknowledgment time unverified'),detail:_('The reported receipt time does not match this status capture. Current delivery is unconfirmed.')};
    if(finite(s.last_ack_uptime_ms)===null)return {tone:'unknown',title:_('Acknowledgment unavailable'),detail:_('The agent did not report an acknowledgment timestamp.')};
    return {tone:'unknown',title:_('Waiting for first acknowledgment'),detail:_('The agent is running; a successful upload has not yet been confirmed.'),age:age};
}
// Reasons are based on this RPC, never on the saved form or package guesses.
function recordCountText(count) {
    return count===1?_('1 record'):_('%s records').format(count);
}
function localUnavailable(s) {
    if(s.running===false)return _('Agent stopped');
    if(s.running!==true)return _('Local status unavailable');
    return _('Not reported by agent');
}
function localNumber(s,v,suffix) {
    return finite(v)===null?localUnavailable(s):String(v)+(suffix||'');
}
function localCpu(s,v) {
    var n=finite(v);
    return n===null?localUnavailable(s):n>0&&n<0.005?_('Less than 0.01%'):n.toFixed(2)+'%';
}
function localKib(s,v) {
    var n=finite(v);
    return n===null?localUnavailable(s):n>0&&n<1024?n+' B':Math.ceil(n/1024)+' KiB';
}
function ackAgeAtCapture(s,now,stamp) {
    var ack=finite(s.last_ack_uptime_ms);
    return now!==null&&stamp!==null&&now+0.010000001>=stamp&&ack!==null&&ack>0&&ack<=stamp*1000&&ack<=now*1000?now-ack/1000:null;
}
function currentNativeEvidence(s) {
    var now=finite(s&&s.router_uptime_s),stamp=finite(s&&s.status_uptime_s);
    return Boolean(s&&s.running===true&&s.protocol_version===2&&s.native===true&&now!==null&&stamp!==null&&now+0.010000001>=stamp&&now-stamp<=35);
}
function observedDeviceText(s,saved) {
    if(!s||s.running!==true||s.protocol_version!==2||s.native!==true)return _('No running native status');
    if(!validDeviceId(s.device_id))return _('Device ID not reported');
    if(!currentNativeEvidence(s))return _('%s (retained; not currently verified)').format(s.device_id);
    return s.device_id+(s.device_id===saved?' · '+_('Matches saved ID'):' · '+_('Does not match saved ID'));
}
function serviceStatusFields(s) {
    var unavailable=localUnavailable(s),coverage=s.service_memory_state;
    var age=finite(s.service_usage_age_s),now=finite(s.router_uptime_s),stamp=finite(s.status_uptime_s);
    return {serviceCpu:localCpu(s,s.service_cpu_pct),
        serviceMemory:coverage==='active'?localKib(s,s.service_memory_bytes):coverage==='partial'?_('Unavailable as a total: partial coverage'):coverage==='inactive'?_('Memory controller inactive'):unavailable,
        serviceCoverage:coverage==='active'?_('Observed instances accounted'):coverage==='partial'?_('Partial coverage'):coverage==='inactive'?_('Controller inactive'):unavailable,
        serviceAge:age===null?unavailable:now===null||stamp===null||now+0.010000001<stamp?_('%s s at capture; current age unknown').format(age):_('%s s').format(Math.floor(age+Math.max(0,now-stamp)))};

}
function scopeStatusFields(s) {
    var d=s.scope_discard;
    return {queueMaintenance:typeof s.queue_maintenance_failed!=='boolean'?localUnavailable(s):s.queue_maintenance_failed?_('Admission paused; retrying queue maintenance'):_('Normal'),
        scopeDiscard:d?[d.queue_records,d.pending_batch,d.log_spool_files,d.diagnostic_state].map(function(v){return localNumber(s,v);}).join(' / '):localUnavailable(s)};
}
// Fixed registry; never trust an arbitrary number of RPC properties.
function nativeHealthRows(s) {
    var now=finite(s.router_uptime_s),stamp=finite(s.status_uptime_s);
    function integer(v){var n=finite(v);return n!==null&&Number.isSafeInteger(n)?n:null;}
    function seconds(v){return v===null?'—':v+' s';}
    function ms(v){return v===null?'—':v+' ms';}
    function own(obj,key){return obj&&typeof obj==='object'&&Object.prototype.hasOwnProperty.call(obj,key)?obj[key]:null;}
    return v2ScheduleRows.map(function(row){
        var name=row[0],p=own(s.applied_policies,name),a=own(s.collector_attempts,name);
        var mode=p&&p.mode, sample=integer(p&&p.sample_s),publish=integer(p&&p.publish_s),points=integer(p&&p.points);
        var applied=!p||typeof p.enabled!=='boolean'?_('Unknown'):!p.enabled?_('Disabled'):
            publish===null||publish<15||publish>3600?_('Unknown'):
            mode==='count'&&points!==null&&points>0&&points<=720? _('%s points / %s s').format(points,publish):
            mode==='interval'&&sample!==null&&sample>=row[3]&&sample<=row[4]?_('Sample %s; publish %s').format(seconds(sample),seconds(publish)):_('Unknown');
        var finished=integer(a&&a.finished_ms);
        // Check against capture time, not the browser's aged extrapolation.
        var valid=!!a&&finished!==null&&stamp!==null&&finished<=stamp*1000&&now!==null&&now+0.010000001>=stamp;
        var reason=p&&p.enabled===false?_('Collection disabled'):
            a===null&&s.collector_attempts&&Object.prototype.hasOwnProperty.call(s.collector_attempts,name)?_('No attempt reported yet'):
            a&&!valid?_('Attempt time unverified'):_('Reason unknown');
        var age=valid?ageText(Math.max(0,now-finished/1000)):reason;
        return {name:name.replace(/_/g,' '),applied:applied,attempt:age,lag:valid&&integer(a.lag_ms)!==null?ms(integer(a.lag_ms)):reason,
            duration:valid&&integer(a.duration_ms)!==null?ms(integer(a.duration_ms)):reason,publication:valid&&typeof a.published==='boolean'?(a.published?_('Published'):_('Not published')):reason,
            uncertainty:Array.isArray(s.uncertain_streams)?(s.uncertain_streams.indexOf(name)>=0?_('Reported'):_('Not reported')):_('Unknown')};
    });
}
function makeNativeHealthPanel(){
    var summary=E('p',{'class':'nicx-muted'},''), freshness=E('p',{'class':'nicx-muted'},''),queue=E('p',{'class':'nicx-muted'},'');
    var keys=['name','applied','attempt','lag','duration','publication','uncertainty'];
    var labels=[_('Stream'),_('Applied schedule'),_('Last attempt'),_('Scheduling lag'),_('Run duration'),_('Attempt outcome'),_('Gap uncertainty')];
    var cells=v2ScheduleRows.map(function(row){
        return keys.map(function(key){return E(key==='name'?'th':'td',key==='name'?{'scope':'row'}:key==='lag'||key==='duration'?{'class':'nicx-numeric'}:{},'—');});
    });
    var table=E('table',{'class':'nicx-native-table'},[
        E('caption',{},_('Last reported native stream schedules and attempts')),
        E('thead',{},[E('tr',{},labels.map(function(label){return E('th',{'scope':'col'},label);}))]),
        E('tbody',{},cells.map(function(row){return E('tr',{},row);}))
    ]);
    var details=E('details',{'class':'nicx-details'},[E('summary',{},_('Applied native schedules and collector timing')),summary,freshness,queue,
        E('p',{'class':'nicx-muted'},_('Applied policy is reported by the agent, not inferred from saved form settings. Attempts are measured at the last local status update; publication means the collector published locally, not a server receipt. Uncertainty is not a count of lost records.')),
        E('p',{'class':'nicx-muted'},_('Scroll the table sideways to see all timing and outcome columns.')),
        E('div',{'class':'nicx-native-table-scroll','role':'region','aria-label':_('Native collector schedule table'),'tabindex':'0'},[table])]);
    details.hidden=true;
    function set(node,value){if(node.textContent!==value)node.textContent=value;}
    var retainedMarked=false;
    function update(s){
        retainedMarked=false;
        details.hidden=!(s&&s.protocol_version===2&&s.native===true);
        if(details.hidden)return;
        var rev=finite(s.policy_revision),now=finite(s.router_uptime_s),stamp=finite(s.status_uptime_s);
        var fresh=s.running===true&&now!==null&&stamp!==null&&now+0.010000001>=stamp&&now-stamp<=35;
        var encoding=s.last_receipt_encoding==='gzip'?_('gzip'):s.last_receipt_encoding==='plain'?_('plain'):_('Unknown');
        var http=finite(s.last_http),httpLabel=http!==null&&http>=100&&http<=599?String(http):_('Unknown');
        function bool(v){return v===true?_('Yes'):v===false?_('No'):_('Unknown');}
        set(summary,_('Applied revision: %s · Last HTTP response: %s · Last acknowledged encoding: %s').format(rev!==null&&Number.isSafeInteger(rev)?rev:_('Unknown'),httpLabel,encoding));
        set(freshness,(fresh?_('Last local status is recent. '):_('Retained or stale status; not live. '))+_('Emergency protection: %s · Session gap uncertainty: %s · Log reader backlog discard uncertainty: %s').format(bool(s.emergency_protection),bool(s.session_gap_uncertain),bool(s.reader_backlog_discard_uncertain)));
        var count=s.queue_record_count,oldest=s.queue_oldest_age_ms;
        var countKnown=Number.isSafeInteger(count)&&count>=0&&count<=128;
        var ageKnown=countKnown&&count>0&&Number.isSafeInteger(oldest)&&oldest>=0&&stamp!==null&&oldest<=stamp*1000;
        set(queue,_('Last captured queue: %s · Oldest record at capture: %s. Count includes pinned records; not inferred from allocation.').format(
            countKnown?(count===0?_('No pending records'):recordCountText(count)):_('Unknown'),countKnown&&count===0?_('Not applicable'):ageKnown?_('%s ms').format(oldest):_('Unknown')));
        nativeHealthRows(s).forEach(function(row,i){keys.forEach(function(key,j){set(cells[i][j],row[key]);});});
    }
    return {node:details,update:update,unavailable:function(){if(!details.hidden){
        set(freshness,_('Local status unavailable. Last successful readings are retained; they are not live. Relative attempt ages refer to the last successful read; current ages are unknown.'));
        if(!retainedMarked){
            cells.forEach(function(row){set(row[2],_('%s (at last successful read)').format(row[2].textContent));});
            retainedMarked=true;
        }
    }}};
}
function makeStatusPanel(initial,config) {
    var title=E('h3',{},''), detail=E('p',{},''), freshness=E('p',{'class':'nicx-muted'},''), serviceState=E('p',{'class':'nicx-muted nicx-service-state'},'');
    var banner=E('div',{'class':'nicx-health'},[serviceState,freshness,E('div',{'class':'nicx-priority-notice','role':'status','aria-live':'polite'},[title,detail])]);
    var labels={stateBudget:_('Local state allocation / configured limit (subset)'),skipped:_('Skipped slots'),rejected:_('Server-rejected observations (cumulative)'),last:_('Last acknowledged upload'),queue:_('RAM queue'),drops:_('Dropped items / log occurrences'),queueMaintenance:_('Queue maintenance'),scopeDiscard:_('Last scope discard: queue records / pending batch / log files / diagnostic state'),uploads:_('Successful / failed attempts'),memory:_('Agent parent RSS / peak'),cpu:_('Agent parent CPU share'),serviceCpu:_('Service CPU share'),serviceMemory:_('Charged service RAM'),serviceCoverage:_('Service RAM coverage'),serviceAge:_('Service observation age'),clock:_('Router clock'),version:_('Agent version'),protection:_('Adaptive protection'),retry:_('Retry delay setting')};
    var cells={};
    function grid(keys,modifier){return E('dl',{'class':'nicx-status-grid'+(modifier?' '+modifier:'')},keys.map(function(key){
        cells[key]=E('dd',{},'—');return E('div',{'class':'nicx-status-cell'},[E('dt',{},labels[key]),cells[key]]);
    }));}
    labels.pending=_('Pending records at capture');
    labels.oldest=_('Oldest pending record at capture');
    labels.queue=_('Allocated spool / limit');
    labels.enabled=_('Saved monitoring setting');
    labels.enrollment=_('Reported enrollment');
    labels.destination=_('Destination identity');
    labels.delivery=_('Reported upload condition');
    labels.emergency=_('Emergency protection');
    labels.adaptive=_('Adaptive collection reduction');
    labels.clockState=_('Reported clock state');
    var evidence=grid(['enabled','enrollment','last','delivery','destination','emergency','adaptive','clockState'],'nicx-independent-readouts');
    var allocation=grid(['queue'],'nicx-allocation-readout');
    var primary=grid(['pending','oldest'],'nicx-primary-readouts');
    var actions=E('div',{'class':'nicx-status-actions'},[]);
    var cadence=E('p',{'class':'nicx-muted'},_('Sampling and upload intervals are independent per stream. Applied native schedules below report the running policy.'));
    var bar=E('progress',{'class':'nicx-queue','max':100,'aria-label':_('Allocated spool as share of limit')});
    var barLabel=E('p',{'class':'nicx-muted'},''),nativePanel=makeNativeHealthPanel();
    var advanced=E('details',{'class':'nicx-details'},[E('summary',{},_('Runtime counters and agent resources')),grid(['stateBudget','skipped','rejected','drops','queueMaintenance','scopeDiscard','uploads','memory','cpu','serviceCpu','serviceMemory','serviceCoverage','serviceAge','clock','version','protection','retry']),E('p',{'class':'nicx-muted'},_('Attempts count completed uploads during the agent session. Drop counters are not a daily total. Parent CPU and RSS exclude curl and collectors. Verified native service counters include charged descendants; memory requires an active controller. Retry delay is not a countdown. Native state allocation reports allocated tmpfs plus reserved status/PID space, not total RAM, heap, stack or process-tree memory.'))]);
    var retainedMarked=false,hadNativeStatus=false;
    function update(s){
        retainedMarked=false;
        hadNativeStatus=!!(s&&s.protocol_version===2&&s.native===true);
        var h=healthState(s,config), now=finite(s&&s.router_uptime_s),stamp=finite(s&&s.status_uptime_s);
        s=stoppedV2Status(s)?{running:false,protocol_version:2,enrolled:s.enrolled}:s&&s.protocol_version===2&&s.native===true?s:{};
        if(!s.running){now=null;stamp=null;}
        function known(v,suffix){return localNumber(s,v,suffix);}
        function kib(v){return localKib(s,v);}
        function set(node,value){if(node.textContent!==value)node.textContent=value;}
        banner.dataset.state=h.tone;set(title,h.title);set(detail,h.detail);set(serviceState,s.running===true?_('Agent running'):s.running===false?_('Agent stopped'):_('Agent state unknown'));
        var captureKnown=now!==null&&stamp!==null&&now+0.010000001>=stamp;
        var fresh=captureKnown&&now-stamp<=35;
        set(freshness, captureKnown?(fresh?_('Local status age: %s'):_('Retained local status, not live: %s')).format(ageText(Math.max(0,now-stamp))):_('Local status freshness is not available.'));
        var ack=finite(s.last_ack_uptime_ms),ackAge=ackAgeAtCapture(s,now,stamp), unavailable=localUnavailable(s);
        var values={last:ackAge!==null?ageText(ackAge):ack===0?_('No acknowledgment reported'):ack===null?unavailable:_('Acknowledgment time unverified'),queue:kib(s.queue_bytes)+' / '+kib(s.queue_limit_bytes),drops:known(s.dropped_samples),uploads:known(s.successful_uploads)+' / '+known(s.failed_uploads),memory:known(s.parent_rss_kb,' KiB')+' / '+known(s.parent_peak_rss_kb,' KiB'),cpu:localCpu(s,s.parent_cpu_pct),clock:s.clock_synced===true?_('Synchronized'):s.clock_synced===false?_('Unverified'):unavailable,version:typeof s.version==='string'&&s.version?s.version:unavailable,protection:!s.running?unavailable:s.adaptive_sampling?_('Actively reduced'):_('Not reducing collection'),retry:known(s.retry_s,' s')};
        Object.assign(values,serviceStatusFields(s),scopeStatusFields(s),{stateBudget:kib(s.state_bytes)+' / '+kib(s.state_limit_bytes),skipped:known(s.skipped_slots),rejected:known(s.server_rejected_count)});
        if(s.native===true){values.protection=s.emergency_protection===true?_('Emergency protection'):s.adaptive_sampling===true?_('Actively reduced'):s.adaptive_sampling===false?_('Not reducing collection'):_('Unknown');}
        var pending=Number.isSafeInteger(s.queue_record_count)&&s.queue_record_count>=0&&s.queue_record_count<=128?s.queue_record_count:null;
        var oldest=pending!==null&&pending>0&&Number.isSafeInteger(s.queue_oldest_age_ms)&&s.queue_oldest_age_ms>=0&&stamp!==null&&s.queue_oldest_age_ms<=stamp*1000?s.queue_oldest_age_ms:null;
        function reportedFlag(value){return value===true?_('Reported active'):value===false?_('Reported inactive'):_('Unknown');}
        values.enabled=config.enabled==='1'?_('Enabled'):config.enabled==='0'?_('Disabled'):_('Unknown');
        values.enrollment=s.enrolled===true?_('Reported connected'):s.enrolled===false?_('Reported not connected'):_('Unknown');
        values.destination=destinationIdentityText(s);
        values.delivery=typeof s.last_error==='string'&&s.last_error?actionError(s.last_error):
            s.last_error===''?_('No error reported'):_('Unknown');
        values.emergency=s.emergency_protection===true?_('Reported active · configured schedules are not guaranteed'):reportedFlag(s.emergency_protection);
        values.adaptive=reportedFlag(s.adaptive_sampling);
        values.clockState=s.clock_synced===true?_('Synchronized'):s.clock_synced===false?_('Unverified'):_('Unknown');
        values.pending=pending===null?unavailable:pending===0?_('No pending records'):recordCountText(pending);
        values.oldest=pending===0?_('Not applicable'):oldest===null?unavailable:oldest<1000?_('%s ms').format(oldest):_('%s s').format(Math.floor(oldest/1000));
        nativePanel.update(s);
        Object.keys(cells).forEach(function(key){set(cells[key],values[key]);});
        var q=finite(s.queue_bytes),limit=finite(s.queue_limit_bytes);
        if(Number.isSafeInteger(q)&&Number.isSafeInteger(limit))
            set(cells.queue,_('%s B / %s B').format(q,limit));
        bar.hidden=q===null||limit===null||limit===0;
        if(!bar.hidden){
            var ratio=q/limit*100, percent=ratio.toFixed(1)+'%';
            if(q>0&&ratio<0.1)percent=_('Less than 0.1%');
            else if(q<limit&&ratio>=99.95)percent=_('Less than 100%');
            else if(q>limit&&ratio<100.05)percent=_('More than 100%');
            bar.value=Math.min(100,ratio);
            set(barLabel,_('%s of spool allocation limit used; pending count not inferred').format(percent)+
                (q/limit>=0.8?' '+_('Allocation is at least 80% of the limit.'):''));

        }else set(barLabel,_('Spool allocation unavailable: %s').format(unavailable));
    }
    update(initial);
    return {node:E('section',{'class':'cbi-section nicx-section'},[banner,actions,E('section',{'class':'nicx-evidence'},[E('h3',{'class':'nicx-section-heading'},_('Reported service and delivery evidence')),evidence]),E('div',{'class':'nicx-buffer'},[E('h3',{'class':'nicx-section-heading'},_('Upload and local buffer')),E('div',{'class':'nicx-allocation'},[allocation,bar,barLabel]),primary]),E('h3',{'class':'nicx-section-heading'},_('Collection and runtime')),advanced,cadence,nativePanel.node,E('p',{'class':'nicx-muted'},_('Router CPU, RAM, interfaces, sensors and optional package measurements are not returned by this local status RPC. See the monitoring dashboard for collected observations and their availability. Local collector timing is not proof of a measurement or upload.'))]),actions:actions,update:update,unavailable:function(message){nativePanel.unavailable();
        if(!retainedMarked){
            ['last','serviceAge'].forEach(function(key){
                cells[key].textContent=hadNativeStatus?_('%s (at last successful read; current age unknown)').format(cells[key].textContent):_('No usable native measurement reading');
            });
            cells.destination.textContent=_('Not currently verified; local status unavailable');
            retainedMarked=true;
        }
        banner.dataset.state='unknown';serviceState.textContent=_('Agent state unconfirmed');title.textContent=message||_('Status refresh failed');detail.textContent=hadNativeStatus?_('Last successful readings are retained below. They are not live.'):_('No native measurements are available from the current status. Saved settings may still be shown.');freshness.textContent=_('Current status unavailable');}};
}

// Estimate planned work, not actual requests or bytes. Distinct deadlines
// coalesce across streams and the independent 60-second heartbeat.
function scheduleInteger(value,min,max,fallback) {
    if(value==null||value==='')return fallback;
    var raw=String(value),n=Number(raw);
    return /^(0|[1-9][0-9]*)$/.test(raw)&&Number.isInteger(n)&&n>=min&&n<=max?n:NaN;
}
// Mirrors the 17 periodic entries in the compiled native C schedule table.
var v2ScheduleRows = [
  ['cpu',10,60,5,300,12,4096],['memory',10,60,5,300,12,1024],['traffic',10,60,5,300,12,4096],
  ['pressure',30,60,15,900,12,8192],['temperature',30,60,10,900,12,2048],['connectivity',30,60,15,900,12,4096],
  ['wifi',30,120,30,900,8,12288],['sqm',15,60,15,900,12,4096],['cake_tins',60,120,60,900,8,8192],
  ['process_cpu',30,60,30,1800,8,4096],['process_memory',120,120,60,1800,4,16384],['conntrack',30,60,15,900,12,2048],
  ['routing',60,120,60,900,8,4096],['services',60,120,60,1800,8,4096],['hardware',300,300,120,3600,4,12288],
  ['filesystem',300,300,60,3600,4,2048],['agent_health',60,120,30,900,8,4096]
];
// Largest observed valid/partial source item in six 65s native driver runs
// (Economy/Balanced/Live on signed Stable and Development AArch64 roots,
// QEMU, private proc/netifd fixture; native source snapshot 99bf731).
// Unavailable/skipped-only families use the protocol cap, not the tiny
// unavailable response. Partial and synthetic measurements are not bounds.
// [estimate bytes, 4KiB allocation, source quality, measured item bytes].
var v2FixtureSizes = {
 cpu:[321,4096,"partial",321],
 memory:[247,4096,"valid",247],
 traffic:[746,4096,"valid",746],
 pressure:[5960,8192,"partial",5960],
 temperature:[160,4096,"valid",160],
 connectivity:[4096,4096,"unavailable/skipped; cap used",233],
 wifi:[12288,12288,"unavailable/skipped; cap used",207],
 sqm:[4096,4096,"unavailable/skipped; cap used",212],
 cake_tins:[8192,8192,"unavailable/skipped; cap used",195],
 process_cpu:[4096,4096,"unavailable/skipped; cap used",321],
 process_memory:[8939,12288,"partial",8939],
 conntrack:[273,4096,"valid",273],
 routing:[717,4096,"partial",717],
 services:[4096,4096,"unavailable/skipped; cap used",384],
 hardware:[551,4096,"partial",551],
 filesystem:[249,4096,"partial",249],
 agent_health:[586,4096,"valid",586]
};
// Native spool.h: 512KiB total, 128KiB protected accounting/critical
// reserve, 128 records. Separate from the full agent state budget.
var v2SpoolLimits={total:512*1024,ordinary:384*1024,records:128};
// Presets only replace interval/count fields of the existing periodic UCI
// settings. Disabled streams and all non-schedule settings stay untouched.
// Balanced is exactly the compiled registry default. Live is provisional.
function v2PresetValues(profile,rows) {
    if(['economy','balanced','live'].indexOf(profile)<0)return null;
    var core=['cpu','memory','traffic'],heavy=['wifi','cake_tins','process_memory','routing','services','hardware','filesystem','agent_health'];
    var values={};
    rows.forEach(function(row){
        var name=row[0],sample=row[1],publish=row[2],key='v2_'+name+'_';
        if(profile==='economy'){
            sample=Math.min(row[4],Math.max(row[3],core.indexOf(name)>=0?30:heavy.indexOf(name)>=0?300:60));
            publish=heavy.indexOf(name)>=0?300:120;
        }else if(profile==='live'){
            sample=Math.max(row[3],core.indexOf(name)>=0?5:heavy.indexOf(name)>=0?60:15);
            publish=core.indexOf(name)>=0?30:Math.max(row[3],60);
        }
        values[key+'sample']=String(sample);
        values[key+'publish']=String(publish);
        values[key+'points']='0';
    });
    return values;
}
// Resolve every widget before changing any draft. LuCI owns persistence;
// this helper does not touch UCI, save, apply, reload or invoke RPC.
function replaceScheduleDraft(values,resolve) {
    var changes=[];
    try{
        Object.keys(values).forEach(function(key){
            var target=resolve(key);
            if(!target||typeof target.set!=='function'||target.value==null)throw Error('schedule field unavailable');
            changes.push({target:target,before:String(target.value),next:values[key],key:key});
        });
    }catch(e){return {ok:false,restored:true};}
    var attempted=[];
    try{
        changes.forEach(function(change){attempted.push(change);change.target.set(change.next);});
    }catch(e){
        var restored=true;
        attempted.reverse().forEach(function(change){try{change.target.set(change.before);}catch(e){restored=false;}});
        return {ok:false,restored:restored};
    }
    var previous={};changes.forEach(function(change){previous[change.key]=change.before;});
    return {ok:true,previous:previous};
}
// Aligned synthetic day, with a final open window counted in attempted work
// but not published before its deadline. 60 s liveness is a separate
// deadline opportunity, not an extra request at every existing deadline.
function previewV2Cadence(rows,getValue) {
    var day=86400, due=new Map(),attempts=0,published=0,enabled=0,invalid=[],perStream=[],charge=0,fixtureCharge=0;
    function deadline(t){if(!due.has(t))due.set(t,{points:0,charge:0,fixture:0,allocation:0,ordinaryAllocation:0,fixtureAllocation:0,splits:1});return due.get(t);}
    for(var h=60;h<=day;h+=60)deadline(h);
    rows.forEach(function(row){
        var key='v2_'+row[0]+'_';
        if(getValue(key+'enabled')==='0')return;
        var sample=scheduleInteger(getValue(key+'sample'),row[3],row[4],row[1]),pub=scheduleInteger(getValue(key+'publish'),15,3600,row[2]),points=scheduleInteger(getValue(key+'points'),0,720,0);
        if(!Number.isInteger(sample)||sample<row[3]||sample>row[4]||
           !Number.isInteger(pub)||pub<15||pub>3600||!Number.isInteger(points)||points<0||points>720||
           (points>0&&(pub<points*row[3]||pub>points*row[4]))){invalid.push(row[0]);return;}
        enabled++;
        var cap=row[5], size=row[6], ref=v2FixtureSizes[row[0]];
        var total=0,sent=0,maxWindow=0,splitWindows=0;
        for(var t=0;t<day;t+=pub){
            var end=Math.min(day,t+pub),n;
            if(points>0){
                // Count mode follows floor(i * span_ms / points).
                n=end===t+pub?points:Math.min(points,Math.ceil((end-t)*points/pub));
            }else n=Math.ceil(end/sample)-Math.ceil(t/sample);
            total+=n;
            if(t+pub>day)continue;
            sent+=n;maxWindow=Math.max(maxWindow,n);
            if(n>cap)splitWindows++;
            var slot=deadline(t+pub);
            slot.points+=n;slot.charge+=n*(size+4);
            slot.allocation+=n*Math.ceil(size/4096)*4096;
            if(row[0]!=='traffic')slot.ordinaryAllocation+=n*Math.ceil(size/4096)*4096;
            slot.fixture+=n*((ref?ref[0]:size)+4);
            slot.fixtureAllocation+=n*(ref?ref[1]:Math.ceil(size/4096)*4096);
            slot.splits=Math.max(slot.splits,Math.ceil(n/cap));
        }
        attempts+=total;published+=sent;charge+=total*(size+4);
        fixtureCharge+=total*((ref?ref[0]:size)+4);
        perStream.push({name:row[0],sample:sample,publish:pub,points:points,attempts:total,published:sent,maxWindow:maxWindow,splitWindows:splitWindows,
            charge:total*(size+4),fixtureCharge:ref?total*(ref[0]+4):null,fixtureStatus:ref?ref[2]:'unknown; cap used',fixtureObserved:ref?ref[3]:null,allocation:maxWindow*Math.ceil(size/4096)*4096,fixtureAllocation:ref?maxWindow*ref[1]:null});
    });
    var capBatches=0,fixtureBatches=0,peakAllocation=0,peakOrdinaryAllocation=0,peakPoints=0,peakFixtureAllocation=0,splitDeadlines=0;
    due.forEach(function(slot){
        // Lower bound for the stated sizes, not a packing simulation or an
        // upper request limit: real batching may split further or defer.
        var n=Math.max(slot.splits,Math.ceil(slot.points/v2SpoolLimits.records),Math.ceil(slot.charge/(80000-2048)));
        capBatches+=n;fixtureBatches+=Math.max(slot.splits,Math.ceil(slot.points/v2SpoolLimits.records),Math.ceil(slot.fixture/(80000-2048)));
        if(n>1)splitDeadlines++;
        peakAllocation=Math.max(peakAllocation,slot.allocation);
        peakOrdinaryAllocation=Math.max(peakOrdinaryAllocation,slot.ordinaryAllocation);
        peakPoints=Math.max(peakPoints,slot.points);
        peakFixtureAllocation=Math.max(peakFixtureAllocation,slot.fixtureAllocation);
    });
    return {enabled:enabled,attempts:attempts,published:published,deadlines:due.size,invalid:invalid,perStream:perStream,
        charge:charge,fixtureCharge:fixtureCharge,capBatches:capBatches,fixtureBatches:fixtureBatches,
        peakAllocation:peakAllocation,peakOrdinaryAllocation:peakOrdinaryAllocation,peakPoints:peakPoints,peakFixtureAllocation:peakFixtureAllocation,splitDeadlines:splitDeadlines};
}

// Explicit immutable uplink identities. Only the normal LuCI save stages UCI changes.
function uplinkDraft(allowed) {
    var conf='nicx-telemetry', supported=typeof uci.sections==='function'&&typeof uci.add==='function'&&typeof uci.remove==='function';
    if(!supported)return {node:E('p',{'class':'nicx-muted'},_('Mapping editor unavailable. Existing settings are unchanged.')),dirty:function(){return false;},update:function(){},reset:function(){}};
    function read(){
        var raw=uci.get(conf,'main','uplink_scopes_enabled');
        return {mode:raw==null?'0':raw,rows:uci.sections(conf,'uplink').map(function(r){return {sid:r['.name'],name:r.interface==null?'':r.interface,id:r.scope_id==null?'':r.scope_id};})};
    }
    function copy(x){return JSON.parse(JSON.stringify(x));}
    function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
    function semantic(x){return JSON.stringify([x.mode,x.rows.map(function(r){return [r.name,r.id];}).sort(function(a,b){return JSON.stringify(a).localeCompare(JSON.stringify(b));})]);}
    var saved=read(), draft=copy(saved), used=new Set(saved.rows.map(function(r){return r.id;}));
    var panel=E('section',{'class':'nicx-section','id':'nicx-uplink-mapping'}), feedback=E('p',{'role':'status','class':'nicx-muted'}), mappingState=E('p',{'class':'nicx-muted'},''), mappingMode=E('p',{'class':'nicx-muted'},'');
    var mode=E('select',{'aria-label':_('Uplink accounting mode'),'style':'max-width:100%'},[
        E('option',{'value':'0'},_('Default WAN / USB roles')),
        E('option',{'value':'1'},_('Explicit immutable uplink identities')),
        E('option',{'value':'invalid','disabled':'disabled'},_('Invalid saved mode'))
    ]);
    var rowsNode=E('div'), add=E('button',{'type':'button','class':'cbi-button'},_('Add uplink identity'));
    var rowControls=[];
    function dirty(){return !same(saved,draft);}
    function valid(){
        if(draft.mode!=='0'&&draft.mode!=='1')return _('Choose a valid accounting mode.');
        if(draft.mode==='0'&&same(saved.rows,draft.rows))return '';
        if(draft.rows.length>4)return _('At most four explicit uplink identities are supported.');
        var names=new Set(),ids=new Set();
        for(var i=0;i<draft.rows.length;i++){
            var r=draft.rows[i];
            if(typeof r.name!=='string'||!(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/).test(r.name)||r.name==='lan')return _('Enter a valid netifd logical interface name (1–64 ASCII letters, digits, underscores or hyphens; not lan).');
            if(typeof r.id!=='string'||!(/^uplink:[0-9a-f]{32}$/).test(r.id))return _('An uplink identity is invalid. Replace or remove that row explicitly.');
            if(names.has(r.name)||ids.has(r.id))return _('Logical interface names and uplink identities must be unique.');
            names.add(r.name);ids.add(r.id);
        }
        return '';
    }
    function editable(){return allowed();}
    function update(){
        panel.hidden=String(uci.get(conf,'main','protocol_version'))!=='2';
        mode.disabled=!editable();
        add.disabled=!editable()||draft.mode!=='1'||draft.rows.length>=4;
        rowControls.forEach(function(c){c.disabled=!editable()||draft.mode!=='1';});
        var state=dirty()?_('Draft changes only. Use Save & Apply to activate.'):_('Saved configuration, not proof of the applied mapping.');
        var modeText=draft.mode==='1'&&!draft.rows.length?_('Explicit empty set: no uplinks configured.'):draft.mode==='0'&&draft.rows.length?_('Saved rows are dormant in default mode.'):'';
        if(mappingMode.textContent!==modeText)mappingMode.textContent=modeText;
        if(mappingState.textContent!==state)mappingState.textContent=state;
        var error=valid();
        if(feedback.textContent!==error)feedback.textContent=error;
    }
    function generate(){
        if(typeof crypto==='undefined'||typeof crypto.getRandomValues!=='function')throw new Error(_('Secure identity generation unavailable.'));
        for(var n=0;n<4;n++){
            var b=crypto.getRandomValues(new Uint8Array(16));
            var id='uplink:'+Array.from(b,function(v){return v.toString(16).padStart(2,'0');}).join('');
            if(!used.has(id)){used.add(id);return id;}
        }
        throw new Error(_('Unable to generate a unique uplink identity.'));
    }
    function render(){
        mode.value=draft.mode==='0'||draft.mode==='1'?draft.mode:'invalid';
        rowsNode.replaceChildren();rowControls=[];
        if(draft.rows.length>32){rowsNode.appendChild(E('p',{},_('Too many saved rows to display safely. Select default mode to preserve them, or repair the configuration manually.')));update();return;}
        draft.rows.forEach(function(r,index){
            var name=E('input',{'type':'text','aria-label':_('Logical interface for uplink %s (rename keeps identity)').format(index+1),'maxlength':'64','class':'cbi-input-text'});
            name.value=typeof r.name==='string'?r.name:'';
            name.addEventListener('input',function(){if(editable()&&draft.mode==='1'){r.name=name.value;update();}});
            var replace=E('button',{'type':'button','class':'cbi-button','aria-label':_('Replace identity for uplink %s').format(index+1)},_('Replace identity'));
            replace.addEventListener('click',function(){
                if(!editable()||draft.mode!=='1'||!window.confirm(_('Create a new identity for this uplink? Its previous ledger remains separate.')))return;
                try{r.id=generate();render();}catch(e){feedback.textContent=e.message;}
            });
            var remove=E('button',{'type':'button','class':'cbi-button','aria-label':_('Remove uplink identity %s').format(index+1)},_('Remove'));
            remove.addEventListener('click',function(){if(editable()&&draft.mode==='1'&&window.confirm(_('Remove this uplink from collection? Its previous ledger remains separate.'))){draft.rows.splice(index,1);render();}});
            rowControls.push(name,replace,remove);
            rowsNode.appendChild(E('div',{'class':'nicx-action nicx-uplink-row','role':'group','aria-label':_('Uplink %s').format(index+1)},[E('label',{},[_('Logical interface for uplink %s (rename keeps identity)').format(index+1),name]),E('p',{'class':'nicx-muted','style':'overflow-wrap:anywhere'},[_('Immutable identity: '),E('code',{},typeof r.id==='string'?r.id:_('Invalid'))]),E('div',{'class':'nicx-action-grid'},[replace,remove])]));
        });
        update();
    }
    mode.addEventListener('change',function(){if(editable()){draft.mode=mode.value;update();}});
    add.addEventListener('click',function(){if(!editable()||draft.mode!=='1'||draft.rows.length>=4)return;try{draft.rows.push({sid:null,name:'',id:generate()});render();}catch(e){feedback.textContent=e.message;}});
    panel.appendChild(E('h3',{},_('Uplink identity mapping')));
    panel.appendChild(E('p',{'class':'nicx-muted'},_('Choose explicit identities only for the uplinks you intend to count. Names are local netifd logical interfaces, not physical device names. Rename retains history; replace starts a different ledger; removing does not delete history. Default mode retains dormant rows. Mapping changes reset measurement baselines; no totals are inferred from configuration.')));
    panel.appendChild(E('label',{},[_('Uplink accounting mode'),mode]));
    panel.appendChild(mappingState);panel.appendChild(mappingMode);panel.appendChild(rowsNode);panel.appendChild(add);panel.appendChild(feedback);render();
    return {node:panel,dirty:dirty,update:update,valid:valid,reset:function(){draft=copy(saved);render();},
        checkFresh:function(){
            if(!dirty())return Promise.resolve();
            return freshUplinkConfig(conf).then(function(values){
                if(!values||!values.main)throw new Error(_('Unable to verify saved uplink mapping. Reload before editing.'));
                var current={mode:values.main.uplink_scopes_enabled==null?'0':values.main.uplink_scopes_enabled,
                    rows:Object.keys(values).filter(function(k){return values[k]['.type']==='uplink';}).map(function(k){var r=values[k];return {sid:r['.name']||k,name:r.interface==null?'':r.interface,id:r.scope_id==null?'':r.scope_id};})};
                if(!same(current,saved))throw new Error(_('Saved uplink mapping changed. Reload before editing.'));
            });
        },
        stage:function(){
            if(!dirty())return;
            if(!same(read(),saved))throw new Error(_('Saved uplink mapping changed. Reload before editing.'));
            var error=valid();if(error)throw new Error(error);
            if(draft.mode!==saved.mode)uci.set(conf,'main','uplink_scopes_enabled',draft.mode);
            saved.rows.forEach(function(old){if(!draft.rows.some(function(r){return r.sid===old.sid;}))uci.remove(conf,old.sid);});
            draft.rows.forEach(function(r){
                var old=saved.rows.find(function(x){return x.sid===r.sid;});
                if(!old){var sid=uci.add(conf,'uplink');uci.set(conf,sid,'interface',r.name);uci.set(conf,sid,'scope_id',r.id);}
                else {if(old.name!==r.name)uci.set(conf,r.sid,'interface',r.name);if(old.id!==r.id)uci.set(conf,r.sid,'scope_id',r.id);}
            });
        },
        saved:function(){
            var next=read();
            if(semantic(next)!==semantic(draft))throw new Error(_('Unable to verify saved uplink mapping. Reload before editing.'));
            saved=next;draft=copy(next);render();
        }
    };
}

return view.extend({
    load: function() { return Promise.all([uci.load('nicx-telemetry'), status().catch(function(){return null;})]); },
    render: function(data) {
        var writable=typeof L.hasViewPermission!=='function'||L.hasViewPermission();
        var busy=false,statusGeneration=0,configurationUnverified=false,actionButtons=[];
        var m = new form.Map('nicx-telemetry', _('Collection and privacy'), _('The dashboard can adjust collection within local limits. Monitoring does not control router networking.'));
        var uplinks=uplinkDraft(function(){return writable&&!busy&&!configurationUnverified&&String(uci.get('nicx-telemetry','main','protocol_version'))==='2';});
        if(typeof m.save==='function'){
            var nativeSave=m.save;
            m.save=function(){
                if(staleConfig())return Promise.reject(new Error(actionError('v2_fresh_configuration_required')));
                if(busy||configurationUnverified)return Promise.reject(new Error(_('Wait for the current action to finish, or reload LuCI to verify the saved configuration.')));
                var changed=uplinks.dirty(),staging=false;
                if(changed&&(!writable||String(uci.get('nicx-telemetry','main','protocol_version'))!=='2'))return Promise.reject(new Error(_('Uplink mapping edits require writable V2 settings.')));
                if(changed&&uplinks.valid())return Promise.reject(new Error(uplinks.valid()));
                busy=true;syncActions();
                var map=this,cb=arguments[0],silent=arguments[1];
                return Promise.resolve().then(function(){
                    return nativeSave.call(map,function(){
                        return (changed?uplinks.checkFresh():Promise.resolve()).then(function(){
                            if(changed){staging=true;uplinks.stage();}
                            return typeof cb==='function'?cb():undefined;
                        });
                    },silent);
                }).then(function(result){if(changed)uplinks.saved();clearPresetUndo();return result;}).catch(function(e){
                    if(staging)configurationUnverified=true;
                    throw e;
                }).finally(function(){busy=false;syncActions();});
            };
        }
        if(typeof m.reset==='function'){
            var nativeReset=m.reset;
            m.reset=function(){var map=this,args=arguments;return Promise.resolve(nativeReset.apply(map,args)).then(function(result){uplinks.reset();clearPresetUndo();return result;});};
        }
        var s = m.section(form.NamedSection, 'main', 'telemetry');
        s.tab('connection', _('Service'));
        s.tab('cadence', _('Collection'));
        s.tab('v2core', _('Core schedules'));
        s.tab('v2network', _('Network schedules'));
        s.tab('v2system', _('System schedules'));
        s.tab('privacy', _('Privacy & diagnostics'));
        s.tab('probes', _('Reachability'));
        s.tab('services', _('Service statistics'));
        var o = s.taboption('connection', form.Flag, 'enabled', _('Enable telemetry')); o.rmempty = false;
        o.validate=function(section,value){
            if(String(value)!=='1')return true;
            var t=target();
            return t&&t.state==='configured'&&uci.get('nicx-telemetry','main','endpoint')===t.origin&&configured()?true:
                _('Verify and bind the package-selected destination before enabling telemetry.');
        };
        o = s.taboption('connection', form.Value, 'endpoint', _('Worker HTTPS origin'), _('Saved destination; the installed package selects the target environment.'));
        o.placeholder = _('Not configured');
        o.readonly = true;
        o.description = _('The package selects the destination. Use Connection to bind a destination-specific credential; do not edit the origin manually.');
        o.validate = function(section, value) {
            if (!value) return true;
            return validOrigin(value) ? true : _('Enter an HTTPS origin with a public domain name.');
        };
        o = s.taboption('cadence', form.Flag, 'adaptive_sampling', _('Reduce collection under sustained pressure'), _('Slows collection when CPU, memory or buffer pressure persists; restores normal intervals after recovery.'));o.rmempty = false;
        o = s.taboption('connection', form.Value, 'device_id', _('Device ID')); o.readonly = true;
        // All 17 registry rows: empty values use the compiled balanced defaults.
        // A positive point count selects count mode; zero selects interval mode.
        var scheduleRows = v2ScheduleRows;
        scheduleRows.forEach(function(row){
            var key='v2_'+row[0]+'_', label=row[0].replace(/_/g,' ');
            var tab=['cpu','memory','traffic','pressure','temperature'].indexOf(row[0])>=0?'v2core':
                ['connectivity','wifi','sqm','cake_tins','conntrack','routing'].indexOf(row[0])>=0?'v2network':'v2system';
            var enabled=s.taboption(tab,form.Flag,key+'enabled',label+' — '+_('enabled'));
            enabled.default='1';enabled.rmempty=false;
            var sample=s.taboption(tab,form.Value,key+'sample',label+' — '+_('sample seconds'),_('Range: %s–%s s; default: %s s.').format(row[3],row[4],row[1]));
            sample.datatype='range(%s,%s)'.format(row[3],row[4]);sample.placeholder=String(row[1]);sample.validate=function(section,value){return Number.isInteger(scheduleInteger(value,row[3],row[4],row[1]))?true:_('Enter a whole number without leading zeros.');};
            var publish=s.taboption(tab,form.Value,key+'publish',label+' — '+_('publish seconds'),_('Range: 15–3600 s; default: %s s.').format(row[2]));
            publish.datatype='range(15,3600)';publish.placeholder=String(row[2]);publish.validate=function(section,value){return Number.isInteger(scheduleInteger(value,15,3600,row[2]))?true:_('Enter a whole number without leading zeros.');};
            var points=s.taboption(tab,form.Value,key+'points',label+' — '+_('points per window (0 = interval)'),_('Range: 0–720; default: 0.'));
            points.datatype='range(0,720)';points.placeholder='0';
            function validPair(seconds,n){
                if(!Number.isInteger(seconds)||seconds<15||seconds>3600||!Number.isInteger(n)||n<0||n>720)
                    return _('Enter whole seconds and a whole point count within the allowed range.');
                return n===0||(seconds>=n*row[3]&&seconds<=n*row[4])?true:_('Point count is outside the supported interval range.');
            }
            points.validate=function(section,value){return validPair(scheduleInteger(publish.formvalue(section),15,3600,row[2]),scheduleInteger(value,0,720,0));};
            publish.validate=function(section,value){return validPair(scheduleInteger(value,15,3600,row[2]),scheduleInteger(points.formvalue(section),0,720,0));};
            [enabled,sample,publish,points].forEach(function(opt){opt.retain=true;});
        });
        o = s.taboption('privacy', form.Flag, 'logs_enabled', _('Export redacted system logs'));o.rmempty = false;
        o = s.taboption('privacy', form.ListValue, 'log_severity', _('Log threshold'));o.depends('logs_enabled','1');o.retain=true;
        [['0',_('Emergency')],['1',_('Alert')],['2',_('Critical')],['3',_('Error')],['4',_('Warning')],['5',_('Notice')],['6',_('Information')],['7',_('Debug')]].forEach(function(item) {o.value(item[0],item[1]);});
        o = s.taboption('privacy', form.Flag, 'diagnostics_enabled', _('Allow requested snapshots'), _('V2 also requires the separate local dashboard-request opt-in below. Requires permission here and in the dashboard. Cached summaries, installed packages or explicit Qualcomm read-only hardware snapshots. No arbitrary files, commands or debugfs changes.'));o.rmempty = false;
        o = s.taboption('privacy', form.Flag, 'v2_remote_diagnostics', _('Allow V2 dashboard diagnostic requests'), _('Requires Allow requested snapshots above; only fixed read-only snapshot types.'));o.default='0';
        o = s.taboption('probes', form.Flag, 'probes_enabled', _('Optional internet reachability checks'), _('Bounded IPv4/IPv6 and gateway reachability checks and DNS lookup. Uses the connectivity stream schedule. ICMP filtering can look like packet loss.'));o.rmempty = false;
        o = s.taboption('probes', form.Value, 'probe_ipv4', _('IPv4 probe address'));o.datatype = 'ip4addr';o.depends('probes_enabled','1');o.retain=true;
        o = s.taboption('probes', form.Value, 'probe_ipv6', _('IPv6 probe address'));o.datatype = 'ip6addr';o.depends('probes_enabled','1');o.retain=true;
        o = s.taboption('services', form.Flag, 'autorate_stats_enabled', _('Export CAKE autorate service and configured rates'), _('Enable after the matching monitor Preview is activated. Reads bounded numeric settings, recent controller summary and change-attempt records, and procd status; does not execute controller scripts or alter SQM.'));o.rmempty=false;o.default='0';
        o = s.taboption('services', form.Flag, 'adguard_stats_enabled', _('Export AdGuard Home aggregate statistics'), _('Optional numeric one-hour DNS statistics only, no domains or client addresses. Enter the exact local IPv4 listener (loopback preferred); it must be assigned to this router. If protected, configure a root-only adguard.netrc file using SSH; do not disable authentication.'));o.rmempty = false;o.default = '0';
        o = s.taboption('services', form.Flag, 'adguard_details_enabled', _('Export additional AdGuard protection statistics'), _('Enable after the matching Preview is deployed. Reads numeric protection totals and, when query logging is enabled, a small aggregate sample. No query names, clients or individual records are uploaded.'));o.default='0';o.depends('adguard_stats_enabled','1');o.retain=true;
        o = s.taboption('services', form.Value, 'adguard_stats_address', _('AdGuard Home local IPv4 address'));o.datatype = 'ip4addr';o.default = '127.0.0.1';o.depends('adguard_stats_enabled','1');o.retain=true;
        o = s.taboption('services', form.Value, 'adguard_stats_port', _('AdGuard Home local HTTP port'));o.datatype = 'range(1,65535)';o.default = '3000';o.depends('adguard_stats_enabled','1');


        var previewFeedback=E('p',{'class':'cbi-value-description','role':'status','aria-live':'polite'},_('Estimate planned V2 work using current form values.'));
        var previewDetails=E('div',{'class':'nicx-muted nicx-estimate-results'},'');
        var previewState=E('p',{'class':'nicx-estimate-state'},'');
        var estimatedInputs=null;
        function draftScheduleValue(key){
            var options=m.lookupOption(key,'main');
            if(options&&options[0]&&typeof options[0].formvalue==='function'){
                var value=options[0].formvalue('main');
                if(value!=null)return String(value);
            }
            return uci.get('nicx-telemetry','main',key);
        }
        function scheduleSignature(){
            return JSON.stringify(scheduleRows.map(function(row){
                return ['enabled','sample','publish','points'].map(function(suffix){return draftScheduleValue('v2_'+row[0]+'_'+suffix);});
            }));
        }
        function showEstimateState(){
            var text=estimatedInputs===null?_('No current draft estimate.'):
                estimatedInputs===scheduleSignature()?_('Estimate matches these draft schedule fields; not an applied policy.'):
                _('Estimate outdated: draft schedule fields changed. Preview again.');
            if(previewState.textContent!==text)previewState.textContent=text;
        }
        var previewButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            var preview=previewV2Cadence(scheduleRows,draftScheduleValue);
            estimatedInputs=null;
            previewDetails.textContent='';
            showEstimateState();
            if(preview.invalid.length){previewFeedback.textContent=_('Correct invalid schedules: ')+preview.invalid.join(', ');return;}
            estimatedInputs=scheduleSignature();showEstimateState();
            previewFeedback.textContent=_('%s enabled streams; %s planned observations/day, %s in closed publication windows; %s distinct publication or heartbeat deadlines/day.').format(preview.enabled,preview.attempts,preview.published,preview.deadlines);
            function mb(bytes){return (bytes/1000000).toFixed(2)+' MB';}
            function kib(bytes){return Math.ceil(bytes/1024)+' KiB';}
            var rows=preview.perStream.map(function(r){return E('li',{},r.name.replace(/_/g,' ')+': '+r.attempts+' '+_('points/day')+' · '+mb(r.charge)+' '+_('item charge at cap')+' · '+(r.fixtureCharge===null?_('no fixture'):mb(r.fixtureCharge)+' '+_('reference charge')+' ('+r.fixtureStatus+'; '+_('observed item')+' '+r.fixtureObserved+' B)')+' · '+kib(r.allocation)+' / '+(r.fixtureAllocation===null?_('unknown'):kib(r.fixtureAllocation))+' '+_('largest window allocation (cap / reference)')+' · '+r.splitWindows+' '+_('windows over point cap'));});
            var allocation=finite(currentStatus&&currentStatus.state_bytes),limit=finite(currentStatus&&currentStatus.state_limit_bytes);
            var saved=previewV2Cadence(scheduleRows,function(key){return uci.get('nicx-telemetry','main',key);});
            var delta=preview.attempts-saved.attempts;
            previewDetails.appendChild(E('div',{},[
                E('h4',{},_('Daily item charge: modeled, not measured')),
                E('dl',{'class':'nicx-status-grid'},[
                    E('div',{'class':'nicx-status-cell'},[E('dt',{},_('Protocol caps')),E('dd',{},mb(preview.charge))]),
                    E('div',{'class':'nicx-status-cell'},[E('dt',{},_('Reference sizes or cap fallback')),E('dd',{},mb(preview.fixtureCharge))])]),
                E('p',{},_('Reference estimates include a four-byte modeling allowance per item, not a conservative expanded JSON bound or physical storage, HTTP or compressed transfer. A full identical retransmission of each item would double these item-charge totals.')),
                E('p',{},_('Batch lower bounds assuming immediate sends at each aligned deadline: %s at caps; %s at reference sizes or cap fallback. %s cap-sized deadlines require multiple batches. Not a request forecast: real sizes, packing, heartbeat coalescing, retries, splits and backoff change results.').format(preview.capBatches,preview.fixtureBatches,preview.splitDeadlines)),
                E('p',{},_('Largest coincident closed-window spool allocation: %s at caps / %s with reference sizes or cap fallback (4 KiB file blocks; excludes open windows, pending copies, directories and backlog).').format(kib(preview.peakAllocation),kib(preview.peakFixtureAllocation))),
                E('h4',{},_('Last reported local allocation')),
                E('p',{},allocation===null||limit===null?_('Local state budget not reported.'):_('Last reported local state allocation: %s / %s configured limit; this tmpfs/status subset is not total RAM or a forecast.').format(kib(allocation),kib(limit))),
                E('h4',{},_('Stored versus draft schedule')),
                E('p',{},saved.invalid.length?_('Stored configuration has invalid schedules; no comparison available.'):_('Stored configuration: %s planned points/day. Draft difference: %s points/day. Stored settings may include unapplied changes; neither estimate proves the running schedule.').format(saved.attempts,(delta>0?'+':'')+delta)),
                E('p',{},_('Reference estimates use six 65-second native C target fixture runs and may understate real payloads. This is not a router performance, storage, CPU, transfer, event-load or RAM measurement.')),
                E('details',{'class':'nicx-details'},[E('summary',{},_('Reference methodology')),E('p',{},_('Reference sizes are from six 65-second native C target fixture runs (three presets on emulated signed Stable and Development roots). Unavailable or skipped-only sources use protocol caps, not their small response sizes. Partial or synthetic sources can still understate real payloads; this is not router performance, database allocation, CPU cost, compressed transfer, event load or physical RAM.'))]),
                preview.splitDeadlines>0?E('p',{'class':'nicx-model-warning'},_('Budget warning: %s aligned deadlines require multiple batches at item caps. The estimate is not a free-tier or whole-state safety guarantee.').format(preview.splitDeadlines)):null,
                preview.deadlines>1440?E('p',{'class':'nicx-model-warning'},_('Budget warning: more than 1,440 aligned deadline opportunities per day. Faster reporting may consume more requests, CPU and storage.')):null,
                preview.peakPoints>=v2SpoolLimits.records?E('p',{'class':'nicx-model-warning'},_('Budget warning: a coincident closed window reaches the native 128-record queue limit at planned points. Publication splits or explicit loss may occur; reduce points or shorten windows.')):null,
                preview.peakOrdinaryAllocation>=v2SpoolLimits.ordinary?E('p',{'class':'nicx-model-warning'},_('Budget warning: coincident ordinary closed-window allocation at caps reaches the native 384 KiB ordinary queue budget. The 128 KiB protected reserve is not available to ordinary records.')):null,
                preview.peakAllocation>=v2SpoolLimits.total?E('p',{'class':'nicx-model-warning'},_('Budget warning: coincident closed-window allocation at caps reaches the native 512 KiB queue budget. Open windows, backlog and pending copies are additional; this is not a total RAM forecast.')):null,
                limit!==null&&preview.peakAllocation>=limit?E('p',{'class':'nicx-model-warning'},_('Budget warning: even estimated closed-window allocation at caps reaches the reported local allocation limit. Reduce workload before applying; this is not a total RAM measurement.')):null,

                E('details',{'class':'nicx-details nicx-estimate-details'},[E('summary',{},_('Per-stream resource estimate')),E('ul',{},rows)]),
                E('p',{},_('Preview uses draft settings, not the running schedule. Save & Apply to change settings. The dashboard configuration view reports the applied policy revision; actual intervals may differ due to missed slots, failures and adaptive deferral.'))
            ]));
        }},_('Preview V2 schedule workload'));
        var presetFeedback=E('p',{'class':'nicx-muted','role':'status','aria-live':'polite'},'');
        var presetChoice=E('select',{'aria-label':_('Collection preset')},[
            E('option',{'value':'economy'},_('Economy')),E('option',{'value':'balanced','selected':'selected'},_('Balanced (default)')),
            E('option',{'value':'live'},_('Live (provisional)'))
        ]);
        var templateSummary=E('p',{'class':'nicx-template-summary'},'');
        function showTemplateSummary(){
            var values=v2PresetValues(presetChoice.value,scheduleRows);
            if(!values)return;
            var keys=Object.keys(values), changed=keys.filter(function(key){return String(draftScheduleValue(key)==null?'':draftScheduleValue(key))!==values[key];}).length;
            var text=_('Selected template would replace %s of %s interval/count draft fields. It is not the running profile.').format(changed,keys.length);
            if(templateSummary.textContent!==text)templateSummary.textContent=text;
        }
        presetChoice.addEventListener('change',showTemplateSummary);
        var previousDraft=null,appliedDraft=null;
        function clearPresetUndo(){previousDraft=null;appliedDraft=null;presetFeedback.textContent='';syncPresets();estimatedInputs=null;showEstimateState();}
        function resolveScheduleWidget(key){
            var options=m.lookupOption(key,'main'),o=options&&options[0];
            if(!o||o.readonly||typeof o.getUIElement!=='function'||typeof o.formvalue!=='function')return null;
            var widget=o.getUIElement('main');
            if(!widget||typeof widget.setValue!=='function')return null;
            return {value:o.formvalue('main'),set:function(v){widget.setValue(v);}};
        }
        function presetAllowed(){return writable&&!busy&&!configurationUnverified&&String(uci.get('nicx-telemetry','main','protocol_version'))==='2';}
        function syncPresets(){
            presetChoice.disabled=!presetAllowed();presetButton.disabled=!presetAllowed();
            undoPreset.disabled=!presetAllowed()||!previousDraft;
        }
        var presetButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            if(!presetAllowed())return;
            var values=v2PresetValues(presetChoice.value,scheduleRows);
            if(!values)return;
            var result=replaceScheduleDraft(values,resolveScheduleWidget);
            if(!result.ok){previousDraft=null;appliedDraft=null;syncPresets();presetFeedback.textContent=result.restored?_('Schedule fields unavailable. No preset was applied.'):_('Draft could not be restored. Reset the form before saving.');return;}
            previousDraft=result.previous;appliedDraft=values;
            presetFeedback.textContent=_('Preset loaded into draft only. Previous interval/count values replaced; stream enabled flags and other settings unchanged. Review the estimate before Save & Apply.')+(presetChoice.value==='live'?' '+_('Live is provisional: native target performance and provider capacity are not yet established.'):'');
            syncPresets();previewButton.click();
        }},_('Load preset into draft'));
        var undoPreset=E('button',{'type':'button','class':'cbi-button','disabled':'disabled','click':function(){
            if(!presetAllowed()||!previousDraft)return;
            // Do not discard later manual edits under the guise of undo.
            var edited=Object.keys(appliedDraft).some(function(key){var field=resolveScheduleWidget(key);return !field||String(field.value)!==appliedDraft[key];});
            if(edited){presetFeedback.textContent=_('Draft changed after loading the preset. Undo would overwrite manual edits; use Reset or edit the fields directly.');previousDraft=null;appliedDraft=null;syncPresets();return;}
            var result=replaceScheduleDraft(previousDraft,resolveScheduleWidget);
            previousDraft=null;appliedDraft=null;syncPresets();
            presetFeedback.textContent=result.ok?_('Previous draft schedule restored. Nothing saved.'):_('Unable to restore the draft. Review the fields or Reset before saving.');
            previewButton.click();
        }},_('Undo last loaded preset'));
        var schedulePreview=E('section',{'class':'cbi-section nicx-section nicx-schedule-preview','id':'nicx-schedule-estimate'},[
            E('h3',{'tabindex':'-1'},_('V2 schedule estimate')),
            E('p',{'class':'nicx-muted'},_('Economy reduces periodic collection. Balanced uses compiled defaults. Live increases collection and is provisional. Loading a preset replaces draft intervals and point counts for all 17 periodic streams, including disabled streams; it never enables a stream, changes consent, billing, retention, or saves settings.')),
            E('div',{'class':'nicx-preset-controls'},[E('label',{},[_('Collection preset'),presetChoice]),E('div',{'class':'nicx-action-grid'},[presetButton,undoPreset])]),templateSummary,presetFeedback,
            previewButton,previewFeedback,previewState,previewDetails,
            E('p',{'class':'nicx-muted'},_('Presets do not change retention: raw 3 days, hourly 30 days, daily 180 days, weekly 2 years, monthly 5 years, yearly 10 years, billing 400 days, events 7 days; existing caps and replay horizons remain.'))
        ]);

        var config={enabled:uci.get('nicx-telemetry','main','enabled'),device_id:uci.get('nicx-telemetry','main','device_id')};
        var currentStatus=data[1], observedAt=performance.now(), needsFreshStatus=false;
        function displayedStatus(){return agedStatus(currentStatus,observedAt,performance.now());}
        var dashboard,connectionDashboard,originText,identityText,observedIdentityText,channelText,targetText,destinationIdentity,connectionHint,recovery,setup;
        var recoveryInitialized=false;
        function target(){return needsFreshStatus?null:releaseTarget(currentStatus);}
        function destination(feedback,allowBinding){
            var t=target(), saved=uci.get('nicx-telemetry','main','endpoint')||'';
            if(!t||t.state==='unknown'||t.state==='invalid_config'){
                setActionFeedback(feedback,_('Package destination unavailable or invalid. Refresh status and verify the installed packages before changing credentials.'),'error');return null;
            }
            if(t.state==='configured'&&saved===t.origin)return t;
            if(allowBinding&&(t.state==='needs_binding'||t.state==='switch_required')){
                if(String(uci.get('nicx-telemetry','main','enabled'))==='0')return t;
                setActionFeedback(feedback,_('Disable telemetry in Collection & privacy and Save & Apply before initial binding or scope replacement.'),'error');return null;
            }
            setActionFeedback(feedback,_('Destination binding required. Complete the approved transfer and bind the same device using a fresh credential from the selected environment.'),'error');return null;
        }
        function sameDestination(feedback,expected,allowBinding){
            var t=destination(feedback,allowBinding);
            return t&&t.origin===expected?t:null;
        }
        function configured(){return Boolean(uci.get('nicx-telemetry','main','device_id'));}
        function unsaved(){return uplinks.dirty()||(s.children||[]).some(function(o){return !o.readonly&&typeof o.formvalue==='function'&&o.isActive('main')&&o.formvalue('main')!==null&&String(o.formvalue('main'))!==String(o.cfgvalue('main')==null?(o.default==null?'':o.default):o.cfgvalue('main'));});}
        function canChange(feedback){if(!writable||busy)return false;if(configurationUnverified){setActionFeedback(feedback,_('Reload LuCI to verify the saved connection before continuing.'),'error');return false;}if(unsaved()){setActionFeedback(feedback,_('Save & Apply or Reset your settings before changing the connection or restarting.'),'error');return false;}return true;}
        function staleConfig(){return String(uci.get('nicx-telemetry','main','protocol_version'))!=='2';}
        function freshConfigAllowed(feedback){
            if(staleConfig()){
                setActionFeedback(feedback,actionError('v2_fresh_configuration_required'),'error');
                return false;
            }
            return true;
        }
        // First binding requires disabled telemetry; an existing configured V2
        // identity can use normal connection tests and same-device recovery.
        // Replacing a predecessor still requires the separate disabled gate.
        function bindingConfigAllowed(feedback){
            if(!freshConfigAllowed(feedback))return false;
            if(!configured()&&String(uci.get('nicx-telemetry','main','enabled'))!=='0'){
                setActionFeedback(feedback,actionError('v2_binding_requires_disabled'),'error');
                return false;
            }
            return true;
        }
        function syncActions(){uplinks.update();syncPresets();actionButtons.forEach(function(button){button.disabled=!writable||busy||configurationUnverified||(button===tokenButton&&!configured())||((button===successorButton||button===successorRecoveryButton)&&!successorAllowed());});}
        function afterAppliedSettings(operation) {
            // The form can be clean after Save while server-side UCI deltas are still pending.
            // Never commit identity or restart against that ambiguous configuration.
            return uci.changes().then(function(changes){
                if(changes&&changes['nicx-telemetry']&&changes['nicx-telemetry'].length)
                    return {ok:false,error:'unapplied_settings'};
                return operation();
            },function(){return {ok:false,error:'settings_unconfirmed'};});
        }
        function runManaged(button,feedback,operation,pending,success){
            if(busy||!writable||button.disabled)return Promise.resolve({ok:false,ignored:true});
            var result=runAction(button,feedback,operation,pending,success);busy=true;statusGeneration++;syncActions();
            return result.finally(function(){busy=false;syncActions();});
        }
        var health = makeStatusPanel(currentStatus,config);
        function feedbackNode() { return E('p', {'class':'cbi-value-description', 'role':'status', 'aria-live':'polite'}, ''); }
        function actionRow(label, operation, pending, success) {
            var feedback = feedbackNode();
            var button = E('button', {'type':'button', 'class':'cbi-button cbi-button-action', 'click':function() {
                if(label===_('Restart telemetry')?(!freshConfigAllowed(feedback)||!canChange(feedback)):!bindingConfigAllowed(feedback))return;
                if(!destination(feedback,false))return;
                return runManaged(button, feedback, label===_('Restart telemetry')?function(){return afterAppliedSettings(operation);}:operation, pending, success);
            }}, label);
            actionButtons.push(button);
            return {button:button, feedback:feedback, row:E('div', {'class':'nicx-action'}, [button,feedback])};
        }
        var enrollFeedback = feedbackNode();
        var enrollButton = E('button', {'type':'button','class':'cbi-button cbi-button-action','click':function() {
            if(!canChange(enrollFeedback)||!bindingConfigAllowed(enrollFeedback))return;
            var selectedTarget=destination(enrollFeedback,true);
            if(!selectedTarget)return;
            if(selectedTarget.state==='switch_required'||(configured()&&selectedTarget.state!=='configured')){
                setActionFeedback(enrollFeedback,_('Keep the original device identity. Use destination-specific binding after the approved transfer, not new enrollment.'),'error');return;
            }
            var endpointInput = E('input', {'class':'cbi-input-text','type':'url','value':selectedTarget.origin,'readonly':'readonly','aria-label':_('Worker HTTPS origin')});
            var nameInput = E('input', {'class':'cbi-input-text','type':'text','value':'','maxlength':'64','placeholder':'Home router','aria-label':_('Device name')});
            var tokenInput = E('input', {'class':'cbi-input-text','type':'password','autocomplete':'off','maxlength':'68','aria-label':_('One-use enrollment token')});
            var modalFeedback = feedbackNode();
            var cancel = E('button', {'type':'button','class':'cbi-button','click':function() {
                tokenInput.value='';ui.hideModal();setActionFeedback(enrollFeedback,_('Enrollment cancelled.'),'cancelled');
            }},_('Cancel'));
            var submit = E('button', {'type':'button','class':'cbi-button cbi-button-positive','click':function() {
                var submittedOrigin = endpointInput.value.trim(), submittedName = nameInput.value.trim();
                var firstBinding=!configured();
                if(!bindingConfigAllowed(modalFeedback))return Promise.resolve();
                var currentTarget=sameDestination(modalFeedback,selectedTarget.origin,true);
                if(!currentTarget||currentTarget.state==='switch_required'||(configured()&&currentTarget.state!=='configured')||submittedOrigin!==currentTarget.origin)return Promise.resolve();
                if (!submittedName.trim()) {
                    setActionFeedback(modalFeedback,_('Enter a device name before enrolling.'),'error');
                    if (nameInput.focus) nameInput.focus();
                    return Promise.resolve();
                }
                if(!validOrigin(submittedOrigin)||!validEnrollmentToken(tokenInput.value)){
                    setActionFeedback(modalFeedback,_('Enter a valid HTTPS origin and complete enrollment token.'),'error');return Promise.resolve();
                }
                if(!window.confirm(_('Connect to %s? Enrollment can create a new device. Native V2 refuses incompatible retained producer state; use credential recovery for an existing identity.').format(submittedOrigin)))return Promise.resolve();
                var token = tokenInput.value;tokenInput.value='';cancel.disabled=true;enrollButton.disabled=true;endpointInput.disabled=true;nameInput.disabled=true;tokenInput.disabled=true;
                return runManaged(submit,[modalFeedback,enrollFeedback],function() {
                    return afterAppliedSettings(function(){var t=sameDestination(modalFeedback,submittedOrigin,true);return t&&t.state!=='switch_required'&&(!configured()||t.state==='configured')?enroll(submittedOrigin,token,submittedName,2):{ok:false,error:'v2_destination_binding_required'};}).finally(function(){token='';});
                },_('Enrolling router…'),function(result) {
                    return result.restart_required ? _('Enrollment saved. Restart telemetry to use the new device ID.') : (result.restarted ? _('Router enrolled; telemetry restarted with the new device ID.') : _('Router enrolled. Enable telemetry and Save & Apply to start.'));
                }).then(function(result) {
                    if(result.ok) {
                        configurationUnverified=true;
                        // Enrollment committed on the router. Reload, never stage an additional identity delta.
                        return Promise.resolve().then(function(){
                            uci.unload('nicx-telemetry');
                            return uci.load('nicx-telemetry');
                        }).then(function(){
                            if(firstBinding&&(String(uci.get('nicx-telemetry','main','protocol_version'))!=='2'||String(uci.get('nicx-telemetry','main','enabled'))!=='0'))throw Error('initial binding verification failed');
                            ['endpoint','device_id'].forEach(function(key) {
                                var option=m.lookupOption(key,'main')[0];
                                var value=uci.get('nicx-telemetry','main',key);
                                var widget=option && option.getUIElement('main');
                                if(widget)widget.setValue(value||'');
                                if(option&&typeof option.cfgvalue==='function')option.cfgvalue('main',value);
                            });
                            updateConnection();configurationUnverified=false;
                        }).catch(function(){
                            setActionFeedback(enrollFeedback,_('Enrollment succeeded, but saved settings could not be reloaded. Reload LuCI before saving or changing the connection.'),'error');
                            configurationUnverified=true;
                        }).finally(function(){
                            currentStatus=null;needsFreshStatus=true;health.unavailable();
                            ui.hideModal();syncActions();refreshStatus();
                        });
                    }
                }).finally(function(){cancel.disabled=false;endpointInput.disabled=false;nameInput.disabled=false;tokenInput.disabled=false;syncActions();});
            }},_('Enroll'));
            ui.showModal(_('Connect this router'),[
                E('p',{},_('Create a short-lived enrollment token in the dashboard. Re-enrollment can create a new cloud identity. Native V2 refuses incompatible retained producer state; do not discard queued observations or use enrollment for credential rotation. A reviewed migration is required to change identity safely.')),
                E('div',{'class':'nicx-modal-fields'},[E('label',{},[_('HTTPS destination'),endpointInput]),E('label',{},[_('Device name'),nameInput]),E('label',{},[_('One-use token'),tokenInput])]),
                modalFeedback,E('div',{'class':'right'},[cancel,submit])
            ]);
        }},_('Enroll router'));
        actionButtons.push(enrollButton);
        var testAction=actionRow(_('Test connection'),test,_('Testing saved HTTPS connection and credentials…'),_('Connection verified: HTTPS and device authentication succeeded.'));
        var restartAction=actionRow(_('Restart telemetry'),restart,_('Restarting telemetry using saved settings…'),_('Restart completed. The status above will confirm whether telemetry is running.'));
        var tokenFeedback=feedbackNode();
        var tokenButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            if(!canChange(tokenFeedback)||!freshConfigAllowed(tokenFeedback)||!configured()||!destination(tokenFeedback,false))return;
            var tokenInput=E('input',{'type':'password','autocomplete':'off','maxlength':'68','class':'cbi-input-text','aria-label':_('New device credential')});
            var modalFeedback=feedbackNode();
            var cancel=E('button',{'type':'button','class':'cbi-button','click':function(){tokenInput.value='';ui.hideModal();setActionFeedback(tokenFeedback,_('Credential replacement cancelled.'),'cancelled');}},_('Cancel'));
            var submit=E('button',{'type':'button','class':'cbi-button cbi-button-positive','click':function(){
                if(!validDeviceToken(tokenInput.value)){setActionFeedback(modalFeedback,_('Paste the complete new device credential.'),'error');return Promise.resolve();}
                var token=tokenInput.value;tokenInput.value='';cancel.disabled=true;tokenButton.disabled=true;tokenInput.disabled=true;
                return runManaged(submit,[modalFeedback,tokenFeedback],function(){return afterAppliedSettings(function(){return destination(modalFeedback,false)?setToken(token):{ok:false,error:'v2_destination_binding_required'};}).finally(function(){token='';});},_('Saving the new credential…'),function(result){return result.restart_required?_('Credential saved; restart telemetry.'):_('Credential saved. The next upload will use it.');})
                    .then(function(result){if(result.ok)ui.hideModal();})
                    .finally(function(){cancel.disabled=false;tokenInput.disabled=false;syncActions();});
            }},_('Replace credential'));
            ui.showModal(_('Replace device credential'),[E('p',{},_('Paste the credential returned by dashboard rotation. The router ID is kept.')),E('div',{'class':'nicx-modal-fields'},[E('label',{},[_('New device credential'),tokenInput])]),modalFeedback,E('div',{'class':'right'},[cancel,submit])]);
        }},_('Replace rotated credential'));
        function applyV2Binding(result,feedback,requireDisabled) {
            if (!result.ok) return Promise.resolve();
            configurationUnverified=true;
            return Promise.resolve().then(function(){uci.unload('nicx-telemetry');return uci.load('nicx-telemetry');}).then(function(){
                if(String(uci.get('nicx-telemetry','main','protocol_version'))!=='2'||
                    (result.device_id&&uci.get('nicx-telemetry','main','device_id')!==result.device_id)||
                    (result.endpoint&&uci.get('nicx-telemetry','main','endpoint')!==result.endpoint)||
                    (requireDisabled&&uci.get('nicx-telemetry','main','enabled')!=='0'))throw Error('binding verification failed');
                ['endpoint','device_id'].forEach(function(key){
                    var value=uci.get('nicx-telemetry','main',key), option=m.lookupOption(key,'main')[0];
                    var widget=option&&option.getUIElement('main');
                    if(widget)widget.setValue(value||'');
                    if(option&&typeof option.cfgvalue==='function')option.cfgvalue('main',value);
                });
                updateConnection();configurationUnverified=false;
            }).catch(function(){setActionFeedback(feedback||recoveryFeedback,_('Binding saved, but verification of local settings failed. Reload LuCI before continuing.'),'error');})
            .finally(function(){currentStatus=null;needsFreshStatus=true;health.unavailable();syncActions();refreshStatus();});
        }
        var bindFeedback=feedbackNode();
        var bindButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            if(!canChange(bindFeedback)||!bindingConfigAllowed(bindFeedback))return;
            var selectedTarget=destination(bindFeedback,true);
            if(!selectedTarget)return;
            var retainedId=uci.get('nicx-telemetry','main','device_id')||'';
            var origin=E('input',{'class':'cbi-input-text','type':'url','value':selectedTarget.origin,'readonly':'readonly','aria-label':_('Existing device Worker origin')});
            var device=E('input',{'class':'cbi-input-text','type':'text','maxlength':'36','value':retainedId,'aria-label':_('Existing device ID')});
            if(retainedId)device.readOnly=true;
            var secret=E('input',{'class':'cbi-input-text','type':'password','autocomplete':'off','maxlength':'68','aria-label':_('Replacement V2 token')});
            var feedback=feedbackNode();
            var cancel=E('button',{'type':'button','class':'cbi-button','click':function(){secret.value='';ui.hideModal();}},_('Cancel'));
            var submit=E('button',{'type':'button','class':'cbi-button cbi-button-positive','click':function(){
                if(!bindingConfigAllowed(feedback))return Promise.resolve();
                var t=sameDestination(feedback,selectedTarget.origin,true);
                if(!t)return Promise.resolve();
                var firstBinding=!configured()||t.state!=='configured', submittedId=device.value.trim();
                if(origin.value.trim()!==t.origin||!validDeviceId(submittedId)||!validDeviceToken(secret.value)||(retainedId&&submittedId!==retainedId)){
                    setActionFeedback(feedback,_('Use the selected destination, original device ID and complete fresh destination token.'),'error');return Promise.resolve();
                }
                var token=secret.value;secret.value='';cancel.disabled=true;bindButton.disabled=true;
                return runManaged(submit,[feedback,bindFeedback],function(){return afterAppliedSettings(function(){
                    var current=sameDestination(feedback,selectedTarget.origin,true);
                    if(!current||(retainedId&&uci.get('nicx-telemetry','main','device_id')!==retainedId))return {ok:false,error:'v2_destination_binding_required'};
                    return bindV2(selectedTarget.origin,submittedId,token,'');
                }).finally(function(){token='';});},_('Verifying and binding existing device…'),function(result){return result.restart_required?_('Binding saved; restart telemetry.'):_('Existing device binding saved.');})
                  .then(function(result){if(result.ok){return applyV2Binding(result,bindFeedback,firstBinding).then(function(){ui.hideModal();});}})
                  .finally(function(){cancel.disabled=false;syncActions();});
            }},_('Verify and bind'));
            ui.showModal(_('Bind existing V2 device'),[E('p',{},_('Use a fresh token from the selected destination dashboard for the same device ID. For an environment switch, complete the approved transfer and preserve queued data before binding. This action does not migrate history or create a new cloud device.')),E('div',{'class':'nicx-modal-fields'},[E('label',{},[_('Worker origin'),origin]),E('label',{},[_('Device ID'),device]),E('label',{},[_('Replacement token'),secret])]),feedback,E('div',{'class':'right'},[cancel,submit])]);
        }},_('Bind existing V2 device'));
        var recoveryFeedback=feedbackNode();
        var recoveryButton=E('button',{'type':'button','class':'cbi-button','click':function(){
            if(!canChange(recoveryFeedback)||!bindingConfigAllowed(recoveryFeedback))return;
            var t=target(), saved=uci.get('nicx-telemetry','main','endpoint')||'';
            if(!(t&&t.state==='needs_binding'&&(!saved||saved===t.origin)&&String(uci.get('nicx-telemetry','main','enabled'))==='0')&&!destination(recoveryFeedback,false))return;
            var firstBinding=!configured();
            return runManaged(recoveryButton,[recoveryFeedback],function(){return afterAppliedSettings(function(){return recoverV2('');});},_('Verifying saved V2 credential and recovering configuration…'),function(result){return result.restart_required?_('Binding recovered; restart telemetry.'):_('Saved V2 binding recovered.');}).then(function(result){return applyV2Binding(result,recoveryFeedback,firstBinding);});
        }},_('Recover saved V2 binding'));
        // Scope replacement is deliberately separate from routine credential
        // repair. Only the native RPC may verify/retire a retained journal.
        function successorAllowed(){
            var t=target();
            return !!t&&t.state==='configured'&&uci.get('nicx-telemetry','main','endpoint')===t.origin&&
                String(uci.get('nicx-telemetry','main','protocol_version'))==='2'&&
                uci.get('nicx-telemetry','main','enabled')==='0'&&
                validDeviceId(uci.get('nicx-telemetry','main','device_id'))&&
                validOrigin(uci.get('nicx-telemetry','main','endpoint'));
        }
        var successorFeedback=feedbackNode(),successorRecoveryFeedback=feedbackNode();
        function openSuccessor(repair,outer,trigger){
            if(!canChange(outer)||!successorAllowed())return;
            var savedOrigin=uci.get('nicx-telemetry','main','endpoint'),savedId=uci.get('nicx-telemetry','main','device_id');
            var previous=E('input',{'class':'cbi-input-text','type':'text','maxlength':'36','autocomplete':'off','aria-label':_('Confirm predecessor device ID')});
            var next=E('input',{'class':'cbi-input-text','type':'text','maxlength':'36','autocomplete':'off','aria-label':_('Successor device ID')});
            var secret=E('input',{'class':'cbi-input-text','type':'password','maxlength':'68','autocomplete':'off','aria-label':_('Successor V2 credential')});
            var consent=E('input',{'type':'checkbox','aria-label':_('I understand that predecessor RAM observations will be abandoned')});
            var feedback=feedbackNode();
            var cancel=E('button',{'type':'button','class':'cbi-button','click':function(){secret.value='';previous.value='';next.value='';consent.checked=false;ui.hideModal();}},_('Cancel'));
            var submit=E('button',{'type':'button','class':'cbi-button cbi-button-negative','click':function(){
                if(!canChange(feedback)||!successorAllowed()||uci.get('nicx-telemetry','main','endpoint')!==savedOrigin||uci.get('nicx-telemetry','main','device_id')!==savedId){
                    setActionFeedback(feedback,_('Saved connection changed or telemetry is enabled. Disable telemetry, apply settings and reopen this action.'),'error');return;
                }
                var predecessor=previous.value.trim(),successor=next.value.trim();
                if(!validDeviceId(predecessor)||(!repair&&(!validDeviceId(successor)||predecessor===successor||(savedId!==predecessor&&savedId!==successor)||!validDeviceToken(secret.value)))||!consent.checked){
                    setActionFeedback(feedback,_('Enter the exact predecessor ID, required successor details, and confirm abandonment of the old RAM observations.'),'error');return;
                }
                // Capture the submitted immutable values before asynchronous UCI
                // checks. Leave the predecessor visible after a failed attempt.
                var token=secret.value;secret.value='';[previous,next,secret,consent,cancel,trigger].forEach(function(el){el.disabled=true;});
                return runManaged(submit,[feedback,outer],function(){
                    return afterAppliedSettings(function(){
                        if(!successorAllowed()||uci.get('nicx-telemetry','main','endpoint')!==savedOrigin||uci.get('nicx-telemetry','main','device_id')!==savedId)
                            return {ok:false,error:'v2_active_scope_conflict'};
                        return repair?recoverV2(predecessor):bindV2(savedOrigin,successor,token,predecessor);
                    }).finally(function(){token='';});
                },_('Verifying replacement binding…'),function(result){
                    return (result.scope_replaced===true?_('Predecessor RAM scope retired. '):_('Binding verified; no predecessor scope retirement reported. '))+
                        _('Telemetry remains disabled. Review the saved connection and collection settings before enabling.');
                }).then(function(result){
                    if(result.ok)return applyV2Binding(result,outer,true).then(function(){ui.hideModal();});
                }).finally(function(){[previous,next,secret,consent,cancel].forEach(function(el){el.disabled=false;});syncActions();});
            }},repair?_('Verify and recover replacement'):_('Verify and replace local scope'));
            ui.showModal(repair?_('Recover interrupted V2 replacement'):_('Replace local V2 scope'),[
                E('p',{},_('Use only after reviewing the migration. The verified binding is committed before the old native RAM journal is retired. Unsent or ambiguously acknowledged predecessor observations may be lost locally; existing cloud history is not deleted. This is not proof of server-side successor lineage.')),
                E('p',{},_('Saved origin: %s · Saved device: %s').format(savedOrigin,savedId)),
                E('p',{},repair?_('Enter the same predecessor ID used in the interrupted replacement, even if the saved device ID is already the successor. No new credential is requested here.'):_('Use an already-created successor at the same origin. Enter the predecessor UUID and the successor UUID and its rotated credential.')),
                E('div',{'class':'nicx-modal-fields'},[E('label',{},[_('Confirm predecessor device ID'),previous])].concat(repair?[]:[E('label',{},[_('Successor device ID'),next]),E('label',{},[_('Successor V2 credential'),secret])],[E('label',{'class':'nicx-modal-consent'},[consent,_('I understand that predecessor RAM observations will be abandoned')])])),
                feedback,E('div',{'class':'right'},[cancel,submit])
            ]);
        }
        var successorButton=E('button',{'type':'button','class':'cbi-button','click':function(){return openSuccessor(false,successorFeedback,successorButton);}},_('Replace local V2 scope'));
        var successorRecoveryButton=E('button',{'type':'button','class':'cbi-button','click':function(){return openSuccessor(true,successorRecoveryFeedback,successorRecoveryButton);}},_('Recover interrupted V2 replacement'));
        actionButtons.push(tokenButton);
        actionButtons.push(bindButton,recoveryButton,successorButton,successorRecoveryButton);
        syncActions();
        var idlePolls=0,refreshPending=null;
        function refreshStatus(){
            if(busy)return Promise.resolve();
            if(refreshPending)return refreshPending;
            var generation=statusGeneration;
            refreshPending=status().then(function(result){
                if(generation!==statusGeneration)return;
                if(!result||typeof result.running!=='boolean')throw Error('status unavailable');
                config.enabled=uci.get('nicx-telemetry','main','enabled');
                config.device_id=uci.get('nicx-telemetry','main','device_id');
                currentStatus=result;observedAt=performance.now();needsFreshStatus=false;health.update(result);updateConnection();updateSupport();syncActions();
            }).catch(function(){if(generation===statusGeneration){currentStatus=null;health.unavailable();updateConnection();updateSupport();syncActions();}}).finally(function(){refreshPending=null;});
            return refreshPending;
        }
        function refreshDisplay(){
            if(currentStatus&&!needsFreshStatus){
                var shown=displayedStatus();
                health.update(shown);
                if(destinationIdentity)destinationIdentity.textContent=destinationIdentityText(shown);
                if(observedIdentityText)observedIdentityText.textContent=observedDeviceText(shown,uci.get('nicx-telemetry','main','device_id'));
                updateSupport();
            }
        }
        function onVisibility(){
            if(document.hidden){
                needsFreshStatus=true;statusGeneration++;updateConnection();updateSupport();syncActions();
            }else{
                health.unavailable(_('Refreshing status after returning to this page.'));
                // Any read initiated before hiding is invalidated; wait for it before fetching.
                Promise.resolve(refreshPending).then(refreshStatus);
            }
        }
        if(typeof document!=='undefined')document.addEventListener('visibilitychange',onVisibility);
        function updateConnection(){
            if(!originText)return;
            var origin=uci.get('nicx-telemetry','main','endpoint')||'';
            originText.textContent=origin||_('Not configured');
            var savedId=uci.get('nicx-telemetry','main','device_id');
            identityText.textContent=savedId||_('Not configured');
            observedIdentityText.textContent=observedDeviceText(needsFreshStatus?null:displayedStatus(),savedId);
            var t=target();
            channelText.textContent=t?t.channel:_('Unknown');
            targetText.textContent=t?(t.environment==='beta'?_('Beta'):_('Production'))+' · '+t.origin:_('Unknown; refresh status');
            destinationIdentity.textContent=destinationIdentityText(needsFreshStatus?null:displayedStatus());
            [dashboard,connectionDashboard].forEach(function(link){
                if(!link)return;
                if(t){link.setAttribute('href',t.origin);link.hidden=false;}
                else {link.removeAttribute('href');link.hidden=true;}
            });
            setup.hidden=configured();
            if(!recoveryInitialized){recovery.open=!configured();recoveryInitialized=true;}
            enrollButton.textContent=configured()?_('Re-enroll router (new identity)'):_('Enroll router');
            connectionHint.textContent=staleConfig()?_('Fresh V2 configuration required. Follow the documented fresh-install procedure; no legacy settings are converted.'):
                !t||t.state==='unknown'||t.state==='invalid_config'?_('Package destination unavailable or invalid. Refresh status; do not transfer credentials.'):
                t.state==='switch_required'?_('Destination switch required. Keep telemetry disabled, reconcile and preserve queued data, complete the approved migration, then bind the original device with a fresh destination credential.'):
                t.state==='needs_binding'?_('Destination binding required. Use the selected dashboard and the same existing device ID for migrated history.'):
                origin!==t.origin?_('Saved connection does not match the package target. Do not upload or reuse its credential.'):
                _('Saved destination matches the package target. Check Status for actual upload health; this is not proof of migration readiness.');
        }
        var supportFacts={};
        var supportReadouts=E('dl',{'class':'nicx-status-grid nicx-independent-readouts'},[
            ['local',_('Saved local snapshot consent')],['dashboard',_('Saved dashboard-request opt-in')],['agent',_('Reported agent process')],['applied',_('Agent-reported diagnostic requests')],['configuration',_('Saved configuration version')]
        ].map(function(row){
            supportFacts[row[0]]=E('dd',{},'—');
            return E('div',{'class':'nicx-status-cell'},[E('dt',{},row[1]),supportFacts[row[0]]]);
        }));
        function updateSupport(){
            function permission(key){var v=uci.get('nicx-telemetry','main',key);return v==='1'?_('Enabled in saved settings'):v==='0'?_('Disabled in saved settings'):_('Not reported');}
            var s=currentStatus&&!needsFreshStatus?displayedStatus():null;
            var native=s&&s.protocol_version===2&&(s.native===true||stoppedV2Status(s));
            var values={local:permission('diagnostics_enabled'),dashboard:permission('v2_remote_diagnostics'),
                agent:native&&typeof s.running==='boolean'?(s.running?_('Reported running'):_('Reported stopped')):_('Unconfirmed'),
                applied:currentNativeEvidence(s)&&typeof s.cloud_diagnostics_enabled==='boolean'?(s.cloud_diagnostics_enabled?_('Reported enabled'):_('Reported disabled')):_('Current applied permission unavailable'),
                configuration:staleConfig()?_('Fresh V2 configuration required'):_('V2')};
            Object.keys(values).forEach(function(key){if(supportFacts[key].textContent!==values[key])supportFacts[key].textContent=values[key];});
        }
        var diagnostic=E('section',{'class':'cbi-section nicx-section'},[E('h3',{},_('Requested snapshots')),E('p',{'class':'nicx-muted'},_('Saved local prerequisites are not proof of an applied policy or dashboard permission.')),supportReadouts,E('p',{'class':'cbi-value-description'},_('For V2, enable Allow requested snapshots and Allow V2 dashboard diagnostic requests in Privacy & diagnostics, Save & Apply, restart telemetry, and request a snapshot from the dashboard Diagnostics page.')),E('p',{'class':'nicx-muted'},_('Snapshots are optional and limited to supported read-only data. Local consent does not itself request or upload a snapshot.'))]);
        // LuCI poll.add() runs the first callback immediately. Register only
        // after supportFacts and all readouts exist; an eager first tick may
        // synchronously call refreshDisplay() -> updateSupport().
        poll.add(function(){
            if (typeof document !== 'undefined' && document.hidden) return Promise.resolve();
            refreshDisplay();
            if(needsFreshStatus)return refreshStatus();
            if (++idlePolls % 2 !== 0) return Promise.resolve();
            return refreshStatus();
        },5);
        return m.render().then(function(node){
            dashboard=E('a',{'class':'cbi-button nicx-dashboard-link','target':'_blank','rel':'noopener noreferrer'},_('Open monitoring dashboard'));
            var refreshFeedback=E('p',{'class':'nicx-muted','role':'status'},'');
            var refreshButton=E('button',{'class':'cbi-button','type':'button','click':function(){
                refreshButton.disabled=true;
                refreshButton.setAttribute('aria-busy','true');
                refreshFeedback.textContent=_('Reading local status…');
                return refreshStatus().finally(function(){
                    refreshButton.disabled=false;
                    refreshButton.removeAttribute('aria-busy');
                    refreshFeedback.textContent=currentStatus&&!needsFreshStatus?_('Local status available. See the reported evidence.'):_('Current local status unavailable.');
                });
            }},_('Refresh status'));
            connectionDashboard=E('a',{'class':'cbi-button cbi-button-positive nicx-dashboard-link','target':'_blank','rel':'noopener noreferrer'},_('Open monitoring dashboard'));
            var settingsShortcut=E('button',{'type':'button','class':'cbi-button','click':function(){select(2);buttons[2].focus();}},_('Open collection settings'));
            health.actions.appendChild(E('section',{'class':'nicx-toolbar','aria-label':_('Monitoring actions')},[refreshButton,dashboard]));
            health.actions.appendChild(refreshFeedback);
            var overview=E('div',{'class':'nicx-view'},[health.node]);
            // Keep one native form mounted across views: all unsaved tab values survive in-page navigation.
            var estimateShortcut=E('button',{'type':'button','class':'cbi-button','click':function(){
                var heading=schedulePreview.querySelector('h3');
                if(heading){
                    var header=document.querySelector('body > header');
                    if(header&&['sticky','fixed'].indexOf(getComputedStyle(header).position)>=0)
                        heading.style.scrollMarginBlockStart=(Math.ceil(header.getBoundingClientRect().height)+12)+'px';
                    heading.focus({preventScroll:true});
                    heading.scrollIntoView({block:'start'});
                }
            }},_('Schedule presets & workload estimate'));
            var estimateJump=E('div',{'class':'nicx-toolbar'},[estimateShortcut]);
            var settings=E('div',{'class':'nicx-view nicx-settings'},[estimateJump,node,schedulePreview]);
            var accounting=E('div',{'class':'nicx-view nicx-accounting'},[uplinks.node]);
            function scheduleTools(tab){
                var relevant=tab==='cadence'||/^v2(?:core|network|system)$/.test(tab);
                schedulePreview.hidden=!relevant;estimateJump.hidden=!relevant;
            }
            originText=E('dd',{},'');identityText=E('dd',{},'');observedIdentityText=E('dd',{},'');channelText=E('dd',{},'');targetText=E('dd',{},'');destinationIdentity=E('dd',{},'');connectionHint=E('p',{'class':'nicx-muted'},'');
            setup=E('section',{'class':'nicx-setup','aria-label':_('Connect this router')},[
                E('h3',{},_('Connect this router')),
                E('p',{},_('Choose the workflow that matches your router. Do not enroll again if you want to keep existing history.')),
                E('div',{'class':'nicx-setup-paths'},[
                    E('div',{},[E('strong',{},_('Existing router or migrated history')),E('p',{},_('After the approved migration, open the selected dashboard, rotate the existing device credential and bind the same device ID with the fresh destination token.'))]),
                    E('div',{},[E('strong',{},_('Genuinely new router')),E('p',{},_('Create a one-use enrollment code in the selected dashboard, then choose Enroll router below. This creates a new identity.'))])
                ]),
                E('p',{},_('After a successful binding or enrollment, enable telemetry in Collection & privacy, Save & Apply, and check Status for the first acknowledged upload.'))
            ]);
            recovery=E('details',{'class':'nicx-details'},[E('summary',{},_('Enrollment and credential recovery')),E('p',{},_('For cutover, bind the existing device with a freshly rotated credential. Only use enrollment for a genuinely new device; it creates a new cloud identity. Native V2 refuses incompatible retained producer state.')),E('section',{'class':'nicx-recovery-group','aria-label':_('Keep existing router identity')},[
                    E('h4',{},_('Keep existing router identity')),
                    E('div',{'class':'nicx-action-grid'},[
                        E('div',{'class':'nicx-action'},[bindButton,E('p',{'class':'nicx-muted'},_('Use the original device ID and a fresh token from the selected dashboard.')),bindFeedback]),
                        E('div',{'class':'nicx-action'},[recoveryButton,E('p',{'class':'nicx-muted'},_('Verify and recover the locally saved binding.')),recoveryFeedback]),
                        E('div',{'class':'nicx-action'},[tokenButton,E('p',{'class':'nicx-muted'},_('Replace a rotated token while keeping the saved device ID.')),tokenFeedback])
                    ])
                ]),E('section',{'class':'nicx-recovery-group nicx-new-identity','aria-label':_('Create new router identity')},[
                    E('h4',{},_('Create new router identity')),
                    E('p',{'class':'nicx-muted'},_('Only for a genuinely new device. Existing history stays with its original device ID.')),
                    E('div',{'class':'nicx-action-grid'},[E('div',{'class':'nicx-action'},[enrollButton,enrollFeedback])])
                ]),E('details',{'class':'nicx-details'},[E('summary',{},_('Advanced: replace or recover a predecessor scope')),E('p',{'class':'nicx-muted'},_('Available only for a saved V2 connection with telemetry disabled. Disable telemetry in Collection & privacy and Save & Apply first. Routine credential repair does not retire a scope. Keep the predecessor ID for interrupted recovery.')),E('div',{'class':'nicx-action-grid'},[E('div',{'class':'nicx-action'},[successorButton,successorFeedback]),E('div',{'class':'nicx-action'},[successorRecoveryButton,successorRecoveryFeedback])])])]);
            var connection=E('div',{'class':'nicx-view nicx-connection'},[E('section',{'class':'nicx-section'},[
                E('h3',{},_('Saved cloud connection')),connectionHint,E('div',{'class':'nicx-toolbar'},[connectionDashboard,settingsShortcut]),
                E('dl',{'class':'nicx-status-grid nicx-identity-grid'},[
                    E('div',{'class':'nicx-status-cell nicx-identity-value'},[E('dt',{},_('Cloud origin')),originText]),
                    E('div',{'class':'nicx-status-cell nicx-identity-value'},[E('dt',{},_('Saved device ID')),identityText])]),
                E('h4',{'class':'nicx-evidence-heading'},_('Package-selected destination')),
                E('dl',{'class':'nicx-status-grid nicx-identity-grid'},[
                    E('div',{'class':'nicx-status-cell'},[E('dt',{},_('Package channel')),channelText]),
                    E('div',{'class':'nicx-status-cell'},[E('dt',{},_('Selected environment')),targetText])]),
                E('h4',{'class':'nicx-evidence-heading'},_('Observed verification')),
                E('dl',{'class':'nicx-status-grid nicx-identity-grid'},[
                    E('div',{'class':'nicx-status-cell nicx-identity-value'},[E('dt',{},_('Destination identity check')),destinationIdentity]),
                    E('div',{'class':'nicx-status-cell nicx-identity-value'},[E('dt',{},_('Agent-reported device ID')),observedIdentityText])]),
                E('div',{'class':'nicx-connection-test'},[E('p',{'class':'nicx-muted'},_('The saved-connection test checks HTTPS and device authentication, not delivery of monitoring records.')),testAction.row]),setup,
                E('p',{'class':'nicx-save-note'},_('Enrollment and credential replacement write immediately. Save & Apply is for collection settings.')),recovery
            ])]);
            updateConnection();
            var privacyShortcut=E('button',{'type':'button','class':'cbi-button','click':function(){
                select(2);
                var tab=node.querySelector('.cbi-tabmenu li[data-tab="privacy"] a');
                if(tab){tab.click();tab.focus();}
                else buttons[2].focus();
            }},_('Open privacy & diagnostics settings'));
            diagnostic.appendChild(privacyShortcut);
            var diagnostics=E('div',{'class':'nicx-view nicx-support'},[diagnostic,E('section',{'class':'nicx-section'},[E('h3',{},_('Service recovery')),E('p',{'class':'nicx-muted'},_('Restart only telemetry using saved settings; networking is not restarted.')),restartAction.row])]);
            var draftNote=E('p',{'class':'nicx-draft-context','role':'status'},'');
            var validationNote=E('p',{'role':'status','class':'nicx-validation-note'},'');
            var validationJump=E('button',{'type':'button','class':'cbi-button','hidden':'hidden','click':function(){
                var tab=node.querySelector('.cbi-tabmenu li[data-errors]');
                if(!tab)return;
                var link=tab.querySelector('a,button');
                select(2);
                if(link){
                    link.click();
                    var field=node.querySelector('[data-tab-active="true"] .cbi-input-invalid:not([disabled])');
                    var target=field||link;
                    if(field&&field.tabIndex<0)target=field.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled])')||link;
                    target.focus({preventScroll:true});
                    var header=document.querySelector('body > header');
                    if(header&&['sticky','fixed'].indexOf(getComputedStyle(header).position)>=0)
                        target.style.scrollMarginBlockStart=(Math.ceil(header.getBoundingClientRect().height)+12)+'px';
                    target.scrollIntoView({block:'start'});
                }
            }},_('Open section with invalid fields'));
            function showNativeValidation(){
                var invalid=Array.from(node.querySelectorAll('.cbi-tabmenu li[data-errors]')).filter(function(tab){
                    return Number(tab.getAttribute('data-errors'))>0;
                });
                var text=invalid.length?_('Native form reports invalid fields in: %s.').format(invalid.map(function(tab){return tab.textContent.trim();}).join(', ')):'';
                if(validationNote.textContent!==text)validationNote.textContent=text;
                validationJump.hidden=!invalid.length;
            }
            function showDraftContext(){
                showTemplateSummary();showEstimateState();showNativeValidation();
                node.querySelectorAll('.nicx-stream-heading').forEach(function(heading){heading._nicxDescribeDraft();});
                var text=configurationUnverified?_('Saved configuration is unverified. Reload before continuing.'):
                    unsaved()?_('Pending local edits. Save & Apply or Reset using the native footer.'):_('No unsaved local form edits. Saved changes may still await Apply.');
                if(draftNote.textContent!==text)draftNote.textContent=text;
            }
            schedulePreview.addEventListener('click',showDraftContext);
            uplinks.node.addEventListener('click',showDraftContext);
            node.addEventListener('input',showDraftContext);
            node.addEventListener('change',showDraftContext);
            uplinks.node.addEventListener('input',showDraftContext);
            uplinks.node.addEventListener('change',showDraftContext);
            var panels=[overview,connection,settings,diagnostics,accounting],buttons=[];
            panels.forEach(function(panel,index){panel.id='nicx-view-'+index;panel.setAttribute('role','region');});
            function select(index){panels.forEach(function(panel,i){panel.hidden=i!==index;buttons[i].setAttribute('aria-current',i===index?'page':'false');});if(index===1&&originText&&!busy)updateConnection();refreshDisplay();if(index===3)updateSupport();showDraftContext();}
            var nav=E('nav',{'class':'nicx-nav','aria-label':_('Monitoring sections')},[_('Status'),_('Connection'),_('Collection & privacy'),_('Support'),_('Accounting')].map(function(label,index){
                panels[index].setAttribute('aria-label',label);
                var button=E('button',{'type':'button','class':'cbi-button','aria-label':label,'aria-controls':'nicx-view-'+index,'click':function(){select(index);}},label);buttons.push(button);return button;
            }));
            function decorateNativeMap(){
                // Keep native CBI field containers in place; group by registry identity,
                // not by the position of potentially hidden native children.
                scheduleRows.forEach(function(row){
                    var name=row[0],prefix='v2_'+name+'_';
                    var first=node.querySelector('[data-name="'+prefix+'enabled"]');
                    if(!first||first.previousElementSibling&&first.previousElementSibling.classList.contains('nicx-stream-mode'))return;
                    var pane=first.parentNode;
                    if(!pane.querySelector('.nicx-schedule-guide'))pane.insertBefore(E('p',{'class':'nicx-schedule-guide'},_('Blank fields use compiled defaults. Zero points uses interval mode; a positive count and window must satisfy the stream interval range. The sample interval is retained in count mode. Planned windows do not guarantee delivery.')),first);
                    var names={cpu:_('CPU'),wifi:_('Wi-Fi'),sqm:_('SQM'),cake_tins:_('CAKE tins'),process_cpu:_('Process CPU')};
                    var caption=E('h4',{'class':'nicx-stream-heading'},names[name]||_(name.replace(/_/g,' ')));
                    first.parentNode.insertBefore(caption,first);
                    var mode=E('p',{'class':'nicx-stream-mode'},'');
                    first.parentNode.insertBefore(mode,first);
                    function describeDraft(){
                        function value(suffix){
                            var options=m.lookupOption(prefix+suffix,'main');
                            return options&&options[0]&&typeof options[0].formvalue==='function'?options[0].formvalue('main'):null;
                        }
                        var points=value('points'),sample=value('sample'),publish=value('publish');
                        var count=scheduleInteger(points,0,720,0);
                        function described(raw,min,max,fallback){
                            var n=scheduleInteger(raw,min,max,fallback);
                            if(!Number.isInteger(n))return _('Invalid');
                            return raw==null||raw===''?_('%s (compiled default)').format(n):_('%s (explicit)').format(n);
                        }
                        var enabled=value('enabled');
                        var text=(String(enabled)==='0'?_('Draft disabled')+' · ':'')+
                            (Number.isInteger(count)?count>0?_('Draft count mode'):_('Draft interval mode'):_('Invalid draft count'))+' · '+
                            _('Sample s: %s').format(described(sample,row[3],row[4],row[1]))+' · '+_('Window s: %s').format(described(publish,15,3600,row[2]))+' · '+_('Points: %s').format(described(points,0,720,0));
                        if(mode.textContent!==text)mode.textContent=text;
                    }
                    // Read display state only; native widgets retain their own validation and save lifecycle.
                    ['enabled','sample','publish','points'].forEach(function(key){
                        var field=node.querySelector('[data-name="'+prefix+key+'"]');
                        if(field){field.addEventListener('input',describeDraft);field.addEventListener('change',describeDraft);}
                    });
                    describeDraft();
                    caption._nicxDescribeDraft=describeDraft;
                });
                var nativePanes=Array.from(node.querySelectorAll('[data-tab]:not(li)'));
                if(nativePanes.length){
                    var active=nativePanes.find(function(pane){return pane.getAttribute('data-tab-active')==='true';});
                    scheduleTools(active?active.getAttribute('data-tab'):'connection');
                    nativePanes.forEach(function(pane){
                        if(!pane._nicxScheduleTools){
                            pane._nicxScheduleTools=true;
                            pane.addEventListener('cbi-tab-active',function(){scheduleTools(pane.getAttribute('data-tab'));});
                        }
                    });
                }
                showDraftContext();
            }
            // Native Map.renderContents replaces its children on Save and Reset.
            // Observe only the root child list, so no changes to native save/parse
            // handling, no polling, and no observer callbacks for input edits.
            decorateNativeMap();
            if(typeof MutationObserver!=='undefined'&&node.nodeType===1){
                var mapPresentation=new MutationObserver(decorateNativeMap);
                mapPresentation.observe(node,{childList:true});
                // Read existing native tab error indicators only; do not invoke validation or save.
                var nativeValidation=new MutationObserver(showNativeValidation);
                nativeValidation.observe(node,{subtree:true,attributes:true,attributeFilter:['data-errors']});
            }
            select(0);
            return E('div', {'class':'nicx-monitor'}, [
                E('link', {'rel':'stylesheet','href':L.resource('nicx-telemetry.css')}),
                E('div',{'class':'nicx-header'},[E('h2',{},_('Nicx Router Monitor')),E('p',{'class':'nicx-muted'},_('Local service and settings. Historical analytics are in the dashboard.'))]),nav,draftNote,validationNote,validationJump
            ].concat(writable?[]:[E('p',{'class':'nicx-save-note','role':'status'},_('Read-only session: configuration and diagnostic actions are unavailable.'))],panels));
        });
    }
});
