/**
 * Dashboard page logic
 * Handles overview, profiles, subscription, Binance markets, settings
 */

let currentUser   = null;
let userData      = null;
let profilesData  = [];
let subData       = null;
let tickerInterval = null;

const BINANCE_TICKERS = ['BTCUSDT','ETHUSDT','BNBUSDT','SOLUSDT','XRPUSDT','ADAUSDT','DOGEUSDT','AVAXUSDT'];

// ── INIT ──────────────────────────────────────────────────────────────────────

(async () => {
  try {
    await initFirebase();
    currentUser = await requireAuth('/login.html');
    await loadDashboard();
  } catch (err) {
    console.error('Dashboard init error:', err);
    showToast(err.message || 'Failed to load dashboard', 'error');
    document.getElementById('pageLoader').classList.add('hidden');
  }
})();

async function loadDashboard() {
  // Populate sidebar + topbar immediately
  updateUserUI(currentUser);

  // Load data in parallel
  const [subResult, profileResult] = await Promise.allSettled([
    loadSubscription(),
    loadProfiles()
  ]);

  renderOverview();
  document.getElementById('pageLoader').classList.add('hidden');

  // Nav
  initNav();

  // Admin link
  const tokenResult = await currentUser.getIdTokenResult();
  if (tokenResult.claims.admin) {
    addAdminNavLink();
  }
}

// ── UI HELPERS ────────────────────────────────────────────────────────────────

function updateUserUI(user) {
  const initials = avatarInitials(user.displayName, user.email);
  const name = user.displayName || user.email.split('@')[0];

  document.getElementById('sidebarAvatar').textContent = initials;
  document.getElementById('topbarAvatar').textContent  = initials;
  document.getElementById('sidebarName').textContent   = name;
  document.getElementById('greetName').textContent     = name;

  // Settings prefill
  document.getElementById('settingName').value  = user.displayName || '';
  document.getElementById('settingEmail').value = user.email || '';
}

function addAdminNavLink() {
  const nav = document.querySelector('.sidebar-nav');
  const label = document.createElement('div');
  label.className = 'nav-section-label';
  label.textContent = 'Admin';
  const item = document.createElement('a');
  item.href = '/admin.html';
  item.className = 'nav-item';
  item.innerHTML = `<svg class="nav-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> Admin Panel <span class="nav-badge" style="background:var(--danger)">Admin</span>`;
  nav.appendChild(label);
  nav.appendChild(item);
}

// ── NAV ───────────────────────────────────────────────────────────────────────

function initNav() {
  document.querySelectorAll('.nav-item[data-section]').forEach(item => {
    item.addEventListener('click', () => navigate(item.dataset.section));
  });
}

function navigate(sectionId) {
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));

  const section = document.getElementById(`section-${sectionId}`);
  if (section) section.classList.add('active');

  const navItem = document.querySelector(`.nav-item[data-section="${sectionId}"]`);
  if (navItem) navItem.classList.add('active');

  const titles = {
    overview: 'Overview', profiles: 'API Profiles', subscription: 'Subscription',
    binance: 'Binance Markets', settings: 'Settings'
  };
  document.getElementById('topbarTitle').textContent = titles[sectionId] || sectionId;

  // Lazy loads
  if (sectionId === 'binance') startBinanceTickers();
  else stopBinanceTickers();
}

// ── DATA LOADING ───────────────────────────────────────────────────────────────

async function loadSubscription() {
  try {
    const data = await apiCall('POST', '/verify-subscription', { userId: currentUser.uid });
    subData = data;

    const planText   = data.plan ? data.plan.charAt(0).toUpperCase() + data.plan.slice(1) : 'Free';
    const status     = data.status || 'none';

    document.getElementById('sidebarPlan').textContent    = `${planText} Plan`;
    document.getElementById('topbarPlan').innerHTML       = planBadge(data.plan, status);
    document.getElementById('statPlan').textContent       = planText;
    document.getElementById('statStatus').innerHTML       = statusBadge(status);
    document.getElementById('statLive').textContent       = data.maxLiveAccounts ?? 0;
    document.getElementById('statLiveLimit').textContent  = data.maxLiveAccounts ? `up to ${data.maxLiveAccounts}` : 'Upgrade to access';

    renderCurrentPlan(data);
    renderOverviewSub(data);
    return data;
  } catch (err) {
    console.warn('Subscription load error:', err);
  }
}

function renderCurrentPlan(data) {
  const el = document.getElementById('currentPlanInfo');
  const plan   = data?.plan || 'free';
  const status = data?.status || 'none';
  const isActive = ['active', 'trialing'].includes(status);
  const periodEnd = data?.currentPeriodEnd ? new Date(data.currentPeriodEnd).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : null;

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
      <div>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
          <span style="font-size:1.1rem;font-weight:700">${plan.charAt(0).toUpperCase()+plan.slice(1)} Plan</span>
          ${statusBadge(status)}
        </div>
        ${periodEnd ? `<div class="text-sm text-muted">Current period ends <strong style="color:var(--text-secondary)">${periodEnd}</strong></div>` : '<div class="text-sm text-muted">No active subscription</div>'}
        ${data?.cancelAtPeriodEnd ? `<div class="alert alert-warning mt-2" style="font-size:.8rem">⚠ Subscription cancels at period end</div>` : ''}
      </div>
      <div class="flex gap-2">
        ${isActive && plan !== 'premium' ? `<button class="btn btn-primary btn-sm" onclick="navigate('subscription')">Upgrade</button>` : ''}
        ${isActive ? `<button class="btn btn-secondary btn-sm" onclick="openBillingPortal()">Manage Billing</button>` : `<button class="btn btn-primary btn-sm" onclick="navigate('subscription')">Get Started</button>`}
      </div>
    </div>`;
}

function renderOverviewSub(data) {
  const plan   = data?.plan || 'free';
  const status = data?.status || 'none';
  const isActive = ['active', 'trialing'].includes(status);
  document.getElementById('overviewSub').innerHTML = `
    <div style="display:flex;flex-direction:column;gap:10px;font-size:.85rem">
      <div class="flex justify-between"><span class="text-muted">Plan</span><span class="fw-600">${plan.charAt(0).toUpperCase()+plan.slice(1)}</span></div>
      <div class="flex justify-between"><span class="text-muted">Status</span>${statusBadge(status)}</div>
      <div class="flex justify-between"><span class="text-muted">Live Accounts</span><span class="fw-600">${data?.maxLiveAccounts ?? 0}</span></div>
      <div class="flex justify-between"><span class="text-muted">Multi-account</span><span class="fw-600">${plan === 'premium' ? '✓ Enabled' : '✕ Not available'}</span></div>
    </div>
    ${!isActive ? `<button class="btn btn-primary btn-sm btn-full mt-3" onclick="navigate('subscription')">Upgrade Now →</button>` : ''}`;
}

async function loadProfiles() {
  try {
    const data = await apiCall('GET', '/profiles');
    profilesData = data.profiles || [];

    const count = profilesData.length;
    document.getElementById('profileCountBadge').textContent = count;
    document.getElementById('statProfiles').textContent = count;
    document.getElementById('profileCountText').textContent = count;

    const pct = Math.round((count / 5) * 100);
    document.getElementById('profileProgressBar').style.width = pct + '%';

    renderProfiles();
    renderOverviewProfiles();
    return profilesData;
  } catch (err) {
    console.warn('Profiles load error:', err);
    profilesData = [];
    renderProfiles();
  }
}

function renderProfiles() {
  const el = document.getElementById('profileList');
  if (!profilesData.length) {
    el.innerHTML = `<div class="empty-state"><div class="empty-icon">🔑</div><p>No API profiles yet.<br>Add one from the <strong>Chrome extension</strong>.</p></div>`;
    return;
  }

  el.innerHTML = profilesData.map(p => `
    <div class="profile-item">
      <div class="profile-item-info">
        <div class="profile-type-dot ${p.type}"></div>
        <div>
          <div class="profile-name">${esc(p.name)}</div>
          <div class="profile-meta">${p.type === 'testnet' ? '🟡 Testnet' : '🟢 Live'} · Added ${formatDate(p.createdAt)}</div>
        </div>
      </div>
      <div class="profile-actions">
        <span class="badge ${p.type === 'live' ? 'badge-success' : 'badge-warning'}">${p.type}</span>
        <button class="btn btn-danger btn-sm btn-icon" onclick="deleteProfile('${p.id}')" title="Delete">
          <svg width="13" height="13" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>
        </button>
      </div>
    </div>`).join('');
}

function renderOverviewProfiles() {
  const el = document.getElementById('overviewProfiles');
  if (!profilesData.length) {
    el.innerHTML = `<div class="empty-state"><div class="empty-icon">🔑</div><p>No profiles — add one from the extension</p></div>`;
    return;
  }

  el.innerHTML = profilesData.slice(0, 3).map(p => `
    <div class="profile-item" style="margin-bottom:8px">
      <div class="profile-item-info">
        <div class="profile-type-dot ${p.type}"></div>
        <div>
          <div class="profile-name" style="font-size:.82rem">${esc(p.name)}</div>
          <div class="profile-meta">${p.type === 'testnet' ? '🟡 Testnet' : '🟢 Live'}</div>
        </div>
      </div>
      <span class="badge ${p.type === 'live' ? 'badge-success' : 'badge-warning'}">${p.type}</span>
    </div>`).join('') + (profilesData.length > 3 ? `<p class="text-sm text-muted mt-2">+${profilesData.length - 3} more</p>` : '');
}

function renderOverview() {
  const user = currentUser;
  document.getElementById('statMemberSince').textContent = user.metadata?.creationTime
    ? new Date(user.metadata.creationTime).toLocaleDateString('en-US',{month:'short',year:'numeric'})
    : '—';
}

async function deleteProfile(id) {
  if (!confirm('Delete this profile from the server record?')) return;
  try {
    await apiCall('DELETE', `/profiles?id=${id}`);
    showToast('Profile deleted', 'success');
    loadProfiles();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ── SUBSCRIPTION ──────────────────────────────────────────────────────────────

async function subscribe(plan) {
  try {
    showToast('Opening checkout…', 'info');
    const data = await apiCall('POST', '/create-checkout-session', {
      plan: plan === 'pro' ? 'pro_monthly' : 'premium_monthly',
      successUrl: window.location.origin + '/dashboard.html?subscribed=1',
      cancelUrl: window.location.href
    });
    if (data.url) window.location.href = data.url;
    else if (data.demo) { showToast(`Demo: ${plan} subscription activated!`, 'success'); loadSubscription(); }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function openBillingPortal() {
  try {
    const data = await apiCall('POST', '/create-portal-session', {
      returnUrl: window.location.href
    });
    if (data.url) window.location.href = data.url;
    else showToast('Billing portal not available in demo mode', 'warning');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function cancelSubscription() {
  if (!confirm('Cancel your subscription? It will remain active until the end of the billing period.')) return;
  try {
    await apiCall('POST', '/cancel-subscription', {});
    showToast('Subscription cancelled', 'success');
    loadSubscription();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ── BINANCE TICKERS ───────────────────────────────────────────────────────────

async function loadTickers() {
  const grid = document.getElementById('tickerGrid');
  try {
    const promises = BINANCE_TICKERS.map(sym =>
      fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}`)
        .then(r => r.json())
        .catch(() => null)
    );
    const results = await Promise.all(promises);
    const valid = results.filter(Boolean);

    if (!valid.length) { grid.innerHTML = '<div class="empty-state"><p>Could not load prices. Check your internet connection.</p></div>'; return; }

    grid.innerHTML = valid.map(t => {
      const change = parseFloat(t.priceChangePercent);
      const price  = parseFloat(t.lastPrice);
      const cls    = change >= 0 ? 'up' : 'down';
      const sign   = change >= 0 ? '+' : '';
      const symbol = t.symbol.replace('USDT','');

      return `
        <div class="ticker-card">
          <div class="ticker-symbol">${symbol}<span style="font-size:.68rem;color:var(--text-muted)">/USDT</span></div>
          <div class="ticker-price">$${price.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:price >= 1 ? 2 : 6})}</div>
          <div class="ticker-change ${cls}">${sign}${change.toFixed(2)}%</div>
          <div class="text-sm text-muted">Vol: $${shortNum(parseFloat(t.quoteVolume))}</div>
        </div>`;
    }).join('');

    renderMarketSummary(valid);
  } catch (err) {
    grid.innerHTML = '<div class="empty-state"><p>Error loading market data.</p></div>';
  }
}

function renderMarketSummary(tickers) {
  const el = document.getElementById('marketSummary');
  const gainers = tickers.filter(t => parseFloat(t.priceChangePercent) >= 0).length;
  const losers  = tickers.length - gainers;
  const totalVol = tickers.reduce((s, t) => s + parseFloat(t.quoteVolume || 0), 0);

  el.innerHTML = `
    <div class="flex justify-between text-sm"><span class="text-muted">Gainers</span><span class="text-success fw-600">${gainers}</span></div>
    <div class="flex justify-between text-sm"><span class="text-muted">Losers</span><span class="text-danger fw-600">${losers}</span></div>
    <div class="flex justify-between text-sm"><span class="text-muted">Total 24h Volume</span><span class="fw-600">$${shortNum(totalVol)}</span></div>
    <div class="flex justify-between text-sm"><span class="text-muted">BTC Dominance</span><span class="fw-600" id="btcDominance">—</span></div>`;
}

function startBinanceTickers() {
  loadTickers();
  if (!tickerInterval) tickerInterval = setInterval(loadTickers, 10000);
}

function stopBinanceTickers() {
  if (tickerInterval) { clearInterval(tickerInterval); tickerInterval = null; }
}

// ── SETTINGS ──────────────────────────────────────────────────────────────────

async function saveProfile() {
  const name = document.getElementById('settingName').value.trim();
  if (!name) { showToast('Please enter a display name', 'error'); return; }
  try {
    await currentUser.updateProfile({ displayName: name });
    showToast('Profile updated!', 'success');
    updateUserUI(currentUser);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function changePassword() {
  const pwd  = document.getElementById('settingNewPwd').value;
  const conf = document.getElementById('settingConfirmPwd').value;
  const alert = document.getElementById('pwdAlert');

  if (pwd !== conf) { alert.className='alert alert-danger'; alert.textContent='Passwords do not match'; alert.style.display='flex'; return; }
  if (pwd.length < 8) { alert.className='alert alert-danger'; alert.textContent='Password must be 8+ characters'; alert.style.display='flex'; return; }

  try {
    await currentUser.updatePassword(pwd);
    alert.className='alert alert-success';
    alert.textContent='Password updated!';
    alert.style.display='flex';
    document.getElementById('settingNewPwd').value = '';
    document.getElementById('settingConfirmPwd').value = '';
  } catch (err) {
    alert.className='alert alert-danger';
    alert.textContent = firebaseAuthError(err.code) || err.message;
    alert.style.display='flex';
  }
}

async function saveBackendUrl() {
  const url = document.getElementById('settingBackendUrl').value.trim();
  if (!url) return;
  sessionStorage.removeItem('btep_web_firebase_config');
  showToast('Backend URL saved', 'success');
}

async function testBackend() {
  const el = document.getElementById('backendStatus');
  el.style.display = 'flex';
  el.className = 'alert alert-info';
  el.textContent = 'Testing connection…';
  try {
    const res = await fetch('/api');
    if (res.ok) {
      el.className = 'alert alert-success';
      el.textContent = '✓ Backend is reachable and running';
    } else {
      el.className = 'alert alert-danger';
      el.textContent = `Backend returned status ${res.status}`;
    }
  } catch (err) {
    el.className = 'alert alert-danger';
    el.textContent = '✕ Cannot reach backend. Is the server running?';
  }
}

function deleteAccount() {
  document.getElementById('deleteAccountModal').classList.remove('hidden');
}

async function confirmDeleteAccount() {
  const val = document.getElementById('deleteConfirmInput').value;
  if (val !== 'DELETE') { showToast('Type DELETE to confirm', 'error'); return; }
  try {
    await currentUser.delete();
    window.location.href = '/login.html';
  } catch (err) {
    showToast(firebaseAuthError(err.code) || err.message, 'error');
    if (err.code === 'auth/requires-recent-login') {
      showToast('Please sign out and sign back in, then try again', 'warning');
    }
  }
}

// ── URL PARAMS ────────────────────────────────────────────────────────────────

window.addEventListener('load', () => {
  const params = new URLSearchParams(window.location.search);
  if (params.get('subscribed') === '1') {
    showToast('🎉 Subscription activated! Welcome aboard.', 'success', 5000);
    window.history.replaceState({}, '', '/dashboard.html');
  }
});

// ── UTILS ────────────────────────────────────────────────────────────────────

function esc(s) {
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function shortNum(n) {
  if (n >= 1e9) return (n/1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n/1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n/1e3).toFixed(1) + 'K';
  return n.toFixed(0);
}
