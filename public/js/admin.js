/* ═══════════════════════════════════════════════════════════════════════════
   BTEP Admin Panel — admin.js
   ═══════════════════════════════════════════════════════════════════════════ */
let allUsers=[], allTrades=[], allActivity=[], allFeedback=[];
let currentUserDetailUid=null, currentUserDetailTab='info';
const PAGE_SIZE=20; let usersPage=1;

// ── Init ─────────────────────────────────────────────────────────────────────
(async()=>{try{await initFirebase();const u=await requireAdmin();if(!u)return;document.getElementById('adminName').textContent=u.displayName||u.email.split('@')[0];document.getElementById('adminAvatar').textContent=avatarInitials(u.displayName,u.email);initNav();await loadAllData();document.getElementById('pageLoader').style.display='none'}catch(e){document.getElementById('pageLoader').innerHTML=`<div class="empty-state"><p style="color:var(--danger)">${esc(e.message)}</p><a href="/login.html" class="btn btn-primary btn-sm mt-2">Login</a></div>`}})();

function initNav(){document.querySelectorAll('.nav-item[data-section]').forEach(n=>{n.addEventListener('click',()=>{document.querySelectorAll('.nav-item').forEach(x=>x.classList.remove('active'));n.classList.add('active');const s=n.dataset.section;document.querySelectorAll('.section').forEach(x=>x.classList.remove('active'));const el=document.getElementById('section-'+s);if(el)el.classList.add('active');document.getElementById('topbarTitle').textContent=n.textContent.trim()})})}

async function loadAllData(){try{const[stats,users,settings,system]=await Promise.all([apiCall('GET','/admin/stats'),apiCall('GET','/admin/users'),apiCall('GET','/admin/settings'),apiCall('GET','/admin/system')]);renderStats(stats);allUsers=users.users||[];document.getElementById('adminUserCount').textContent=allUsers.length;renderUsers();populateUserSelects();renderSettings(settings);renderSystem(system);renderSubscriptions();loadAdminList();initTradesSection()}catch(e){showToast(e.message,'error')}}

// ═══════════════════════════════════════════════════════════════════════════
// STATS
// ═══════════════════════════════════════════════════════════════════════════
function renderStats(s){
document.getElementById('statTotalUsers').textContent=s.totalUsers||0;
document.getElementById('statActiveSubs').textContent=s.activeSubs||0;
document.getElementById('statProSubs').textContent=s.proSubs||0;
document.getElementById('statPremiumSubs').textContent=s.premiumSubs||0;
const mrr=(s.proSubs||0)*29+(s.premiumSubs||0)*79;
document.getElementById('statMRR').textContent='$'+mrr.toLocaleString();
document.getElementById('statFreeUsers').textContent=s.freeUsers||0;
document.getElementById('statNewUsers').textContent=`+${s.newUsers7d||0} this week`;

// Recent signups
const rs=s.recentSignups||[];
const c=document.getElementById('recentSignups');
if(!rs.length){c.innerHTML='<div class="empty-state"><p>No recent signups</p></div>';return}
c.innerHTML=rs.slice(0,8).map(u=>`<div class="activity-item"><div class="avatar avatar-sm">${avatarInitials(u.displayName,u.email)}</div><div style="flex:1;min-width:0"><div class="text-sm" style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(u.email)}</div><div class="text-xs text-muted">${formatDate(u.createdAt)}</div></div>${planBadge(u.subscription?.plan,u.subscription?.status)}</div>`).join('');

// Breakdown bars
const bb=document.getElementById('subBreakdownChart');
const total=Math.max(s.totalUsers||1,1);
bb.innerHTML=[{l:'Pro',v:s.proSubs||0,c:'var(--success)'},{l:'Premium',v:s.premiumSubs||0,c:'var(--primary)'},{l:'Free',v:s.freeUsers||0,c:'var(--text-muted)'},{l:'Cancelled',v:s.cancelledSubs||0,c:'var(--danger)'}].map(b=>`<div><div style="display:flex;justify-content:space-between;font-size:.7rem;margin-bottom:2px"><span>${b.l}</span><span>${b.v}</span></div><div style="height:6px;border-radius:3px;background:var(--bg-primary)"><div style="height:100%;border-radius:3px;width:${Math.round(b.v/total*100)}%;background:${b.c}"></div></div></div>`).join('')}

// ═══════════════════════════════════════════════════════════════════════════
// USERS
// ═══════════════════════════════════════════════════════════════════════════
function filterUsers(){renderUsers()}

function renderUsers(){
const search=(document.getElementById('userSearch').value||'').toLowerCase();
const planF=document.getElementById('planFilter').value;
const statusF=document.getElementById('statusFilter').value;
let list=allUsers.filter(u=>{
const sub=u.subscription||{};
if(search&&!u.email.toLowerCase().includes(search)&&!(u.displayName||'').toLowerCase().includes(search))return false;
if(planF){
  if(planF==='free'&&sub.plan)return false;
  if(planF!=='free'&&sub.plan!==planF)return false;
}
if(statusF&&(sub.status||'none')!==statusF)return false;
return true});

const totalPages=Math.ceil(list.length/PAGE_SIZE)||1;
if(usersPage>totalPages)usersPage=totalPages;
const start=(usersPage-1)*PAGE_SIZE;
const page=list.slice(start,start+PAGE_SIZE);

const tb=document.getElementById('usersTableBody');
if(!page.length){tb.innerHTML='<tr><td colspan="7"><div class="empty-state"><p>No users found</p></div></td></tr>';renderPagination(0,0);return}
tb.innerHTML=page.map(u=>{const sub=u.subscription||{};return`<tr>
<td><div style="display:flex;align-items:center;gap:6px"><div class="avatar avatar-sm">${avatarInitials(u.displayName,u.email)}</div><div><div class="text-sm" style="font-weight:500">${esc(u.displayName||u.email.split('@')[0])}</div>${u.isAdmin?'<span class="admin-badge" style="font-size:.6rem">Admin</span>':''}</div></div></td>
<td class="text-sm">${esc(u.email)}</td>
<td>${planBadge(sub.plan,sub.status)}</td>
<td>${statusBadge(sub.status)}</td>
<td class="text-sm text-muted">${formatDate(u.createdAt)}</td>
<td class="text-sm text-muted">${u.lastLoginAt?timeAgo(u.lastLoginAt):'—'}</td>
<td><div style="display:flex;gap:3px"><button class="btn btn-ghost btn-sm" onclick="viewUser('${u.uid}')" title="View">👁</button><button class="btn btn-ghost btn-sm" onclick="openEditUserModal('${u.uid}')" title="Edit">✎</button><button class="btn btn-ghost btn-sm" onclick="openOverrideModal('${u.uid}')" title="Override Sub">⚡</button></div></td>
</tr>`}).join('');
renderPagination(list.length,totalPages)}

function renderPagination(total,pages){
const c=document.getElementById('usersPagination');
if(pages<=1){c.innerHTML='';return}
let h=`<span class="text-xs text-muted" style="margin-right:auto">${total} users</span>`;
for(let i=1;i<=pages;i++){h+=`<button class="btn btn-ghost btn-sm${i===usersPage?' active':''}" onclick="goPage(${i})" style="min-width:28px">${i}</button>`}
c.innerHTML=h}
function goPage(p){usersPage=p;renderUsers()}

function populateUserSelects(){
const opts=allUsers.map(u=>`<option value="${u.uid}">${esc(u.email)}</option>`).join('');
['activityUserSelect'].forEach(id=>{const el=document.getElementById(id);if(el)el.innerHTML='<option value="">— Select user —</option>'+opts});
initTradesSection()}

// Create user
function openCreateUserModal(){document.getElementById('newUserEmail').value='';document.getElementById('newUserName').value='';document.getElementById('newUserPassword').value='';document.getElementById('newUserPlan').value='free';document.getElementById('newUserStatus').value='none';document.getElementById('createUserAlert').style.display='none';openModal('createUserModal')}

async function createUser(){
const btn=document.getElementById('createUserBtn');btn.disabled=true;btn.textContent='Creating…';
try{const r=await apiCall('POST','/admin/create-user',{email:document.getElementById('newUserEmail').value,password:document.getElementById('newUserPassword').value,displayName:document.getElementById('newUserName').value,plan:document.getElementById('newUserPlan').value,status:document.getElementById('newUserStatus').value});
showToast(r.message||'User created','success');closeModal('createUserModal');await refreshUsers()}catch(e){const a=document.getElementById('createUserAlert');a.textContent=e.message;a.className='alert alert-danger';a.style.display='block'}finally{btn.disabled=false;btn.textContent='Create'}}

// Edit user
function openEditUserModal(uid){
const u=allUsers.find(x=>x.uid===uid);if(!u)return;
document.getElementById('editUserUid').value=uid;
document.getElementById('editUserEmail').value=u.email;
document.getElementById('editUserName').value=u.displayName||'';
document.getElementById('editUserPassword').value='';
document.getElementById('editUserPlan').value=u.subscription?.plan||'free';
document.getElementById('editUserStatus').value=u.subscription?.status||'none';
document.getElementById('editUserDisabled').checked=u.disabled||false;
document.getElementById('editUserAlert').style.display='none';
openModal('editUserModal')}

async function updateUser(){
const btn=document.getElementById('updateUserBtn');btn.disabled=true;btn.textContent='Saving…';
const uid=document.getElementById('editUserUid').value;
const body={uid,email:document.getElementById('editUserEmail').value,displayName:document.getElementById('editUserName').value,plan:document.getElementById('editUserPlan').value,status:document.getElementById('editUserStatus').value,disabled:document.getElementById('editUserDisabled').checked};
const pw=document.getElementById('editUserPassword').value;if(pw)body.password=pw;
try{await apiCall('PUT','/admin/update-user',body);showToast('User updated','success');closeModal('editUserModal');await refreshUsers()}catch(e){const a=document.getElementById('editUserAlert');a.textContent=e.message;a.className='alert alert-danger';a.style.display='block'}finally{btn.disabled=false;btn.textContent='Save'}}

// Delete user
async function deleteUserConfirm(uid){
const u=allUsers.find(x=>x.uid===uid);if(!confirm(`Delete ${u?.email||uid} permanently? This cannot be undone.`))return;
try{await apiCall('POST','/admin/delete-user',{uid});showToast('User deleted','success');await refreshUsers();closeModal('userDetailModal')}catch(e){showToast(e.message,'error')}}
function deleteUserFromModal(){if(currentUserDetailUid)deleteUserConfirm(currentUserDetailUid)}

// Override subscription
function openOverrideModal(uid){
document.getElementById('overrideUserId').value=uid;
document.getElementById('overridePlan').value='pro';
document.getElementById('overrideStatus').value='active';
openModal('overrideSubModal')}

async function applySubOverride(){
const uid=document.getElementById('overrideUserId').value;
try{await apiCall('POST','/admin/override-subscription',{uid,plan:document.getElementById('overridePlan').value,status:document.getElementById('overrideStatus').value});showToast('Subscription overridden','success');closeModal('overrideSubModal');await refreshUsers()}catch(e){showToast(e.message,'error')}}

async function refreshUsers(){
try{const r=await apiCall('GET','/admin/users');allUsers=r.users||[];document.getElementById('adminUserCount').textContent=allUsers.length;renderUsers();renderSubscriptions();populateUserSelects()}catch(e){showToast(e.message,'error')}}

// Export
function exportUsers(){
const rows=[['UID','Email','Name','Plan','Status','Joined','Last Login','Disabled','Admin']];
allUsers.forEach(u=>{const s=u.subscription||{};rows.push([u.uid,u.email,u.displayName||'',s.plan||'free',s.status||'none',u.createdAt||'',u.lastLoginAt?new Date(u.lastLoginAt).toISOString():'',u.disabled,u.isAdmin])});
const csv=rows.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
const b=new Blob([csv],{type:'text/csv'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='users_export.csv';a.click()}

// ═══════════════════════════════════════════════════════════════════════════
// USER DETAIL MODAL
// ═══════════════════════════════════════════════════════════════════════════
async function viewUser(uid){
currentUserDetailUid=uid;currentUserDetailTab='info';
document.getElementById('userDetailBody').innerHTML='<div class="empty-state"><div class="spinner"></div></div>';
document.querySelectorAll('#userDetailTabs .tab-btn').forEach((b,i)=>b.classList.toggle('active',i===0));
openModal('userDetailModal');
try{const d=await apiCall('GET',`/admin/user-details?uid=${uid}`);window._userDetail=d;document.getElementById('userDetailTitle').textContent=d.displayName||d.email;renderUserTab('info')}catch(e){document.getElementById('userDetailBody').innerHTML=`<div class="empty-state"><p style="color:var(--danger)">${esc(e.message)}</p></div>`}}

function switchUserTab(tab){currentUserDetailTab=tab;document.querySelectorAll('#userDetailTabs .tab-btn').forEach(b=>b.classList.toggle('active',b.textContent.toLowerCase()===tab));renderUserTab(tab)}

function renderUserTab(tab){
const d=window._userDetail;if(!d)return;const c=document.getElementById('userDetailBody');
if(tab==='info'){
const sub=d.subscription||{};const auth=d.auth||{};
c.innerHTML=`<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:.78rem">
<div><span class="text-muted">Email</span><div>${esc(d.email)}</div></div>
<div><span class="text-muted">UID</span><div style="word-break:break-all;font-family:monospace;font-size:.7rem">${esc(d.uid)}</div></div>
<div><span class="text-muted">Name</span><div>${esc(d.displayName||'—')}</div></div>
<div><span class="text-muted">Role</span><div>${d.auth?.isAdmin?'<span class="admin-badge">Admin</span>':'User'}</div></div>
<div><span class="text-muted">Plan</span><div>${planBadge(sub.plan,sub.status)}</div></div>
<div><span class="text-muted">Status</span><div>${statusBadge(sub.status)}</div></div>
<div><span class="text-muted">Joined</span><div>${formatDate(d.createdAt)}</div></div>
<div><span class="text-muted">Last Login</span><div>${auth.lastLoginAt?formatDateTime(auth.lastLoginAt):'—'}</div></div>
<div><span class="text-muted">Email Verified</span><div>${auth.emailVerified?'✓ Yes':'✕ No'}</div></div>
<div><span class="text-muted">Disabled</span><div>${auth.disabled?'<span style="color:var(--danger)">Yes</span>':'No'}</div></div>
<div><span class="text-muted">Stripe Customer</span><div style="font-family:monospace;font-size:.68rem">${esc(sub.stripeCustomerId||'—')}</div></div>
<div><span class="text-muted">Stripe Sub</span><div style="font-family:monospace;font-size:.68rem">${esc(sub.stripeSubscriptionId||'—')}</div></div>
<div><span class="text-muted">Period End</span><div>${sub.currentPeriodEnd?formatDate(sub.currentPeriodEnd):'—'}</div></div>
<div><span class="text-muted">Cancel at End</span><div>${sub.cancelAtPeriodEnd?'Yes':'No'}</div></div>
<div><span class="text-muted">Profiles</span><div>${d.profileCount}</div></div>
<div><span class="text-muted">Trades</span><div>${d.tradeCount}</div></div>
<div><span class="text-muted">Providers</span><div>${(auth.providers||[]).join(', ')||'—'}</div></div>
<div><span class="text-muted">Max Live</span><div>${d.settings?.maxLiveAccounts??'—'}</div></div>
</div>
<div style="margin-top:12px;display:flex;gap:4px"><button class="btn btn-secondary btn-sm" onclick="openEditUserModal('${d.uid}')">Edit</button><button class="btn btn-secondary btn-sm" onclick="openOverrideModal('${d.uid}')">Override Sub</button></div>`}
else if(tab==='profiles'){
const profs=d.profiles||[];
if(!profs.length){c.innerHTML='<div class="empty-state"><p>No profiles</p></div>';return}
c.innerHTML=`<div style="display:flex;flex-direction:column;gap:6px">${profs.map(p=>`<div class="card" style="padding:8px"><div style="display:flex;justify-content:space-between;align-items:center"><div><div class="text-sm" style="font-weight:500">${esc(p.name)}</div><div class="text-xs text-muted">${esc(p.type||'—')} · API: ${esc(p.apiKeyMasked||'—')}</div></div><div style="display:flex;align-items:center;gap:6px"><span class="badge ${p.enabled?'badge-success':'badge-muted'}">${p.enabled?'On':'Off'}</span><button class="btn btn-ghost btn-sm" onclick="deleteProfile('${d.uid}','${p.id}')" title="Delete">🗑</button></div></div></div>`).join('')}</div>`}
else if(tab==='trades'){
const trades=d.trades||[];
if(!trades.length){c.innerHTML='<div class="empty-state"><p>No trades</p></div>';return}
c.innerHTML=`<div class="table-wrap"><table><thead><tr><th>Symbol</th><th>Side</th><th>Qty</th><th>Price</th><th>Market</th><th>Status</th><th>PnL</th><th>Date</th></tr></thead><tbody>${trades.map(t=>`<tr><td class="text-sm" style="font-weight:500">${esc(t.symbol)}</td><td><span class="badge ${t.side==='buy'?'badge-success':'badge-danger'}">${t.side}</span></td><td class="text-sm">${t.quantity}</td><td class="text-sm">${t.price}</td><td class="text-sm">${t.market||'spot'}</td><td>${statusBadge(t.status)}</td><td class="text-sm${(t.pnl||0)>=0?' text-success':' text-danger'}">${t.pnl!=null?t.pnl.toFixed(2):'—'}</td><td class="text-xs text-muted">${formatDateTime(t.createdAt)}</td></tr>`).join('')}</tbody></table></div>`}
else if(tab==='activity'){
const acts=d.activity||[];
if(!acts.length){c.innerHTML='<div class="empty-state"><p>No activity logged yet</p></div>';return}
c.innerHTML=`<div style="display:flex;flex-direction:column;gap:4px">${acts.map(a=>`<div class="activity-item"><span class="badge badge-muted">${esc(a.type||'event')}</span><span class="text-sm" style="flex:1">${esc(a.description||a.action||'')}</span><span class="text-xs text-muted">${formatDateTime(a.timestamp)}</span></div>`).join('')}</div>`}
else if(tab==='logs'){
const logs=d.subscriptionLogs||[];
if(!logs.length){c.innerHTML='<div class="empty-state"><p>No subscription logs</p></div>';return}
c.innerHTML=`<div class="table-wrap"><table><thead><tr><th>Event</th><th>Details</th><th>Timestamp</th></tr></thead><tbody>${logs.map(l=>`<tr><td class="text-sm" style="font-weight:500">${esc(l.event)}</td><td class="text-xs text-muted">${esc(JSON.stringify(l.data||{})).slice(0,100)}</td><td class="text-xs text-muted">${formatDateTime(l.timestamp)}</td></tr>`).join('')}</tbody></table></div>`}}

async function deleteProfile(uid,profileId){
if(!confirm('Delete this profile?'))return;
try{await apiCall('POST','/admin/delete-profile',{uid,profileId});showToast('Profile deleted','success');await viewUser(uid)}catch(e){showToast(e.message,'error')}}

// ═══════════════════════════════════════════════════════════════════════════
// SUBSCRIPTIONS & PRICING PLANS
// ═══════════════════════════════════════════════════════════════════════════
let currentSubsTab='plans';
let pricingPlans={};
let subscriptionHistory=[];

function switchSubsTab(tab){
  currentSubsTab=tab;
  document.querySelectorAll('#section-subscriptions .tab-btn').forEach(b=>b.classList.remove('active'));
  document.getElementById('subsTab'+tab.charAt(0).toUpperCase()+tab.slice(1)).classList.add('active');
  document.getElementById('subsPlansView').classList.toggle('hidden',tab!=='plans');
  document.getElementById('subsActiveView').classList.toggle('hidden',tab!=='active');
  document.getElementById('subsHistoryView').classList.toggle('hidden',tab!=='history');
  if(tab==='history'&&!subscriptionHistory.length)loadSubscriptionHistory();
  if(tab==='active')renderSubscriptions();
}

// ── Pricing Plans ────────────────────────────────────────────────────────────
async function loadPricingPlans(){
  try{
    const r=await apiCall('GET','/admin/pricing');
    pricingPlans=r.plans||{};
    renderPricingPlans();
  }catch(e){console.error('Load pricing error:',e)}
}

function renderPricingPlans(){
  const pro=pricingPlans.pro||{};
  const premium=pricingPlans.premium||{};
  
  // Pro
  document.getElementById('planProActive').checked=pro.isActive!==false;
  document.getElementById('planProPrice').value=pro.price||29;
  document.getElementById('planProName').value=pro.name||'Pro';
  document.getElementById('planProDesc').value=pro.description||'Perfect for individual traders';
  document.getElementById('planProAccounts').value=pro.maxLiveAccounts||1;
  document.getElementById('planProFeatures').value=(pro.features||['1 Live Trading Account','Real-time Position Monitoring','Basic Analytics','Email Support']).join('\n');
  document.getElementById('planProStripePriceId').value=pro.stripePriceId||'';
  document.getElementById('planCardPro').classList.toggle('disabled',pro.isActive===false);
  
  // Premium
  document.getElementById('planPremiumActive').checked=premium.isActive!==false;
  document.getElementById('planPremiumPrice').value=premium.price||79;
  document.getElementById('planPremiumName').value=premium.name||'Premium';
  document.getElementById('planPremiumDesc').value=premium.description||'For professional traders';
  document.getElementById('planPremiumAccounts').value=premium.maxLiveAccounts||5;
  document.getElementById('planPremiumFeatures').value=(premium.features||['5 Live Trading Accounts','Real-time Position Monitoring','Advanced Analytics & Reports','Priority Support','API Access']).join('\n');
  document.getElementById('planPremiumStripePriceId').value=premium.stripePriceId||'';
  document.getElementById('planCardPremium').classList.toggle('disabled',premium.isActive===false);
}

function togglePlanActive(planId){
  document.getElementById('planCard'+planId.charAt(0).toUpperCase()+planId.slice(1)).classList.toggle('disabled',!document.getElementById('plan'+planId.charAt(0).toUpperCase()+planId.slice(1)+'Active').checked);
}

async function savePlan(planId){
  const isActive=document.getElementById('plan'+cap(planId)+'Active').checked;
  const price=parseFloat(document.getElementById('plan'+cap(planId)+'Price').value)||0;
  const name=document.getElementById('plan'+cap(planId)+'Name').value;
  const description=document.getElementById('plan'+cap(planId)+'Desc').value;
  const maxLiveAccounts=parseInt(document.getElementById('plan'+cap(planId)+'Accounts').value)||0;
  const featuresText=document.getElementById('plan'+cap(planId)+'Features').value;
  const features=featuresText.split('\n').map(f=>f.trim()).filter(f=>f);
  const stripePriceId=document.getElementById('plan'+cap(planId)+'StripePriceId').value;
  
  try{
    const r=await apiCall('POST','/admin/pricing',{
      action:'update-plan',
      planId,
      planData:{isActive,price,name,description,maxLiveAccounts,features,stripePriceId}
    });
    showToast(r.message||'Plan saved','success');
    document.getElementById('pricingPlanStatus').textContent='Saved '+new Date().toLocaleTimeString();
    pricingPlans[planId]=r.plan;
  }catch(e){showToast(e.message,'error')}
}

function cap(s){return s.charAt(0).toUpperCase()+s.slice(1)}

async function resetPricingDefaults(){
  if(!confirm('Reset both plans to default values?'))return;
  try{
    const r=await apiCall('POST','/admin/pricing',{action:'reset-defaults'});
    pricingPlans=r.plans||{};
    renderPricingPlans();
    showToast('Plans reset to defaults','success');
  }catch(e){showToast(e.message,'error')}
}

// ── Active Subscriptions ─────────────────────────────────────────────────────
function filterSubs(){renderSubscriptions()}
function renderSubscriptions(){
const planF=document.getElementById('subPlanFilter')?.value||'';
const statusF=document.getElementById('subStatusFilter')?.value||'';
const subs=allUsers.filter(u=>{
const s=u.subscription||{};
if(planF&&(s.plan||'free')!==planF)return false;
if(statusF&&(s.status||'none')!==statusF)return false;
return(s.plan&&s.plan!=='free')||s.stripeCustomerId||s.status!=='none'});
const tb=document.getElementById('subsTableBody');
if(!tb)return;
if(!subs.length){tb.innerHTML='<tr><td colspan="6"><div class="empty-state"><p>No subscriptions</p></div></td></tr>';return}
tb.innerHTML=subs.map(u=>{const s=u.subscription||{};return`<tr>
<td class="text-sm">${esc(u.email)}</td>
<td>${planBadge(s.plan,s.status)}</td>
<td>${statusBadge(s.status)}</td>
<td class="text-sm text-muted">${s.currentPeriodEnd?formatDate(s.currentPeriodEnd):'—'}</td>
<td class="text-xs text-muted" style="font-family:monospace">${esc(s.stripeSubscriptionId||'—')}</td>
<td><button class="btn btn-ghost btn-sm" onclick="openOverrideModal('${u.uid}')" title="Override">⚡</button><button class="btn btn-ghost btn-sm" onclick="viewUserSubHistory('${u.uid}')" title="History">📋</button></td>
</tr>`}).join('')}

// ── Subscription History ─────────────────────────────────────────────────────
async function loadSubscriptionHistory(userId=null){
  try{
    const params=userId?`?userId=${userId}`:'';
    const r=await apiCall('GET','/admin/subscription-history'+params);
    subscriptionHistory=r.events||[];
    renderSubscriptionHistory();
  }catch(e){showToast(e.message,'error');document.getElementById('subHistoryTableBody').innerHTML='<tr><td colspan="4"><div class="empty-state"><p>Failed to load history</p></div></td></tr>'}
}

function filterSubHistory(){renderSubscriptionHistory()}

function renderSubscriptionHistory(){
  const search=(document.getElementById('subHistorySearch')?.value||'').toLowerCase();
  const eventF=document.getElementById('subHistoryEventFilter')?.value||'';
  
  let list=subscriptionHistory.filter(e=>{
    if(search&&!(e.userEmail||'').toLowerCase().includes(search)&&!(e.userId||'').toLowerCase().includes(search))return false;
    if(eventF&&!e.event.includes(eventF))return false;
    return true;
  });
  
  const tb=document.getElementById('subHistoryTableBody');
  if(!list.length){tb.innerHTML='<tr><td colspan="4"><div class="empty-state"><p>No history records</p></div></td></tr>';return}
  
  tb.innerHTML=list.slice(0,100).map(e=>{
    const eventClass=getEventClass(e.event);
    const eventLabel=formatEventLabel(e.event);
    const details=formatEventDetails(e);
    return`<tr>
<td class="text-sm text-muted">${e.timestamp?formatDate(e.timestamp):'—'}</td>
<td class="text-sm">${esc(e.userEmail||e.userId||'—')}</td>
<td><span class="sub-event-badge ${eventClass}">${eventLabel}</span></td>
<td class="text-xs text-muted">${details}</td>
</tr>`}).join('');
}

function getEventClass(event){
  if(event.includes('created'))return'created';
  if(event.includes('updated')||event.includes('reactivated'))return'updated';
  if(event.includes('cancel'))return'cancelled';
  if(event.includes('checkout'))return'checkout';
  if(event.includes('payment_succeeded'))return'payment';
  if(event.includes('failed'))return'failed';
  return'';
}

function formatEventLabel(event){
  return event.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
}

function formatEventDetails(e){
  const d=e.data||{};
  const parts=[];
  if(d.planId)parts.push('Plan: '+d.planId);
  if(d.targetPlan)parts.push('Target: '+d.targetPlan);
  if(d.reason)parts.push('Reason: '+d.reason);
  if(d.sessionId)parts.push('Session: '+d.sessionId.slice(0,12)+'…');
  return parts.join(' • ')||'—';
}

function viewUserSubHistory(uid){
  switchSubsTab('history');
  loadSubscriptionHistory(uid);
  document.getElementById('subHistorySearch').value=uid;
}

// Initialize pricing plans on subscriptions section load
document.addEventListener('DOMContentLoaded',()=>{setTimeout(loadPricingPlans,500)});

// ═══════════════════════════════════════════════════════════════════════════
// TRADES - Live Binance Data Viewer for Admin
// ═══════════════════════════════════════════════════════════════════════════
let adminSelectedUser=null;
let adminSelectedProfile=null;
let adminSelectedMarket='spot';
let adminSelectedAction='orders';
let adminSelectedSymbol='';
let adminSymbolsCache={};
let adminSymbolsLoading=false;
let adminSearchTimer=null;

function renderTradesUsersTable(){
const search=(document.getElementById('tradesUserSearch')?.value||'').toLowerCase();
let list=allUsers.filter(u=>{
if(search&&!u.email.toLowerCase().includes(search)&&!(u.displayName||'').toLowerCase().includes(search))return false;
return true});
const tb=document.getElementById('tradesUsersTableBody');
if(!list.length){tb.innerHTML='<tr><td colspan="5"><div class="empty-state"><p>No users found</p></div></td></tr>';return}
tb.innerHTML=list.slice(0,50).map(u=>{const sub=u.subscription||{};return`<tr style="cursor:pointer" onclick="selectTradesUser('${u.uid}')">
<td><div style="display:flex;align-items:center;gap:6px"><div class="avatar avatar-sm">${avatarInitials(u.displayName,u.email)}</div><div class="text-sm" style="font-weight:500">${esc(u.displayName||u.email.split('@')[0])}</div></div></td>
<td class="text-sm">${esc(u.email)}</td>
<td>${planBadge(sub.plan,sub.status)}</td>
<td class="text-sm text-muted">${u.profileCount||'—'}</td>
<td><button class="btn btn-primary btn-sm" onclick="event.stopPropagation();selectTradesUser('${u.uid}')">View</button></td>
</tr>`}).join('')}

function filterTradesUsers(){renderTradesUsersTable()}

async function selectTradesUser(uid){
const user=allUsers.find(u=>u.uid===uid);
if(!user){showToast('User not found','error');return}
adminSelectedUser=user;
document.getElementById('tradesSelectedUser').textContent=user.displayName||user.email;
document.getElementById('adminTradesUsersView').classList.add('hidden');
document.getElementById('adminTradesProfilesView').classList.remove('hidden');
// Load user profiles
document.getElementById('adminProfilesGrid').innerHTML='<div class="empty-state"><div class="spinner"></div></div>';
try{
const d=await apiCall('GET',`/admin/user-details?uid=${uid}`);
const profiles=d.profiles||[];
if(!profiles.length){
document.getElementById('adminProfilesGrid').innerHTML='<div class="empty-state"><p>No API profiles configured for this user</p></div>';
return}
document.getElementById('adminProfilesGrid').innerHTML=profiles.map(p=>`<div class="trades-profile-card">
<div class="trades-profile-card-head">
<div class="trades-profile-avatar ${p.type}">${p.type==='live'?'L':'T'}</div>
<div class="trades-profile-info">
<div class="trades-profile-name">${esc(p.name)}</div>
<div class="trades-profile-type">${p.type==='live'?'Live Trading':'Testnet (Paper)'}</div>
</div>
<span class="badge ${p.enabled?'badge-success':'badge-muted'}">${p.enabled?'Active':'Off'}</span>
</div>
<div class="trades-profile-api">API: ${esc(p.apiKeyMasked||'Not configured')}</div>
<button class="btn btn-primary trades-profile-btn" onclick="selectTradesProfile('${p.id}','${esc(p.name)}','${p.type}')">
<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>
View Trade History
</button>
</div>`).join('')}
catch(e){document.getElementById('adminProfilesGrid').innerHTML=`<div class="empty-state"><p class="text-danger">${esc(e.message)}</p></div>`}}

function backToTradesUsers(){
adminSelectedUser=null;
adminSelectedProfile=null;
document.getElementById('adminTradesProfilesView').classList.add('hidden');
document.getElementById('adminTradesViewer').classList.add('hidden');
document.getElementById('adminTradesUsersView').classList.remove('hidden')}

function selectTradesProfile(profileId,profileName,profileType){
adminSelectedProfile={id:profileId,name:profileName,type:profileType};
adminSelectedSymbol='';
adminSelectedMarket='spot';
adminSelectedAction='orders';
document.getElementById('adminSymbolFilter').value='';
document.getElementById('tradesSelectedProfile').textContent=`${adminSelectedUser.email} → ${profileName} (${profileType})`;
document.getElementById('adminTradesProfilesView').classList.add('hidden');
document.getElementById('adminTradesViewer').classList.remove('hidden');
// Reset tabs
document.querySelectorAll('#adminTradesViewer .trades-market-tab').forEach(t=>t.classList.toggle('active',t.dataset.market==='spot'));
document.querySelectorAll('#adminTradesViewer .trades-action-tab').forEach(t=>t.classList.toggle('active',t.dataset.action==='orders'));
document.querySelector('#adminTradesViewer [data-action="positions"]').style.display='none';
document.getElementById('adminTradesResults').innerHTML='<div class="empty-state"><p>Select a symbol and click Fetch Data</p></div>';
document.getElementById('adminWhitelistWarning').classList.add('hidden');
adminFetchSymbols()}

function backToTradesProfiles(){
adminSelectedProfile=null;
adminSelectedSymbol='';
document.getElementById('adminTradesViewer').classList.add('hidden');
document.getElementById('adminTradesProfilesView').classList.remove('hidden')}

function adminSelectMarket(market){
adminSelectedMarket=market;
adminSelectedSymbol='';
document.getElementById('adminSymbolFilter').value='';
document.querySelectorAll('#adminTradesViewer .trades-market-tab').forEach(t=>t.classList.toggle('active',t.dataset.market===market));
const posTab=document.querySelector('#adminTradesViewer [data-action="positions"]');
if(market==='spot'){
if(adminSelectedAction==='positions')adminSelectAction('orders');
posTab.style.display='none'}else{posTab.style.display=''}
document.getElementById('adminTradesResults').innerHTML='<div class="empty-state"><p>Select a symbol and click Fetch Data</p></div>';
adminFetchSymbols(true)}

function adminSelectAction(action){
adminSelectedAction=action;
document.querySelectorAll('#adminTradesViewer .trades-action-tab').forEach(t=>t.classList.toggle('active',t.dataset.action===action));
const symbolInput=document.getElementById('adminSymbolFilter');
if(action==='orders'||action==='positions'){
symbolInput.placeholder='Search symbol (optional)'}else{
symbolInput.placeholder='Search symbol (required)'}
if(adminSelectedSymbol){adminFetchBinanceData()}
else{document.getElementById('adminTradesResults').innerHTML='<div class="empty-state"><p>'+(action==='positions'?'Click Fetch Data to view positions':'Select a symbol to view data')+'</p></div>'}}

let adminSymbolsLoadPromise=null;
async function adminFetchSymbols(force=false){
if(!adminSelectedUser||!adminSelectedProfile)return[];
const cacheKey=`${adminSelectedUser.uid}_${adminSelectedProfile.id}_${adminSelectedMarket}`;
if(!force&&adminSymbolsCache[cacheKey]&&adminSymbolsCache[cacheKey].length)return adminSymbolsCache[cacheKey];
// If already loading, wait for existing promise
if(adminSymbolsLoading&&adminSymbolsLoadPromise)return adminSymbolsLoadPromise;
adminSymbolsLoading=true;
const loadingEl=document.getElementById('adminSymbolLoading');
const listEl=document.getElementById('adminSymbolList');
if(loadingEl)loadingEl.classList.remove('hidden');
if(listEl)listEl.innerHTML='';
adminSymbolsLoadPromise=(async()=>{
try{
const r=await apiCall('POST','/admin/binance-history',{
uid:adminSelectedUser.uid,
profileId:adminSelectedProfile.id,
market:adminSelectedMarket,
action:'symbols'});
adminSymbolsLoading=false;
adminSymbolsLoadPromise=null;
if(loadingEl)loadingEl.classList.add('hidden');
if(!r.success){
if(listEl)listEl.innerHTML=`<div class="symbol-dropdown-empty text-danger">${esc(r.error)}</div>`;
return[]}
adminSymbolsCache[cacheKey]=r.data||[];
console.log('Admin: Fetched',adminSymbolsCache[cacheKey].length,'symbols for',cacheKey);
return adminSymbolsCache[cacheKey]}
catch(e){
adminSymbolsLoading=false;
adminSymbolsLoadPromise=null;
if(loadingEl)loadingEl.classList.add('hidden');
if(listEl)listEl.innerHTML=`<div class="symbol-dropdown-empty text-danger">${esc(e.message)}</div>`;
return[]}})();
return adminSymbolsLoadPromise}

function adminSearchSymbols(query){
clearTimeout(adminSearchTimer);
adminSearchTimer=setTimeout(async()=>{
const dropdown=document.getElementById('adminSymbolDropdown');
const listEl=document.getElementById('adminSymbolList');
dropdown.classList.remove('hidden');
const symbols=await adminFetchSymbols();
// If no symbols loaded (error already shown by fetchSymbols), exit
if(!symbols||!symbols.length){
if(listEl&&!listEl.innerHTML.includes('text-danger')){
listEl.innerHTML='<div class="symbol-dropdown-empty">Failed to load symbols</div>'}
return}
const q=query.toUpperCase().trim();
let filtered=symbols;
if(q){
const exact=symbols.filter(s=>s.symbol===q);
const prefix=symbols.filter(s=>s.symbol.startsWith(q)&&s.symbol!==q);
const contains=symbols.filter(s=>s.symbol.includes(q)&&!s.symbol.startsWith(q));
filtered=[...exact,...prefix,...contains].slice(0,15)}
else{
const popular=['BTCUSDT','ETHUSDT','BNBUSDT','SOLUSDT','XRPUSDT','DOGEUSDT','ADAUSDT','AVAXUSDT','DOTUSDT','LINKUSDT'];
filtered=symbols.filter(s=>popular.includes(s.symbol)).slice(0,10);
if(!filtered.length)filtered=symbols.slice(0,10)}
if(!filtered.length){
listEl.innerHTML='<div class="symbol-dropdown-empty">No matching symbols for "'+esc(q)+'"</div>';
return}
listEl.innerHTML=filtered.map(s=>`<div class="symbol-dropdown-item${adminSelectedSymbol===s.symbol?' selected':''}" onclick="adminSelectSymbol('${s.symbol}')">
<span class="symbol-name">${s.symbol}</span>
<span class="symbol-pair">${s.baseAsset}/${s.quoteAsset}</span>
</div>`).join('')},150)}

function adminSelectSymbol(symbol){
adminSelectedSymbol=symbol;
document.getElementById('adminSymbolFilter').value=symbol;
adminHideSymbolDropdown();
adminFetchBinanceData()}

function adminShowSymbolDropdown(){
document.getElementById('adminSymbolDropdown').classList.remove('hidden');
adminSearchSymbols(document.getElementById('adminSymbolFilter').value||'')}

function adminHideSymbolDropdown(){
document.getElementById('adminSymbolDropdown').classList.add('hidden')}

function adminHandleSymbolKeydown(e){
if(e.key==='Escape'){adminHideSymbolDropdown();e.target.blur()}
else if(e.key==='Enter'){
e.preventDefault();
const firstItem=document.querySelector('#adminSymbolList .symbol-dropdown-item');
if(firstItem){
const symbol=firstItem.querySelector('.symbol-name').textContent;
adminSelectSymbol(symbol)}
else{
adminSelectedSymbol=e.target.value.toUpperCase();
adminFetchBinanceData()}}}

document.addEventListener('click',e=>{
const container=document.querySelector('#adminTradesViewer .symbol-search-container');
if(container&&!container.contains(e.target)){adminHideSymbolDropdown()}});

async function adminFetchBinanceData(){
if(!adminSelectedUser||!adminSelectedProfile){showToast('No profile selected','error');return}
const symbol=adminSelectedSymbol||(document.getElementById('adminSymbolFilter').value||'').trim().toUpperCase();
if((adminSelectedAction==='trades'||adminSelectedAction==='allOrders')&&!symbol){
showToast('Please select a symbol first','warning');
document.getElementById('adminSymbolFilter').focus();
return}
const resultsEl=document.getElementById('adminTradesResults');
const warningEl=document.getElementById('adminWhitelistWarning');
resultsEl.innerHTML='<div class="empty-state"><div class="spinner"></div><p class="text-sm text-muted mt-2">Connecting to Binance...</p></div>';
warningEl.classList.add('hidden');
try{
const r=await apiCall('POST','/admin/binance-history',{
uid:adminSelectedUser.uid,
profileId:adminSelectedProfile.id,
market:adminSelectedMarket,
action:adminSelectedAction,
symbol:symbol||undefined,
limit:100});
if(!r.success){
if(r.ipWhitelistRequired){
warningEl.classList.remove('hidden');
document.getElementById('adminWhitelistMessage').textContent=r.error.replace('IP_WHITELIST_ERROR:','').trim();
resultsEl.innerHTML='<div class="empty-state"><p class="text-danger">IP whitelist error. See warning above.</p></div>';
return}
resultsEl.innerHTML=`<div class="empty-state"><div class="alert alert-danger" style="text-align:left;max-width:400px">
<strong>Binance Error</strong>
<p class="text-sm mt-1">${esc(r.error)}</p>
</div></div>`;
return}
adminRenderBinanceResults(r.data,r.action)}
catch(e){
resultsEl.innerHTML=`<div class="empty-state"><div class="alert alert-danger" style="text-align:left;max-width:400px">
<strong>Connection Error</strong>
<p class="text-sm mt-1">${esc(e.message)}</p>
</div></div>`}}

function adminRenderBinanceResults(data,action){
const c=document.getElementById('adminTradesResults');
if(!data||!data.length){
c.innerHTML='<div class="empty-state"><p>No data found</p></div>';return}
if(action==='orders'){
c.innerHTML=`<div class="table-wrap"><table><thead><tr><th>Symbol</th><th>Side</th><th>Type</th><th>Price</th><th>Qty</th><th>Filled</th><th>Status</th><th>Time</th></tr></thead><tbody>${data.map(o=>`<tr>
<td class="text-sm fw-600">${esc(o.symbol)}</td>
<td><span class="badge ${o.side==='BUY'?'badge-success':'badge-danger'}">${o.side}</span></td>
<td class="text-xs">${esc(o.type)}</td>
<td class="text-sm">${o.price||o.stopPrice||'Market'}</td>
<td class="text-sm">${o.origQty}</td>
<td class="text-sm">${o.executedQty||0}</td>
<td><span class="badge badge-primary">${o.status}</span></td>
<td class="text-xs text-muted">${formatDateTime(o.time||o.updateTime)}</td>
</tr>`).join('')}</tbody></table></div>`}
else if(action==='positions'){
c.innerHTML=`<div class="table-wrap"><table><thead><tr><th>Symbol</th><th>Side</th><th>Size</th><th>Entry Price</th><th>Mark Price</th><th>Unrealized PnL</th><th>Leverage</th></tr></thead><tbody>${data.map(p=>{
const pnl=parseFloat(p.unRealizedProfit||0);
const side=parseFloat(p.positionAmt)>0?'LONG':'SHORT';
return`<tr>
<td class="text-sm fw-600">${esc(p.symbol)}</td>
<td><span class="badge ${side==='LONG'?'badge-success':'badge-danger'}">${side}</span></td>
<td class="text-sm">${Math.abs(parseFloat(p.positionAmt))}</td>
<td class="text-sm">${parseFloat(p.entryPrice).toFixed(4)}</td>
<td class="text-sm">${parseFloat(p.markPrice).toFixed(4)}</td>
<td class="text-sm ${pnl>=0?'text-success':'text-danger'}">${pnl>=0?'+':''}${pnl.toFixed(4)}</td>
<td class="text-sm">${p.leverage}x</td>
</tr>`}).join('')}</tbody></table></div>`}
else if(action==='trades'){
c.innerHTML=`<div class="table-wrap"><table><thead><tr><th>Symbol</th><th>Side</th><th>Price</th><th>Qty</th><th>Quote Qty</th><th>Commission</th><th>Time</th></tr></thead><tbody>${data.map(t=>`<tr>
<td class="text-sm fw-600">${esc(t.symbol)}</td>
<td><span class="badge ${t.isBuyer?'badge-success':'badge-danger'}">${t.isBuyer?'BUY':'SELL'}</span></td>
<td class="text-sm">${t.price}</td>
<td class="text-sm">${t.qty}</td>
<td class="text-sm">${t.quoteQty||parseFloat(t.price)*parseFloat(t.qty)}</td>
<td class="text-xs text-muted">${t.commission} ${t.commissionAsset||''}</td>
<td class="text-xs text-muted">${formatDateTime(t.time)}</td>
</tr>`).join('')}</tbody></table></div>`}
else if(action==='allOrders'){
c.innerHTML=`<div class="table-wrap"><table><thead><tr><th>Symbol</th><th>Side</th><th>Type</th><th>Price</th><th>Qty</th><th>Filled</th><th>Status</th><th>Time</th></tr></thead><tbody>${data.map(o=>`<tr>
<td class="text-sm fw-600">${esc(o.symbol)}</td>
<td><span class="badge ${o.side==='BUY'?'badge-success':'badge-danger'}">${o.side}</span></td>
<td class="text-xs">${esc(o.type)}</td>
<td class="text-sm">${o.price||o.stopPrice||'Market'}</td>
<td class="text-sm">${o.origQty}</td>
<td class="text-sm">${o.executedQty||0}</td>
<td><span class="badge ${o.status==='FILLED'?'badge-success':o.status==='CANCELED'?'badge-muted':'badge-primary'}">${o.status}</span></td>
<td class="text-xs text-muted">${formatDateTime(o.time||o.updateTime)}</td>
</tr>`).join('')}</tbody></table></div>`}}

// Initialize trades users table when section is loaded
function initTradesSection(){renderTradesUsersTable()}

// ═══════════════════════════════════════════════════════════════════════════
// ACTIVITY LOGS
// ═══════════════════════════════════════════════════════════════════════════
async function loadUserActivity(){
const uid=document.getElementById('activityUserSelect').value;
if(!uid){allActivity=[];document.getElementById('activityContainer').innerHTML='<div class="card"><div class="empty-state"><p>Select a user to view activity</p></div></div>';return}
document.getElementById('activityContainer').innerHTML='<div class="card"><div class="empty-state"><div class="spinner"></div></div></div>';
try{const r=await apiCall('GET',`/admin/user-details?uid=${uid}`);allActivity=(r.subscriptionLogs||[]).map(l=>({type:'subscription',action:l.event,description:`${l.event}: ${JSON.stringify(l.data||{}).slice(0,80)}`,timestamp:l.timestamp}));
// Merge trades as activity
(r.trades||[]).forEach(t=>{allActivity.push({type:'trade',action:t.side,description:`${t.side.toUpperCase()} ${t.quantity} ${t.symbol} @ ${t.price}`,timestamp:t.createdAt})});
allActivity.sort((a,b)=>new Date(b.timestamp||0)-new Date(a.timestamp||0));
renderActivityFiltered()}catch(e){document.getElementById('activityContainer').innerHTML=`<div class="card"><div class="empty-state"><p style="color:var(--danger)">${esc(e.message)}</p></div></div>`}}

function renderActivityFiltered(){
const typeF=document.getElementById('activityTypeFilter').value;
let list=allActivity;if(typeF)list=list.filter(a=>a.type===typeF);
const c=document.getElementById('activityContainer');
if(!list.length){c.innerHTML='<div class="card"><div class="empty-state"><p>No activity found</p></div></div>';return}
c.innerHTML=`<div class="card"><div style="display:flex;flex-direction:column;gap:4px">${list.slice(0,100).map(a=>`<div class="activity-item">
<span class="badge ${a.type==='trade'?'badge-primary':a.type==='subscription'?'badge-success':'badge-muted'}">${esc(a.type)}</span>
<span class="text-sm" style="flex:1">${esc(a.description)}</span>
<span class="text-xs text-muted">${formatDateTime(a.timestamp)}</span>
</div>`).join('')}</div></div>`}

// ═══════════════════════════════════════════════════════════════════════════
// SUPPORT TICKETS
// ═══════════════════════════════════════════════════════════════════════════
let adminCurrentTicket=null;

async function loadAdminTickets(){
const statusF=document.getElementById('feedbackStatusFilter').value;
const typeF=document.getElementById('feedbackTypeFilter').value;
const unreadOnly=document.getElementById('unreadOnlyFilter').checked;
try{
let url='/feedback';
if(unreadOnly)url+='?unreadOnly=true';
const r=await apiCall('GET',url);
let tickets=r.tickets||[];
const unread=r.unreadCount||0;
// Update main badge
const badge=document.getElementById('adminUnreadBadge');
if(unread>0){badge.textContent=`${unread} new`;badge.style.display='inline-flex'}else{badge.style.display='none'}
// Update nav badge
const navBadge=document.getElementById('adminTicketNavBadge');
if(navBadge){if(unread>0){navBadge.textContent=unread;navBadge.style.display='inline-flex'}else{navBadge.style.display='none'}}
// Client-side filtering
if(statusF)tickets=tickets.filter(t=>t.status===statusF);
if(typeF)tickets=tickets.filter(t=>t.type===typeF);
renderAdminTickets(tickets)}
catch(e){document.getElementById('adminTicketsList').innerHTML=`<tr><td colspan="7"><div class="empty-state text-danger">Failed to load tickets</div></td></tr>`}}

function renderAdminTickets(tickets){
const tbody=document.getElementById('adminTicketsList');
if(!tickets.length){tbody.innerHTML='<tr><td colspan="7"><div class="empty-state"><p>No tickets found</p></div></td></tr>';return}
tbody.innerHTML=tickets.map(t=>`<tr class="${t.adminUnread?'unread-row':''}">
<td><div class="user-cell">${t.adminUnread?'<span class="unread-dot"></span>':''}${esc(t.email)}</div></td>
<td><strong>${esc(t.subject)}</strong><div class="text-xs text-muted">${esc(t.message.slice(0,50))}${t.message.length>50?'...':''}</div></td>
<td><span class="badge ${getAdminTypeBadge(t.type)}">${getAdminTypeLabel(t.type)}</span></td>
<td><span class="badge ${getAdminStatusBadge(t.status)}">${t.status}</span></td>
<td><span class="badge badge-muted">${t.source||'dashboard'}</span></td>
<td class="text-xs">${formatDateTime(t.updatedAt||t.createdAt)}</td>
<td><button class="btn btn-primary btn-sm" onclick="viewAdminTicket('${t.id}')">View</button></td>
</tr>`).join('')}

function getAdminTypeBadge(type){return{support:'badge-primary',bug:'badge-danger',feature:'badge-warning',billing:'badge-success',feedback:'badge-muted'}[type]||'badge-muted'}
function getAdminTypeLabel(type){return{support:'💬 Support',bug:'🐛 Bug',feature:'💡 Feature',billing:'💳 Billing',feedback:'📝 Feedback'}[type]||type}
function getAdminStatusBadge(status){return{open:'badge-warning','in-progress':'badge-primary',resolved:'badge-success',closed:'badge-muted'}[status]||'badge-muted'}

async function viewAdminTicket(id){
try{
const r=await apiCall('GET',`/feedback?id=${id}`);
const t=r.ticket;
if(!t)return showToast('Ticket not found','error');
adminCurrentTicket=t;
document.getElementById('adminTicketSubject').textContent=t.subject;
document.getElementById('adminTicketUser').textContent=`${t.email} (${t.uid.slice(0,8)}...)`;
document.getElementById('adminTicketType').textContent=getAdminTypeLabel(t.type);
document.getElementById('adminTicketType').className='badge '+getAdminTypeBadge(t.type);
document.getElementById('adminTicketStatus').textContent=t.status;
document.getElementById('adminTicketStatus').className='badge '+getAdminStatusBadge(t.status);
// Highlight active status button
document.querySelectorAll('.status-buttons .btn').forEach(btn=>{
btn.classList.remove('active');
if(btn.textContent.toLowerCase().replace(' ','-')===t.status)btn.classList.add('active')});
// Build conversation
const conv=document.getElementById('adminTicketConversation');
let html=`<div class="ticket-message user-message">
<div class="ticket-message-header"><strong>${esc(t.email)}</strong><span class="badge badge-muted">${t.source}</span><span class="text-xs text-muted">${formatDateTime(t.createdAt)}</span></div>
<div class="ticket-message-body">${esc(t.message)}</div>
</div>`;
(t.replies||[]).forEach(r=>{
const isAdmin=r.from==='admin';
html+=`<div class="ticket-message ${isAdmin?'admin-message':'user-message'}">
<div class="ticket-message-header"><strong>${isAdmin?'You (Admin)':esc(r.fromEmail||t.email)}</strong><span class="text-xs text-muted">${formatDateTime(r.createdAt)}</span></div>
<div class="ticket-message-body">${esc(r.message)}</div>
</div>`});
conv.innerHTML=html;
conv.scrollTop=conv.scrollHeight;
openModal('adminTicketModal');
loadAdminTickets()}catch(e){showToast(e.message,'error')}}

async function updateTicketStatus(status){
if(!adminCurrentTicket)return;
try{
await apiCall('POST','/feedback',{id:adminCurrentTicket.id,status});
adminCurrentTicket.status=status;
document.getElementById('adminTicketStatus').textContent=status;
document.getElementById('adminTicketStatus').className='badge '+getAdminStatusBadge(status);
document.querySelectorAll('.status-buttons .btn').forEach(btn=>{
btn.classList.remove('active');
if(btn.textContent.toLowerCase().replace(' ','-')===status)btn.classList.add('active')});
showToast('Status updated','success');
loadAdminTickets()}catch(e){showToast(e.message,'error')}}

async function sendAdminReply(){
if(!adminCurrentTicket)return;
const input=document.getElementById('adminReplyInput');
const btn=document.getElementById('adminReplyBtn');
const reply=input.value.trim();
if(!reply){showToast('Enter a message','warning');return}
btn.disabled=true;btn.textContent='Sending…';
try{
await apiCall('POST','/feedback',{id:adminCurrentTicket.id,reply});
input.value='';
showToast('Reply sent!','success');
viewAdminTicket(adminCurrentTicket.id)}
catch(e){showToast(e.message,'error')}
finally{btn.disabled=false;btn.textContent='Send Reply'}}

// Load tickets when section opened
document.querySelector('[data-section="feedback"]')?.addEventListener('click',()=>{loadAdminTickets()});

// ═══════════════════════════════════════════════════════════════════════════
// SETTINGS
// ═══════════════════════════════════════════════════════════════════════════
let currentStripeMode='test';

function renderSettings(s){
currentStripeMode=s.currentMode||'test';
updateModeToggle();
document.getElementById('currentModeInfo').textContent=`Env: ${s.envMode||'not set'} · Active: ${s.currentMode||'not set'}`;

// Test keys (show masked or leave placeholder)
if(s.test?.secretKeyMasked)document.getElementById('testSecretKey').placeholder=s.test.secretKeyMasked;
if(s.test?.publishableKeyMasked)document.getElementById('testPublishableKey').placeholder=s.test.publishableKeyMasked;
document.getElementById('testWebhookSecret').placeholder=s.test?.webhookSecret||'whsec_…';
document.getElementById('testProPriceId').value=s.test?.proPriceId||'';
document.getElementById('testPremiumPriceId').value=s.test?.premiumPriceId||'';
document.getElementById('testKeyStatus').textContent=s.test?.hasSecretKey?'✓ Secret key configured':'✕ No secret key';

// Live keys
if(s.live?.secretKeyMasked)document.getElementById('liveSecretKey').placeholder=s.live.secretKeyMasked;
if(s.live?.publishableKeyMasked)document.getElementById('livePublishableKey').placeholder=s.live.publishableKeyMasked;
document.getElementById('liveWebhookSecret').placeholder=s.live?.webhookSecret||'whsec_…';
document.getElementById('liveProPriceId').value=s.live?.proPriceId||'';
document.getElementById('livePremiumPriceId').value=s.live?.premiumPriceId||'';
document.getElementById('liveKeyStatus').textContent=s.live?.hasSecretKey?'✓ Secret key configured':'✕ No secret key';

// Binance
document.getElementById('binanceMarketType').value=s.binance?.marketType||'USD_FUTURES';
document.getElementById('binanceTestApiKey').placeholder=s.binance?.testApiKeyMasked||'Testnet API key…';
document.getElementById('binanceTestSecretKey').placeholder=s.binance?.testSecretKeyMasked||'Testnet secret…';
document.getElementById('binanceLiveApiKey').placeholder=s.binance?.liveApiKeyMasked||'Live API key…';
document.getElementById('binanceLiveSecretKey').placeholder=s.binance?.liveSecretKeyMasked||'Live secret…';
document.getElementById('binanceTestKeyStatus').textContent=s.binance?.hasTestKeys?'✓ Testnet keys configured':'✕ No testnet keys';
document.getElementById('binanceLiveKeyStatus').textContent=s.binance?.hasLiveKeys?'✓ Live keys configured':'✕ No live keys';

// Branding
document.getElementById('brandAppName').value=s.branding?.appName||'';
document.getElementById('brandSupportEmail').value=s.branding?.supportEmail||'';
document.getElementById('paymentProcessor').value=s.branding?.paymentProcessor||'stripe'}

function updateModeToggle(){
document.getElementById('modeTestBtn').classList.toggle('active',currentStripeMode==='test');
document.getElementById('modeLiveBtn').classList.toggle('active',currentStripeMode==='live')}

function setStripeMode(mode){currentStripeMode=mode;updateModeToggle()}

function switchAdminSettingsTab(tab){
// Update nav items
document.querySelectorAll('#section-settings .settings-nav-item').forEach(btn=>{
btn.classList.toggle('active',btn.dataset.tab===tab)});
// Show/hide tab content
document.querySelectorAll('.admin-settings-tab').forEach(el=>{
el.classList.toggle('active',el.id===`adminSettings${tab.charAt(0).toUpperCase()+tab.slice(1)}`)});
}

async function testStripeConnection(env){
const prefix=env==='test'?'test':'live';
const key=document.getElementById(`${prefix}SecretKey`).value;
if(!key){showToast('Enter a secret key to test','warning');return}
const el=document.getElementById(`stripe${env==='test'?'Test':'Live'}Result`);
el.style.display='block';el.innerHTML='<div class="spinner"></div>';
try{const r=await apiCall('POST','/admin/settings',{action:'test-stripe',secretKey:key});
el.innerHTML=`<div class="alert ${r.success?'alert-success':'alert-danger'}">${esc(r.message)}</div>`}catch(e){el.innerHTML=`<div class="alert alert-danger">${esc(e.message)}</div>`}}

async function testBinanceConnection(env){
const isTestnet=env==='test';
const prefix=isTestnet?'binanceTest':'binanceLive';
const apiKey=document.getElementById(`${prefix}ApiKey`).value;
const secretKey=document.getElementById(`${prefix}SecretKey`).value;
if(!apiKey||!secretKey){showToast('Enter both keys to test','warning');return}
const el=document.getElementById(`binance${isTestnet?'Test':'Live'}Result`);
el.style.display='block';el.innerHTML='<div class="spinner"></div>';
const marketType=document.getElementById('binanceMarketType').value;
try{const r=await apiCall('POST','/admin/settings',{action:'test-binance',apiKey,secretKey,isTestnet,marketType});
el.innerHTML=`<div class="alert ${r.success?'alert-success':'alert-danger'}">${esc(r.message)}</div>`}catch(e){el.innerHTML=`<div class="alert alert-danger">${esc(e.message)}</div>`}}

async function saveStripeSettings(env){
const prefix=env==='test'?'test':'live';
const btn=event.target;btn.disabled=true;btn.textContent='Saving…';
const body={activeMode:currentStripeMode};
const fields=[`${prefix}SecretKey`,`${prefix}PublishableKey`,`${prefix}WebhookSecret`,`${prefix}ProPriceId`,`${prefix}PremiumPriceId`];
fields.forEach(id=>{const v=document.getElementById(id).value;if(v)body[id]=v});
try{await apiCall('POST','/admin/settings',body);showToast(`${env==='test'?'Test':'Live'} keys saved`,'success');document.getElementById(`${prefix}KeyStatus`).textContent='✓ Saved'}catch(e){showToast(e.message,'error')}finally{btn.disabled=false;btn.textContent=`Save ${env==='test'?'Test':'Live'} Keys`}}

async function saveStripeMode(){
const btn=event.target;btn.disabled=true;btn.textContent='Saving…';
try{await apiCall('POST','/admin/settings',{activeMode:currentStripeMode});showToast('Stripe mode saved','success')}catch(e){showToast(e.message,'error')}finally{btn.disabled=false;btn.textContent='Save Mode'}}

async function saveMarketType(){
const btn=event.target;btn.disabled=true;btn.textContent='Saving…';
try{await apiCall('POST','/admin/settings',{binanceMarketType:document.getElementById('binanceMarketType').value});showToast('Market type saved','success')}catch(e){showToast(e.message,'error')}finally{btn.disabled=false;btn.textContent='Save Market Type'}}

async function saveBinanceSettings(env){
const prefix=env==='test'?'binanceTest':'binanceLive';
const btn=event.target;btn.disabled=true;btn.textContent='Saving…';
const body={binanceMarketType:document.getElementById('binanceMarketType').value};
const apiKey=document.getElementById(`${prefix}ApiKey`).value;
const secretKey=document.getElementById(`${prefix}SecretKey`).value;
if(apiKey)body[`${prefix}ApiKey`]=apiKey;
if(secretKey)body[`${prefix}SecretKey`]=secretKey;
try{await apiCall('POST','/admin/settings',body);showToast(`Binance ${env==='test'?'testnet':'live'} keys saved`,'success');document.getElementById(`${prefix}KeyStatus`).textContent='✓ Saved'}catch(e){showToast(e.message,'error')}finally{btn.disabled=false;btn.textContent=`Save ${env==='test'?'Testnet':'Live'}`}}

async function saveBrandingSettings(){
const btn=event.target;btn.disabled=true;btn.textContent='Saving…';
const body={appName:document.getElementById('brandAppName').value,supportEmail:document.getElementById('brandSupportEmail').value};
try{await apiCall('POST','/admin/settings',body);showToast('Branding saved','success')}catch(e){showToast(e.message,'error')}finally{btn.disabled=false;btn.textContent='Save Branding'}}

async function savePaymentProcessor(){
const btn=event.target;btn.disabled=true;btn.textContent='Saving…';
const body={paymentProcessor:document.getElementById('paymentProcessor').value};
try{await apiCall('POST','/admin/settings',body);showToast('Payment processor saved','success')}catch(e){showToast(e.message,'error')}finally{btn.disabled=false;btn.textContent='Save Processor'}}

async function saveAllSettings(){
const btn=document.getElementById('saveSettingsBtn');btn.disabled=true;btn.textContent='Saving…';
const status=document.getElementById('settingsSaveStatus');
const body={activeMode:currentStripeMode};
// Only include non-empty values
const fields={testSecretKey:'testSecretKey',testPublishableKey:'testPublishableKey',testWebhookSecret:'testWebhookSecret',testProPriceId:'testProPriceId',testPremiumPriceId:'testPremiumPriceId',liveSecretKey:'liveSecretKey',livePublishableKey:'livePublishableKey',liveWebhookSecret:'liveWebhookSecret',liveProPriceId:'liveProPriceId',livePremiumPriceId:'livePremiumPriceId',binanceTestApiKey:'binanceTestApiKey',binanceTestSecretKey:'binanceTestSecretKey',binanceLiveApiKey:'binanceLiveApiKey',binanceLiveSecretKey:'binanceLiveSecretKey'};
Object.entries(fields).forEach(([bodyKey,elId])=>{const v=document.getElementById(elId).value;if(v)body[bodyKey]=v});
body.binanceMarketType=document.getElementById('binanceMarketType').value;
// Branding
body.appName=document.getElementById('brandAppName').value;
body.supportEmail=document.getElementById('brandSupportEmail').value;
body.paymentProcessor=document.getElementById('paymentProcessor').value;
try{const r=await apiCall('POST','/admin/settings',body);status.textContent=r.message||'Saved';status.style.color='var(--success)';showToast('Settings saved','success')}catch(e){status.textContent=e.message;status.style.color='var(--danger)';showToast(e.message,'error')}finally{btn.disabled=false;btn.textContent='Save All Settings'}}

// ═══════════════════════════════════════════════════════════════════════════
// SYSTEM
// ═══════════════════════════════════════════════════════════════════════════
function renderSystem(s){
document.getElementById('nodeVersion').textContent=s.nodeVersion||'?';
document.getElementById('firebaseProject').textContent=s.firebaseProject||'?';
document.getElementById('stripeModeLabel').textContent=s.stripeMode||'?';
document.getElementById('sysUptime').textContent=formatUptime(s.uptime);

// Health badges
document.getElementById('apiHealthBadge').className=`badge badge-success`;document.getElementById('apiHealthBadge').textContent='OK';
document.getElementById('firebaseHealthBadge').className=`badge ${s.firebaseOk?'badge-success':'badge-danger'}`;document.getElementById('firebaseHealthBadge').textContent=s.firebaseOk?'OK':'Fail';
document.getElementById('stripeHealthBadge').className=`badge ${s.stripeOk?'badge-success':'badge-danger'}`;document.getElementById('stripeHealthBadge').textContent=s.stripeOk?'OK':'Fail';
document.getElementById('webhookHealthBadge').className=`badge ${s.envVars?.STRIPE_WEBHOOK_SECRET?'badge-success':'badge-warning'}`;document.getElementById('webhookHealthBadge').textContent=s.envVars?.STRIPE_WEBHOOK_SECRET?'OK':'Missing';

// Env vars
const ev=document.getElementById('envVarStatus');
ev.innerHTML=Object.entries(s.envVars||{}).map(([k,v])=>`<div style="display:flex;align-items:center;gap:6px;font-size:.72rem"><span class="badge ${v?'badge-success':'badge-danger'}" style="width:10px;height:10px;padding:0;border-radius:50%"></span><span class="text-muted">${k}</span></div>`).join('')}

async function runHealthChecks(){
try{showToast('Running health checks…','info');const s=await apiCall('GET','/admin/system');renderSystem(s);showToast('Health checks complete','success')}catch(e){showToast(e.message,'error')}}

async function clearExpiredSubs(){
if(!confirm('Clear all expired subscriptions?'))return;
try{const r=await apiCall('POST','/admin/clear-expired');showToast(r.message||'Done','success');await refreshUsers()}catch(e){showToast(e.message,'error')}}

// ═══════════════════════════════════════════════════════════════════════════
// ADMIN ROLES
// ═══════════════════════════════════════════════════════════════════════════
async function loadAdminList(){
const admins=allUsers.filter(u=>u.isAdmin);
const c=document.getElementById('adminList');
if(!admins.length){c.innerHTML='<div class="empty-state"><p>No admins found</p></div>';return}
c.innerHTML=admins.map(a=>`<div class="activity-item"><div class="avatar avatar-sm">${avatarInitials(a.displayName,a.email)}</div><div style="flex:1"><div class="text-sm" style="font-weight:500">${esc(a.displayName||a.email)}</div><div class="text-xs text-muted">${esc(a.email)}</div></div><button class="btn btn-ghost btn-sm" onclick="revokeAdmin('${a.uid}')" title="Revoke">✕</button></div>`).join('')}

async function grantAdmin(){
const input=document.getElementById('grantAdminInput').value.trim();if(!input){showToast('Enter email or UID','warning');return}
const el=document.getElementById('grantAdminAlert');
try{const r=await apiCall('POST','/admin/set-admin',{emailOrUid:input,isAdmin:true});
el.textContent=r.message;el.className='alert alert-success';el.style.display='block';
document.getElementById('grantAdminInput').value='';
showToast(r.message,'success');await refreshUsers();loadAdminList()}catch(e){el.textContent=e.message;el.className='alert alert-danger';el.style.display='block'}}

async function revokeAdmin(uid){
const u=allUsers.find(x=>x.uid===uid);
if(!confirm(`Revoke admin from ${u?.email||uid}?`))return;
try{await apiCall('POST','/admin/set-admin',{emailOrUid:uid,isAdmin:false});showToast('Admin revoked','success');await refreshUsers();loadAdminList()}catch(e){showToast(e.message,'error')}}

// ═══════════════════════════════════════════════════════════════════════════
// MODALS
// ═══════════════════════════════════════════════════════════════════════════
function openModal(id){document.getElementById(id).classList.remove('hidden')}
function closeModal(id){document.getElementById(id).classList.add('hidden')}
document.querySelectorAll('.modal-overlay').forEach(m=>{m.addEventListener('click',e=>{if(e.target===m)m.classList.add('hidden')})});
