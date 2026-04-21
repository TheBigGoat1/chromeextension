/* ═══════════════════════════════════════════════════════════════════════════
   BTEP User Dashboard — dashboard.js
   ═══════════════════════════════════════════════════════════════════════════ */
let myProfiles=[], myTrades=[], myFeedback=[], userData=null;

// Pricing cache
let cachedPricing = null;
let pricingCacheTime = 0;
const PRICING_CACHE_DURATION = 5 * 60 * 1000; // 5 minutes

// Default plan definitions (fallback)
const DEFAULT_PLANS = [
  {id:'pro',name:'Pro',price:29,features:['1 Live Trading Account','Real-time Position Monitoring','Basic Analytics','Email Support']},
  {id:'premium',name:'Premium',price:79,features:['5 Live Trading Accounts','Real-time Position Monitoring','Advanced Analytics & Reports','Priority Support','API Access']}
];

// Fetch pricing from API (public, no auth required)
async function fetchPricing() {
  if (cachedPricing && (Date.now() - pricingCacheTime) < PRICING_CACHE_DURATION) {
    return cachedPricing;
  }
  try {
    const response = await apiCall('GET', '/pricing');
    if (response && response.plans) {
      cachedPricing = Object.values(response.plans).map(p => ({
        id: p.id,
        name: p.name,
        price: p.price,
        features: p.features || []
      }));
      pricingCacheTime = Date.now();
      return cachedPricing;
    }
  } catch (e) {
    console.warn('Failed to fetch pricing:', e);
  }
  return DEFAULT_PLANS;
}

function getDefaultPlans() {
  return cachedPricing || DEFAULT_PLANS;
}

// ── Init ─────────────────────────────────────────────────────────────────────
(async()=>{try{await initFirebase();const u=await requireAuth();userData=u;
monitorSession(); // Monitor for session expiry/logout
const userNameEl=document.getElementById('userName');if(userNameEl)userNameEl.textContent=u.displayName||u.email.split('@')[0];
const userAvatarEl=document.getElementById('userAvatar');if(userAvatarEl)userAvatarEl.textContent=avatarInitials(u.displayName,u.email);
updateDropdownUserInfo(u); // Update avatar dropdown
initNav();await loadAll();document.getElementById('pageLoader').style.display='none'}catch(e){document.getElementById('pageLoader').innerHTML=`<div class="empty-state"><p style="color:var(--danger)">${esc(e.message)}</p><a href="/login.html" class="btn btn-primary btn-sm mt-2">Login</a></div>`}})();

function initNav(){
  // Navigate to section function
  function navigateToSection(sectionName, updateHash=true){
    document.querySelectorAll('.nav-item').forEach(x=>x.classList.remove('active'));
    const navItem=document.querySelector(`.nav-item[data-section="${sectionName}"]`);
    if(navItem)navItem.classList.add('active');
    document.querySelectorAll('.section').forEach(x=>x.classList.remove('active'));
    const el=document.getElementById('section-'+sectionName);
    if(el)el.classList.add('active');
    const tt=document.getElementById('topbarTitle');
    if(tt&&navItem)tt.textContent=navItem.textContent.trim();
    if(updateHash)window.location.hash=sectionName;
  }
  // Click handlers
  document.querySelectorAll('.nav-item[data-section]').forEach(n=>{
    n.addEventListener('click',()=>navigateToSection(n.dataset.section));
  });
  // Restore section from hash on load
  const hash=window.location.hash.replace('#','');
  if(hash){const validSection=document.getElementById('section-'+hash);if(validSection)navigateToSection(hash,false)}
  // Handle hash change (browser back/forward)
  window.addEventListener('hashchange',()=>{
    const newHash=window.location.hash.replace('#','');
    if(newHash){const validSection=document.getElementById('section-'+newHash);if(validSection)navigateToSection(newHash,false)}
  });
}

async function loadAll(){
try{
// Fetch pricing early (non-blocking) so plan cards use admin-updated prices
fetchPricing();
const[profR,subR]=await Promise.all([apiCall('GET','/profiles'),apiCall('POST','/verify-subscription',{})]);
myProfiles=profR.profiles||[];
const profileCountEl=document.getElementById('profileCount');
if(profileCountEl)profileCountEl.textContent=myProfiles.length;
renderProfiles();renderOverview(subR);renderSubInfoFallback(subR);renderSettings();
// Load trades
await loadMyTrades();
// Calculate aggregate PnL from all profiles
await calculateAggregatePnl();
// Load billing info for subscription page
loadBillingInfo();
// Load support tickets (non-blocking)
loadMyFeedback().catch(()=>{});
}catch(e){showToast(e.message,'error')}}

// ═══════════════════════════════════════════════════════════════════════════
// OVERVIEW
// ═══════════════════════════════════════════════════════════════════════════
function renderOverview(sub){
const activeProfiles=myProfiles.filter(p=>p.enabled).length;
const liveProfiles=myProfiles.filter(p=>p.type==='live').length;
const testnetProfiles=myProfiles.filter(p=>p.type==='testnet').length;
document.getElementById('statProfiles').textContent=activeProfiles;
document.getElementById('statTrades').textContent=liveProfiles;
document.getElementById('statOpen').textContent=testnetProfiles;
// PnL will be calculated after trade data loads
document.getElementById('statPnl').textContent='—';
document.getElementById('statPnl').style.color='var(--text-muted)';

// Update plan badge (only when sub data is provided)
if(sub){const el=document.getElementById('userPlanBadge');
if(el){const m=planBadge(sub.plan,sub.status);
el.className=(m.match(/class="([^"]+)"/)||[])[1]||'badge badge-muted';
el.textContent=(m.match(/>([^<]*)</)||[])[1]||'Free'}}

// Quick actions instead of recent trades
const c=document.getElementById('recentTradesList');
c.innerHTML=`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
<div class="card" style="padding:12px;cursor:pointer" onclick="document.querySelector('[data-section=trades]').click()">
<div class="text-sm fw-600">View Trade History</div>
<div class="text-xs text-muted mt-1">Connect to Binance and view real trades</div>
</div>
<div class="card" style="padding:12px;cursor:pointer" onclick="document.querySelector('[data-section=profiles]').click()">
<div class="text-sm fw-600">Manage API Profiles</div>
<div class="text-xs text-muted mt-1">${myProfiles.length} profile(s) configured</div>
</div>
<div class="card" style="padding:12px;cursor:pointer" onclick="document.querySelector('[data-section=subscription]').click()">
<div class="text-sm fw-600">Subscription</div>
<div class="text-xs text-muted mt-1">${sub?.plan?sub.plan.charAt(0).toUpperCase()+sub.plan.slice(1):'Free'} plan</div>
</div>
</div>`}

// ═══════════════════════════════════════════════════════════════════════════
// PROFILES
// ═══════════════════════════════════════════════════════════════════════════
function renderProfiles(){
const c=document.getElementById('profileList');
if(!myProfiles.length){c.innerHTML='<div class="empty-state"><p>No profiles yet. Add profiles from the Chrome extension.</p></div>';return}
c.innerHTML=myProfiles.map(p=>`<div class="profile-card">
<div class="profile-card-head">
<div class="profile-card-avatar ${p.type}">${p.type==='live'?'L':'T'}</div>
<div class="profile-card-info">
<div class="profile-card-name">${esc(p.name)}</div>
<div class="profile-card-type">${p.type==='live'?'Live Trading':'Testnet'}</div>
</div>
<span class="badge ${p.enabled?'badge-success':'badge-muted'}">${p.enabled?'Active':'Off'}</span>
</div>
<div class="profile-card-api">API: ${esc(p.apiKeyMasked||'••••••••')}</div>
<div class="profile-card-actions">
<button class="btn btn-ghost btn-sm text-danger" onclick="deleteProfile('${p.id}')">🗑 Delete</button>
</div>
</div>`).join('');
const max=5;const live=myProfiles.filter(p=>p.type==='live').length;
document.getElementById('profileLimitInfo').textContent=`${myProfiles.length}/${max} profiles · ${live} live accounts · Managed from extension`}

// Profile management is handled exclusively from the Chrome extension.
// Dashboard only displays profiles in read-only mode.

async function deleteProfile(id){
if(!confirm('Delete this profile? API keys will be permanently removed.'))return;
try{await apiCall('DELETE',`/profiles?id=${id}`);showToast('Profile deleted','success');await refreshProfiles()}catch(e){showToast(e.message,'error')}}

async function refreshProfiles(){
try{const r=await apiCall('GET','/profiles');myProfiles=r.profiles||[];document.getElementById('profileCount').textContent=myProfiles.length;renderProfiles()}catch(e){showToast(e.message,'error')}}

// ═══════════════════════════════════════════════════════════════════════════
// TRADES - Firebase Synced History Viewer (Profile Cards → Detail View)
// ═══════════════════════════════════════════════════════════════════════════
let historyTab='executions';
let historyData={trades:[],history:[],syncs:[]};
let selectedProfileId=null;
let selectedProfileName=null;

async function loadMyTrades(){renderHistoryProfileCards()}
function renderMyTrades(){renderHistoryProfileCards()}

function renderHistoryProfileCards(){
const c=document.getElementById('historyProfileCards');
if(!myProfiles.length){c.innerHTML='<div class="empty-state"><p>No profiles yet. Add profiles from the Chrome extension to sync trade history.</p></div>';return}
// Render cards immediately with basic info, then enrich with sync data
renderProfileCardsWithSync(c,{});
// Load sync summaries in background and re-render
loadSyncSummaries().then(syncMap=>{renderProfileCardsWithSync(c,syncMap)}).catch(e=>{console.error('Sync summaries error:',e)})}

function renderProfileCardsWithSync(c,syncMap){
c.innerHTML=myProfiles.map(p=>{
const sync=syncMap[p.id]||null;
const hasData=sync&&(sync.incomeCount>0||sync.tradesCount>0||sync.ordersCount>0);
const syncTime=sync?(sync.syncedAt||sync.createdAt):null;
const symbols=(sync?.tradedSymbols||[]).slice(0,3).join(', ');
return`<div class="profile-card history-profile-card" onclick="openProfileHistory('${esc(p.id)}','${esc(p.name)}')" style="cursor:pointer;transition:transform 0.15s,box-shadow 0.15s">
<div class="profile-card-head">
<div class="profile-card-avatar ${p.type}">${p.type==='live'?'L':'T'}</div>
<div class="profile-card-info">
<div class="profile-card-name">${esc(p.name)}</div>
<div class="profile-card-type">${p.type==='live'?'Live Trading':'Testnet'}</div>
</div>
<span class="badge ${hasData?'badge-success':'badge-muted'}">${hasData?'Has Data':'No Data'}</span>
</div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-top:8px">
<div class="text-center"><div class="text-sm fw-600">${sync?.incomeCount||0}</div><div class="text-xs text-muted">Income</div></div>
<div class="text-center"><div class="text-sm fw-600">${sync?.tradesCount||0}</div><div class="text-xs text-muted">Trades</div></div>
<div class="text-center"><div class="text-sm fw-600">${sync?.ordersCount||0}</div><div class="text-xs text-muted">Orders</div></div>
</div>
${symbols?`<div class="text-xs text-muted mt-1" style="margin-top:6px">Symbols: ${esc(symbols)}${(sync?.tradedSymbols||[]).length>3?' …':''}</div>`:''}
${syncTime?`<div class="text-xs text-muted" style="margin-top:4px">Last sync: ${formatDateTime(syncTime)}</div>`:'<div class="text-xs text-muted" style="margin-top:4px">Not synced yet</div>'}
</div>`}).join('')}

async function loadSyncSummaries(){
try{
const r=await apiCall('GET','/my-trades?type=syncs&limit=50');
const syncs=r.syncs||[];
const map={};
syncs.forEach(s=>{
if(s.profileId&&!map[s.profileId])map[s.profileId]=s;
else if(s.profileId&&s.syncedAt>map[s.profileId].syncedAt)map[s.profileId]=s});
return map}catch(e){console.error('Load sync summaries error:',e);return{}}}

async function openProfileHistory(profileId,profileName){
selectedProfileId=profileId;
selectedProfileName=profileName;
const profile=myProfiles.find(p=>p.id===profileId);

// Update detail header
const avatar=document.getElementById('detailProfileAvatar');
avatar.textContent=profile?.type==='live'?'L':'T';
avatar.className='profile-card-avatar '+(profile?.type||'testnet');
document.getElementById('detailProfileName').textContent=profileName||'Profile';
const typeBadge=document.getElementById('detailProfileType');
typeBadge.textContent=profile?.type==='live'?'Live':'Testnet';
typeBadge.className='badge '+(profile?.type==='live'?'badge-warning':'badge-muted');

// Switch views
document.getElementById('historyProfilesView').style.display='none';
document.getElementById('historyDetailView').style.display='block';

// Reset to executions tab
historyTab='executions';
document.querySelectorAll('#historyTabs .trades-action-tab').forEach(t=>{
t.classList.toggle('active',t.dataset.htab==='executions')});

// Load data for this profile
await loadProfileHistory(profileId)}

function backToProfileCards(){
selectedProfileId=null;
selectedProfileName=null;
document.getElementById('historyProfilesView').style.display='block';
document.getElementById('historyDetailView').style.display='none';
renderHistoryProfileCards()}

async function refreshProfileHistory(){
if(!selectedProfileId)return;
await loadProfileHistory(selectedProfileId)}

async function loadProfileHistory(profileId){
const c=document.getElementById('historyResults');
c.innerHTML='<div class="empty-state"><div class="spinner"></div><p class="text-sm text-muted mt-2">Loading history...</p></div>';
try{
const pq=profileId?`&profileId=${encodeURIComponent(profileId)}`:'';
const[tR,hR,sR]=await Promise.all([
apiCall('GET','/my-trades?type=trades&limit=200'+pq),
apiCall('GET','/my-trades?type=history&limit=200'+pq),
apiCall('GET','/my-trades?type=syncs&limit=50'+pq)]);
historyData.trades=tR.trades||[];
historyData.history=hR.history||[];
historyData.syncs=sR.syncs||[];
// Update last sync time
const latest=historyData.syncs[0];
const el=document.getElementById('detailLastSync');
if(latest&&latest.syncedAt){el.textContent='Last sync: '+formatDateTime(latest.syncedAt)}
else if(latest&&latest.createdAt){el.textContent='Last sync: '+formatDateTime(latest.createdAt)}
else{el.textContent='No sync data'}
renderHistoryTab()}
catch(e){
c.innerHTML=`<div class="empty-state"><div class="alert alert-danger" style="text-align:left;max-width:500px"><strong>Error loading history</strong><p class="text-sm mt-1">${esc(e.message)}</p></div></div>`}}

function switchHistoryTab(tab){
historyTab=tab;
document.querySelectorAll('#historyTabs .trades-action-tab').forEach(t=>{
t.classList.toggle('active',t.dataset.htab===tab)});
renderHistoryTab()}

function renderHistoryTab(){
const c=document.getElementById('historyResults');
if(historyTab==='executions')renderExecutions(c);
else if(historyTab==='income')renderIncomeHistory(c);
else if(historyTab==='orders')renderOrderHistory(c);
else if(historyTab==='positions')renderPositionHistory(c);
else if(historyTab==='syncs')renderSyncStatus(c)}

function renderExecutions(c){
const trades=historyData.trades;
if(!trades.length){c.innerHTML='<div class="empty-state"><p>No trade executions synced yet. Execute trades from the extension to see them here.</p></div>';return}
c.innerHTML=`<div class="table-wrap"><table><thead><tr>
<th>Profile</th><th>Symbol</th><th>Side</th><th>Market</th><th>Price</th><th>Qty</th><th>Leverage</th><th>Time</th>
</tr></thead><tbody>${trades.map(t=>`<tr>
<td class="text-sm">${esc(t.profileName||t.profileId||'—')}</td>
<td class="text-sm fw-600">${esc(t.symbol||'—')}</td>
<td><span class="badge ${t.side==='BUY'?'badge-success':'badge-danger'}">${esc(t.side||'—')}</span></td>
<td class="text-xs">${esc(t.marketType||'—')}</td>
<td class="text-sm">${t.entryPrice!=null?Number(t.entryPrice).toFixed(4):'Market'}</td>
<td class="text-sm">${t.quantity!=null?t.quantity:'—'}</td>
<td class="text-sm">${t.leverage||1}x</td>
<td class="text-xs text-muted">${formatDateTime(t.executedAt||t.createdAt)}</td>
</tr>`).join('')}</tbody></table></div>`}

function renderIncomeHistory(c){
// Collect all income records from history docs
const incomeDocs=historyData.history.filter(h=>h.type==='income');
const records=[];
incomeDocs.forEach(d=>{if(Array.isArray(d.records))records.push(...d.records)});
if(!records.length){c.innerHTML='<div class="empty-state"><p>No income/PnL data synced yet.</p></div>';return}
// Sort by time desc
records.sort((a,b)=>(b.time||0)-(a.time||0));
// Calculate PnL summary
let totalIncome=0,realizedPnl=0,commissions=0,funding=0;
records.forEach(r=>{
const amt=parseFloat(r.income||0);
if(!isNaN(amt)){totalIncome+=amt;
const t=(r.incomeType||'').toUpperCase();
if(t==='REALIZED_PNL')realizedPnl+=amt;
else if(t==='COMMISSION')commissions+=amt;
else if(t==='FUNDING_FEE')funding+=amt}});
const summaryHtml=`<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:12px">
<div class="card" style="padding:10px;text-align:center"><div class="text-xs text-muted">Net Income</div><div class="text-sm fw-600 ${totalIncome>=0?'text-success':'text-danger'}">${totalIncome>=0?'+':''}${totalIncome.toFixed(4)} USDT</div></div>
<div class="card" style="padding:10px;text-align:center"><div class="text-xs text-muted">Realized PnL</div><div class="text-sm fw-600 ${realizedPnl>=0?'text-success':'text-danger'}">${realizedPnl>=0?'+':''}${realizedPnl.toFixed(4)}</div></div>
<div class="card" style="padding:10px;text-align:center"><div class="text-xs text-muted">Commissions</div><div class="text-sm fw-600 text-danger">${commissions.toFixed(4)}</div></div>
<div class="card" style="padding:10px;text-align:center"><div class="text-xs text-muted">Funding Fees</div><div class="text-sm fw-600 ${funding>=0?'text-success':'text-danger'}">${funding>=0?'+':''}${funding.toFixed(4)}</div></div>
</div>`;
c.innerHTML=summaryHtml+`<div class="table-wrap"><table><thead><tr>
<th>Symbol</th><th>Type</th><th>Income</th><th>Asset</th><th>Time</th>
</tr></thead><tbody>${records.slice(0,200).map(r=>{
const amt=parseFloat(r.income||0);
return`<tr>
<td class="text-sm fw-600">${esc(r.symbol||'—')}</td>
<td class="text-xs">${esc(r.incomeType||r.type||'—')}</td>
<td class="text-sm ${amt>=0?'text-success':'text-danger'}">${amt>=0?'+':''}${amt.toFixed(4)}</td>
<td class="text-xs">${esc(r.asset||'—')}</td>
<td class="text-xs text-muted">${formatDateTime(r.time)}</td>
</tr>`}).join('')}</tbody></table></div>`}

function renderOrderHistory(c){
const orderDocs=historyData.history.filter(h=>h.type==='binance_orders');
const tradeDocs=historyData.history.filter(h=>h.type==='binance_trades');
const records=[];
orderDocs.forEach(d=>{if(Array.isArray(d.records))records.push(...d.records.map(r=>({...r,_src:'order'})))});
tradeDocs.forEach(d=>{if(Array.isArray(d.records))records.push(...d.records.map(r=>({...r,_src:'trade'})))});
if(!records.length){c.innerHTML='<div class="empty-state"><p>No order/trade data synced yet.</p></div>';return}
records.sort((a,b)=>(b.time||b.updateTime||0)-(a.time||a.updateTime||0));
c.innerHTML=`<div class="table-wrap"><table><thead><tr>
<th>Symbol</th><th>Side</th><th>Type</th><th>Price</th><th>Qty</th><th>Filled</th><th>Status</th><th>Time</th>
</tr></thead><tbody>${records.slice(0,200).map(o=>{
const side=o.side||(o.isBuyer?'BUY':'SELL');
return`<tr>
<td class="text-sm fw-600">${esc(o.symbol||'—')}</td>
<td><span class="badge ${side==='BUY'?'badge-success':'badge-danger'}">${side}</span></td>
<td class="text-xs">${esc(o.type||o._src||'—')}</td>
<td class="text-sm">${o.price||o.stopPrice||'Market'}</td>
<td class="text-sm">${o.origQty||o.qty||'—'}</td>
<td class="text-sm">${o.executedQty||o.qty||'—'}</td>
<td><span class="badge ${o.status==='FILLED'?'badge-success':o.status==='CANCELED'?'badge-muted':'badge-primary'}">${esc(o.status||'filled')}</span></td>
<td class="text-xs text-muted">${formatDateTime(o.time||o.updateTime)}</td>
</tr>`}).join('')}</tbody></table></div>`}

function renderPositionHistory(c){
const posDocs=historyData.history.filter(h=>h.type==='binance_positions');
const records=[];
posDocs.forEach(d=>{if(Array.isArray(d.records))records.push(...d.records)});
// Filter out zero-size positions
const active=records.filter(p=>parseFloat(p.positionAmt||0)!==0);
if(!active.length){c.innerHTML='<div class="empty-state"><p>No open positions in synced data.</p></div>';return}
c.innerHTML=`<div class="table-wrap"><table><thead><tr>
<th>Symbol</th><th>Side</th><th>Size</th><th>Entry Price</th><th>Mark Price</th><th>Unrealized PnL</th><th>Leverage</th>
</tr></thead><tbody>${active.map(p=>{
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

// ═══════════════════════════════════════════════════════════════════════════
// PNL AGGREGATION
// ═══════════════════════════════════════════════════════════════════════════
async function calculateAggregatePnl(){
try{
const allIncome=[];
for(const p of myProfiles){
try{
const r=await apiCall('GET',`/my-trades?type=history&limit=200&profileId=${encodeURIComponent(p.id)}`);
const history=r.history||[];
history.filter(h=>h.type==='income').forEach(d=>{
if(Array.isArray(d.records))allIncome.push(...d.records)});
}catch(e){console.warn('PnL fetch error for',p.name,e.message)}}
if(!allIncome.length){document.getElementById('statPnl').textContent='—';document.getElementById('statPnl').style.color='var(--text-muted)';return}
let totalPnl=0;
allIncome.forEach(r=>{const amt=parseFloat(r.income||0);if(!isNaN(amt))totalPnl+=amt});
const el=document.getElementById('statPnl');
el.textContent=(totalPnl>=0?'+':'')+totalPnl.toFixed(2);
el.style.color=totalPnl>=0?'var(--success)':'var(--danger)';
}catch(e){console.error('Aggregate PnL error:',e)}}

function renderSyncStatus(c){
const syncs=historyData.syncs;
if(!syncs.length){c.innerHTML='<div class="empty-state"><p>No sync records yet. Use the extension to sync your trade history.</p></div>';return}
c.innerHTML=`<div class="table-wrap"><table><thead><tr>
<th>Profile</th><th>Market</th><th>Symbols</th><th>Income</th><th>Trades</th><th>Orders</th><th>Positions</th><th>Synced At</th>
</tr></thead><tbody>${syncs.map(s=>`<tr>
<td class="text-sm">${esc(s.profileName||s.profileId||'—')}</td>
<td class="text-xs">${esc(s.marketType||'—')}</td>
<td class="text-sm">${(s.tradedSymbols||[]).length} symbols</td>
<td class="text-sm">${s.incomeCount||0}</td>
<td class="text-sm">${s.tradesCount||0}</td>
<td class="text-sm">${s.ordersCount||0}</td>
<td class="text-sm">${s.positionsCount||0}</td>
<td class="text-xs text-muted">${formatDateTime(s.syncedAt||s.createdAt)}</td>
</tr>`).join('')}</tbody></table></div>`}

// ═══════════════════════════════════════════════════════════════════════════
// SUBSCRIPTION & BILLING
// ═══════════════════════════════════════════════════════════════════════════
let billingData=null;
let subData=null;
const BILLING_REQUEST_TIMEOUT_MS=4500;
const BILLING_PLANS_CACHE_KEY='billing_plans_cache_v1';

function getCachedBillingPlans(){
  try{
    const raw=localStorage.getItem(BILLING_PLANS_CACHE_KEY);
    if(!raw)return null;
    const parsed=JSON.parse(raw);
    // Expire after 10 minutes
    if(parsed.ts && (Date.now()-parsed.ts)>10*60*1000)return null;
    return Array.isArray(parsed.data)?parsed.data:null;
  }catch(_){
    return null;
  }
}

function cacheBillingPlans(plans){
  try{
    if(Array.isArray(plans)&&plans.length){
      localStorage.setItem(BILLING_PLANS_CACHE_KEY,JSON.stringify({data:plans,ts:Date.now()}));
    }
  }catch(_){
    // Ignore storage errors (private mode/quota)
  }
}

async function loadBillingInfo(){
  // Render immediate fallback content so this section never looks empty while loading.
  renderFallbackPlans(getCachedBillingPlans());
  renderFallbackHistory('Loading billing history...');
  try{
    const timeoutPromise=new Promise((_,reject)=>{
      setTimeout(()=>reject(new Error('Billing request timed out')),BILLING_REQUEST_TIMEOUT_MS);
    });
    const r=await Promise.race([apiCall('GET','/billing'),timeoutPromise]);
    billingData=r;
    cacheBillingPlans(r?.availablePlans||[]);
    renderBillingDashboard();
  }catch(e){
    console.error('Load billing error:',e);
    // Show fallback plans and empty history
    renderFallbackPlans(getCachedBillingPlans());
    renderFallbackHistory('Billing history is currently unavailable');
  }
}

function renderFallbackPlans(cachedPlans=null){
  const grid=document.getElementById('billingPlansGrid');
  if(!grid)return;
  const plans=(Array.isArray(cachedPlans)&&cachedPlans.length)?cachedPlans:getDefaultPlans();
  grid.innerHTML=plans.map(p=>`<div class="billing-plan-option" onclick="selectPlan('${p.id}')" style="cursor:pointer">
    <div class="plan-name">${p.name}</div>
    <div class="plan-price">$${p.price}<span class="text-sm text-muted">/mo</span></div>
    <div class="plan-features">${(p.features||[]).slice(0,3).join(' • ')}</div>
    <button class="btn btn-primary btn-sm w-full mt-2" onclick="event.stopPropagation();selectPlan('${p.id}')">Subscribe</button>
  </div>`).join('');
}

function renderFallbackHistory(message='No billing history yet'){
  const container=document.getElementById('billingHistoryList');
  if(container)container.innerHTML=`<div class="empty-state"><p class="text-sm text-muted">${esc(message)}</p></div>`;
}

function renderBillingDashboard(){
  if(!billingData)return;
  
  const sub=billingData.subscription||{};
  const plans=billingData.availablePlans||[];
  const history=billingData.billingHistory||[];
  const invoices=billingData.invoices||[];
  
  // Current plan name
  const planName=sub.plan?(sub.plan.charAt(0).toUpperCase()+sub.plan.slice(1)):'Free';
  const planNameEl=document.getElementById('billingPlanName');
  if(planNameEl)planNameEl.textContent=planName+' Plan';
  
  // Status badge
  const badge=document.getElementById('billingStatusBadge');
  if(badge){
    badge.textContent=sub.status||'none';
    badge.className='billing-status-badge '+(sub.status||'none');
  }
  
  // Renewal info
  const renewalInfo=document.getElementById('billingRenewalInfo');
  const isActive=['active','trialing'].includes(sub.status);
  if(renewalInfo){
    if(isActive&&sub.currentPeriodEnd){
      renewalInfo.style.display='flex';
      const nextDateEl=document.getElementById('billingNextDate');
      const daysLeftEl=document.getElementById('billingDaysLeft');
      const monthlyCostEl=document.getElementById('billingMonthlyCost');
      if(nextDateEl)nextDateEl.textContent=formatDate(sub.currentPeriodEnd);
      if(daysLeftEl)daysLeftEl.textContent=(sub.daysUntilRenewal||0)+' days';
      const plan=plans.find(p=>p.id===sub.plan);
      if(monthlyCostEl)monthlyCostEl.textContent=plan?'$'+plan.price:'—';
    }else{
      renewalInfo.style.display='none';
    }
  }
  
  // Status message
  const statusMsg=document.getElementById('billingStatusMessage');
  if(statusMsg){
    if(billingData.statusMessage){
      statusMsg.innerHTML=`<div class="alert alert-${billingData.statusType||'info'}">${billingData.statusMessage}</div>`;
    }else{
      statusMsg.innerHTML='';
    }
  }
  
  // Actions
  const actions=document.getElementById('billingActions');
  if(actions){
    let actionsHtml='';
    if(isActive){
      actionsHtml+=`<button class="btn btn-secondary btn-sm" onclick="openPortal()">Manage Billing</button>`;
      if(sub.cancelAtPeriodEnd){
        actionsHtml+=`<button class="btn btn-primary btn-sm" onclick="reactivateSub()">Reactivate</button>`;
      }else{
        actionsHtml+=`<button class="btn btn-danger btn-sm" onclick="cancelSub()">Cancel</button>`;
      }
    }
    actions.innerHTML=actionsHtml;
  }
  
  // Available plans
  renderAvailablePlans(plans,sub);
  
  // Billing history
  renderBillingHistory(history,invoices);
}

function renderAvailablePlans(plans,currentSub){
  const grid=document.getElementById('billingPlansGrid');
  if(!grid)return;
  
  if(!plans||!plans.length){
    // Show default plans when none available from API
    const defaultPlans=[
      {id:'pro',name:'Pro',price:29,features:['1 Live Trading Account','Real-time Position Monitoring','Basic Analytics','Email Support']},
      {id:'premium',name:'Premium',price:79,features:['5 Live Trading Accounts','Real-time Position Monitoring','Advanced Analytics & Reports','Priority Support','API Access']}
    ];
    plans=defaultPlans;
  }
  
  const isActive=['active','trialing'].includes(currentSub?.status);
  
  grid.innerHTML=plans.map(p=>{
    const isCurrent=isActive&&currentSub?.plan===p.id;
    const features=(p.features||[]).slice(0,4).join(' • ');
    let btnText='Subscribe';
    let btnClass='btn-primary';
    let btnDisabled='';
    
    if(isCurrent){
      btnText='Current Plan';
      btnClass='btn-secondary';
      btnDisabled='disabled';
    }else if(isActive){
      const currentTier=currentSub?.plan==='premium'?2:currentSub?.plan==='pro'?1:0;
      const targetTier=p.id==='premium'?2:p.id==='pro'?1:0;
      btnText=targetTier>currentTier?'Upgrade':'Downgrade';
    }
    
    return`<div class="billing-plan-option${isCurrent?' current':''}" onclick="${!isCurrent?`selectPlan('${p.id}')`:''}" style="${!isCurrent?'cursor:pointer':''}">
      <div class="plan-name">${p.name||p.id}</div>
      <div class="plan-price">$${p.price||0}<span class="text-sm text-muted">/mo</span></div>
      <div class="plan-features">${features}</div>
      <button class="btn ${btnClass} btn-sm w-full mt-2" ${btnDisabled} onclick="event.stopPropagation();${!isCurrent?`selectPlan('${p.id}')`:''}">
        ${btnText}
      </button>
    </div>`;
  }).join('');
}

function renderBillingHistory(history,invoices){
  const container=document.getElementById('billingHistoryList');
  if(!container)return;
  
  // Merge history and invoices
  const items=[];
  
  // Add invoices
  (invoices||[]).forEach(inv=>{
    items.push({
      date:inv.created?new Date(inv.created*1000):null,
      type:'invoice',
      description:`Invoice ${inv.number||inv.id}`,
      amount:inv.amount_paid?'$'+(inv.amount_paid/100).toFixed(2):null,
      status:inv.status
    });
  });
  
  // Add history events
  (history||[]).forEach(h=>{
    items.push({
      date:h.timestamp?new Date(h.timestamp):null,
      type:'event',
      description:formatEventLabel(h.event),
      details:h.data
    });
  });
  
  // Sort by date desc
  items.sort((a,b)=>(b.date||0)-(a.date||0));
  
  if(!items.length){
    container.innerHTML='<div class="empty-state"><p class="text-sm text-muted">No billing history yet</p></div>';
    return;
  }
  
  container.innerHTML=`<div class="billing-history-list">
    ${items.slice(0,10).map(item=>`
      <div class="billing-history-item">
        <div>
          <div class="text-sm">${item.description}</div>
          <div class="text-xs text-muted">${item.date?formatDate(item.date):'—'}</div>
        </div>
        ${item.amount?`<div class="text-sm fw-600">${item.amount}</div>`:''}
        ${item.status?`<span class="badge ${item.status==='paid'?'badge-success':'badge-muted'}">${item.status}</span>`:''}
      </div>
    `).join('')}
  </div>`;
}

function formatEventLabel(event){
  const labels={
    'checkout_initiated':'Checkout Started',
    'subscription_created':'Subscription Created',
    'subscription_updated':'Subscription Updated',
    'subscription_cancel_requested':'Cancellation Requested',
    'subscription_cancelled':'Subscription Cancelled',
    'subscription_reactivated':'Subscription Reactivated',
    'payment_succeeded':'Payment Successful',
    'payment_failed':'Payment Failed',
    'upgrade_initiated':'Upgrade Started',
    'downgrade_initiated':'Downgrade Started'
  };
  return labels[event]||event.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
}

async function selectPlan(planId){
  if(!confirm(`Subscribe to ${planId.charAt(0).toUpperCase()+planId.slice(1)} plan?`))return;
  await subscribe(planId);
}

function getStoredExtensionIdForCheckout() {
  try {
    const q = new URLSearchParams(window.location.search).get('ext');
    if (q && /^[a-p]{32}$/.test(q)) {
      sessionStorage.setItem('btep_checkout_ext', q);
      return q;
    }
  } catch (_) {}
  try {
    const s = sessionStorage.getItem('btep_checkout_ext');
    if (s && /^[a-p]{32}$/.test(s)) return s;
  } catch (_) {}
  return null;
}

async function subscribe(plan){
  try{
    showToast('Opening Stripe checkout in a new tab…','info');
    const ext = getStoredExtensionIdForCheckout();
    const body = { action: 'create-checkout', planId: plan };
    if (ext) body.extensionId = ext;
    const r=await apiCall('POST','/billing', body);
    const url=r.checkoutUrl||r.url;
    if(url){
      const w=window.open(url,'_blank','noopener,noreferrer');
      if(!w||w.closed)window.location.href=url;
      else showToast('Complete payment in the new tab. When done, return here or open the extension — your plan syncs automatically.','info');
    }else showToast('Could not create checkout session','error');
  }catch(e){showToast(e.message,'error')}
}

async function openPortal(){
  try{
    const ext = getStoredExtensionIdForCheckout();
    const body = { action: 'create-portal' };
    if (ext) body.extensionId = ext;
    const r=await apiCall('POST','/billing', body);
    const url=r.portalUrl;
    if(url){
      const w=window.open(url,'_blank','noopener,noreferrer');
      if(!w||w.closed)window.location.href=url;
      else showToast('Stripe billing opened in a new tab. After you finish, use “Return to Profie” on the green page — not the dashboard.','info');
    }else showToast('Could not open billing portal','error');
  }catch(e){showToast(e.message,'error')}
}

async function cancelSub(){
  if(!confirm('Cancel your subscription? You will lose live trading access at the end of your billing period.'))return;
  try{
    await apiCall('POST','/billing',{action:'cancel'});
    showToast('Subscription cancelled. Access continues until period end.','success');
    await loadBillingInfo();
  }catch(e){showToast(e.message,'error')}
}

async function reactivateSub(){
  if(!confirm('Reactivate your subscription?'))return;
  try{
    await apiCall('POST','/billing',{action:'reactivate'});
    showToast('Subscription reactivated!','success');
    await loadBillingInfo();
  }catch(e){showToast(e.message,'error')}
}

// Fallback for old subscription rendering if billing endpoint fails
function renderSubInfoFallback(sub){
  if(!sub)return;
  subData=sub; // Store for later use
  const active=['active','trialing'].includes(sub.status);
  const planNameEl=document.getElementById('billingPlanName');
  if(planNameEl)planNameEl.textContent=(sub.plan?(sub.plan.charAt(0).toUpperCase()+sub.plan.slice(1)):'Free')+' Plan';
  const badge=document.getElementById('billingStatusBadge');
  if(badge){
    badge.textContent=sub.status||'none';
    badge.className='billing-status-badge '+(sub.status||'none');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// SETTINGS
// ═══════════════════════════════════════════════════════════════════════════
function renderSettings(){
if(!userData)return;
const setText=(id,val)=>{const el=document.getElementById(id);if(el)el.textContent=val};
setText('settEmail',userData.email||'—');
setText('settName',userData.displayName||'—');
setText('settJoined',userData.metadata?.creationTime?formatDate(userData.metadata.creationTime):'—');
setText('settMaxLive',myProfiles.filter(p=>p.type==='live').length+' of 5 used');

const liveProfile=myProfiles.find(p=>p.type==='live');
const testnetProfile=myProfiles.find(p=>p.type==='testnet');

const syncParts=[];
if(liveProfile)syncParts.push('Live profile synced');
if(testnetProfile)syncParts.push('Testnet profile synced');
setText('extensionSyncStatus',syncParts.length?syncParts.join(' | '):'No API profile synced yet. Add profiles from the Chrome extension.')}

// ═══════════════════════════════════════════════════════════════════════════
// FEEDBACK / SUPPORT TICKETS
// ═══════════════════════════════════════════════════════════════════════════
let currentViewingTicket=null;

function showNewTicketForm(){document.getElementById('newTicketForm').classList.remove('hidden')}
function hideNewTicketForm(){document.getElementById('newTicketForm').classList.add('hidden');document.getElementById('fbSubject').value='';document.getElementById('fbMessage').value=''}

function copyEmail(){
const email=document.getElementById('supportEmail').textContent;
navigator.clipboard.writeText(email).then(()=>showToast('Email copied!','success')).catch(()=>showToast('Failed to copy','error'))}

async function submitFeedback(){
const btn=document.getElementById('fbSubmitBtn');btn.disabled=true;btn.textContent='Submitting…';
const type=document.getElementById('fbType').value;
const subject=document.getElementById('fbSubject').value;
const message=document.getElementById('fbMessage').value;
if(!message.trim()){showToast('Please enter a message','warning');btn.disabled=false;btn.textContent='Submit Ticket';return}
try{
await apiCall('POST','/feedback',{type,subject,message,source:'dashboard'});
showToast('Ticket submitted successfully!','success');
hideNewTicketForm();
loadMyFeedback()}
catch(e){showToast(e.message,'error')}
finally{btn.disabled=false;btn.textContent='Submit Ticket'}}

async function loadMyFeedback(){
try{
const r=await apiCall('GET','/feedback');
const tickets=r.tickets||[];
const unread=r.unreadCount||0;
// Update main badge
const badge=document.getElementById('unreadTicketsBadge');
if(unread>0){badge.textContent=`${unread} unread`;badge.style.display='inline-flex'}else{badge.style.display='none'}
// Update nav badge
const navBadge=document.getElementById('supportUnreadNav');
if(navBadge){if(unread>0){navBadge.textContent=unread;navBadge.style.display='inline-flex'}else{navBadge.style.display='none'}}
const c=document.getElementById('myFeedbackList');
if(!tickets.length){c.innerHTML='<div class="empty-state"><p>No support tickets yet. Click "+ New Ticket" to submit one.</p></div>';return}
c.innerHTML=tickets.map(t=>`<div class="ticket-item${t.userUnread?' unread':''}" onclick="viewTicket('${t.id}')">
<div class="ticket-item-main">
<div class="ticket-item-subject">${t.userUnread?'<span class="unread-dot"></span>':''}${esc(t.subject)}</div>
<div class="ticket-item-preview">${esc(t.message.slice(0,80))}${t.message.length>80?'...':''}</div>
</div>
<div class="ticket-item-meta">
<span class="badge ${getTypeBadgeClass(t.type)}">${getTypeLabel(t.type)}</span>
<span class="badge ${getStatusBadgeClass(t.status)}">${t.status}</span>
<span class="text-xs text-muted">${formatDateTime(t.updatedAt||t.createdAt)}</span>
</div>
</div>`).join('')}
catch(e){console.error('Load tickets error:',e);document.getElementById('myFeedbackList').innerHTML=`<div class="empty-state"><p class="text-danger">Failed to load tickets</p><p class="text-xs text-muted mt-1">${esc(e.message||'Unknown error')}</p><button class="btn btn-ghost btn-sm mt-2" onclick="loadMyFeedback()">↻ Retry</button></div>`}}

function getTypeBadgeClass(type){
const m={support:'badge-primary',bug:'badge-danger',feature:'badge-warning',billing:'badge-success',feedback:'badge-muted'};
return m[type]||'badge-muted'}

function getTypeLabel(type){
const m={support:'💬 Support',bug:'🐛 Bug',feature:'💡 Feature',billing:'💳 Billing',feedback:'📝 Feedback'};
return m[type]||type}

function getStatusBadgeClass(status){
const m={open:'badge-warning','in-progress':'badge-primary',resolved:'badge-success',closed:'badge-muted'};
return m[status]||'badge-muted'}

async function viewTicket(id){
try{
const r=await apiCall('GET',`/feedback?id=${id}`);
const t=r.ticket;
if(!t)return showToast('Ticket not found','error');
currentViewingTicket=t;
document.getElementById('ticketViewerSubject').textContent=t.subject;
document.getElementById('ticketViewerType').textContent=getTypeLabel(t.type);
document.getElementById('ticketViewerType').className='badge '+getTypeBadgeClass(t.type);
document.getElementById('ticketViewerStatus').textContent=t.status;
document.getElementById('ticketViewerStatus').className='badge '+getStatusBadgeClass(t.status);
document.getElementById('ticketViewerDate').textContent=`Created: ${formatDateTime(t.createdAt)}`;
// Build conversation
const conv=document.getElementById('ticketConversation');
let html=`<div class="ticket-message user-message">
<div class="ticket-message-header"><strong>You</strong><span class="text-xs text-muted">${formatDateTime(t.createdAt)}</span></div>
<div class="ticket-message-body">${esc(t.message)}</div>
</div>`;
(t.replies||[]).forEach(r=>{
const isAdmin=r.from==='admin';
html+=`<div class="ticket-message ${isAdmin?'admin-message':'user-message'}">
<div class="ticket-message-header"><strong>${isAdmin?'Support Team':'You'}</strong><span class="text-xs text-muted">${formatDateTime(r.createdAt)}</span></div>
<div class="ticket-message-body">${esc(r.message)}</div>
</div>`});
conv.innerHTML=html;
conv.scrollTop=conv.scrollHeight;
// Show/hide reply based on status
const replyBox=document.getElementById('ticketReplyBox');
if(t.status==='closed'){replyBox.innerHTML='<div class="text-center text-muted text-sm">This ticket is closed</div>'}
else{replyBox.innerHTML=`<textarea class="form-control" id="ticketReplyInput" rows="2" placeholder="Type your reply..."></textarea><button class="btn btn-primary btn-sm" onclick="sendTicketReply()" id="ticketReplyBtn">Send Reply</button>`}
openModal('ticketViewerModal');
// Refresh list to clear unread
loadMyFeedback()}catch(e){showToast(e.message,'error')}}

async function sendTicketReply(){
if(!currentViewingTicket)return;
const input=document.getElementById('ticketReplyInput');
const btn=document.getElementById('ticketReplyBtn');
const reply=input.value.trim();
if(!reply){showToast('Enter a message','warning');return}
btn.disabled=true;btn.textContent='Sending…';
try{
await apiCall('POST','/feedback',{id:currentViewingTicket.id,reply});
showToast('Reply sent!','success');
viewTicket(currentViewingTicket.id)}
catch(e){showToast(e.message,'error');btn.disabled=false;btn.textContent='Send Reply'}}

// Load tickets when section opened
document.querySelector('[data-section="feedback"]')?.addEventListener('click',()=>{loadMyFeedback()});

// ═══════════════════════════════════════════════════════════════════════════
// MODALS
// ═══════════════════════════════════════════════════════════════════════════
function openModal(id){document.getElementById(id).classList.remove('hidden')}
function closeModal(id){document.getElementById(id).classList.add('hidden')}
document.querySelectorAll('.modal-overlay').forEach(m=>{m.addEventListener('click',e=>{if(e.target===m)m.classList.add('hidden')})});

// Live subscription sync. Re-verify when the tab becomes visible again or
// gets focus, and on explicit post-payment messages from hosted pages.
let __syncInFlight = false;
let __lastSubscriptionSyncAt = 0;
async function refreshSubscriptionAndProfiles(reason){
  if (__syncInFlight) return;
  const now = Date.now();
  if (now - __lastSubscriptionSyncAt < 1500) return;
  __syncInFlight = true;
  try {
    const profR = await apiCall('GET', '/profiles');
    const subR = await apiCall('POST', '/verify-subscription', {});
    myProfiles = profR.profiles || [];
    const pc = document.getElementById('profileCount');
    if (pc) pc.textContent = myProfiles.length;
    renderProfiles();
    renderOverview(subR);
    renderSubInfoFallback(subR);
    renderSettings();
    loadBillingInfo();
    __lastSubscriptionSyncAt = Date.now();
    if (reason === 'payment') {
      try { showToast('Subscription updated', 'success'); } catch(_) {}
    }
  } catch (e) {
    console.warn('[dashboard] resync failed:', e && e.message);
  } finally {
    __syncInFlight = false;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshSubscriptionAndProfiles('visibility');
  }
});

window.addEventListener('focus', () => {
  refreshSubscriptionAndProfiles('focus');
});

window.addEventListener('message', (ev) => {
  if (ev.origin !== window.location.origin) return;
  const data = ev.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'BTEP_SUBSCRIPTION_UPDATED' || data.type === 'BTEP_PORTAL_RETURN') {
    refreshSubscriptionAndProfiles('payment');
  }
});