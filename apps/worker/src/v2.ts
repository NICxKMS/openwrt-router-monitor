import {legacyArchiveRoutes} from './v2-archive';
import {Hono} from 'hono';
import {z} from 'zod';
import {MAX_BODY_BYTES} from '@nicx/shared';
import {diagnosticKind,diagnosticJob,diagnosticRequests,diagnosticResult} from '@nicx/shared/v2/diagnostics';
import {alertRuleSchema} from '@nicx/shared/v2/alerts';
import type {BatchV2} from '@nicx/shared/v2/wire';
import {canonicalizeV2Batch} from './v2-canonical';
import {clientIdSchema as clientId,displayNameSchema as label} from '@nicx/shared/v2/labels';
import {trafficScopeSchema,monthlyUsageSchema,dailyUsageQuerySchema,dailyUsageHistorySchema,billingScopeCatalogQuerySchema,billingScopeCatalogSchema} from '@nicx/shared/v2/billing';
import {Database,backendKey,type Env,type Fetcher} from './db';
import {deploymentEnvironment} from './environment';
import type { NotificationTransport } from './v2-notifications';
import {createV2TelegramTransport} from './v2-telegram';
import {ApiError,bearer,deviceToken,issueToken,readJson,sha256} from './security';

// Zod refinements can run after a regex fails. Compare canonical decimal
// strings without throwing on malformed input or rounding large integers.
const bigintMax='9223372036854775807';
const withinBigintMax=(v:string)=>v.length<bigintMax.length||(v.length===bigintMax.length&&v<=bigintMax);
const credentialRevision=z.string().regex(/^[1-9][0-9]{0,18}$/).refine(withinBigintMax);
const nonnegativeBigint=z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(withinBigintMax);
const credentialHash=z.string().regex(/^[a-f0-9]{64}$/);
const registration=z.object({
 schema_version:z.literal(2),device_id:z.uuid(),boot_id:z.uuid(),producer_id:z.uuid(),
 uptime_ms:z.number().int().min(0).max(1e13),
}).strict();
const registrationReply=z.object({
 active:z.boolean(),producer_key:z.string().regex(/^[1-9][0-9]{0,18}$/),
}).strict();
const outcome=z.object({
 stream:z.string(),seq:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
 status:z.enum(['stored','duplicate','rejected']),
 reason:z.enum(['admission_time','pruned_identity','traffic_overlap','capacity_priority','diagnostic_request']).optional(),
}).strict().refine(x=>(x.status==='rejected')===(x.reason!==undefined));
const receipt=z.object({
 schema_version:z.literal(2),device_id:z.uuid(),batch_id:z.uuid(),items:z.array(outcome).max(128),
}).strict();
function parsed<T>(schema:z.ZodType<T>,value:unknown):T{
 const result=schema.safeParse(value);
 if(!result.success)throw new ApiError(400,'validation_failed');
 return result.data;
}
function backendReply<T>(schema:z.ZodType<T>,value:unknown):T{
 const result=schema.safeParse(value);
 if(!result.success)throw new ApiError(503,'invalid_backend_response');
 return result.data;
}
function verifyReceipt(body:BatchV2,value:unknown){
 const reply=backendReply(receipt,value);
 if(reply.device_id!==body.device_id||reply.batch_id!==body.batch_id||reply.items.length!==body.items.length)
  throw new ApiError(503,'invalid_backend_response');
 const expected=new Set(body.items.map(x=>x.stream+':'+x.seq));
 for(const item of reply.items)if((item.stream==='traffic'&&item.reason==='capacity_priority')||(item.reason==='diagnostic_request'&&item.stream!=='diagnostics')||!expected.delete(item.stream+':'+item.seq))
  throw new ApiError(503,'invalid_backend_response');
 if(expected.size)throw new ApiError(503,'invalid_backend_response');
 return reply;
}

// Selected V2 routes inherit the parent transport/origin/rate middleware.
export function v2Routes(fetcher:Fetcher, notificationTransport?:NotificationTransport){
 const app=new Hono<{Bindings:Env}>();
 // Protocol liveness only. Schema identity and installed producer readiness
 // are separately verified by the release preflight; never query DB here.
 app.get('/health',c=>c.json({ok:true,schema_version:2}));
 app.get('/environment',c=>{
  const environment=deploymentEnvironment(c.env);
  if(environment==='local'||!backendKey(c.env))throw new ApiError(503,'environment_not_configured');
  return c.json({schema_version:2,environment});
 });
 app.route('/',legacyArchiveRoutes(fetcher));
 // Project-level allocation is not an ordinary device-owner read.
 app.get('/usage',async c=>{
  const db=new Database(c.env,fetcher),user=await db.user(bearer(c.req.header('Authorization')));
  if(!c.env.ADMIN_USER_ID||user.id!==c.env.ADMIN_USER_ID)throw new ApiError(403,'admin_required');
  const bytes=nonnegativeBigint;
  const timestamp=z.iso.datetime({offset:true});
  const result=backendReply(z.object({database_bytes:bytes,v2_allocated_bytes:bytes.nullable(),
   allocation_measured_at:timestamp.nullable(),observed_at:timestamp,last_maintenance_at:timestamp.nullable(),
   provider_usage_available:z.literal(false)}).strict().refine(x=>(x.v2_allocated_bytes===null)===(x.allocation_measured_at===null)&&
   (x.v2_allocated_bytes===null)===(x.last_maintenance_at===null)),await db.v2Rpc('resource_usage',{}));
  c.header('Cache-Control','no-store');
  return c.json(result);
 });
 // Enrollment codes are generated at the edge; V2 device credentials
 // are generated and retained by clients before a mutating request.
 app.post('/enrollment',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const {name}=parsed(z.object({name:z.string().trim().min(1).max(128)}).strict(),await readJson(c.req.raw,4096));
  const token=issueToken('nxe_');
  const result=backendReply(z.object({expires_at:z.iso.datetime({offset:true})}),await db.v2Rpc('issue_enrollment',{p_owner:owner.id,p_hash:await sha256(token),p_name:name}));
  return c.json({token,...result},201);
 });
 app.post('/devices/enroll',async c=>{
  const body=parsed(z.object({enrollment_token:z.string().regex(/^nxe_[a-f0-9]{64}$/),device_id:z.uuid(),credential_hash:credentialHash,name:z.string().max(128).optional(),model:z.string().max(128).optional()}).strict(),await readJson(c.req.raw,4096));
  const result=backendReply(z.object({device_id:z.uuid()}).strict(),await new Database(c.env,fetcher).v2Rpc('enroll_device',{p_hash:await sha256(body.enrollment_token),p_token_hash:body.credential_hash,p_device:body.device_id}));
  if(result.device_id!==body.device_id)throw new ApiError(503,'invalid_backend_response');
  return c.json({device_id:body.device_id,protocol_version:2},201);
 });
 // Explicit owner metadata changes; telemetry IDs, credentials and
 // historical client identifiers never change with a display name.
 app.patch('/devices/:id/name',async c=>{
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({expected:z.string().min(1).max(128),name:label(128)}).strict(),await readJson(c.req.raw,4096));
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const reply=backendReply(z.object({device_id:z.uuid(),name:label(128)}).strict(),await db.v2Rpc('rename_device',{p_owner:owner.id,p_device:device,p_expected:body.expected,p_name:body.name}));
  if(reply.device_id!==device||reply.name!==body.name)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.put('/devices/:id/client-names/:client',async c=>{
  const device=parsed(z.uuid(),c.req.param('id')),client=parsed(clientId,c.req.param('client'));
  const body=parsed(z.object({expected:label(80).nullable(),name:label(80).nullable()}).strict(),await readJson(c.req.raw,4096));
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const reply=backendReply(z.object({device_id:z.uuid(),client_id:clientId,name:label(80).nullable()}).strict(),await db.v2Rpc('set_client_name',{p_owner:owner.id,p_device:device,p_client:client,p_expected:body.expected,p_name:body.name}));
  if(reply.device_id!==device||reply.client_id!==client||reply.name!==body.name)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.get('/devices/:id/credential-status',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  return c.json(backendReply(z.object({revision:credentialRevision,revoked:z.boolean()}).strict(),await db.v2Rpc('credential_status',{p_owner:owner.id,p_device:device})));
 });
 app.get('/devices/:id/registration-status',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  return c.json(backendReply(z.object({daily_used:z.number().int().min(0).max(64),daily_limit:z.literal(64),
   lifetime_used:z.number().int().min(0).max(32768),lifetime_limit:z.literal(32768),next_day_at:z.iso.datetime({offset:true}),
   storage_status:z.enum(['available','unavailable','hard_limit']),revoked:z.boolean(),predecessor_id:z.uuid().nullable().optional(),successor_id:z.uuid().nullable().optional(),permanently_retired:z.literal(true).optional()}).strict(),
   await db.v2Rpc('registration_status',{p_owner:owner.id,p_device:device})));
 });
 app.post('/devices/:id/successor',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({expected_revision:credentialRevision,successor_id:z.uuid(),credential_hash:credentialHash}).strict().refine(v=>v.successor_id!==device),await readJson(c.req.raw,4096));
  const reply=backendReply(z.object({ok:z.literal(true),predecessor_id:z.uuid(),successor_id:z.uuid()}).strict(),
   await db.v2Rpc('create_successor',{p_owner:owner.id,p_device:device,p_expected:body.expected_revision,p_successor:body.successor_id,p_hash:body.credential_hash}));
  if(reply.predecessor_id!==device||reply.successor_id!==body.successor_id)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.post('/devices/:id/rotate',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({expected_revision:credentialRevision,credential_hash:credentialHash}).strict(),await readJson(c.req.raw,4096));
  const reply=backendReply(z.object({ok:z.literal(true),revision:credentialRevision}).strict(),await db.v2Rpc('change_credential_cas',{p_owner:owner.id,p_device:device,p_expected:body.expected_revision,p_new_hash:body.credential_hash}));
  if(BigInt(reply.revision)!==BigInt(body.expected_revision)+1n)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.post('/devices/:id/revoke',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({expected_revision:credentialRevision}).strict(),await readJson(c.req.raw,4096));
  const reply=backendReply(z.object({ok:z.literal(true),revision:credentialRevision}).strict(),await db.v2Rpc('change_credential_cas',{p_owner:owner.id,p_device:device,p_expected:body.expected_revision,p_new_hash:null}));
  if(BigInt(reply.revision)!==BigInt(body.expected_revision)+1n)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.post('/devices/:id/prepare-erase',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  parsed(z.object({}).strict(),await readJson(c.req.raw,4096));
  const reply=backendReply(z.object({device_id:z.uuid(),challenge:z.uuid(),revision:credentialRevision,expires_at:z.iso.datetime({offset:true})}).strict(),
   await db.v2Rpc('prepare_device_erase',{p_owner:owner.id,p_device:device}));
  if(reply.device_id!==device)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.post('/devices/:id/erase',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({challenge:z.uuid(),expected_revision:credentialRevision,confirmation:z.uuid()}).strict(),await readJson(c.req.raw,4096));
  if(body.confirmation!==device)throw new ApiError(400,'validation_failed');
  const reply=backendReply(z.object({ok:z.literal(true),device_id:z.uuid()}).strict(),
   await db.v2Rpc('confirm_device_erase',{p_owner:owner.id,p_device:device,p_challenge:body.challenge,p_expected:body.expected_revision}));
  if(reply.device_id!==device)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.post('/devices/:id/prepare-history-erase',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  parsed(z.object({}).strict(),await readJson(c.req.raw,4096));
  const reply=backendReply(z.object({device_id:z.uuid(),scope:z.literal('history'),challenge:z.uuid(),revision:credentialRevision,expires_at:z.iso.datetime({offset:true})}).strict(),
   await db.v2Rpc('prepare_history_erase',{p_owner:owner.id,p_device:device}));
  if(reply.device_id!==device)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.post('/devices/:id/erase-history',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({scope:z.literal('history'),challenge:z.uuid(),expected_revision:credentialRevision,confirmation:z.uuid()}).strict(),await readJson(c.req.raw,4096));
  if(body.confirmation!==device)throw new ApiError(400,'validation_failed');
  const reply=backendReply(z.object({ok:z.literal(true),device_id:z.uuid(),scope:z.literal('history'),retention_epoch:credentialRevision}).strict(),
   await db.v2Rpc('confirm_history_erase',{p_owner:owner.id,p_device:device,p_challenge:body.challenge,p_expected:body.expected_revision}));
  if(reply.device_id!==device)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 const retainedCount=z.number().int().min(0).max(256);
 const notificationStatus=z.object({
  device_id:z.uuid(),enabled:z.boolean(),revoked:z.boolean(),
  suppressed_count:nonnegativeBigint,
  observed_at:z.iso.datetime({offset:true}),retained_limit:z.literal(256),
  retained:retainedCount,pending:retainedCount,leased:retainedCount,
  provider_accepted:retainedCount,failed_or_unconfirmed:retainedCount,
 }).strict().refine(v=>v.retained===v.pending+v.leased+v.provider_accepted+v.failed_or_unconfirmed);
 async function readNotificationStatus(db:Database,owner:string,device:string){
  const status=backendReply(notificationStatus,await db.v2Rpc('notification_status',{p_owner:owner,p_device:device}));
  if(status.device_id!==device)throw new ApiError(503,'invalid_backend_response');
  // Explicit V2 transport only; legacy configuration never routes V2 data.
  const transport=deploymentEnvironment(db.env)==='production'?(notificationTransport??createV2TelegramTransport(db.env,fetcher)):undefined;
  return {...status,delivery_available:!status.revoked&&transport?.ownerId===owner};
 }
 app.get('/devices/:id/notifications',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  return c.json(await readNotificationStatus(db,owner.id,parsed(z.uuid(),c.req.param('id'))));
 });
 app.put('/devices/:id/notifications',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const {enabled}=parsed(z.object({enabled:z.boolean()}).strict(),await readJson(c.req.raw,1024));
  await db.v2Rpc('set_notification_enabled',{p_owner:owner.id,p_device:device,p_enabled:enabled});
  // Read the actual result, including a concurrent owner update. Do not
  // return an invented preference when the commit or reply is uncertain.
  return c.json(await readNotificationStatus(db,owner.id,device));
 });
 app.put('/devices/:id/alert-rule',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const rule=parsed(alertRuleSchema,await readJson(c.req.raw,4096));
  const result=backendReply(z.object({ok:z.literal(true),rule_id:z.uuid()}),await db.v2Rpc('set_alert_rule',{p_owner:owner.id,p_device:device,p_metric:rule.metric,p_enabled:rule.enabled,p_threshold:rule.threshold,p_hysteresis:rule.hysteresis,p_duration:rule.duration_s,p_gap:rule.max_gap_s,p_rule:rule.rule_id??null,p_operator:rule.operator,p_cooldown:rule.cooldown_s}));
  if(rule.rule_id&&result.rule_id!==rule.rule_id)throw new ApiError(503,'invalid_backend_response');
  return c.json(result);
 });
 app.delete('/devices/:id/alert-rule/:ruleId',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  return c.json(backendReply(z.object({ok:z.literal(true)}),await db.v2Rpc('delete_alert_rule',{p_owner:owner.id,p_device:parsed(z.uuid(),c.req.param('id')),p_rule:parsed(z.uuid(),c.req.param('ruleId'))})));
 });
 app.post('/devices/:id/alerts/:alertId/ack',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  return c.json(backendReply(z.object({ok:z.literal(true)}),await db.v2Rpc('ack_alert',{p_owner:owner.id,p_device:parsed(z.uuid(),c.req.param('id')),p_id:parsed(z.uuid(),c.req.param('alertId'))})));
 });
 app.post('/credential-check',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const {device_id}=parsed(z.object({device_id:z.uuid()}).strict(),await readJson(c.req.raw,4096));
  return c.json(backendReply(z.object({ok:z.literal(true),protocol_version:z.literal(2)}),await new Database(c.env,fetcher).v2Rpc('check_credential',{p_hash:await sha256(token),p_device:device_id})));
 });
 app.post('/registration-challenge',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const body=parsed(registration,await readJson(c.req.raw,4096));
  return c.json(backendReply(z.object({challenge:z.uuid()}).strict(),await new Database(c.env,fetcher).v2Rpc('prepare_registration',{
   p_token_hash:await sha256(token),p_device:body.device_id,p_boot:body.boot_id,p_producer:body.producer_id,p_uptime_ms:body.uptime_ms,
  })));
 });
 app.post('/register',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const body=parsed(registration.extend({challenge:z.uuid()}),await readJson(c.req.raw,4096));
  const result=await new Database(c.env,fetcher).v2Rpc('confirm_registration',{
   p_token_hash:await sha256(token),p_device:body.device_id,p_boot:body.boot_id,
   p_producer:body.producer_id,p_uptime_ms:body.uptime_ms,p_challenge:body.challenge,
  });
  return c.json({schema_version:2,...backendReply(registrationReply,result)});
 });
 // Recovery never infers noncommit from an HTTP failure. The database
 // serializes the explicit fence against any late original request.
 app.post('/recover-batch',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const body=parsed(z.object({schema_version:z.literal(2),device_id:z.uuid().transform(v=>v.toLowerCase()),boot_id:z.uuid().transform(v=>v.toLowerCase()),producer_id:z.uuid().transform(v=>v.toLowerCase()),batch_id:z.uuid().transform(v=>v.toLowerCase())}).strict(),await readJson(c.req.raw,4096));
  const reply=backendReply(z.union([receipt,z.object({schema_version:z.literal(2),device_id:z.uuid(),batch_id:z.uuid(),abandoned:z.literal(true)}).strict()]),await new Database(c.env,fetcher).v2Rpc('recover_batch',{
   p_token_hash:await sha256(token),p_device:body.device_id,p_boot:body.boot_id,p_producer:body.producer_id,p_batch_id:body.batch_id,
  }));
  if(reply.device_id!==body.device_id||reply.batch_id!==body.batch_id)throw new ApiError(503,'invalid_backend_response');
  return c.json(reply);
 });
 app.post('/telemetry',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const canonical=canonicalizeV2Batch(await readJson(c.req.raw,MAX_BODY_BYTES,true));
  const hint=c.req.header('X-Nicx-Diagnostics')==='1';
  const result=await new Database(c.env,fetcher).v2Rpc(hint?'ingest_with_diagnostic_hint':'ingest',{
   p_token_hash:await sha256(token),p_batch:canonical,
  });
  if(hint){
   const envelope=backendReply(z.object({receipt:z.unknown(),diagnostic_pending:z.boolean()}).strict(),result);
   const verified=verifyReceipt(canonical,envelope.receipt);
   c.header('X-Nicx-Diagnostic-Pending',envelope.diagnostic_pending?'1':'0');
   c.header('Cache-Control','no-store');
   return c.json(verified);
  }
  return c.json(verifyReceipt(canonical,result));
 });
 const kind=diagnosticKind;const job=diagnosticJob;
 app.post('/diagnostic-poll',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const body=parsed(registration,await readJson(c.req.raw,4096));
  const result=await new Database(c.env,fetcher).v2Rpc('poll_diagnostic',{
   p_token_hash:await sha256(token),p_device:body.device_id,p_boot:body.boot_id,
   p_producer:body.producer_id,p_uptime_ms:body.uptime_ms,
  });
  return c.json(backendReply(z.object({request:job.nullable()}).strict(),result));
 });
 app.post('/devices/:id/diagnostic-requests',async c=>{
  const db=new Database(c.env,fetcher);
  const owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({id:z.uuid(),kind}).strict(),await readJson(c.req.raw,4096));
  const result=await db.v2Rpc('request_diagnostic',{p_owner:owner.id,p_device:device,p_id:body.id,p_kind:body.kind});
  const created=backendReply(job,result);
  if(created.id!==body.id||created.kind!==body.kind)throw new ApiError(503,'invalid_backend_response');
  return c.json(created);
 });
 app.get('/devices/:id/diagnostic-requests',async c=>{
  const token=bearer(c.req.header('Authorization'));
  if(token.startsWith('nxd_')||token.startsWith('nxe_'))throw new ApiError(401,'unauthorized');
  const device=parsed(z.uuid(),c.req.param('id'));
  const result=await new Database(c.env,fetcher).v2Rpc('diagnostic_status',{p_device:device},token);
  return c.json({requests:backendReply(diagnosticRequests,result)});
 });
 app.post('/devices/:id/diagnostic-requests/:requestId/cancel',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  return c.json(backendReply(z.object({ok:z.literal(true)}),await db.v2Rpc('cancel_diagnostic',{
   p_owner:owner.id,p_device:parsed(z.uuid(),c.req.param('id')),p_id:parsed(z.uuid(),c.req.param('requestId')),
  })));
 });
 app.get('/devices/:id/diagnostic-requests/:requestId',async c=>{
  const token=bearer(c.req.header('Authorization'));
  if(token.startsWith('nxd_')||token.startsWith('nxe_'))throw new ApiError(401,'unauthorized');
  const device=parsed(z.uuid(),c.req.param('id')),id=parsed(z.uuid(),c.req.param('requestId'));
  const result=backendReply(diagnosticResult,await new Database(c.env,fetcher).v2Rpc('diagnostic_result',{p_device:device,p_id:id},token));
  if(result&&result.request_id!==id)throw new ApiError(503,'invalid_backend_response');
  return c.json({result});
 });
 // Read under the owner's actual JWT and RLS, not the service role.
 app.get('/devices/:id/billing-scopes',async c=>{
  const token=bearer(c.req.header('Authorization'));
  if(token.startsWith('nxd_')||token.startsWith('nxe_'))throw new ApiError(401,'unauthorized');
  const device=parsed(z.uuid(),c.req.param('id')),query=parsed(billingScopeCatalogQuerySchema,c.req.query());
  const result=backendReply(billingScopeCatalogSchema,await new Database(c.env,fetcher).v2Rpc('billing_scope_catalog',{
   p_device:device,...(query.after?{p_after:query.after}:{}),...(query.limit!==undefined?{p_limit:query.limit}:{}),
  },token));
  if(result.device_id!==device||result.scopes.length>(query.limit??100)||
    (query.after!==undefined&&result.scopes.some(s=>s.scope<=query.after!)))
   throw new ApiError(503,'invalid_backend_response');
  return c.json(result);
 });
 app.get('/devices/:id/monthly-usage',async c=>{
  const token=bearer(c.req.header('Authorization'));
  if(token.startsWith('nxd_')||token.startsWith('nxe_'))throw new ApiError(401,'unauthorized');
  const device=parsed(z.uuid(),c.req.param('id'));
  const query=parsed(z.object({
   mode:z.enum(['calendar_month','billing_cycle']),scope:trafficScopeSchema.optional(),
   reference:z.iso.datetime({offset:true}).optional(),
   revision:z.string().regex(/^(0|[1-9][0-9]{0,17})$/).optional(),
  }).strict(),c.req.query());
  const result=await new Database(c.env,fetcher).v2Rpc('monthly_usage_summary',{
   p_device:device,p_mode:query.mode,...(query.scope?{p_scope:query.scope}:{}),...(query.reference?{p_reference:query.reference}:{}),
   ...(query.revision!==undefined?{p_revision:query.revision}:{}),
  },token);
  // Check the existing SQL reply contract, including the selection. A
  // malformed/mismatched backend result is not a different scope's usage.
  // Keep SQL provenance fields which the dashboard's projection omits.
  const summary=backendReply(monthlyUsageSchema,result);
  const metadata=backendReply(z.object({
   scope:trafficScopeSchema,policy_scope:trafficScopeSchema,
   policy_revision:z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
   policy_effective_at:z.iso.datetime({offset:true}).nullable(),
   reference:z.iso.datetime({offset:true}),computed_at:z.iso.datetime({offset:true}),
   previous_start_at:z.iso.datetime({offset:true}),
  }),result);
  if(summary.scope!==(query.scope??'combined')||summary.mode!==query.mode||
   (query.revision!==undefined&&metadata.policy_revision!==query.revision)||
   (query.reference!==undefined&&Date.parse(metadata.reference)!==Date.parse(query.reference))||
   (metadata.policy_revision==='0')!==(metadata.policy_effective_at===null)||
   (summary.policy_scope!==summary.scope&&summary.quota_gb!=null))
   throw new ApiError(503,'invalid_backend_response');
  // Preserve the validated SQL provenance and exact decimal-string counters,
  // but never forward arbitrary unparsed backend properties to the owner.
  return c.json(summary);
 });
 app.get('/devices/:id/daily-usage',async c=>{
  const token=bearer(c.req.header('Authorization'));
  if(token.startsWith('nxd_')||token.startsWith('nxe_'))throw new ApiError(401,'unauthorized');
  const device=parsed(z.uuid(),c.req.param('id')),query=parsed(dailyUsageQuerySchema,c.req.query());
  const result=backendReply(dailyUsageHistorySchema,await new Database(c.env,fetcher).v2Rpc('daily_usage_history',{
   p_device:device,p_from:query.from,p_to:query.to,p_zone:query.timezone,p_scope:query.scope,
  },token));
  if(result.device_id!==device||result.scope!==query.scope||result.timezone!==query.timezone||result.from!==query.from||result.to!==query.to)
   throw new ApiError(503,'invalid_backend_response');
  return c.json(result);
 });
 app.put('/devices/:id/billing-policy',async c=>{
  const db=new Database(c.env,fetcher);
  const owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({
   expected_revision:z.string().regex(/^(0|[1-9][0-9]{0,17})$/),scope:trafficScopeSchema.optional(),
   start_day:z.number().int().min(1).max(31),
   timezone:z.string().min(1).max(128),quota_gb:z.number().int().min(1).max(100000).nullable().optional(),
  }).strict(),await readJson(c.req.raw,4096));
  const result=await db.v2Rpc('set_billing_policy',{
   p_owner:owner.id,p_device:device,p_expected:body.expected_revision,p_day:body.start_day,p_zone:body.timezone,...(body.quota_gb!==undefined?{p_quota_gb:body.quota_gb}:{}),...(body.scope?{p_scope:body.scope}:{}),
  });
  const policy=backendReply(z.object({
   revision:credentialRevision,scope:trafficScopeSchema,start_day:z.number().int().min(1).max(31),
   timezone:z.string().min(1).max(128),effective_at:z.iso.datetime({offset:true}),
  }),result);
  if(policy.scope!==(body.scope??'combined')||policy.start_day!==body.start_day||
   policy.timezone!==body.timezone||BigInt(policy.revision)<BigInt(body.expected_revision))
   throw new ApiError(503,'invalid_backend_response');
  // Return exactly the verified acknowledgment, never the unparsed RPC body.
  return c.json(policy);
 });
 return app;
}
