import { Hono } from 'hono';
import type { Env, Fetcher } from './db';
import { ApiError, sha256 } from './security';
import {checkRequestEnvironment} from './environment';
import { v2Routes } from './v2';
import type { NotificationTransport } from './v2-notifications';

export function createApp(fetcher:Fetcher=fetch, notificationTransport?:NotificationTransport){
  const app=new Hono<{Bindings:Env}>();
  app.use('/api/*',async(c,next)=>{
    const origin=c.req.header('Origin');
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');c.header('Referrer-Policy','no-referrer');c.header('X-Frame-Options','DENY');c.header('X-Request-ID',crypto.randomUUID());
    if(new URL(c.req.url).protocol!=='https:'&&!['localhost','127.0.0.1'].includes(new URL(c.req.url).hostname))throw new ApiError(400,'https_required');
    checkRequestEnvironment(c.env,new URL(c.req.url));
    if(origin && origin!==c.env.APP_ORIGIN && origin!==c.env.PREVIEW_FALLBACK_ORIGIN)throw new ApiError(403,'origin_not_allowed');
    if(origin){c.header('Access-Control-Allow-Origin',origin);c.header('Vary','Origin');}
    if(!c.req.path.startsWith('/api/v2/'))throw new ApiError(404,'not_found');
    if(c.req.method==='OPTIONS'){c.header('Access-Control-Allow-Methods','GET,POST,PUT,PATCH,DELETE,OPTIONS');c.header('Access-Control-Allow-Headers','Authorization,Content-Type');return c.body(null,204);}
    if(c.env.API_RATE_LIMITER){
      // Edge limits reduce abuse; strict per-device limits are transactional in PostgreSQL.
      const ip=c.req.header('CF-Connecting-IP')??'local';
      const {success}=await c.env.API_RATE_LIMITER.limit({key:await sha256(ip)});if(!success)throw new ApiError(429,'rate_limited');
    }
    await next();
  });
  app.route('/api/v2',v2Routes(fetcher,notificationTransport));
  app.all('/api/*',()=>{throw new ApiError(404,'not_found');});
  app.onError((error,c)=>{
    const known=error instanceof ApiError?error:new ApiError(500,'internal_error');
    if(known.status===429)c.header('Retry-After','60');
    if(known.status===503)c.header('Retry-After','30');
    return c.json({error:known.code},known.status);
  });
  return app;
}
