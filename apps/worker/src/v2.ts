import {Hono} from 'hono';
import {z} from 'zod';
import {MAX_BODY_BYTES,sanitizeJson} from '@nicx/shared';
import {diagnosticKind,diagnosticJob,diagnosticRequests,diagnosticResult} from '@nicx/shared/v2/diagnostics';
import {batchV2Schema,type BatchV2} from '@nicx/shared/v2/wire';
import {Database,type Env,type Fetcher} from './db';
import {ApiError,bearer,deviceToken,readJson,sha256} from './security';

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

/** Experimental routes, disabled unless explicitly enabled on an isolated
 * deployment. They inherit the parent app's transport/origin/rate middleware.
 * No V1 route falls back to V2 or vice versa. */
export function v2Routes(fetcher:Fetcher){
 const app=new Hono<{Bindings:Env}>();
 app.use('*',async(c,next)=>{
  if(c.env.EXPERIMENTAL_V2!=='1')throw new ApiError(404,'not_found');
  await next();
 });
 app.post('/register',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const body=parsed(registration,await readJson(c.req.raw,4096));
  const result=await new Database(c.env,fetcher).v2Rpc('register_producer',{
   p_token_hash:await sha256(token),p_device:body.device_id,p_boot:body.boot_id,
   p_producer:body.producer_id,p_uptime_ms:body.uptime_ms,
  });
  return c.json({schema_version:2,...backendReply(registrationReply,result)});
 });
 app.post('/telemetry',async c=>{
  const token=deviceToken(c.req.header('Authorization'));
  const body=parsed(batchV2Schema,await readJson(c.req.raw,MAX_BODY_BYTES,true));
  // Preserve typed counter strings; only rich collector details are redacted.
  for(const item of body.items)if(item.detail!==undefined)
   item.detail=sanitizeJson(item.detail) as Record<string,unknown>;
  // Redaction can expand JSON. Enforce all limits on the actual RPC object.
  const canonical=parsed(batchV2Schema,body);
  const result=await new Database(c.env,fetcher).v2Rpc('ingest',{
   p_token_hash:await sha256(token),p_batch:canonical,
  });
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
  return c.json(backendReply(diagnosticRequests,result));
 });
 app.get('/devices/:id/diagnostic-requests/:requestId',async c=>{
  const token=bearer(c.req.header('Authorization'));
  if(token.startsWith('nxd_')||token.startsWith('nxe_'))throw new ApiError(401,'unauthorized');
  const device=parsed(z.uuid(),c.req.param('id')),id=parsed(z.uuid(),c.req.param('requestId'));
  const result=backendReply(diagnosticResult,await new Database(c.env,fetcher).v2Rpc('diagnostic_result',{p_device:device,p_id:id},token));
  if(result&&result.request_id!==id)throw new ApiError(503,'invalid_backend_response');
  return c.json(result);
 });
 // Read under the owner's actual JWT and RLS, not the service role.
 app.get('/devices/:id/monthly-usage',async c=>{
  const token=bearer(c.req.header('Authorization'));
  if(token.startsWith('nxd_')||token.startsWith('nxe_'))throw new ApiError(401,'unauthorized');
  const device=parsed(z.uuid(),c.req.param('id'));
  const query=parsed(z.object({
   mode:z.enum(['calendar_month','billing_cycle']),
   reference:z.iso.datetime({offset:true}).optional(),
   revision:z.string().regex(/^(0|[1-9][0-9]{0,17})$/).optional(),
  }).strict(),c.req.query());
  const result=await new Database(c.env,fetcher).v2Rpc('monthly_usage_summary',{
   p_device:device,p_mode:query.mode,...(query.reference?{p_reference:query.reference}:{}),
   ...(query.revision!==undefined?{p_revision:query.revision}:{}),
  },token);
  if(!result||typeof result!=='object'||Array.isArray(result))throw new ApiError(503,'invalid_backend_response');
  return c.json(result);
 });
 app.put('/devices/:id/billing-policy',async c=>{
  const db=new Database(c.env,fetcher);
  const owner=await db.user(bearer(c.req.header('Authorization')));
  const device=parsed(z.uuid(),c.req.param('id'));
  const body=parsed(z.object({
   expected_revision:z.string().regex(/^(0|[1-9][0-9]{0,17})$/),
   start_day:z.number().int().min(1).max(31),
   timezone:z.string().min(1).max(128),
  }).strict(),await readJson(c.req.raw,4096));
  const result=await db.v2Rpc('set_billing_policy',{
   p_owner:owner.id,p_device:device,p_expected:body.expected_revision,p_day:body.start_day,p_zone:body.timezone,
  });
  if(!result||typeof result!=='object'||Array.isArray(result))throw new ApiError(503,'invalid_backend_response');
  return c.json(result);
 });
 return app;
}
