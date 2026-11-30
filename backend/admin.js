'use strict';
// Founder-only, read-only administration. Authenticated farmer session + verified TOTP.
const crypto = require('node:crypto');
const {normalizeEmail,digest}=require('./security');
const {makeAccountGuard}=require('./fortress');
const TTL=15*60*1000;
function decodeBase32(value){
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,acc=0,out=[];
 for(const ch of String(value||'').toUpperCase().replace(/[ =-]/g,'')){
  const i=alphabet.indexOf(ch);if(i<0)throw new Error('Invalid ADMIN_TOTP_SECRET');
  acc=(acc<<5)|i;bits+=5;if(bits>=8){bits-=8;out.push((acc>>bits)&255);}
 }if(out.length<20)throw new Error('ADMIN_TOTP_SECRET must be at least 160 bits.');return Buffer.from(out);
}
function matchingTotpStep(secret,code,now=Date.now()){
 if(!/^\d{6}$/.test(String(code||'')))return null;
 const key=decodeBase32(secret);
 for(const step of [1,0,-1]){
  const n=Math.floor(now/30000)+step;const bytes=Buffer.alloc(8);bytes.writeBigUInt64BE(BigInt(n));
  const h=crypto.createHmac('sha1',key).update(bytes).digest(),o=h[h.length-1]&15;
  const otp=String((h.readUInt32BE(o)&0x7fffffff)%1000000).padStart(6,'0');
  if(crypto.timingSafeEqual(Buffer.from(otp),Buffer.from(String(code))))return n;
 }return null;
}
function validTotp(secret,code,now=Date.now()){return matchingTotpStep(secret,code,now)!==null;}
function cookie(req,name){const p=(req.headers.cookie||'').split(';').find(x=>x.trim().startsWith(name+'='));return p?p.trim().slice(name.length+1):'';}
function founderAllowed(email,env){return (env.ADMIN_EMAILS||'').split(',').map(normalizeEmail).filter(Boolean).includes(normalizeEmail(email));}
function tokenFor(secret,uid,sessionHash,expires){return crypto.createHmac('sha256',secret).update(`${uid}|${sessionHash}|${expires}`).digest('hex');}
function validElevation(req,secret,uid,sessionHash,now=Date.now()){
 const value=cookie(req,'lm_admin_elevation');const match=/^(\d{13})\.([a-f0-9]{64})$/.exec(value);
 if(!match)return false;const expires=Number(match[1]);if(expires<now||expires>now+TTL)return false;
 const expected=tokenFor(secret,uid,sessionHash,expires);
 return crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(match[2]));
}
function installAdmin(app,{pool,requireAuth,asyncRoute,limit,env=process.env,origin,logger=console,monitor,fortressMode='normal'}){
 const enabled=env.ADMIN_PANEL_ENABLED==='true';
 if(!enabled)return;
 if(!origin.startsWith('https://')&&env.NODE_ENV!=='development')throw new Error('Admin Centre requires HTTPS');
 const secret=env.ADMIN_TOTP_SECRET, signing=env.ADMIN_SIGNING_SECRET;
 if(!secret||!signing||signing.length<32)throw new Error('Set ADMIN_TOTP_SECRET and ADMIN_SIGNING_SECRET (32+ characters)');
 decodeBase32(secret);
 if(!String(env.ADMIN_EMAILS||'').trim())throw new Error('ADMIN_EMAILS must be configured');
 const founder=(req,res,next)=>{
  if(!founderAllowed(req.authUser?.email,env))return res.status(403).json({error:'Administrator access denied.'});next();
 };
 // An elevation must be both signed and present in the DB; locking it
 // invalidates even a copied elevation cookie. Session revocation cascades.
 async function hasElevation(req){
  const sessionHash=digest(req.rawSession),raw=cookie(req,'lm_admin_elevation');
  if(!validElevation(req,signing,req.authUser.id,sessionHash))return false;
  const q=await pool.query('SELECT 1 FROM lm_admin_elevations WHERE session_hash=$1 AND elevation_hash=$2 AND expires_at>now()',[sessionHash,digest(raw)]);
  return q.rowCount===1;
 }
 const elevated=(req,res,next)=>Promise.resolve().then(async()=>{
  if(!await hasElevation(req))return res.status(403).json({code:'ADMIN_LOCKED',error:'Administrator verification required.'});next();
 }).catch(next);
 const privateRoute=[requireAuth,founder,elevated];
 const adminAccountLimit=makeAccountGuard({max:5,windowMs:15*60*1000,key:req=>req.authUser?.id});
 app.post('/api/admin/unlock',limit(5,15*60*1000),requireAuth,founder,adminAccountLimit,asyncRoute(async(req,res)=>{
  const step=matchingTotpStep(secret,req.body?.code),db=await pool.connect();let token,expires;
  try{
   await db.query('BEGIN');
   // Atomic monotonic step prevents code replay across devices and restarts.
   const used=step===null?{rowCount:0}:await db.query(`INSERT INTO lm_admin_totp_use(user_id,last_step) VALUES($1,$2)
     ON CONFLICT(user_id) DO UPDATE SET last_step=EXCLUDED.last_step WHERE lm_admin_totp_use.last_step<EXCLUDED.last_step RETURNING user_id`,[req.authUser.id,step]);
   const valid=used.rowCount===1;
   await db.query('INSERT INTO lm_admin_audit(actor_user_id,action) VALUES($1,$2)',[req.authUser.id,valid?'admin_unlock':'admin_unlock_failed']);
   if(valid){
    expires=Date.now()+TTL;const sessionHash=digest(req.rawSession);token=`${expires}.${tokenFor(signing,req.authUser.id,sessionHash,expires)}`;
    await db.query(`INSERT INTO lm_admin_elevations(session_hash,elevation_hash,expires_at) VALUES($1,$2,$3)
      ON CONFLICT(session_hash) DO UPDATE SET elevation_hash=EXCLUDED.elevation_hash,expires_at=EXCLUDED.expires_at`,[sessionHash,digest(token),new Date(expires)]);
   }
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
  if(!token)return res.status(403).json({error:'Invalid or already used authenticator code. Wait for the next code.'});
  res.setHeader('Set-Cookie',`lm_admin_elevation=${token}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=900${origin.startsWith('https://')?'; Secure':''}`);
  res.json({ok:true,expiresAt:new Date(expires).toISOString()});
 }));
 app.post('/api/admin/lock',requireAuth,founder,asyncRoute(async(req,res)=>{
  await pool.query('DELETE FROM lm_admin_elevations WHERE session_hash=$1',[digest(req.rawSession)]);
  res.setHeader('Set-Cookie',`lm_admin_elevation=; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=0${origin.startsWith('https://')?'; Secure':''}`);res.json({ok:true});
 }));
 app.get('/api/admin/session',requireAuth,founder,asyncRoute(async(req,res)=>res.json({elevated:await hasElevation(req)})));
 app.get('/api/admin/security',...privateRoute,asyncRoute(async(req,res)=>{
  const q=await pool.query('SELECT count(*)::int AS n FROM lm_auth_sessions WHERE expires_at>now()');
  res.json({mode:fortressMode,activeSessions:q.rows[0].n,monitor:monitor?monitor.snapshot():null,alertsConfigured:!!env.FORTRESS_ALERT_EMAIL,originGateConfigured:!!env.FORTRESS_ORIGIN_SECRET});
 }));
 // Deliberate emergency revocation, never deletes livestock, users or billing data.
 app.post('/api/admin/security/revoke-sessions',limit(2,15*60*1000),...privateRoute,asyncRoute(async(req,res)=>{
  if(req.body?.confirmation!=='REVOKE ALL OTHER SESSIONS')return res.status(400).json({error:'Explicit confirmation required.'});
  const db=await pool.connect();let removed;
  try{await db.query('BEGIN');removed=await db.query('DELETE FROM lm_auth_sessions WHERE token_hash<>$1',[digest(req.rawSession)]);await db.query('INSERT INTO lm_admin_audit(actor_user_id,action) VALUES($1,$2)',[req.authUser.id,'security_revoke_other_sessions']);await db.query('COMMIT');}catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
  res.json({revoked:removed.rowCount});
 }));
 app.get('/api/admin/overview',...privateRoute,asyncRoute(async(req,res)=>{
  const q=await pool.query(`SELECT
   (SELECT count(*)::int FROM lm_auth_users) users,
   (SELECT count(*)::int FROM lm_auth_users WHERE email_verified_at IS NOT NULL) verified_users,
   (SELECT count(*)::int FROM lm_farms) farms,
   (SELECT count(*)::int FROM lm_v5_animals) animals,
   (SELECT count(*)::int FROM lm_billing_subscriptions WHERE status='active' AND current_period_end>now()) active_subscriptions,
   (SELECT count(*)::int FROM lm_auth_users u WHERE u.trial_started_at<=now() AND u.trial_started_at>now()-interval '168 hours' AND NOT EXISTS(SELECT 1 FROM lm_billing_subscriptions s WHERE s.user_id=u.id)) active_trials,
   (SELECT count(*)::int FROM lm_auth_users WHERE trial_started_at<=now()-interval '168 hours') expired_trial_windows,
   (SELECT count(*)::int FROM lm_auth_users u WHERE u.trial_started_at IS NOT NULL AND EXISTS(SELECT 1 FROM lm_billing_subscriptions s WHERE s.user_id=u.id)) trial_accounts_with_subscription,
   (SELECT count(*)::int FROM lm_billing_payments WHERE status='pending') pending_payments,
   (SELECT coalesce(sum(amount_gross),0)::numeric(12,2)::text FROM lm_billing_events WHERE payment_status='COMPLETE' AND created_at>=date_trunc('month',now())) verified_payments_this_month`);
  const health=await pool.query('SELECT 1 AS ok');
  res.json({summary:q.rows[0],database:health.rowCount===1?'connected':'unknown',billingEnforced:env.BILLING_ENFORCED==='true',testMode:env.LM_V5_TEST_ONLY==='true'});
 }));
 app.get('/api/admin/users',...privateRoute,asyncRoute(async(req,res)=>{
  const search=String(req.query.q||'').trim().slice(0,100),page=Math.min(1000,Math.max(1,Number.parseInt(req.query.page,10)||1));
  const q=await pool.query(`SELECT u.id,u.full_name,u.email,u.created_at,(u.email_verified_at IS NOT NULL) verified,
   coalesce(s.plan,'free') plan,coalesce(s.status,'free') subscription_status,s.current_period_end,
   CASE WHEN u.trial_started_at IS NULL THEN 'none' WHEN s.user_id IS NOT NULL THEN 'subscription' WHEN u.trial_started_at>now()-interval '168 hours' THEN 'active' ELSE 'expired' END trial_status,
   u.trial_started_at+interval '168 hours' trial_ends_at,
   (SELECT count(*)::int FROM lm_farms f WHERE f.user_id=u.id) farm_count,
   (SELECT count(*)::int FROM lm_v5_animals a WHERE a.user_id=u.id) animal_count
   FROM lm_auth_users u LEFT JOIN lm_billing_subscriptions s ON s.user_id=u.id
   WHERE ($1='' OR u.email ILIKE '%'||$1||'%' OR u.full_name ILIKE '%'||$1||'%')
   ORDER BY u.created_at DESC,u.id DESC LIMIT 26 OFFSET $2`,[search,(page-1)*25]);
  res.json({users:q.rows.slice(0,25),page,hasMore:q.rows.length>25});
 }));
 app.get('/api/admin/payments',...privateRoute,asyncRoute(async(req,res)=>{
  const q=await pool.query(`SELECT p.m_payment_id,p.plan,p.amount::text,p.status,p.created_at,u.email
   FROM lm_billing_payments p JOIN lm_auth_users u ON u.id=p.user_id
   ORDER BY p.created_at DESC LIMIT 50`);
  const e=await pool.query(`SELECT e.payment_status,e.amount_gross::text,e.created_at,u.email
   FROM lm_billing_events e JOIN lm_auth_users u ON u.id=e.user_id
   ORDER BY e.created_at DESC LIMIT 50`);
  res.json({payments:q.rows,verifiedNotifications:e.rows});
 }));
 app.get('/api/admin/audit',...privateRoute,asyncRoute(async(req,res)=>{
  const q=await pool.query(`SELECT a.action,a.created_at,u.email actor_email FROM lm_admin_audit a JOIN lm_auth_users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT 60`);
  res.json({events:q.rows});
 }));

 // V5.4.1 support: ticket handling requires both founder allowlist and valid MFA elevation.
 app.get('/api/admin/support',...privateRoute,asyncRoute(async(req,res)=>{
  const status=String(req.query.status||'all');
  if(!['all','open','in_progress','resolved','closed'].includes(status))return res.status(400).json({error:'Invalid support status.'});
  const q=await pool.query(`SELECT t.id,t.category,t.subject,t.description,t.status,t.created_at,t.updated_at,u.email,u.full_name
    FROM lm_support_tickets t JOIN lm_auth_users u ON u.id=t.user_id
    WHERE ($1='all' OR t.status=$1) ORDER BY t.created_at DESC LIMIT 100`,[status]);
  res.json({tickets:q.rows});
 }));
 app.patch('/api/admin/support/:ticketId',limit(30),...privateRoute,asyncRoute(async(req,res)=>{
  const id=String(req.params.ticketId||''),status=String(req.body?.status||'');
  if(!/^[1-9]\d{0,17}$/.test(id)||!['open','in_progress','resolved','closed'].includes(status))return res.status(400).json({error:'Invalid ticket or status.'});
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   const q=await db.query(`UPDATE lm_support_tickets SET status=$2,updated_at=now() WHERE id=$1 RETURNING id,status`,[id,status]);
   if(!q.rowCount){await db.query('ROLLBACK');return res.status(404).json({error:'Support ticket not found.'});}
   await db.query('INSERT INTO lm_admin_audit(actor_user_id,action) VALUES($1,$2)',[req.authUser.id,'support_'+status]);
   await db.query('COMMIT');res.json({ticket:q.rows[0]});
  }catch(err){await db.query('ROLLBACK').catch(()=>{});throw err;}finally{db.release();}
 }));
 // Admin is not granted access to livestock or financial records belonging to individual customers.
}
module.exports={installAdmin,decodeBase32,matchingTotpStep,validTotp,founderAllowed,validElevation,tokenFor};
