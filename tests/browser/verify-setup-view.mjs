// Exercise a local production artifact built with explicitly empty public configuration.
// Usage: node tests/browser/verify-setup-view.mjs /absolute/dist /absolute/evidence
import {chromium} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';

const [dist,evidence]=process.argv.slice(2);
if(!dist||!evidence||!isAbsolute(dist)||!isAbsolute(evidence))throw Error('Provide absolute fixture artifact and fresh evidence paths');
await mkdir(evidence);
const server=spawn(process.execPath,[fileURLToPath(new URL('./production-fixture.mjs',import.meta.url)),dist,'0'],{stdio:['ignore','pipe','inherit']});
let browser;const results=[];
try{
 const port=await new Promise((resolve,reject)=>{
  let output='';
  const timer=setTimeout(()=>reject(Error('Local fixture startup timed out')),5000);
  const fail=error=>{clearTimeout(timer);reject(error);};
  server.once('error',fail);server.once('exit',code=>fail(Error('Fixture exited '+code)));
  server.stdout.on('data',data=>{output+=data;const m=output.match(/loopback port (\d+)/);if(m){clearTimeout(timer);resolve(+m[1]);}});
 });
 const origin='http://127.0.0.1:'+port;
 browser=await chromium.launch({executablePath:process.env.NICX_CHROMIUM_PATH||undefined,headless:true});
 const sizes=[[1440,1000],[1024,768],[768,1024],[390,844],[360,800],[320,720],[390,500]];
 const conditions=sizes.flatMap(([width,height])=>['dark','light'].map(theme=>({width,height,theme,forcedColors:'none'})));
 conditions.push(...['dark','light'].map(theme=>({width:320,height:720,theme,forcedColors:'active'})));
 for(const {width,height,theme,forcedColors} of conditions){
  const context=await browser.newContext({viewport:{width,height},reducedMotion:'reduce',forcedColors});
  try{
   await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
   const page=await context.newPage();let remote=0;
   page.on('request',r=>{if(new URL(r.url()).origin!==origin)remote++;});
   await page.addInitScript(t=>localStorage.setItem('nicx-v2:theme',JSON.stringify(t)),theme);
   await page.goto(origin);
   await page.getByRole('heading',{name:'Workspace configuration required'}).waitFor();
   const summary=page.getByText('Administrator setup details',{exact:true});
   await summary.focus();await page.keyboard.press('Enter');
   const open=await summary.evaluate(e=>e.parentElement.open);
   const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
   const actualTheme=await page.locator('html').getAttribute('data-theme');
   const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
   const key=width+'x'+height+'-'+theme+'-'+forcedColors;
   await page.screenshot({path:join(evidence,key+'-expanded.png'),fullPage:true});
   await summary.focus();await page.keyboard.press('Space');
   const closed=await summary.evaluate(e=>!e.parentElement.open);
   await page.screenshot({path:join(evidence,key+'.png')});
   results.push({width,height,theme,forcedColors,actualTheme,open,closed,overflow,remote,axe:axe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),signInFields:await page.getByLabel('Email address').count()});
  }finally{await context.close();}
 }
}finally{if(browser)await browser.close();if(server.exitCode===null&&server.signalCode===null){server.kill();await once(server,'exit');}}
await writeFile(join(evidence,'results.json'),JSON.stringify(results,null,2)+'\n');
const failures=results.filter(r=>r.theme!==r.actualTheme||!r.open||!r.closed||r.overflow||r.remote||r.axe.length||r.signInFields);
console.log(JSON.stringify({cases:results.length,failures}));
if(failures.length)process.exitCode=1;
