'use strict';
(()=>{
 document.querySelectorAll('.lm-legal-year').forEach(e=>e.textContent=new Date().getFullYear());
 const $=id=>document.getElementById(id);let page=1,hasMore=false;
 const show=(id,visible)=>{$(id).hidden=!visible;};
 const formatDate=v=>v?new Date(v).toLocaleString('en-ZA',{dateStyle:'medium',timeStyle:'short'}):'—';
 const formatMoney=v=>'R'+Number(v||0).toLocaleString('en-ZA',{minimumFractionDigits:2,maximumFractionDigits:2});
 const api=async(path,options={})=>{
  const res=await fetch('/api/admin'+path,{credentials:'same-origin',cache:'no-store',...options});
  let data={};try{data=await res.json()}catch{}if(!res.ok)throw Error(data.error||`Request failed (${res.status}).`);return data;
 };
 const td=(row,value)=>{const cell=document.createElement('td');cell.textContent=value===null||value===undefined?'—':String(value);row.appendChild(cell);return cell;};
 const renderRows=(id,rows,cols)=>{const body=$(id);body.replaceChildren();if(!rows.length){const tr=document.createElement('tr');const cell=td(tr,'No records found.');cell.colSpan=cols.length;body.appendChild(tr);return;}rows.forEach(item=>{const tr=document.createElement('tr');cols.forEach(fn=>td(tr,fn(item)));body.appendChild(tr);});};
 function metric(label,value){const box=document.createElement('div');box.className='metric';const a=document.createElement('span'),b=document.createElement('b');a.textContent=label;b.textContent=String(value);box.append(a,b);return box;}
 async function overview(){const data=await api('/overview');const s=data.summary,root=$('metrics');root.replaceChildren(
  metric('Registered users',s.users),metric('Verified emails',s.verified_users),metric('Active paid subscriptions',s.active_subscriptions),metric('Verified payments this month',formatMoney(s.verified_payments_this_month)),
  metric('Active trial windows',s.active_trials),metric('Expired trial windows',s.expired_trial_windows),metric('Trial accounts with subscription',s.trial_accounts_with_subscription),metric('Registered farms',s.farms),metric('Animal records',s.animals),metric('Pending checkouts',s.pending_payments),metric('Database',data.database));
  $('status').textContent=`Billing enforcement: ${data.billingEnforced?'ON':'OFF'} · Test mode: ${data.testMode?'ON':'OFF'} · Updated ${new Date().toLocaleTimeString('en-ZA')}`;
 }
 async function users(){const query=encodeURIComponent($('search').value.trim());const data=await api(`/users?page=${page}&q=${query}`);hasMore=data.hasMore;
  renderRows('userRows',data.users,[u=>`${u.full_name} (${u.email})`,u=>u.verified?'Yes':'No',u=>u.trial_status==='active'?`Pro+ trial · ends ${formatDate(u.trial_ends_at)}`:`${u.plan} · ${u.subscription_status}${u.trial_status==='expired'?' · trial ended':''}`,u=>u.farm_count,u=>u.animal_count,u=>formatDate(u.created_at)]);
  $('pageText').textContent=`Page ${page}`;$('prev').disabled=page<=1;$('next').disabled=!hasMore;}
 async function payments(){const data=await api('/payments');renderRows('paymentRows',data.payments,[p=>p.email,p=>p.plan,p=>formatMoney(p.amount),p=>p.status,p=>formatDate(p.created_at)]);renderRows('eventRows',data.verifiedNotifications,[e=>e.email,e=>e.payment_status,e=>formatMoney(e.amount_gross),e=>formatDate(e.created_at)]);}
 async function audit(){const data=await api('/audit');renderRows('auditRows',data.events,[e=>e.actor_email,e=>e.action,e=>formatDate(e.created_at)]);}

 async function support(){
  const filter=encodeURIComponent($('supportFilter').value);const data=await api('/support?status='+filter),root=$('supportRows');root.replaceChildren();
  if(!data.tickets.length){const tr=document.createElement('tr');const cell=td(tr,'No support requests found.');cell.colSpan=6;root.append(tr);return;}
  for(const t of data.tickets){
   const tr=document.createElement('tr');td(tr,`#${t.id} · ${t.category}`);td(tr,`${t.full_name} (${t.email})`);
   const issue=td(tr,t.subject);const details=document.createElement('details'),summary=document.createElement('summary'),description=document.createElement('p');summary.textContent='View details';description.textContent=t.description;details.append(summary,description);issue.append(details);td(tr,t.status.replace('_',' '));td(tr,formatDate(t.created_at));
   const cell=document.createElement('td'),select=document.createElement('select');select.setAttribute('aria-label','Change ticket #'+t.id+' status');
   for(const s of ['open','in_progress','resolved','closed']){const option=document.createElement('option');option.value=s;option.textContent=s.replace('_',' ');option.selected=s===t.status;select.append(option);}
   select.addEventListener('change',async()=>{const original=t.status;select.disabled=true;$('supportStatus').textContent='Saving ticket…';try{await api('/support/'+t.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:select.value})});$('supportStatus').textContent='Ticket updated and audit logged.';await support();}catch(err){select.value=original;$('supportStatus').textContent=err.message;}finally{select.disabled=false;}});cell.append(select);tr.append(cell);root.append(tr);
  }
 }
 const eventLabels={login_failed:'Failed login',login_success:'Successful login',admin_mfa_failed:'Admin unlock denied',admin_mfa_success:'Admin unlocked',origin_rejected:'Request origin rejected',access_denied:'Access denied or not found',rate_limited:'Rate limited',invalid_request:'Invalid request',payment_rejected:'Payment notification rejected',lockdown_blocked:'Emergency restriction',server_error:'Server error'};
 async function security(){
  const data=await api('/security'),m=data.monitor,root=$('securityMetrics');
  root.replaceChildren(metric('Emergency mode',data.mode),metric('Active sessions',data.activeSessions),...Object.entries(m?.counts||{}).map(([k,v])=>metric(eventLabels[k]||k,v)));
  $('securityScope').textContent=m?`Approximate last ${m.windowMinutes} minutes · process started ${formatDate(m.startedAt)}. ${m.scope}`:'Security telemetry not available.';
  $('securityConfig').textContent=(data.alertsConfigured?'Security alert recipient configured. Check Resend logs to verify delivery.':'No security alert recipient configured. Set FORTRESS_ALERT_EMAIL in Render.')+' · Origin gate: '+(data.originGateConfigured?'configured':'not configured');
  renderRows('securityRows',m?.recent||[],[e=>eventLabels[e.type]||e.type,e=>formatDate(e.at)]);
 }
 $('securityRefresh').addEventListener('click',()=>security().catch(err=>{$('securityStatus').textContent=err.message;}));
 $('revokeForm').addEventListener('submit',async e=>{e.preventDefault();const input=$('revokeConfirm');if(input.value!=='REVOKE ALL OTHER SESSIONS'){$('securityStatus').textContent='Enter the exact confirmation phrase.';return;}if(!window.confirm('Sign out all other sessions across the platform?'))return;const button=e.currentTarget.querySelector('button');button.disabled=true;try{const r=await api('/security/revoke-sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmation:input.value})});input.value='';$('securityStatus').textContent=`${r.revoked} sessions revoked. Users may sign in again.`;await security();}catch(err){$('securityStatus').textContent=err.message;}finally{button.disabled=false;}});
 const switchTab=async(name)=>{document.querySelectorAll('.tabs button').forEach(b=>{b.classList.toggle('active',b.dataset.tab===name);b.setAttribute('aria-selected',String(b.dataset.tab===name));});['users','payments','support','audit','security'].forEach(t=>show(t+'Panel',t===name));await ({users,payments,support,audit,security})[name]();};
 async function openWorkspace(){show('unlockSection',false);show('workspace',true);show('lock',true);await overview();await switchTab('users');}
 function lockScreen(msg){show('unlockSection',true);show('workspace',false);show('lock',false);$('unlockStatus').textContent=msg||'';}
 $('unlockForm').addEventListener('submit',async e=>{e.preventDefault();$('unlockStatus').textContent='Verifying…';try{await api('/unlock',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:$('code').value})});$('code').value='';await openWorkspace();}catch(err){$('unlockStatus').textContent=err.message;}});
 $('lock').addEventListener('click',async()=>{try{await api('/lock',{method:'POST'});lockScreen('Administrator access locked.');}catch(err){lockScreen('Lock could not be confirmed by server. Sign out and retry: '+err.message);}});
 $('refresh').addEventListener('click',async()=>{try{await overview();await switchTab(document.querySelector('.tabs .active').dataset.tab)}catch(err){lockScreen(err.message);}});
 $('supportFilter').addEventListener('change',()=>support().catch(err=>{$('supportStatus').textContent=err.message;}));
 $('searchForm').addEventListener('submit',e=>{e.preventDefault();page=1;users().catch(err=>{$('status').textContent=err.message;});});
 $('prev').addEventListener('click',()=>{if(page>1){page--;users().catch(()=>{});}});
 $('next').addEventListener('click',()=>{if(hasMore){page++;users().catch(()=>{});}});
 document.querySelectorAll('.tabs button').forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.tab).catch(err=>{$('status').textContent=err.message;})));
 api('/session').then(s=>s.elevated?openWorkspace():lockScreen('')).catch(err=>lockScreen(err.message));
})();
