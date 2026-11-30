'use strict';
// Entitlement expiry is calculated on every server request; this worker only sends email.
// A per-account row lock serializes reminder attempts. Provider idempotency reduces duplicate
// sends if the provider accepts a message but the DB commit fails. No billing data is written.
const phases = Object.freeze([
 {kind:'trial_reminder',column:'trial_reminder_sent_at',window:"u.trial_started_at > now()-interval '168 hours' AND u.trial_started_at <= now()-interval '120 hours'"},
 {kind:'trial_expired',column:'trial_expired_sent_at',window:"u.trial_started_at <= now()-interval '168 hours' AND u.trial_started_at > now()-interval '336 hours'"}
]);
async function runTrialEmails({pool,sendMail,origin,logger=console,batch=20}) {
 const result={sent:0,failed:0};
 for(const phase of phases){
  for(let i=0;i<batch;i++){
   const db=await pool.connect();
   try{
    await db.query('BEGIN');
    const q=await db.query(`SELECT u.id,u.email,u.full_name FROM lm_auth_users u
     WHERE u.email_verified_at IS NOT NULL AND u.${phase.column} IS NULL AND ${phase.window}
     AND NOT EXISTS(SELECT 1 FROM lm_billing_subscriptions s WHERE s.user_id=u.id)
     ORDER BY u.trial_started_at,u.id LIMIT 1 FOR UPDATE OF u SKIP LOCKED`);
    if(!q.rowCount){await db.query('COMMIT');break;}
    const u=q.rows[0];
    await sendMail({to:u.email,name:u.full_name,kind:phase.kind,link:origin+'/subscription.html',idempotencyKey:`lm-${phase.kind}-${u.id}`});
    await db.query(`UPDATE lm_auth_users SET ${phase.column}=now() WHERE id=$1`,[u.id]);
    await db.query('COMMIT');result.sent++;
   }catch(e){await db.query('ROLLBACK').catch(()=>{});result.failed++;logger.warn('Trial email delivery or DB write failed; retry next run.');break;}
   finally{db.release();}
  }
 }
 return result;
}
function startTrialScheduler(options){
 let running=false;
 const tick=async()=>{if(running)return;running=true;try{const r=await runTrialEmails(options);if(r.sent||r.failed)(options.logger||console).info('Trial email summary:',r);}catch{(options.logger||console).warn('Trial scheduler unavailable; retry next run.');}finally{running=false;}};
 setTimeout(tick,60*1000).unref?.();const timer=setInterval(tick,15*60*1000);timer.unref?.();return timer;
}
module.exports={runTrialEmails,startTrialScheduler};
