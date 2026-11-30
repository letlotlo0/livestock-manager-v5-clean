'use strict';
// Bounded, process-local defence and telemetry. Never collect request bodies,
// credentials, raw paths, email addresses, IP addresses or session tokens.
const {digest,normalizeEmail,validEmail}=require('./security');
const {timingSafeEqual}=require('node:crypto');
const EVENTS=['login_failed','login_success','admin_mfa_failed','admin_mfa_success','origin_rejected','access_denied','rate_limited','invalid_request','payment_rejected','lockdown_blocked','server_error'];
function makeMonitor({now=Date.now,onAlert=()=>{}}={}){
 const startedAt=now(), buckets=new Map(),recent=[];let lastAlert=-Infinity;
 const prune=()=>{const current=Math.floor(now()/60000);for(const m of buckets.keys())if(m<=current-60)buckets.delete(m);};
 function snapshot(){prune();const counts=Object.fromEntries(EVENTS.map(k=>[k,0]));for(const b of buckets.values())for(const k of EVENTS)counts[k]+=b[k]||0;return {startedAt:new Date(startedAt).toISOString(),windowMinutes:60,counts,recent:recent.filter(e=>e.at>=now()-3600000).map(e=>({type:e.type,at:new Date(e.at).toISOString()})),scope:'This server process only; resets on restart. Counts are responses, not proof of an attack.'};}
 function record(type){if(!EVENTS.includes(type))return;prune();const minute=Math.floor(now()/60000),b=buckets.get(minute)||{};b[type]=(b[type]||0)+1;buckets.set(minute,b);recent.unshift({type,at:now()});if(recent.length>100)recent.pop();
  if(now()-lastAlert>=3600000){const c=snapshot().counts;if(c.login_failed>=20||c.admin_mfa_failed>=5||c.rate_limited>=50||c.payment_rejected>=10||c.server_error>=10){lastAlert=now();try{Promise.resolve(onAlert()).catch(()=>{});}catch{}}}
 }
 return {record,snapshot};
}
function requestMonitor(monitor){return (req,res,next)=>{const path=req.path.replace(/\/+$/,'').toLowerCase(),method=req.method;res.on('finish',()=>{
 if(res.locals.fortressEvent)return;const s=res.statusCode;
 if(s===429)monitor.record('rate_limited');
 else if(path==='/auth/login'&&method==='POST'&&s===401)monitor.record('login_failed');
 else if(path==='/auth/login'&&method==='POST'&&s===200)monitor.record('login_success');
 else if(path==='/admin/unlock'&&method==='POST'&&s===403)monitor.record('admin_mfa_failed');
 else if(path==='/admin/unlock'&&method==='POST'&&s===200)monitor.record('admin_mfa_success');
 else if(path==='/billing/itn'&&s>=400&&s<500)monitor.record('payment_rejected');
 else if(s>=500)monitor.record('server_error');
 else if(s===401||s===403||s===404)monitor.record('access_denied');
 else if(s===400||s===413||s===415)monitor.record('invalid_request');
 });next();};}
function mark(res,monitor,event){res.locals.fortressEvent=true;monitor.record(event);}
// Per-account fixed-window limiter, in addition to the existing IP limiter.
// No permanent account lock, no raw identifiers; bounded memory even under abuse.
function makeAccountGuard({max,windowMs,capacity=10000,now=Date.now,key}){
 const entries=new Map();let lastPrune=-Infinity;
 return (req,res,next)=>{const value=key(req);if(!value)return next();const t=now();if(t-lastPrune>=60000||entries.size>=capacity){for(const [k,v] of entries)if(v.until<=t)entries.delete(k);lastPrune=t;}
  const k=digest(String(value));let e=entries.get(k);if(e&&e.until<=t){entries.delete(k);e=null;}if(!e){if(entries.size>=capacity){res.setHeader('Retry-After','60');return res.status(429).json({error:'Too many attempts. Please try again later.'});}e={count:0,until:t+windowMs};entries.set(k,e);}
  if(e.count>=max){res.setHeader('Retry-After',String(Math.max(1,Math.ceil((e.until-t)/1000))));return res.status(429).json({error:'Too many attempts. Please try again later.'});}e.count++;next();
 };
}
function emailKey(req){const email=normalizeEmail(req.body?.email);return validEmail(email)?email:null;}
function modeFor(env){const mode=env.FORTRESS_MODE||'normal';if(!['normal','read-only','lockdown'].includes(mode))throw Error('FORTRESS_MODE must be normal, read-only or lockdown');return mode;}
function lockdown(mode,monitor){return (req,res,next)=>{const p=req.path.replace(/\/+$/,'').toLowerCase();const m=req.method;
 if(mode==='normal'||(m==='GET'&&p==='/health')||(m==='POST'&&['/billing/itn','/auth/logout'].includes(p)))return next();
 if(mode==='read-only'&&(['GET','HEAD','OPTIONS'].includes(m)||(m==='POST'&&['/auth/login','/admin/unlock','/admin/lock'].includes(p))))return next();
 mark(res,monitor,'lockdown_blocked');return res.status(503).json({code:'FORTRESS_RESTRICTED',error:'Temporary security maintenance. Please try again later. Contact support for urgent subscription assistance.'});
 };}
// Optional origin authentication; configure the Cloudflare request-header rule first.
function originGate(secret,monitor){
 if(secret===undefined||secret==='')return (_req,_res,next)=>next();
 if(!/^[a-f0-9]{64}$/.test(secret))throw Error('FORTRESS_ORIGIN_SECRET must be 64 lowercase hex characters');
 const expected=Buffer.from(digest(secret),'hex');
 return (req,res,next)=>{
  if(['GET','HEAD'].includes(req.method)&&req.path==='/api/health')return next();
  const actual=req.headers['x-lm-origin-auth'];
  if(typeof actual==='string'&&actual.length===64&&timingSafeEqual(Buffer.from(digest(actual),'hex'),expected))return next();
  monitor.record('origin_rejected');res.setHeader('Cache-Control','no-store');return res.status(403).json({error:'Request origin rejected.'});
 };
}
function safeSessionCookie(header,name){const part=String(header||'').split(';').find(x=>x.trim().startsWith(name+'='));if(!part)return null;try{const value=decodeURIComponent(part.trim().slice(name.length+1));return /^[A-Za-z0-9_-]{43}$/.test(value)?value:null;}catch{return null;}}
module.exports={makeMonitor,requestMonitor,mark,makeAccountGuard,emailKey,modeFor,lockdown,originGate,safeSessionCookie};
