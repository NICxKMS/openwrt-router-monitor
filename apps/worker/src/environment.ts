import {ApiError} from './security';
import type {Env} from './db';

export const hostedEnvironments={
 beta:{origin:'https://beta.router.nicx.me',backend:'https://bjpyiselwmzxfdnnubgo.supabase.co',
  fallback:'https://beta-nicx-router-monitor.nicx.workers.dev'},
 production:{origin:'https://router.nicx.me',backend:'https://whpnjrdsksgmtzgvaepx.supabase.co'},
} as const;
export type Environment='beta'|'production'|'local';

// All three deployed bindings are exact, not inferred from an incoming
// hostname, a router token, an arbitrary project URL or an absent Preview flag.
export function deploymentEnvironment(env:Env):Environment{
 const {APP_ORIGIN:origin,SUPABASE_URL:backend,PREVIEW_FALLBACK_ORIGIN:fallback}=env;
 const exact=(value:string,expected:string)=>value===expected||value===expected+'/';
 if(origin===hostedEnvironments.beta.origin&&exact(backend,hostedEnvironments.beta.backend)&&
    fallback===hostedEnvironments.beta.fallback&&env.DEV_LOOPBACK_SUPABASE!=='1')return 'beta';
 if(origin===hostedEnvironments.production.origin&&exact(backend,hostedEnvironments.production.backend)&&
    fallback===undefined&&env.DEV_LOOPBACK_SUPABASE!=='1')return 'production';
 if(env.DEV_LOOPBACK_SUPABASE==='1'&&fallback===undefined&&
    /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)&&
    /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(backend))return 'local';
 throw new ApiError(503,'environment_not_configured');
}

export function checkRequestEnvironment(env:Env,request:URL):Environment{
 const mode=deploymentEnvironment(env);
 if(mode==='local'){
  if(request.protocol!=='http:'||request.hostname!=='127.0.0.1'||!request.port)
   throw new ApiError(403,'environment_mismatch');
 }else if(request.origin!==env.APP_ORIGIN&&
          !(mode==='beta'&&request.origin===env.PREVIEW_FALLBACK_ORIGIN)){
  throw new ApiError(403,'environment_mismatch');
 }
 return mode;
}
