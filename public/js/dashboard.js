/* ═══════════════════════════════════════════════════════════════════════════
   BTEP User Dashboard — dashboard.js
   ═══════════════════════════════════════════════════════════════════════════ */
let myProfiles=[], myTrades=[], myFeedback=[], userData=null;
let tradeMode='paper'; // paper | live

// ── Init ─────────────────────────────────────────────────────────────────────
(async()=>{try{await initFirebase();const u=await requireAuth();userData=u;
document.getElementById('userName').textContent=u.displayName||u.email.split('@')[0];
document.getElementById('userAvatar').textContent=avatarInitials(u.displayName,u.email);
initNav();await loadAll();document.getElementById('pageLoader').style.display='none'}catch(e){document.getElementById('pageLoader').innerHTML=`<div class="empty-state"><p style="color:var(--danger)">${esc(e.message)}</p><a href="/login.html" class="btn btn-primary btn-sm mt-2">Login</a></div>`}})();

function initNav(){document.querySelectorAll('.nav-item[data-section]').forEach(n=>{n.addEventListener('click',()=>{document.querySelectorAll('.nav-item').forEach(x=>x.classList.remove('active'));n.classList.add('active');const s=n.dataset.section;document.querySelectorAll('.section').forEach(x=>x.classList.remove('active'));const el=document.getElementById('section-'+s);if(el)el.classList.add('active');document.getElementById('topbarTitle').textContent=n.textContent.trim()})})}

async function loadAll(){
try{
const[profR,subR]=await Promise.all([apiCall('GET','/profiles'),apiCall('POST','/verify-subscription',{})]);
myProfiles=profR.profiles||[];
document.getElementById('profileCount').textContent=myProfiles.length;
renderProfiles();renderOverview(subR);renderSubInfo(subR);renderSettings();
// Load trades
await loadMyTrades();
}catch(e){showToast(e.message,'error')}}

function setTradeMode(mode){
tradeMode=mode;
document.getElementById('paperBtn').classList.toggle('active',mode==='paper');
document.getElementById('liveBtn').classList.toggle('active',mode==='live');
const badge=document.getElementById('topbarModeBadge');
if(badge){badge.textContent=mode==='live'?'LIVE MODE':'PAPER MODE';badge.className='topbar-mode-badge '+(mode==='live'?'live':'paper')}
showToast(`Switched to ${mode==='live'?'Live':'Paper'} mode`,mode==='live'?'warning':'info')}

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
if(!myProfiles.length){c.innerHTML='<div class="empty-state"><p>No API profiles yet. Add one to get started!</p></div>';return}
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
<button class="btn btn-ghost btn-sm" onclick="toggleProfile('${p.id}',${!p.enabled})">${p.enabled?'Disable':'Enable'}</button>
<button class="btn btn-ghost btn-sm" onclick="editProfile('${p.id}')">✎ Edit</button>
<button class="btn btn-ghost btn-sm text-danger" onclick="deleteProfile('${p.id}')">🗑</button>
</div>
</div>`).join('');
const max=5;const live=myProfiles.filter(p=>p.type==='live').length;
document.getElementById('profileLimitInfo').textContent=`${myProfiles.length}/${max} profiles · ${live} live accounts`}

function openProfileModal(id){
document.getElementById('profileModalTitle').textContent=id?'Edit Profile':'Add API Profile';
document.getElementById('profileModalId').value=id||'';
if(id){const p=myProfiles.find(x=>x.id===id);if(p){document.getElementById('profName').value=p.name;document.getElementById('profType').value=p.type;document.getElementById('profApiKey').value='';document.getElementById('profSecretKey').value='';document.getElementById('profApiKey').placeholder=p.apiKeyMasked||'Enter new key';}
}else{['profName','profApiKey','profSecretKey'].forEach(x=>document.getElementById(x).value='');document.getElementById('profType').value='testnet'}
document.getElementById('profileModalAlert').style.display='none';
openModal('profileModal')}

function editProfile(id){openProfileModal(id)}

async function saveProfile(){
const btn=document.getElementById('saveProfileBtn');btn.disabled=true;btn.textContent='Saving…';
const id=document.getElementById('profileModalId').value;
const body={name:document.getElementById('profName').value,type:document.getElementById('profType').value};
const ak=document.getElementById('profApiKey').value;if(ak)body.apiKey=ak;
const sk=document.getElementById('profSecretKey').value;if(sk)body.secretKey=sk;
if(id)body.id=id;
try{await apiCall('POST','/profiles',body);showToast(id?'Profile updated':'Profile created','success');closeModal('profileModal');await refreshProfiles()}catch(e){const a=document.getElementById('profileModalAlert');a.textContent=e.message;a.className='alert alert-danger';a.style.display='block'}finally{btn.disabled=false;btn.textContent='Save'}}

async function toggleProfile(id,enabled){
try{await apiCall('PATCH','/profiles',{id,enabled});showToast(`Profile ${enabled?'enabled':'disabled'}`,'success');await refreshProfiles()}catch(e){showToast(e.message,'error')}}

async function deleteProfile(id){
if(!confirm('Delete this profile? API keys will be permanently removed.'))return;
try{await apiCall('DELETE',`/profiles?id=${id}`);showToast('Profile deleted','success');await refreshProfiles()}catch(e){showToast(e.message,'error')}}

async function refreshProfiles(){
try{const r=await apiCall('GET','/profiles');myProfiles=r.profiles||[];document.getElementById('profileCount').textContent=myProfiles.length;renderProfiles()}catch(e){showToast(e.message,'error')}}

// ═══════════════════════════════════════════════════════════════════════════
// TRADES - Binance Live Data Viewer
// ═══════════════════════════════════════════════════════════════════════════
let selectedTradeProfile=null;
let selectedTradeMarket='spot';
let selectedTradeAction='orders';

function renderTradesProfileGrid(){
const c=document.getElementById('tradesProfileGrid');
if(!myProfiles.length){
c.innerHTML='<div class="empty-state"><p>No API profiles configured. Go to API Profiles to add one.</p></div>';
return}
c.innerHTML=myProfiles.map(p=>`<div class="trades-profile-card">
<div class="trades-profile-card-head">
<div class="trades-profile-avatar ${p.type}">${p.type==='live'?'L':'T'}</div>
<div class="trades-profile-info">
<div class="trades-profile-name">${esc(p.name)}</div>
<div class="trades-profile-type">${p.type==='live'?'Live Trading':'Testnet (Paper)'}</div>
</div>
<span class="badge ${p.enabled?'badge-success':'badge-muted'}">${p.enabled?'Active':'Off'}</span>
</div>
<div class="trades-profile-api">API: ${esc(p.apiKeyMasked||'Not configured')}</div>
<button class="btn btn-primary trades-profile-btn" onclick="openTradesViewer('${p.id}')">
<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>
View Trade History
</button>
</div>`).join('')}

function openTradesViewer(profileId){
const profile=myProfiles.find(p=>p.id===profileId);
if(!profile){showToast('Profile not found','error');return}
selectedTradeProfile=profile;
selectedSymbol='';
document.getElementById('tradeSymbolFilter').value='';
// Update viewer header
document.getElementById('viewerProfileName').textContent=profile.name;
document.getElementById('viewerProfileType').textContent=profile.type==='live'?'Live Trading':'Testnet (Paper)';
document.getElementById('viewerAvatar').textContent=profile.type==='live'?'L':'T';
document.getElementById('viewerAvatar').style.background=profile.type==='live'?'linear-gradient(135deg,var(--danger),#c53030)':'linear-gradient(135deg,var(--primary),#4a7090)';
// Show viewer, update UI
document.getElementById('tradesProfileGrid').classList.add('hidden');
document.getElementById('tradesViewer').classList.remove('hidden');
// Reset to defaults
selectTradeMarket('spot');
selectTradeAction('orders');
document.getElementById('tradesResults').innerHTML='<div class="empty-state"><p>Select a symbol and click Fetch Data</p></div>';
document.getElementById('tradesWhitelistWarning').classList.add('hidden');
// Pre-fetch symbols
fetchSymbols()}

function closeTradesViewer(){
selectedTradeProfile=null;
selectedSymbol='';
document.getElementById('tradeSymbolFilter').value='';
document.getElementById('tradesViewer').classList.add('hidden');
document.getElementById('tradesProfileGrid').classList.remove('hidden')}

function selectTradeMarket(market){
selectedTradeMarket=market;
selectedSymbol='';
document.getElementById('tradeSymbolFilter').value='';
document.querySelectorAll('.trades-market-tab').forEach(t=>{
t.classList.toggle('active',t.dataset.market===market)});
// Positions only for futures
const posTab=document.querySelector('[data-action="positions"]');
if(market==='spot'){
if(selectedTradeAction==='positions')selectTradeAction('orders');
posTab.style.display='none'}else{posTab.style.display=''}
document.getElementById('tradesResults').innerHTML='<div class="empty-state"><p>Select a symbol and click Fetch Data</p></div>';
// Pre-fetch symbols for new market
fetchSymbols(true)}

function selectTradeAction(action){
selectedTradeAction=action;
document.querySelectorAll('.trades-action-tab').forEach(t=>{
t.classList.toggle('active',t.dataset.action===action)});
// Show/hide symbol filter based on action
const symbolInput=document.getElementById('tradeSymbolFilter');
if(action==='orders'||action==='positions'){
symbolInput.placeholder='Search symbol (optional)'}
else{
symbolInput.placeholder='Search symbol (required)'}
// Auto-fetch if we already have a symbol selected
if(selectedSymbol){
fetchBinanceData()}
else{
document.getElementById('tradesResults').innerHTML='<div class="empty-state"><p>'+
(action==='positions'?'Click Fetch Data to view positions':'Select a symbol to view data')+'</p></div>'}}

async function fetchBinanceData(){
if(!selectedTradeProfile){showToast('No profile selected','error');return}
const symbol=selectedSymbol||(document.getElementById('tradeSymbolFilter').value||'').trim().toUpperCase();
// Validate symbol requirement
if((selectedTradeAction==='trades'||selectedTradeAction==='allOrders')&&!symbol){
showToast('Please select a symbol first','warning');
document.getElementById('tradeSymbolFilter').focus();
return}
const resultsEl=document.getElementById('tradesResults');
const warningEl=document.getElementById('tradesWhitelistWarning');
resultsEl.innerHTML='<div class="empty-state"><div class="spinner"></div><p class="text-sm text-muted mt-2">Connecting to Binance...</p></div>';
warningEl.classList.add('hidden');
try{
const r=await apiCall('POST','/binance-history',{
profileId:selectedTradeProfile.id,
market:selectedTradeMarket,
action:selectedTradeAction,
symbol:symbol||undefined,
limit:100});
if(!r.success){
if(r.ipWhitelistRequired){
warningEl.classList.remove('hidden');
document.getElementById('whitelistMessage').textContent=r.error.replace('IP_WHITELIST_ERROR:','').trim();
resultsEl.innerHTML='<div class="empty-state"><p class="text-danger">IP whitelist error. See warning above.</p></div>';
return}
// Show Binance error clearly
resultsEl.innerHTML=`<div class="empty-state"><div class="alert alert-danger" style="text-align:left;max-width:400px">
<strong>Binance Error</strong>
<p class="text-sm mt-1">${esc(r.error)}</p>
</div></div>`;
return}
renderBinanceResults(r.data,r.action)}
catch(e){
resultsEl.innerHTML=`<div class="empty-state"><div class="alert alert-danger" style="text-align:left;max-width:400px">
<strong>Connection Error</strong>
<p class="text-sm mt-1">${esc(e.message)}</p>
</div></div>`}}

function renderBinanceResults(data,action){
const c=document.getElementById('tradesResults');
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

// Legacy function - now renders profile cards instead
async function loadMyTrades(){renderTradesProfileGrid()}
function renderMyTrades(){renderTradesProfileGrid()}

// Symbol Search & Autocomplete
// ═══════════════════════════════════════════════════════════════════════════
let symbolsCache={};
let symbolsLoading=false;
let symbolsLoadPromise=null;
let searchDebounceTimer=null;
let selectedSymbol='';

async function fetchSymbols(force=false){
if(!selectedTradeProfile)return[];
const cacheKey=`${selectedTradeProfile.id}_${selectedTradeMarket}`;
if(!force&&symbolsCache[cacheKey]&&symbolsCache[cacheKey].length)return symbolsCache[cacheKey];
// If already loading, wait for the existing promise
if(symbolsLoading&&symbolsLoadPromise)return symbolsLoadPromise;
symbolsLoading=true;
const loadingEl=document.getElementById('symbolDropdownLoading');
const listEl=document.getElementById('symbolDropdownList');
if(loadingEl)loadingEl.classList.remove('hidden');
if(listEl)listEl.innerHTML='';
symbolsLoadPromise=(async()=>{
try{
const r=await apiCall('POST','/binance-history',{
profileId:selectedTradeProfile.id,
market:selectedTradeMarket,
action:'symbols'});
symbolsLoading=false;
symbolsLoadPromise=null;
if(loadingEl)loadingEl.classList.add('hidden');
if(!r.success){
if(listEl)listEl.innerHTML=`<div class="symbol-dropdown-empty text-danger">${esc(r.error)}</div>`;
return[]}
symbolsCache[cacheKey]=r.data||[];
console.log('Fetched',symbolsCache[cacheKey].length,'symbols for',cacheKey);
return symbolsCache[cacheKey]}
catch(e){
symbolsLoading=false;
symbolsLoadPromise=null;
if(loadingEl)loadingEl.classList.add('hidden');
if(listEl)listEl.innerHTML=`<div class="symbol-dropdown-empty text-danger">${esc(e.message)}</div>`;
return[]}})();
return symbolsLoadPromise}

function searchSymbols(query){
clearTimeout(searchDebounceTimer);
searchDebounceTimer=setTimeout(async()=>{
const dropdown=document.getElementById('symbolDropdown');
const listEl=document.getElementById('symbolDropdownList');
dropdown.classList.remove('hidden');
const symbols=await fetchSymbols();
// If no symbols loaded (error already shown by fetchSymbols), exit
if(!symbols||!symbols.length){
// Don't overwrite error message if already shown
if(listEl&&!listEl.innerHTML.includes('text-danger')){
listEl.innerHTML='<div class="symbol-dropdown-empty">Failed to load symbols</div>'}
return}
const q=query.toUpperCase().trim();
let filtered=symbols;
if(q){
// Prioritize exact matches and prefix matches
const exact=symbols.filter(s=>s.symbol===q);
const prefix=symbols.filter(s=>s.symbol.startsWith(q)&&s.symbol!==q);
const contains=symbols.filter(s=>s.symbol.includes(q)&&!s.symbol.startsWith(q));
filtered=[...exact,...prefix,...contains].slice(0,15)}
else{
// Show popular pairs when no query
const popular=['BTCUSDT','ETHUSDT','BNBUSDT','SOLUSDT','XRPUSDT','DOGEUSDT','ADAUSDT','AVAXUSDT','DOTUSDT','LINKUSDT'];
filtered=symbols.filter(s=>popular.includes(s.symbol)).slice(0,10);
if(!filtered.length)filtered=symbols.slice(0,10)}
if(!filtered.length){
listEl.innerHTML='<div class="symbol-dropdown-empty">No matching symbols for "'+esc(q)+'"</div>';
return}
listEl.innerHTML=filtered.map(s=>`<div class="symbol-dropdown-item${selectedSymbol===s.symbol?' selected':''}" onclick="selectSymbol('${s.symbol}')">
<span class="symbol-name">${s.symbol}</span>
<span class="symbol-pair">${s.baseAsset}/${s.quoteAsset}</span>
</div>`).join('')},150)}

function selectSymbol(symbol){
selectedSymbol=symbol;
document.getElementById('tradeSymbolFilter').value=symbol;
hideSymbolDropdown();
// Auto-fetch data after selecting symbol
fetchBinanceData()}

function showSymbolDropdown(){
const dropdown=document.getElementById('symbolDropdown');
dropdown.classList.remove('hidden');
searchSymbols(document.getElementById('tradeSymbolFilter').value||'')}

function hideSymbolDropdown(){
const dropdown=document.getElementById('symbolDropdown');
dropdown.classList.add('hidden')}

// Hide dropdown when clicking outside
document.addEventListener('click',e=>{
const container=document.querySelector('.symbol-search-container');
if(container&&!container.contains(e.target)){
hideSymbolDropdown()}});

function handleSymbolKeydown(e){
if(e.key==='Escape'){
hideSymbolDropdown();
e.target.blur()}
else if(e.key==='Enter'){
e.preventDefault();
// Select first item in dropdown if available
const firstItem=document.querySelector('.symbol-dropdown-item');
if(firstItem){
const symbol=firstItem.querySelector('.symbol-name').textContent;
selectSymbol(symbol)}
else{
// No dropdown, just fetch with current value
selectedSymbol=e.target.value.toUpperCase();
fetchBinanceData()}}}

// ═══════════════════════════════════════════════════════════════════════════
// SUBSCRIPTION & BILLING
// ═══════════════════════════════════════════════════════════════════════════
let billingData=null;

async function loadBillingInfo(){
  try{
    const r=await apiCall('GET','/billing');
    billingData=r;
    renderBillingDashboard();
  }catch(e){
    console.error('Load billing error:',e);
    // Fallback to old subscription rendering
    renderSubInfoFallback(subData);
  }
}

function renderBillingDashboard(){
  if(!billingData)return;
  
  const sub=billingData.subscription||{};
  const plans=billingData.availablePlans||[];
  const history=billingData.billingHistory||[];
  const invoices=billingData.invoices||[];
  
  // Current plan name
  const planName=sub.plan?(sub.plan.charAt(0).toUpperCase()+sub.plan.slice(1)):'Free';
  document.getElementById('billingPlanName').textContent=planName+' Plan';
  
  // Status badge
  const badge=document.getElementById('billingStatusBadge');
  badge.textContent=sub.status||'none';
  badge.className='billing-status-badge '+(sub.status||'none');
  
  // Renewal info
  const renewalInfo=document.getElementById('billingRenewalInfo');
  const isActive=['active','trialing'].includes(sub.status);
  if(isActive&&sub.currentPeriodEnd){
    renewalInfo.style.display='flex';
    document.getElementById('billingNextDate').textContent=formatDate(sub.currentPeriodEnd);
    document.getElementById('billingDaysLeft').textContent=(sub.daysUntilRenewal||0)+' days';
    const plan=plans.find(p=>p.id===sub.plan);
    document.getElementById('billingMonthlyCost').textContent=plan?'$'+plan.price:'—';
  }else{
    renewalInfo.style.display='none';
  }
  
  // Status message
  const statusMsg=document.getElementById('billingStatusMessage');
  if(billingData.statusMessage){
    statusMsg.innerHTML=`<div class="alert alert-${billingData.statusType||'info'}">${billingData.statusMessage}</div>`;
  }else{
    statusMsg.innerHTML='';
  }
  
  // Actions
  const actions=document.getElementById('billingActions');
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
  
  // Available plans
  renderAvailablePlans(plans,sub);
  
  // Billing history
  renderBillingHistory(history,invoices);
  
  // Enable live mode if subscribed
  if(isActive)document.getElementById('liveBtn').style.opacity='1';
  else document.getElementById('liveBtn').style.opacity='.5';
}

function renderAvailablePlans(plans,currentSub){
  const grid=document.getElementById('billingPlansGrid');
  if(!plans.length){
    grid.innerHTML='<div class="empty-state"><p class="text-sm text-muted">No plans available</p></div>';
    return;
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
  
  // Merge history and invoices
  const items=[];
  
  // Add invoices
  invoices.forEach(inv=>{
    items.push({
      date:inv.created?new Date(inv.created*1000):null,
      type:'invoice',
      description:`Invoice ${inv.number||inv.id}`,
      amount:inv.amount_paid?'$'+(inv.amount_paid/100).toFixed(2):null,
      status:inv.status
    });
  });
  
  // Add history events
  history.forEach(h=>{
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

async function subscribe(plan){
  try{
    showToast('Redirecting to checkout…','info');
    const r=await apiCall('POST','/billing',{action:'create-checkout',planId:plan});
    if(r.checkoutUrl)window.location.href=r.checkoutUrl;
    else if(r.url)window.location.href=r.url;
    else showToast('Could not create checkout session','error');
  }catch(e){showToast(e.message,'error')}
}

async function openPortal(){
  try{
    const r=await apiCall('POST','/billing',{action:'create-portal'});
    if(r.portalUrl)window.location.href=r.portalUrl;
    else showToast('Could not open billing portal','error');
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
  const dashboard=document.getElementById('billingCurrentPlan');
  const active=['active','trialing'].includes(sub.status);
  document.getElementById('billingPlanName').textContent=(sub.plan?(sub.plan.charAt(0).toUpperCase()+sub.plan.slice(1)):'Free')+' Plan';
  const badge=document.getElementById('billingStatusBadge');
  badge.textContent=sub.status||'none';
  badge.className='billing-status-badge '+(sub.status||'none');
  if(active)document.getElementById('liveBtn').style.opacity='1';
}

// Load billing info when subscription section is shown
document.addEventListener('DOMContentLoaded',()=>{
  setTimeout(()=>{
    const subNav=document.querySelector('[data-section="subscription"]');
    if(subNav){
      subNav.addEventListener('click',()=>{
        if(!billingData)loadBillingInfo();
      });
    }
    // Also load on initial if subscription section
    loadBillingInfo();
  },500);
});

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

const liveKey=document.getElementById('settingsLiveKey');
const liveSecret=document.getElementById('settingsLiveSecret');
const testKey=document.getElementById('settingsTestnetKey');
const testSecret=document.getElementById('settingsTestnetSecret');

if(liveKey){liveKey.placeholder=liveProfile?.apiKeyMasked||'Enter Key';liveKey.value=''}
if(liveSecret){liveSecret.placeholder=liveProfile?.hasSecretKey?'************':'Enter Secret';liveSecret.value=''}
if(testKey){testKey.placeholder=testnetProfile?.apiKeyMasked||'Enter Key';testKey.value=''}
if(testSecret){testSecret.placeholder=testnetProfile?.hasSecretKey?'************':'Enter Secret';testSecret.value=''}

const syncParts=[];
if(liveProfile)syncParts.push('Live profile synced');
if(testnetProfile)syncParts.push('Testnet profile synced');
setText('extensionSyncStatus',syncParts.length?syncParts.join(' | '):'No API profile synced yet');
setText('settingsLiveStatus',liveProfile?'Saved profile available. Enter keys to re-test connection.':'No saved live profile yet');
setText('settingsTestnetStatus',testnetProfile?'Saved profile available. Enter keys to re-test connection.':'No saved testnet profile yet')}

function openProfileModalByType(type){
const existing=myProfiles.find(p=>p.type===type);
if(existing){openProfileModal(existing.id);return}
openProfileModal();
const typeEl=document.getElementById('profType');
const nameEl=document.getElementById('profName');
if(typeEl)typeEl.value=type;
if(nameEl&&!nameEl.value.trim())nameEl.value=type==='live'?'Binance Live':'Binance Testnet';
}

async function testSettingsConnection(type){
const isLive=type==='live';
const keyEl=document.getElementById(isLive?'settingsLiveKey':'settingsTestnetKey');
const secretEl=document.getElementById(isLive?'settingsLiveSecret':'settingsTestnetSecret');
const btn=document.getElementById(isLive?'testLiveBtn':'testTestnetBtn');
const statusEl=document.getElementById(isLive?'settingsLiveStatus':'settingsTestnetStatus');
const apiKey=(keyEl?.value||'').trim();
const secretKey=(secretEl?.value||'').trim();

if(!apiKey||!secretKey){
showToast('Enter API Key and Secret to test connection','warning');
if(statusEl){statusEl.textContent='Please enter both API key and secret key.';statusEl.style.color='var(--warning)'}
return;
}

if(btn){btn.disabled=true;btn.textContent='TESTING...'}
if(statusEl){statusEl.textContent='Testing connection with Binance...';statusEl.style.color='var(--text-muted)'}

try{
const r=await apiCall('POST','/test-connection',{apiKey,secretKey,type});
if(r.success){
showToast(`${type==='live'?'Live':'Testnet'} connection successful`,'success');
if(statusEl){statusEl.textContent='Connected successfully. Credentials verified.';statusEl.style.color='var(--success)'}
}else{
showToast(r.error||'Connection failed','error');
if(statusEl){statusEl.textContent=r.error||'Connection failed';statusEl.style.color='var(--danger)'}
}
}catch(e){
showToast(e.message,'error');
if(statusEl){statusEl.textContent=e.message;statusEl.style.color='var(--danger)'}
}finally{
if(btn){btn.disabled=false;btn.textContent='TEST & CONNECT'}
}
}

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
catch(e){document.getElementById('myFeedbackList').innerHTML='<div class="empty-state"><p class="text-danger">Failed to load tickets</p></div>'}}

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
