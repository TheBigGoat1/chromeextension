/**
 * Main Popup Script
 * Handles UI interactions and coordinates all modules
 */

(function() {
  'use strict';

  // State
  let state = {
    isConnected: false,
    isMinimized: false,
    activeTab: 'trade',
    accountType: 'testnet',
    tradeConfig: null,
    subscription: null,
    user: null,
    profiles: [],          // All saved profiles (up to 5)
    activeProfileIds: [],   // Currently selected profile IDs for trading
    isPremium: false,
    planId: 'free',          // Resolved plan id: 'free' | 'pro' | 'premium'
    planRules: null,         // Current plan rules from PLAN_RULES
    copyAllocations: {},    // Per-account notional allocation % (profileId -> number)
    accountBalances: {},
    isRefreshingBalances: false,
    slideLocked: true,      // Whether quick actions position is locked
    slideOffset: 0,         // Current Y offset for quick actions
    isDragging: false,
    dragStartY: 0,
    dragStartOffset: 0,
    /** When true, show the Accounts-tab live disclaimer (only during a Live switch, not by default). */
    pendingAccountsLiveDisclaimer: false,
    /** When true, next Accounts tab activation opens Setup accordions + scroll (goToProfilesAndSetup). */
    pendingSetupAccordionOpen: false
  };

  /** Prior subscription snapshot for one deduplicated plan / cancel toast. */
  let btepLastSubSnapshotForToast = null;
  let btepLastSubscriptionToastText = '';
  let btepLastSubscriptionToastAt = 0;

  /** Minimized quick-action strip: must be locked before any trade or mass-cancel. */
  const MINIMIZED_SLIDE_LOCK_TOAST = 'Lock the quick-action bar before trading or canceling orders.';

  /** Suppress repeat toasts with the same text+type within this window (not only back-to-back). */
  const TOAST_DEDUPE_MS = 5000;
  const toastRecentByKey = new Map();

  // DOM Elements cache
  const elements = {};

  // ─── Plan helpers (thin wrappers around window.PLAN_RULES from app-config.js) ───
  function refreshPlanState() {
    if (typeof resolvePlanId === 'function') {
      state.planId = resolvePlanId(state.subscription);
    }
    if (typeof getPlanRules === 'function') {
      state.planRules = getPlanRules(state.subscription);
    }
    state.isPremium = state.subscription?.plan === 'premium' &&
                      ['active', 'trialing'].includes(state.subscription?.status);
  }
  function planFeature(featureKey) {
    if (typeof planAllows === 'function') {
      return planAllows(state.subscription, featureKey);
    }
    // Fallback — treat as free-tier if helpers are missing
    const freeFeatures = ['basicStopLoss', 'basicTakeProfit'];
    return freeFeatures.includes(featureKey);
  }
  function maxLive() {
    return state.planRules?.maxLiveAccounts ?? 0;
  }
  function maxPaper() {
    return state.planRules?.maxPaperAccounts ?? 5;
  }

  /** Compact toast line from a long inline error (full text stays in the form). */
  function shortToastText(msg, maxLen = 120) {
    const s = String(msg == null ? '' : msg).replace(/\s+/g, ' ').trim();
    if (!s) return 'Check the message below the form.';
    return s.length <= maxLen ? s : `${s.slice(0, maxLen - 1)}…`;
  }

  /**
   * Setup tab — embedded UX + a11y acceptance spec (same DOM for Free / Pro / Premium).
   *
   * Structure: native <details>/<summary> for keyboard (Enter/Space), visible focus, and SR disclosure.
   *
   * Setup tab landing: (a) No profiles — only acc-api-profile (single open), scroll Setup + summon; Pro/Premium → Live intent, Free → Paper (applyEmptySetupModePreference).
   *   (b) Has profiles — open acc-profiles + acc-api-profile together. (c) pending + empty — same as (a); pending + profiles — same as (b).
   * Tab switch to Trade closes all Setup accordions and dismisses the post-save “next steps” banner.
   *
   * Plan consistency: acc-copy uses data-feature-gate="copyTrading" + applyFeatureGates; caps/copy elsewhere use planRules / planFeature.
   *
   * Error placement: inline #setupProfileError (role=alert) in API accordion; syncAccountsAccordionUx opens acc-api-profile when visible.
   *
   * QA matrix (manual): for each plan, verify — (1) same accordion list/order, (2) copy section locked + badge for Free/Pro, unlocked Premium,
   * (3) No profiles: openDetailsByIds(acc-api-profile) only. With profiles: acc-profiles + acc-api-profile. summonAccordionAttention via openDetailsByIds,
   * (4) promptUpgrade opens acc-plans + scrolls #subscriptionSection,
   * (5) live disclaimer visible ⇒ acc-disclaimer-live opens, (6) Tab reaches each summary then panel content.
   *
   * HTML ids: #acc-profiles, #acc-copy, #acc-disclaimer-live (data-accordion-group="accounts-top" — one open at a time).
   * Setup stack under #settingsTab: data-accordion-group="setup-stack" (one open at a time; openDetailsByIds uses a short batch flag so two ids can open together without fighting).
   */
  const ACCOUNTS_SETUP_UX = {
    subscriptionScrollOpens: ['acc-plans'],
    setupScrollOpens: ['acc-api-profile']
  };

  function openDetailsByIds(ids) {
    const idList = [...(ids || [])];
    const list = idList
      .map((id) => document.getElementById(id))
      .filter((el) => el && el.tagName === 'DETAILS');
    if (!list.length) return;
    const root = document.documentElement;
    root.dataset.btepAccordionBatch = '1';
    try {
      list.forEach((el) => {
        el.open = true;
      });
    } finally {
      queueMicrotask(() => {
        try {
          delete root.dataset.btepAccordionBatch;
        } catch (_) {}
        queueMicrotask(() => {
          try {
            summonAccordionAttention(idList);
          } catch (_) {}
        });
      });
    }
  }

  function removeAccordionSummonListener(details) {
    if (!details) return;
    if (typeof details._btepSummonPointerDown === 'function') {
      details.removeEventListener('pointerdown', details._btepSummonPointerDown, true);
      details._btepSummonPointerDown = null;
    }
  }

  /** Open like a user click on the summary control (not only the open property). */
  function ensureDetailsOpenedViaSummary(details) {
    if (!details || details.tagName !== 'DETAILS') return;
    if (details.open) return;
    const summary = details.querySelector(':scope > summary');
    if (summary) {
      try {
        summary.click();
      } catch (_) {
        details.open = true;
      }
    } else {
      details.open = true;
    }
  }

  /**
   * After programmatic open: ensure disclosure is really active, pulse outline, scroll primary into view,
   * move focus into the primary panel (same outcome as open + click-through for tab/keyboard).
   */
  function summonAccordionAttention(ids) {
    const raw = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string' && String(x).trim()) : [];
    try {
      document.querySelectorAll('#accountsTab details.setup-accordion').forEach((el) => {
        el.classList.remove('setup-accordion--summoned');
        removeAccordionSummonListener(el);
      });
    } catch (_) {}
    const list = raw
      .map((id) => document.getElementById(id))
      .filter((el) => el && el.tagName === 'DETAILS');
    list.forEach((details) => {
      if (!details.open) {
        ensureDetailsOpenedViaSummary(details);
      }
      details.open = true;
      const dismiss = () => {
        details.classList.remove('setup-accordion--summoned');
        removeAccordionSummonListener(details);
      };
      details._btepSummonPointerDown = dismiss;
      details.addEventListener('pointerdown', dismiss, true);
      details.classList.add('setup-accordion--summoned');
    });
    const primary =
      list.find((el) => el.id === 'acc-api-profile') ||
      list.find((el) => el.id === 'acc-profiles') ||
      list[0];
    if (primary) {
      queueMicrotask(() => {
        requestAnimationFrame(() => {
          try {
            primary.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } catch (_) {}
          requestAnimationFrame(() => {
            try {
              const sm = primary.querySelector(':scope > summary');
              if (sm && typeof sm.focus === 'function') {
                sm.focus({ preventScroll: true });
              }
              focusFirstFocusableInAccordionPanel(primary);
            } catch (_) {}
          });
        });
      });
    }
  }

  /** Collapse every Setup accordion under Accounts (e.g. when leaving for Trade). */
  function closeAllAccountsSetupAccordions() {
    try {
      document.querySelectorAll('#accountsTab details.setup-accordion').forEach((d) => {
        removeAccordionSummonListener(d);
        d.classList.remove('setup-accordion--summoned');
        d.open = false;
      });
    } catch (_) {}
  }

  /**
   * Move keyboard focus into an opened accordion panel (Enter/Space on summary only).
   */
  function focusFirstFocusableInAccordionPanel(details) {
    if (!details?.open) return;
    const panel = details.querySelector(':scope > .setup-accordion__panel');
    if (!panel) return;
    const sel = [
      'a[href]',
      'button:not([disabled]):not([aria-hidden="true"])',
      'input:not([disabled]):not([type="hidden"])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])'
    ].join(', ');
    requestAnimationFrame(() => {
      try {
        const cand = panel.querySelector(sel);
        if (cand && typeof cand.focus === 'function') {
          cand.focus({ preventScroll: true });
        } else {
          if (!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1');
          panel.focus({ preventScroll: true });
        }
      } catch (_) {}
    });
  }

  /** When user moved to Setup with the keyboard, land focus in the first opened accordion panel. */
  function maybeFocusAccountsAccordionIfKeyboardTab(detailsId) {
    const details = document.getElementById(detailsId);
    if (!details?.open) return;
    const tabBtn = document.getElementById('tab-accounts');
    if (!tabBtn || document.activeElement !== tabBtn) return;
    focusFirstFocusableInAccordionPanel(details);
  }

  /**
   * Accordion groups (accounts-top, setup-stack): one open at a time per group.
   * openDetailsByIds sets documentElement.btepAccordionBatch so multiple panels can open in one programmatic step.
   * Keyboard disclosure moves focus into the opened panel.
   */
  const _accordionGroupBehaviorBound = new Set();
  function initAccordionGroupBehavior(groupName) {
    if (!groupName || _accordionGroupBehaviorBound.has(groupName)) return;
    _accordionGroupBehaviorBound.add(groupName);
    const groupSel = `[data-accordion-group="${groupName}"]`;
    document.querySelectorAll(groupSel).forEach((el) => {
      if (el.tagName !== 'DETAILS') return;
      const summary = el.querySelector(':scope > summary');
      let openedFromKeyboard = false;
      summary?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') openedFromKeyboard = true;
      });
      el.addEventListener('toggle', () => {
        if (!el.open) {
          openedFromKeyboard = false;
          return;
        }
        const batch = document.documentElement.dataset.btepAccordionBatch === '1';
        if (!batch) {
          document.querySelectorAll(groupSel).forEach((other) => {
            if (other !== el && other.tagName === 'DETAILS' && other.open) other.open = false;
          });
        }
        requestAnimationFrame(() => {
          try {
            if (!batch) summary?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          } catch (_) {}
          if (openedFromKeyboard) {
            openedFromKeyboard = false;
            focusFirstFocusableInAccordionPanel(el);
          }
        });
      });
    });
  }

  /** Setup stack: keyboard open moves focus into panel (exclusive group uses openDetailsByIds to open pairs). */
  let _setupAccordionKeyboardBound = false;
  function initSetupAccordionKeyboardFocus() {
    if (_setupAccordionKeyboardBound) return;
    const root = document.getElementById('settingsTab');
    if (!root) return;
    _setupAccordionKeyboardBound = true;
    root.querySelectorAll('details.setup-accordion').forEach((details) => {
      if (details.dataset.btepAccordionKbBound === '1') return;
      details.dataset.btepAccordionKbBound = '1';
      const summary = details.querySelector(':scope > summary');
      if (!summary) return;
      let openedFromKeyboard = false;
      summary.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') openedFromKeyboard = true;
      });
      details.addEventListener('toggle', () => {
        if (!details.open) {
          openedFromKeyboard = false;
          return;
        }
        requestAnimationFrame(() => {
          if (openedFromKeyboard) {
            openedFromKeyboard = false;
            focusFirstFocusableInAccordionPanel(details);
          }
        });
      });
    });
  }

  function hideProfileSavedNextBanner() {
    try {
      const b = document.getElementById('btepProfileSavedNextBanner');
      if (b) b.classList.add('hidden');
    } catch (_) {}
  }

  /**
   * Hybrid post-save UX: message + explicit next steps (user chooses).
   * @param {'first'|'another'|'keys'} variant
   * @param {{ profileName?: string }} [opts]
   */
  function showProfileSavedNextBanner(variant, opts) {
    const banner = document.getElementById('btepProfileSavedNextBanner');
    const textEl = document.getElementById('btepProfileSavedNextBannerText');
    if (!banner || !textEl) return;
    const profileName = (opts && opts.profileName) ? String(opts.profileName).trim() : '';
    if (variant === 'first') {
      textEl.textContent = profileName
        ? `"${profileName}" is saved and connected. Go to Trade to place orders, add another profile, or open a section below when you're ready.`
        : 'Your first profile is saved and connected. Go to Trade to place orders, add another profile, or open a section below when you\'re ready.';
    } else if (variant === 'keys') {
      textEl.textContent = 'API keys are updated and this account is re-enabled. Go to Trade, add another profile, or manage accounts below.';
    } else {
      textEl.textContent = profileName
        ? `"${profileName}" was saved. Add another profile, go to Trade, or expand Trading profiles when you want to set main or enable accounts.`
        : 'Profile saved. Add another profile, go to Trade, or expand Trading profiles when you want to set main or enable accounts.';
    }
    banner.classList.remove('hidden');
    requestAnimationFrame(() => {
      try {
        banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (_) {}
    });
  }

  /**
   * After a successful save: accordion layout before showing the next-steps banner.
   * @param {'first'|'other'} kind — first profile opens Trading profiles only; other saves leave all sections closed.
   */
  function applyPostProfileSaveAccordionLayout(kind) {
    closeAllAccountsSetupAccordions();
    if (kind === 'first') {
      openDetailsByIds(['acc-profiles']);
    }
    requestAnimationFrame(() => {
      try {
        document.getElementById('settingsTab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (_) {}
    });
  }

  function expandSubscriptionPlansAccordion() {
    openDetailsByIds(ACCOUNTS_SETUP_UX.subscriptionScrollOpens);
  }

  /** Open disclaimer accordion when the live block is visible; open API accordion when inline profile error is shown. */
  function syncAccountsAccordionUx() {
    try {
      const ld = document.getElementById('liveDisclaimerSection');
      const ldWrap = document.getElementById('acc-disclaimer-live');
      if (ld && ldWrap && !ld.classList.contains('hidden')) {
        ldWrap.open = true;
      }
      const err = document.getElementById('setupProfileError');
      const api = document.getElementById('acc-api-profile');
      if (err && api && !err.classList.contains('hidden') && (err.textContent || '').trim()) {
        api.open = true;
      }
    } catch (_) {}
  }

  async function getHostedSiteBaseUrl() {
    const stored = await chrome.storage.local.get(['btep_backend_url']);
    let u = (stored.btep_backend_url || (typeof APP_CONFIG !== 'undefined' && APP_CONFIG?.API_BASE) || 'https://binanceconnect.vercel.app').toString().replace(/\/+$/, '');
    u = u.replace(/\/api$/i, '');
    return u;
  }

  /**
   * Open the hosted site with the same Firebase user as the extension when possible
   * (custom token + auth-bridge), so the dashboard usually opens without a second login.
   */
  async function openHostedPageWithExtensionSession(pathWithHash) {
    const base = await getHostedSiteBaseUrl();
    const path = pathWithHash.startsWith('/') ? pathWithHash : `/${pathWithHash}`;
    let token = null;
    try {
      token = typeof FirebaseAuth !== 'undefined' && FirebaseAuth.getIdToken
        ? await FirebaseAuth.getIdToken(false)
        : null;
    } catch (_) {
      token = null;
    }
    if (!state.user || !token) {
      chrome.tabs.create({ url: `${base}${path}` });
      return;
    }
    const MAX_ENC = 2000;
    try {
      const { customToken } = await ApiClient.request('/extension-web-session', { method: 'POST', body: '{}' });
      if (!customToken || typeof customToken !== 'string') {
        chrome.tabs.create({ url: `${base}${path}` });
        return;
      }
      const enc = encodeURIComponent(customToken);
      if (enc.length > MAX_ENC) {
        chrome.tabs.create({ url: `${base}${path}` });
        showToast('Opened in a new tab. Sign in there with the same email if asked.', 'info');
        return;
      }
      const q = 'dest=' + encodeURIComponent(path);
      chrome.tabs.create({ url: `${base}/auth-bridge.html?${q}#${enc}` });
    } catch (e) {
      console.warn('[BTEP] extension-web-session:', e.message);
      chrome.tabs.create({ url: `${base}${path}` });
    }
  }

  function countByType(type) {
    return state.profiles.filter(p => (type === 'live' ? p.type === 'live' : p.type !== 'live')).length;
  }

  /** Plain text when the live profile cap is reached (no HTML; used under the Paper/Live switch). */
  function getLiveSlotCapHintPlain() {
    if (state.planId === 'pro') {
      return 'Live is full on Pro (one live profile). Premium adds more live slots. Open Plans in Setup, or remove a live profile in Trading profiles to replace it.';
    }
    return `Every live slot for your plan is in use (${countByType('live')} of ${maxLive()}). Remove a live profile in Trading profiles before adding another.`;
  }

  /** One line under Trading profiles when live slots are full (no duplicate long legal copy). */
  function getLiveSlotProfilesCalloutPlain() {
    if (state.planId === 'pro') {
      return 'All live slots are used on Pro. Remove a live profile below or upgrade in Setup.';
    }
    return 'Every live slot for your plan is in use. Remove a live profile below or open Setup for upgrade options.';
  }

  /** True when the user cannot add another live profile (live slot cap for current plan). */
  function isAddProfileLiveSlotExhausted() {
    if (!planFeature('liveTrading')) return false;
    return countByType('live') >= maxLive();
  }

  /**
   * When every live slot is used (Pro: 1 live): keep Paper/Live toggles usable; lock API + Secret + test + save
   * only while the add-profile form type is Live so users cannot attempt another live profile, but can switch to Paper for more paper profiles.
   */
  function syncSetupAddProfileLiveSlotsUi() {
    const setupLive = document.getElementById('setupProfileLiveBtn');
    const setupTestnet = document.getElementById('setupProfileTestnetBtn');
    const setupType = document.getElementById('setupProfileType');
    const hint = document.getElementById('setupLiveSlotsHint');
    const exhausted = isAddProfileLiveSlotExhausted();
    const paidLive = planFeature('liveTrading');

    const wantsLive = setupType && setupType.value === 'live';
    const lockLiveKeyFields = exhausted && paidLive && wantsLive;

    if (setupLive) {
      setupLive.disabled = !paidLive;
      if (!paidLive) setupLive.setAttribute('aria-disabled', 'true');
      else setupLive.removeAttribute('aria-disabled');
      setupLive.classList.toggle('toggle-option--plan-locked', !paidLive);
      setupLive.title = !paidLive
        ? 'Live profiles require an active subscription.'
        : (exhausted
          ? (state.planId === 'pro'
            ? 'Pro: one live profile — remove it in Trading profiles to add different live keys, or choose Paper to add testnet profiles.'
            : 'All live slots in use — remove a live profile to add another, or choose Paper for testnet.')
          : '');
    }

    if (hint) {
      if (exhausted && paidLive) {
        hint.classList.remove('hidden');
        hint.textContent = getLiveSlotCapHintPlain();
      } else {
        hint.classList.add('hidden');
        hint.textContent = '';
      }
    }

    const apiKey = document.getElementById('setupProfileApiKey');
    const secretKey = document.getElementById('setupProfileSecretKey');
    const testBtn = document.getElementById('setupTestConnectionBtn');
    const saveBtn = document.getElementById('setupSaveProfileBtn');
    const capTitle = getLiveSlotCapHintPlain();

    [apiKey, secretKey].forEach((el) => {
      if (!el) return;
      el.disabled = !!lockLiveKeyFields;
      el.classList.toggle('input-field--live-cap-locked', !!lockLiveKeyFields);
      el.title = lockLiveKeyFields ? capTitle : '';
    });
    [apiKey, secretKey].forEach((el) => {
      if (!el) return;
      const wrap = el.closest('.input-with-toggle');
      wrap?.querySelectorAll('.toggle-visibility').forEach((btn) => {
        btn.disabled = !!lockLiveKeyFields;
        if (lockLiveKeyFields) btn.setAttribute('aria-disabled', 'true');
        else btn.removeAttribute('aria-disabled');
      });
    });
    if (testBtn) {
      testBtn.disabled = !!lockLiveKeyFields;
      testBtn.title = lockLiveKeyFields ? capTitle : '';
    }

    try {
      if (typeof updateSaveButtonState === 'function') updateSaveButtonState();
    } catch (_) {}
  }

  /**
   * Apply plan-based feature gates to the UI.
   * - Sections with [data-feature-gate="<key>"] are locked / unlocked per plan.
   * - Take-Profit gets special treatment: free users keep Level 1, multi-level is locked.
   * - Called on init and whenever the subscription changes.
   */
  function applyFeatureGates() {
    // Generic feature-gated sections
    document.querySelectorAll('[data-feature-gate]').forEach(el => {
      const key = el.getAttribute('data-feature-gate');
      const allowed = planFeature(key);
      el.classList.toggle('feature-locked', !allowed);
      el.querySelectorAll('[data-lock-badge]').forEach(b => b.classList.toggle('hidden', allowed));
      if (!allowed) {
        el.querySelectorAll('input[type="checkbox"]').forEach(cb => {
          cb.disabled = true;
          if (cb.checked) cb.checked = false;
        });
      } else {
        el.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.disabled = false; });
      }
    });

    // Take-Profit: multi-level gate. Level 1 stays usable on Free; + Add button + extra rows locked.
    const tpSection = document.querySelector('[data-feature-gate-multi-tp]');
    if (tpSection) {
      const allowMulti = planFeature('multiLevelTakeProfit');
      const badge = tpSection.querySelector('[data-lock-badge-multi-tp]');
      if (badge) badge.classList.toggle('hidden', allowMulti);
      const addBtn = tpSection.querySelector('#addTakeProfitLevel');
      if (addBtn) {
        addBtn.disabled = !allowMulti;
        addBtn.classList.toggle('feature-locked', !allowMulti);
        addBtn.title = allowMulti ? '' : 'Multi-level Take Profit requires Pro or Premium';
      }
      // If there are extra TP rows rendered and user downgraded, remove them beyond level 1
      if (!allowMulti) {
        const rows = tpSection.querySelectorAll('.tp-level');
        rows.forEach((row, idx) => { if (idx >= 1) row.remove(); });
      }
    }

    // Lock clicks on gated sections: one capture delegate (avoids stale per-node
    // listeners and fixes bad predicate: interactive.closest('.feature-locked')
    // was true for ANY locked ancestor, swallowing valid clicks).
    bindFeatureGateCaptureOnce();

    try { syncAccountsAccordionUx(); } catch (_) {}
    try { syncSetupAddProfileLiveSlotsUi(); } catch (_) {}
  }

  let _btepFeatureGateCaptureBound = false;
  function bindFeatureGateCaptureOnce() {
    if (_btepFeatureGateCaptureBound) return;
    const root = document.getElementById('appContainer');
    if (!root) return;
    _btepFeatureGateCaptureBound = true;
    root.addEventListener('click', (e) => {
      const gate = e.target.closest('[data-feature-gate].feature-locked');
      if (!gate) return;
      if (e.target.closest('#setupFooterSignOutBtn, #logoutBtn, #signOutHeaderBtn, [data-btep-sign-out], .setup-footer-signout, .header-sign-out-btn')) return;
      // Native <details>: allow summary toggle when locked so the row still expands/collapses;
      // panel controls stay pointer-events:none via CSS.
      if (gate.tagName === 'DETAILS') {
        const sm = gate.querySelector(':scope > summary');
        if (sm && (e.target === sm || sm.contains(e.target))) return;
      }
      // Trade collapsibles: header is a div (not button). stopPropagation() on the
      // capture listener was swallowing the event before bubble handlers ran, so
      // locked sections could not expand/collapse. Let headers + tooltips pass through.
      const collapseHeader = e.target.closest('.section-header[data-collapse]');
      if (collapseHeader && gate.contains(collapseHeader)) return;
      if (e.target.closest('.help-icon') && gate.contains(e.target.closest('.help-icon'))) return;

      const interactive = e.target.closest(
        'input, button:not(.feature-lock-badge), a[href], .instruction-launcher, select, textarea, label'
      );
      if (!interactive) {
        e.preventDefault();
        promptUpgrade(gate.getAttribute('data-feature-gate'));
        return;
      }
      if (!gate.contains(interactive)) return;
      e.preventDefault();
      promptUpgrade(gate.getAttribute('data-feature-gate'));
    }, true);
  }

  /**
   * Show a toast + route to the subscription section when a free user clicks
   * a locked feature.
   */
  function promptUpgrade(featureKey) {
    const featureLabels = {
      liveTrading: 'Live trading',
      copyTrading: 'Copy trading',
      realtimeMonitor: 'Real-time position monitoring',
      multiLevelStopLoss: 'Market Stop Levels',
      breakevenProtection: 'Breakeven protection',
      feeProtection: 'Fee protection',
      trailingStop: 'Trailing stop',
      multiLevelTakeProfit: 'Multi-level Take Profit',
      importExportConfig: 'Import / Export Config'
    };
    const label = featureLabels[featureKey] || 'This feature';
    const targetPlan = featureKey === 'copyTrading' ? 'Premium' : 'Pro';
    showToast(`${label} requires a ${targetPlan} subscription. Opening plans…`, 'warning');
    try { goToProfilesAndSetup(true); } catch (_) {}
    setTimeout(() => {
      expandSubscriptionPlansAccordion();
      const sub = document.getElementById('subscriptionSection');
      if (sub) sub.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  }

  /**
   * Initialize the popup
   */
  async function initialize() {
    // Apply saved theme before anything renders
    initTheme();

    // Initialize branding from config
    if (typeof applyBranding === 'function') {
      applyBranding();
    }
    if (typeof applyBrandColors === 'function') {
      applyBrandColors();
    }

    // Initialize Firebase Auth first
    await FirebaseAuth.initialize();
    
    // Set up auth state listener
    FirebaseAuth.onAuthStateChanged(async (user) => {
      state.user = user;
      
      if (user) {
        try {
          await showMainApp(user);
        } catch (e) {
          console.error('[BTEP] showMainApp failed:', e);
          try {
            showToast(formatUserError(e, 'Could not load the app. Try closing and reopening the extension.'), 'error');
          } catch (_) {}
          showAuthScreen();
        }
      } else {
        btepLastSubSnapshotForToast = null;
        btepLastSubscriptionToastText = '';
        btepLastSubscriptionToastAt = 0;
        // User is not logged in - show auth screen
        showAuthScreen();
      }
    });

    bindLogoutCaptureOnce();
    ensureSignOutDelegationOnApp();
    wireSignOutButtonsDirect();

    // Attach auth event listeners immediately
    attachAuthEventListeners();
  }

  let _signOutInProgress = false;

  /**
   * Full sign-out: clear Firebase storage/session first so getCurrentUser() is null
   * immediately (guardShowMainAppSession), then local state, sockets, and auth UI.
   */
  async function performSignOut() {
    if (_signOutInProgress) return;
    _signOutInProgress = true;
    try {
      if (elements.loadingOverlay) {
        elements.loadingOverlay.classList.add('hidden');
      } else {
        document.getElementById('loadingOverlay')?.classList.add('hidden');
      }
      try {
        await FirebaseAuth.logout();
      } catch (err) {
        console.error('[BTEP] FirebaseAuth.logout failed:', err);
      }
      state.user = null;
      state.isConnected = false;
      try {
        if (typeof WebSocketModule !== 'undefined' && WebSocketModule.disconnect) {
          WebSocketModule.disconnect();
        }
      } catch (e) {
        console.warn('[BTEP] WebSocket disconnect on sign-out:', e?.message || e);
      }
      try {
        showAuthScreen();
      } catch (e) {
        console.error('[BTEP] showAuthScreen after sign-out:', e);
        const authEl = document.getElementById('authContainer');
        const appEl = document.getElementById('appContainer');
        if (authEl) authEl.classList.remove('hidden');
        if (appEl) appEl.classList.add('hidden');
      }
      try {
        showToast('Signed out.', 'success');
      } catch (_) {}
    } catch (e) {
      console.error('[BTEP] performSignOut:', e);
      try {
        showAuthScreen();
      } catch (_) {}
    } finally {
      _signOutInProgress = false;
    }
  }

  /** Sign-out: document capture backup for legacy ids + any missed direct binds. */
  let _logoutCaptureBound = false;
  function bindLogoutCaptureOnce() {
    if (_logoutCaptureBound) return;
    _logoutCaptureBound = true;
    document.addEventListener(
      'click',
      (e) => {
        const btn = e.target.closest(
          '#logoutBtn, #signOutHeaderBtn, #setupFooterSignOutBtn, button[data-btep-sign-out], .preferences-section .btn-logout, .setup-footer-signout__btn, .header-sign-out-btn'
        );
        if (!btn) return;
        e.preventDefault();
        void performSignOut();
      },
      true
    );
  }

  /**
   * Bubble delegation on #appContainer so Sign out works for SVG children and survives
   * missed per-node wiring when the popup opens before the main UI is shown.
   */
  let _signOutAppDelegationBound = false;
  function ensureSignOutDelegationOnApp() {
    const root = document.getElementById('appContainer');
    if (!root || _signOutAppDelegationBound) return;
    _signOutAppDelegationBound = true;
    root.addEventListener('click', (e) => {
      const t = e.target.closest(
        '#logoutBtn, #signOutHeaderBtn, #setupFooterSignOutBtn, button[data-btep-sign-out], .preferences-section .btn-logout, .setup-footer-signout__btn, .header-sign-out-btn'
      );
      if (!t) return;
      e.preventDefault();
      void performSignOut();
    });
  }

  /**
   * Direct handlers on sign-out buttons (capture). Survives event-order quirks where
   * document delegation or bubbling is interrupted; idempotent per element.
   */
  function wireSignOutButtonsDirect() {
    const ids = ['signOutHeaderBtn', 'setupFooterSignOutBtn', 'logoutBtn'];
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (!el || el.dataset.btepSignoutWired === '1') return;
      el.dataset.btepSignoutWired = '1';
      el.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          void performSignOut();
        },
        true
      );
    });
  }

  /**
   * Initialize theme from storage (light/dark).
   *
   * The theme toggle button now contains two inline SVGs (moon + sun) and CSS
   * shows one or the other based on body.light-mode, so we no longer touch the
   * button's textContent here (which previously replaced its SVGs with an
   * emoji and wiped the icon markup on every toggle).
   */
  function initTheme() {
    const saved = localStorage.getItem('btep_theme');
    const isLight = saved === 'light';
    document.body.classList.toggle('light-mode', isLight);
  }

  /**
   * Toggle between light and dark mode
   */
  function toggleTheme() {
    const isLight = document.body.classList.toggle('light-mode');
    localStorage.setItem('btep_theme', isLight ? 'light' : 'dark');
  }

  /**
   * Abort showMainApp if the user signed out (or switched account) while this async run was in flight.
   * Prevents a slow showMainApp from re-opening the app after Sign out.
   */
  function guardShowMainAppSession(expectedUid) {
    const u = FirebaseAuth.getCurrentUser();
    if (u && u.uid === expectedUid) return true;
    if (!u) showAuthScreen();
    return false;
  }

  /**
   * Show the main app after login
   */
  async function showMainApp(user) {
    const sessionUid = user?.uid;
    if (!sessionUid) return;

    cacheElements();
    if (!guardShowMainAppSession(sessionUid)) return;

    document.getElementById('authContainer').classList.add('hidden');
    document.getElementById('appContainer').classList.remove('hidden');
    
    // Update user menu
    updateUserMenu(user);
    
    // Initialize storage
    await StorageModule.initialize();
    if (!guardShowMainAppSession(sessionUid)) return;
    
    // Load user-saved default configuration first (these are the user's preferred defaults)
    const savedDefaults = await StorageModule.getDefaultSavedConfig();
    
    // If user has saved defaults, always use those on login/refresh
    if (savedDefaults) {
      state.tradeConfig = savedDefaults;
      await StorageModule.saveTradeConfig(savedDefaults);
    } else {
      // Otherwise load the last session's trade config
      state.tradeConfig = await StorageModule.getTradeConfig();
    }
    
    state.subscription = await StorageModule.getSubscription();
    
    // Verify subscription with backend
    try {
      const subStatus = await ApiClient.verifySubscription();
      if (subStatus) {
        state.subscription = {
          plan: subStatus.plan || 'free',
          status: subStatus.status || 'none',
          expiresAt: subStatus.currentPeriodEnd
            ? new Date(subStatus.currentPeriodEnd).getTime()
            : null,
          cancelAtPeriodEnd: !!subStatus.cancelAtPeriodEnd,
          active: subStatus.active !== false
        };
        await StorageModule.saveSubscription(state.subscription);
      }
    } catch (e) {
      console.warn('Subscription verification failed, using cached:', e);
    }
    
    // state.isPremium = Premium plan ONLY (used for multi-account / copy-trade gating).
    state.isPremium = state.subscription?.plan === 'premium' &&
                      ['active', 'trialing'].includes(state.subscription?.status);

    // Resolved plan id (free/pro/premium) — cascades features: Free ⊂ Pro ⊂ Premium.
    state.planId = (typeof resolvePlanId === 'function')
      ? resolvePlanId(state.subscription)
      : 'free';
    state.planRules = (typeof getPlanRules === 'function')
      ? getPlanRules(state.subscription)
      : { maxLiveAccounts: 0, maxPaperAccounts: 5, features: {} };

    btepLastSubSnapshotForToast = { ...state.subscription };
    
    // Load profiles from local storage (per-user, keyed by UID)
    state.profiles = await StorageModule.getAccounts(state.user?.uid);

    // Sync any profiles created on the web dashboard into local storage
    await syncProfilesFromServer();
    if (!guardShowMainAppSession(sessionUid)) return;

    // Reload profiles after sync
    state.profiles = await StorageModule.getAccounts(state.user?.uid);
    state.pendingAccountsLiveDisclaimer = false;
    state.activeProfileIds = await loadActiveProfileIds();
    
    // Load saved copy trading allocations (local first, then refresh from server)
    state.copyAllocations = await StorageModule.getCopyAllocations(state.user?.uid);

    // Non-blocking: pull latest allocations from server to stay in sync
    ApiClient.syncLogin(state.user.uid, state.user.email).then(syncData => {
      if (syncData?.copyAllocations && Object.keys(syncData.copyAllocations).length) {
        state.copyAllocations = { ...state.copyAllocations, ...syncData.copyAllocations };
        StorageModule.saveCopyAllocations(state.user.uid, state.copyAllocations);
      }
    }).catch(() => {});

    // Align selection, main account, active Binance profile, and mode UI with profile reality
    await reconcileTradingChainWithProfiles();
    if (!state.profiles.some(p => p.enabled !== false)) {
      updateConnectionStatus(false);
    }

    if (!guardShowMainAppSession(sessionUid)) return;
    
    // Populate UI
    try {
      populateTradeForm();
    } catch (e) { console.warn('[BTEP] populateTradeForm error:', e.message); }
    try {
      updateSubscriptionUI();
    } catch (e) { console.warn('[BTEP] updateSubscriptionUI error:', e.message); }
    try {
      applyFeatureGates();
    } catch (e) { console.warn('[BTEP] applyFeatureGates error:', e.message); }
    try {
      updatePricingDisplays();
    } catch (e) { console.warn('[BTEP] updatePricingDisplays error:', e.message); }
    try {
      renderProfiles();
    } catch (e) { console.warn('[BTEP] renderProfiles error:', e.message); }
    try {
      renderSetupProfiles();
    } catch (e) { console.warn('[BTEP] renderSetupProfiles error:', e.message); }
    try {
      renderActiveAccountSelection();
    } catch (e) { console.warn('[BTEP] renderActiveAccountSelection error:', e.message); }
    try {
      await loadSavedAccounts();
    } catch (e) { console.warn('[BTEP] loadSavedAccounts error:', e.message); }
    
    // Refresh balances in background (don't await — let UI render first)
    refreshAccountBalances();
    
    // Sync all trade history to Firebase in background
    syncAllHistory();
    
    // Update account indicator based on active profiles
    try {
      updateAccountIndicator();
    } catch (e) { console.warn('[BTEP] updateAccountIndicator error:', e.message); }
    try {
      updateTradingModeSwitcher();
    } catch (e) { console.warn('[BTEP] updateTradingModeSwitcher error:', e.message); }
    try {
      renderCopyTradeSection();
    } catch (e) { console.warn('[BTEP] renderCopyTradeSection error:', e.message); }
    
    if (!guardShowMainAppSession(sessionUid)) return;

    try {
      attachEventListeners();
    } catch (e) {
      console.error('[BTEP] attachEventListeners failed:', e);
      try {
        showToast(formatUserError(e, 'Some controls may be limited. Sign out is still available.'), 'warning');
      } catch (_) {}
    }
    try {
      initAccordionGroupBehavior('accounts-top');
      initAccordionGroupBehavior('setup-stack');
    } catch (_) {}
    try {
      initSetupAccordionKeyboardFocus();
    } catch (_) {}
    ensureSignOutDelegationOnApp();
    wireSignOutButtonsDirect();
    // Initialize feedback/support handlers
    initFeedbackHandlers();
    
    // Initialize disclaimer collapsible state
    await initDisclaimerState();
    if (!guardShowMainAppSession(sessionUid)) return;
    
    // Start polling for feedback replies from admin
    startFeedbackPolling();
    
    // Update notification badge
    updateNotificationBadge();
    
    // Setup tab navigation (skip non-input elements)
    setupTabSkips();
    
    // Connect WebSocket if account is loaded
    if (state.isConnected && guardShowMainAppSession(sessionUid)) {
      connectWebSocket();
    }
  }

  /**
   * Show the auth screen
   */
  function showAuthScreen() {
    document.getElementById('authContainer')?.classList.remove('hidden');
    document.getElementById('appContainer')?.classList.add('hidden');

    const loginForm = document.getElementById('loginForm');
    const registerForm = document.getElementById('registerForm');
    const forgotForm = document.getElementById('forgotPasswordForm');
    if (loginForm) loginForm.classList.remove('hidden');
    registerForm?.classList.add('hidden');
    forgotForm?.classList.add('hidden');

    // Leave minimized mode and unblock tab content (Sign out lives on Setup).
    state.isMinimized = false;
    try {
      localStorage.setItem('btep_is_minimized', 'false');
    } catch (_) {}
    const tradeTabEl = document.getElementById('tradeTab');
    const accountsTabEl = document.getElementById('accountsTab');
    const minimizedViewEl = document.getElementById('minimizedView');
    const minimizeBtnEl = document.getElementById('minimizeBtn');
    const expandBtnEl = document.getElementById('expandBtn');
    const tabsBar = document.querySelector('.header-nav .tabs');
    tradeTabEl?.classList.remove('hidden');
    accountsTabEl?.classList.remove('hidden');
    document.getElementById('headerContextStrip')?.classList.remove('hidden');
    minimizedViewEl?.classList.add('hidden');
    minimizeBtnEl?.classList.remove('hidden');
    expandBtnEl?.classList.add('hidden');
    tabsBar?.classList.remove('hidden');

    document.getElementById('loadingOverlay')?.classList.add('hidden');

    // Stop polling when logged out
    stopFeedbackPolling();
    toastRecentByKey.clear();
    btepLastSubscriptionToastText = '';
    btepLastSubscriptionToastAt = 0;
  }

  /**
   * Update user menu display
   */
  function updateUserMenu(user) {
    const displayName = document.getElementById('userDisplayName');
    const email = document.getElementById('userEmail');

    if (displayName) displayName.textContent = user.displayName || 'User';
    if (email) email.textContent = user.email || '';
  }

  /**
   * Load active profile IDs from storage
   */
  async function loadActiveProfileIds() {
    const stored = await StorageModule.get('btep_active_profile_ids');
    return stored || [];
  }

  /**
   * Sync profiles from Firestore (server) into local storage.
   * Profiles that exist on the server but not locally are added.
   * Profiles that exist locally but not on server are removed.
   * API keys are fetched and stored locally (encrypted).
   */
  async function syncProfilesFromServer() {
    if (!state.user) return;
    try {
      const token = await FirebaseAuth.getIdToken();
      if (!token) return;
      const stored = await chrome.storage.local.get(['btep_backend_url']);
      const baseUrl = (stored.btep_backend_url || 'https://binanceconnect.vercel.app').replace(/\/+$/, '');
      // Request includeKeys=true to get decrypted API keys from server
      const res = await fetch(`${baseUrl}/api/profiles?includeKeys=true`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!res.ok) return;
      const data = await res.json();
      const serverProfiles = data.profiles || [];
      const localProfiles = await StorageModule.getAccounts(state.user?.uid);
      const localIds = new Set(localProfiles.map(p => p.id));
      const serverIds = new Set(serverProfiles.map(p => p.id));
      
      // Remove profiles that exist locally but not on server (deleted remotely)
      for (const localProfile of localProfiles) {
        if (!serverIds.has(localProfile.id)) {
          console.log(`[BTEP] Removing locally cached profile "${localProfile.name}" (deleted from server)`);
          await StorageModule.deleteAccount(localProfile.id, state.user?.uid);
          // Also remove from active selections
          state.activeProfileIds = state.activeProfileIds.filter(id => id !== localProfile.id);
        }
      }
      
      // Add/update profiles from server
      for (const sp of serverProfiles) {
        if (!localIds.has(sp.id)) {
          // New profile from server - add locally
          await StorageModule.saveAccount({
            id: sp.id,
            name: sp.name,
            type: sp.type || 'testnet',
            apiKey: sp.apiKey || '',
            secretKey: sp.secretKey || '',
            enabled: sp.enabled !== false,
            createdAt: sp.createdAt || Date.now(),
            needsKeys: !sp.apiKey || !sp.secretKey,
            binanceUid: sp.binanceUid || null
          }, state.user?.uid);
        } else if (sp.apiKey && sp.secretKey) {
          // Update existing profile with keys from server (if we have them)
          const localProfile = localProfiles.find(p => p.id === sp.id);
          if (localProfile?.needsKeys || localProfile?.enabled !== (sp.enabled !== false)) {
            await StorageModule.saveAccount({
              id: sp.id,
              name: sp.name,
              type: sp.type || 'testnet',
              apiKey: sp.apiKey,
              secretKey: sp.secretKey,
              enabled: sp.enabled !== false,
              createdAt: sp.createdAt || Date.now(),
              needsKeys: false,
              binanceUid: sp.binanceUid || localProfile?.binanceUid || null
            }, state.user?.uid);
          }
          // Always sync binanceUid from server if available and local is missing
          if (sp.binanceUid && !localProfile?.binanceUid) {
            await StorageModule.updateAccountMetadata(sp.id, { binanceUid: sp.binanceUid }, state.user?.uid);
          }
        } else {
          // Sync enabled state even if keys haven't changed
          const localProfile = localProfiles.find(p => p.id === sp.id);
          if (localProfile && localProfile.enabled !== (sp.enabled !== false)) {
            await StorageModule.saveAccount({
              ...localProfile,
              enabled: sp.enabled !== false,
              binanceUid: sp.binanceUid || localProfile?.binanceUid || null
            }, state.user?.uid);
          }
          // Sync binanceUid from server if local is missing
          if (sp.binanceUid && localProfile && !localProfile.binanceUid) {
            await StorageModule.updateAccountMetadata(sp.id, { binanceUid: sp.binanceUid }, state.user?.uid);
          }
        }
      }
      
      // Save updated active profile IDs (in case some were removed)
      await saveActiveProfileIds(state.activeProfileIds);
    } catch (e) {
      console.warn('[BTEP] Profile sync from server failed:', e.message);
    }
  }

  /**
   * Save active profile IDs to storage
   */
  async function saveActiveProfileIds(ids) {
    state.activeProfileIds = ids;
    await StorageModule.set('btep_active_profile_ids', ids);
  }

  /**
   * Cache DOM elements
   */
  function cacheElements() {
    console.log('[BTEP] Caching DOM elements...');
    
    // Header elements
    elements.tabs = document.querySelectorAll('.tab-btn');
    console.log('[BTEP] Found tabs:', elements.tabs.length, elements.tabs);
    
    elements.minimizeBtn = document.getElementById('minimizeBtn');
    elements.expandBtn = document.getElementById('expandBtn');
    elements.logoIcon = document.querySelector('.logo-icon');
    elements.connectionStatus = document.getElementById('connectionStatus');
    elements.headerStatusCluster = document.getElementById('headerStatusCluster');
    elements.headerStatusDot = document.getElementById('headerStatusDot');
    elements.headerStatusMode = document.getElementById('headerStatusMode');
    elements.tradeTabBtn = document.querySelector('.tab-btn[data-tab="trade"]');
    
    // Views
    elements.tradeTab = document.getElementById('tradeTab');
    elements.accountsTab = document.getElementById('accountsTab');
    elements.settingsTab = document.getElementById('settingsTab');
    elements.minimizedView = document.getElementById('minimizedView');
    elements.appContainer = document.getElementById('appContainer');
    
    // Account indicator (kept for compatibility, element removed from HTML)
    elements.accountIndicator = document.getElementById('accountIndicator');
    
    // Toggle switches
    elements.marginModeToggles = document.querySelectorAll('[data-value="ISOLATED"], [data-value="CROSSED"]');
    elements.hedgeModeToggles = document.querySelectorAll('[data-value="true"], [data-value="false"]');
    elements.marketTypeToggles = document.querySelectorAll('[data-value="USD_FUTURES"], [data-value="COIN_FUTURES"], [data-value="SPOT"]');
    
    // Hidden inputs for toggles
    elements.marginMode = document.getElementById('marginMode');
    elements.hedgeMode = document.getElementById('hedgeMode');
    elements.marketType = document.getElementById('marketType');
    elements.orderType = document.getElementById('orderType');
    
    // Limit order elements
    elements.limitPriceRow = document.getElementById('limitPriceRow');
    elements.limitPrice = document.getElementById('limitPrice');
    elements.limitTimeInForce = document.getElementById('limitTimeInForce');
    
    // Liquidation display
    elements.liquidationDisplay = document.getElementById('liquidationDisplay');
    elements.liquidationPct = document.getElementById('liquidationPct');
    
    // Form inputs
    elements.symbol = document.getElementById('symbol');
    elements.notional = document.getElementById('notional');
    elements.leverage = document.getElementById('leverage');
    elements.slippage = document.getElementById('slippage');
    elements.reduceOnly = document.getElementById('reduceOnly');
    
    // Stop loss elements
    elements.enableStopLoss = document.getElementById('enableStopLoss');
    elements.stopLossContent = document.getElementById('stopLossContent');
    elements.enableInitialStopLoss = document.getElementById('enableInitialStopLoss');
    elements.enableMarketStopLevels = document.getElementById('enableMarketStopLevels');
    elements.initialStopLoss = document.getElementById('initialStopLoss');
    elements.marketStopLevels = document.getElementById('marketStopLevels');
    elements.addMarketStopLevel = document.getElementById('addMarketStopLevel');
    elements.goodTillCancel = document.getElementById('goodTillCancel');
    elements.reduceOnlyStop = document.getElementById('reduceOnlyStop');
    elements.closeOnTrigger = document.getElementById('closeOnTrigger');
    
    // Trailing stop elements
    elements.enableTrailingStop = document.getElementById('enableTrailingStop');
    elements.trailingStopContent = document.getElementById('trailingStopContent');
    elements.trailingStopLevels = document.getElementById('trailingStopLevels');
    elements.addTrailingLevel = document.getElementById('addTrailingLevel');
    elements.breakevenProtection = document.getElementById('breakevenProtection');
    elements.breakevenFields = document.getElementById('breakevenFields');
    elements.breakevenTrigger = document.getElementById('breakevenTrigger');
    elements.feeProtection = document.getElementById('feeProtection');
    elements.feeProtectionFields = document.getElementById('feeProtectionFields');
    elements.feeProtectionTrigger = document.getElementById('feeProtectionTrigger');
    
    // Take profit elements
    elements.enableTakeProfit = document.getElementById('enableTakeProfit');
    elements.takeProfitContent = document.getElementById('takeProfitContent');
    elements.takeProfitLevels = document.getElementById('takeProfitLevels');
    elements.addTakeProfitLevel = document.getElementById('addTakeProfitLevel');
    
    // Action buttons
    elements.buyLongBtn = document.getElementById('buyLongBtn');
    elements.sellShortBtn = document.getElementById('sellShortBtn');
    elements.closeAllBtn = document.getElementById('closeAllBtn');
    elements.closeLimitLongBtn = document.getElementById('closeLimitLongBtn');
    elements.closeLimitShortBtn = document.getElementById('closeLimitShortBtn');
    elements.quickBuyBtn = document.getElementById('quickBuyBtn');
    elements.quickSellBtn = document.getElementById('quickSellBtn');
    elements.quickCloseBtn = document.getElementById('quickCloseBtn');
    elements.quickCancelLongBtn = document.getElementById('quickCancelLongBtn');
    elements.quickCancelShortBtn = document.getElementById('quickCancelShortBtn');
    elements.tabsContainer = document.querySelector('.tabs');
    elements.slideLockBtn = document.getElementById('slideLockBtn');
    elements.quickActionsContainer = document.getElementById('quickActionsContainer');
    
    // Settings elements
    elements.testnetToggle = document.getElementById('testnetToggle');
    elements.liveToggle = document.getElementById('liveToggle');
    elements.liveDisclaimer = document.getElementById('liveDisclaimer');
    elements.acceptDisclaimer = document.getElementById('acceptDisclaimer');
    elements.acceptRiskBtn = document.getElementById('acceptRiskBtn');
    elements.apiKey = document.getElementById('apiKey');
    elements.secretKey = document.getElementById('secretKey');
    elements.saveApiKeys = document.getElementById('saveApiKeys');
    elements.testConnection = document.getElementById('testConnection');
    elements.accountsList = document.getElementById('accountsList') || document.getElementById('activeAccountsList');
    
    // Subscription elements
    elements.subscriptionStatus = document.getElementById('subscriptionStatus');
    elements.subscribeMonthly = document.getElementById('subscribeMonthly');
    elements.subscribePremium = document.getElementById('subscribePremium');
    
    // Instruction tabs
    elements.instructionTabs = document.querySelectorAll('.instruction-tab');
    elements.instructionContents = document.querySelectorAll('.instruction-content');
    
    // Loading overlay
    elements.loadingOverlay = document.getElementById('loadingOverlay');
    
    // Toast container
    elements.toastContainer = document.getElementById('toastContainer');
    
    // Import/Export config
    elements.exportConfigBtn = document.getElementById('exportConfigBtn');
    elements.importConfigBtn = document.getElementById('importConfigBtn');
    elements.importConfigFile = document.getElementById('importConfigFile');
    
    // Notification elements
    elements.notificationBellBtn = document.getElementById('notificationBellBtn');
    elements.notificationBadge = document.getElementById('notificationBadge');
    elements.notificationModal = document.getElementById('notificationModal');
    elements.notificationList = document.getElementById('notificationList');
    elements.closeNotificationModal = document.getElementById('closeNotificationModal');
    elements.markAllReadBtn = document.getElementById('markAllReadBtn');
    elements.clearAllNotificationsBtn = document.getElementById('clearAllNotificationsBtn');
    
    // Logs elements (activity history)
    elements.logsBellBtn = document.getElementById('logsBellBtn');
    elements.logsBadge = document.getElementById('logsBadge');
    elements.logsModal = document.getElementById('logsModal');
    elements.logsList = document.getElementById('logsList');
    elements.closeLogsModal = document.getElementById('closeLogsModal');
    elements.clearAllLogsBtn = document.getElementById('clearAllLogsBtn');
    
    elements.resetAllSettingsBtn = document.getElementById('resetAllSettingsBtn');
    
    // Save/Load default config
    elements.saveDefaultBtn = document.getElementById('saveDefaultBtn');
    elements.loadDefaultBtn = document.getElementById('loadDefaultBtn');
  }

  /**
   * Attach auth-related event listeners (before login)
   */
  function attachAuthEventListeners() {
    // Login form
    const loginBtn = document.getElementById('loginBtn');
    if (loginBtn) {
      loginBtn.addEventListener('click', handleLogin);
    }
    
    // Register form
    const registerBtn = document.getElementById('registerBtn');
    if (registerBtn) {
      registerBtn.addEventListener('click', handleRegister);
    }
    
    // Reset password
    const resetBtn = document.getElementById('resetBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', handleResetPassword);
    }
    
    // Form switching
    const showRegister = document.getElementById('showRegister');
    if (showRegister) {
      showRegister.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('loginForm').classList.add('hidden');
        document.getElementById('registerForm').classList.remove('hidden');
        document.getElementById('forgotPasswordForm').classList.add('hidden');
      });
    }
    
    const showLogin = document.getElementById('showLogin');
    if (showLogin) {
      showLogin.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('loginForm').classList.remove('hidden');
        document.getElementById('registerForm').classList.add('hidden');
        document.getElementById('forgotPasswordForm').classList.add('hidden');
      });
    }
    
    const showForgotPassword = document.getElementById('showForgotPassword');
    if (showForgotPassword) {
      showForgotPassword.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('loginForm').classList.add('hidden');
        document.getElementById('registerForm').classList.add('hidden');
        document.getElementById('forgotPasswordForm').classList.remove('hidden');
      });
    }
    
    const backToLogin = document.getElementById('backToLogin');
    if (backToLogin) {
      backToLogin.addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('loginForm').classList.remove('hidden');
        document.getElementById('registerForm').classList.add('hidden');
        document.getElementById('forgotPasswordForm').classList.add('hidden');
      });
    }

    const registerBackBtn = document.getElementById('registerBackBtn');
    if (registerBackBtn) {
      registerBackBtn.addEventListener('click', () => {
        document.getElementById('loginForm')?.classList.remove('hidden');
        document.getElementById('registerForm')?.classList.add('hidden');
        document.getElementById('forgotPasswordForm')?.classList.add('hidden');
      });
    }
    
    // Enter key support for auth forms
    document.getElementById('loginPassword')?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') handleLogin();
    });
    document.getElementById('registerConfirmPassword')?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') handleRegister();
    });
    document.getElementById('resetEmail')?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') handleResetPassword();
    });
  }

  /**
   * Handle login
   */
  async function handleLogin() {
    const email = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    const errorEl = document.getElementById('loginError');
    const btn = document.getElementById('loginBtn');
    
    if (!email || !password) {
      showAuthError(errorEl, 'Please enter email and password.');
      return;
    }
    
    btn.disabled = true;
    btn.textContent = 'Signing in...';
    errorEl.classList.add('hidden');
    
    try {
      const user = await FirebaseAuth.login(email, password);
      
      // Sync login with backend and merge settings
      try {
        const syncData = await ApiClient.syncLogin(user.uid, user.email);
        
        // Merge backend settings (including disclaimerAccepted) with local settings
        if (syncData.settings) {
          const localSettings = await StorageModule.getSettings() || {};
          // Local wins so server cannot mark disclaimer accepted over an explicit local "not accepted".
          const mergedSettings = { ...syncData.settings, ...localSettings };
          await StorageModule.saveSettings(mergedSettings);
        }

        // Restore copy allocations from server (DB is authoritative)
        if (syncData.copyAllocations && Object.keys(syncData.copyAllocations).length) {
          const localAlloc = await StorageModule.getCopyAllocations(user.uid);
          // Server wins for any keys it has; keep local-only keys
          const merged = { ...localAlloc, ...syncData.copyAllocations };
          await StorageModule.saveCopyAllocations(user.uid, merged);
        }
      } catch (e) {
        console.warn('Backend sync failed:', e);
      }
    } catch (error) {
      showAuthError(errorEl, error.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign In';
    }
  }

  /**
   * Handle registration
   */
  async function handleRegister() {
    const username = document.getElementById('registerUsername').value.trim();
    const email = document.getElementById('registerEmail').value.trim();
    const password = document.getElementById('registerPassword').value;
    const confirmPassword = document.getElementById('registerConfirmPassword').value;
    const errorEl = document.getElementById('registerError');
    const btn = document.getElementById('registerBtn');
    
    if (!username || !email || !password || !confirmPassword) {
      showAuthError(errorEl, 'Please fill in all fields.');
      return;
    }
    
    if (password !== confirmPassword) {
      showAuthError(errorEl, 'Passwords do not match.');
      return;
    }
    
    if (password.length < 6) {
      showAuthError(errorEl, 'Password must be at least 6 characters.');
      return;
    }
    
    btn.disabled = true;
    btn.textContent = 'Creating account...';
    errorEl.classList.add('hidden');
    
    try {
      const user = await FirebaseAuth.register(email, password, username);
      
      // Register on backend (creates Firestore document)
      try {
        await ApiClient.registerUser(user.uid, user.email, user.displayName);
      } catch (e) {
        console.warn('Backend registration failed:', e);
      }
    } catch (error) {
      showAuthError(errorEl, error.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create Account';
    }
  }

  /**
   * Handle password reset
   */
  async function handleResetPassword() {
    const email = document.getElementById('resetEmail').value.trim();
    const errorEl = document.getElementById('resetError');
    const successEl = document.getElementById('resetSuccess');
    const btn = document.getElementById('resetBtn');
    
    if (!email) {
      showAuthError(errorEl, 'Please enter your email.');
      return;
    }
    
    btn.disabled = true;
    btn.textContent = 'Sending...';
    errorEl.classList.add('hidden');
    successEl.classList.add('hidden');
    
    try {
      await FirebaseAuth.sendPasswordResetEmail(email);
      successEl.textContent = 'Reset link sent! Check your email.';
      successEl.classList.remove('hidden');
    } catch (error) {
      showAuthError(errorEl, error.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Reset Link';
    }
  }

  /**
   * Show auth error message
   */
  function showAuthError(el, message) {
    if (el) {
      el.textContent = message;
      el.classList.remove('hidden');
    }
  }

  /**
   * Attach event listeners
   */
  let _eventListenersAttached = false;
  function attachEventListeners() {
    if (_eventListenersAttached) return;
    _eventListenersAttached = true;
    console.log('[BTEP] Attaching event listeners, tabs found:', elements.tabs ? elements.tabs.length : 0);
    
    // Theme toggle
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    if (themeToggleBtn) themeToggleBtn.addEventListener('click', toggleTheme);

    // Tab switching
    if (elements.tabs && elements.tabs.length > 0) {
      elements.tabs.forEach(tab => {
        console.log('[BTEP] Attaching click to tab:', tab.dataset.tab);
        tab.addEventListener('click', () => {
          console.log('[BTEP] Tab clicked:', tab.dataset.tab);
          try {
            switchTab(tab.dataset.tab);
          } catch (e) {
            console.error('[BTEP] Tab switch error:', e);
            showToast(formatUserError(e, 'Could not open that tab.'), 'error');
          }
        });
      });
    } else {
      console.error('[BTEP] No tabs found! Check if .tab-btn elements exist in DOM');
    }

    const jumpToTradeTabBtn = document.getElementById('jumpToTradeTabBtn');
    if (jumpToTradeTabBtn) {
      jumpToTradeTabBtn.addEventListener('click', () => {
        try {
          switchTab('trade');
        } catch (e) {
          console.error('[BTEP] Trade shortcut:', e);
          showToast(formatUserError(e, 'Could not open Trade.'), 'error');
        }
      });
    }

    const btepNextBannerTradeBtn = document.getElementById('btepNextBannerTradeBtn');
    if (btepNextBannerTradeBtn) {
      btepNextBannerTradeBtn.addEventListener('click', () => {
        hideProfileSavedNextBanner();
        try {
          switchTab('trade');
        } catch (e) {
          console.error('[BTEP] Next-banner Trade:', e);
          showToast(formatUserError(e, 'Could not open Trade.'), 'error');
        }
      });
    }
    const btepNextBannerAddBtn = document.getElementById('btepNextBannerAddBtn');
    if (btepNextBannerAddBtn) {
      btepNextBannerAddBtn.addEventListener('click', () => {
        hideProfileSavedNextBanner();
        state.pendingSetupAccordionOpen = true;
        try {
          switchTab('accounts');
        } catch (e) {
          console.error('[BTEP] Next-banner Add profile:', e);
          showToast(formatUserError(e, 'Could not open Setup.'), 'error');
        }
      });
    }
    const btepNextBannerDismissBtn = document.getElementById('btepNextBannerDismissBtn');
    if (btepNextBannerDismissBtn) {
      btepNextBannerDismissBtn.addEventListener('click', () => hideProfileSavedNextBanner());
    }

    // Close button
    if (elements.minimizeBtn) elements.minimizeBtn.addEventListener('click', toggleMinimize);
    if (elements.expandBtn) elements.expandBtn.addEventListener('click', toggleMinimize);
    if (elements.logoIcon) elements.logoIcon.addEventListener('click', () => {
      window.parent.postMessage({ action: 'closeSidebar' }, '*');
    });
    
    // Toggle switches
    setupToggleListeners();
    
    // Collapsible sections
    document.querySelectorAll('.section-header[data-collapse]').forEach(header => {
      header.addEventListener('click', (e) => {
        if (!e.target.matches('input, label, span.help-icon')) {
          toggleSection(header.dataset.collapse);
        }
      });
    });

    // Initialize collapse arrow directions based on starting state
    document.querySelectorAll('.section-content').forEach(section => {
      const icon = section.previousElementSibling?.querySelector('.collapse-icon');
      if (icon) {
        icon.style.transform = section.classList.contains('collapsed') ? 'rotate(-90deg)' : 'rotate(0)';
      }
    });
    
    // Enable/Disable checkboxes
    if (elements.enableStopLoss) {
      elements.enableStopLoss.addEventListener('change', () => {
        toggleSectionContent('stopLossContent', elements.enableStopLoss.checked);
      });
    }
    
    // Initial Stop Loss and Market Stop Levels sub-enables
    if (elements.enableInitialStopLoss) {
      elements.enableInitialStopLoss.addEventListener('change', () => {
        const initialFields = document.getElementById('initialStopLossContent');
        if (initialFields) {
          initialFields.classList.toggle('hidden', !elements.enableInitialStopLoss.checked);
        }
        refreshDisabledNumericDisplays();
      });
    }
    
    if (elements.enableMarketStopLevels) {
      elements.enableMarketStopLevels.addEventListener('change', () => {
        const marketFields = document.getElementById('marketStopLevelsContent');
        if (marketFields) {
          marketFields.classList.toggle('hidden', !elements.enableMarketStopLevels.checked);
        }
        refreshDisabledNumericDisplays();
      });
    }
    
    if (elements.enableTrailingStop) {
      elements.enableTrailingStop.addEventListener('change', () => {
        toggleSectionContent('trailingStopContent', elements.enableTrailingStop.checked);
        refreshDisabledNumericDisplays();
      });
    }
    
    if (elements.enableTakeProfit) {
      elements.enableTakeProfit.addEventListener('change', () => {
        toggleSectionContent('takeProfitContent', elements.enableTakeProfit.checked);
        refreshDisabledNumericDisplays();
      });
    }
    
    // Protection options
    if (elements.breakevenProtection) {
      elements.breakevenProtection.addEventListener('change', () => {
        if (elements.breakevenFields) elements.breakevenFields.classList.toggle('hidden', !elements.breakevenProtection.checked);
        refreshDisabledNumericDisplays();
      });
    }
    
    if (elements.feeProtection) {
      elements.feeProtection.addEventListener('change', () => {
        if (elements.feeProtectionFields) elements.feeProtectionFields.classList.toggle('hidden', !elements.feeProtection.checked);
        refreshDisabledNumericDisplays();
      });
    }
    
    // Add level buttons
    if (elements.addMarketStopLevel) {
      elements.addMarketStopLevel.addEventListener('click', addMarketStopLevel);
      elements.addMarketStopLevel.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault(); // stop browser advancing focus after key-activated click
          addMarketStopLevel();
        }
      });
    }
    if (elements.addTrailingLevel) {
      elements.addTrailingLevel.addEventListener('click', addTrailingLevel);
      elements.addTrailingLevel.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          addTrailingLevel();
        }
      });
    }
    if (elements.addTakeProfitLevel) {
      elements.addTakeProfitLevel.addEventListener('click', addTakeProfitLevel);
      elements.addTakeProfitLevel.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          addTakeProfitLevel();
        }
      });
    }

    // Delegated remove-button listeners — always reads data-level from the DOM at click time
    // so renumbering never breaks them, and Level 1 is handled automatically.
    if (elements.marketStopLevels) {
      elements.marketStopLevels.addEventListener('click', (e) => {
        const btn = e.target.closest('.remove-level-btn');
        if (!btn) return;
        const levelEl = btn.closest('.stop-level');
        if (!levelEl) return;
        const levelNum = parseInt(levelEl.dataset.level, 10);
        if (Number.isFinite(levelNum)) {
          removeLevel(elements.marketStopLevels, levelNum, '.stop-level');
        } else {
          levelEl.remove();
          renumberLevels(elements.marketStopLevels, '.stop-level');
        }
      });
    }
    if (elements.trailingStopLevels) {
      elements.trailingStopLevels.addEventListener('click', (e) => {
        const btn = e.target.closest('.remove-level-btn');
        if (!btn) return;
        const levelEl = btn.closest('.trailing-level');
        if (!levelEl) return;
        const levelNum = parseInt(levelEl.dataset.level, 10);
        if (Number.isFinite(levelNum)) {
          removeLevel(elements.trailingStopLevels, levelNum, '.trailing-level');
        } else {
          levelEl.remove();
          renumberLevels(elements.trailingStopLevels, '.trailing-level');
        }
      });
    }
    if (elements.takeProfitLevels) {
      elements.takeProfitLevels.addEventListener('click', (e) => {
        const btn = e.target.closest('.remove-level-btn');
        if (!btn) return;
        const levelEl = btn.closest('.tp-level');
        if (!levelEl) return;
        const levelNum = parseInt(levelEl.dataset.level, 10);
        if (Number.isFinite(levelNum)) {
          removeLevel(elements.takeProfitLevels, levelNum, '.tp-level');
        } else {
          levelEl.remove();
          renumberLevels(elements.takeProfitLevels, '.tp-level');
        }
      });
    }
    
    // Action buttons
    if (elements.buyLongBtn) elements.buyLongBtn.addEventListener('click', () => executeTrade('LONG'));
    if (elements.sellShortBtn) elements.sellShortBtn.addEventListener('click', () => executeTrade('SHORT'));
    if (elements.closeAllBtn) elements.closeAllBtn.addEventListener('click', closeAllPositions);
    if (elements.closeLimitLongBtn) elements.closeLimitLongBtn.addEventListener('click', () => closeLimitOrders('LONG'));
    if (elements.closeLimitShortBtn) elements.closeLimitShortBtn.addEventListener('click', () => closeLimitOrders('SHORT'));
    if (elements.quickBuyBtn) elements.quickBuyBtn.addEventListener('click', () => executeTrade('LONG'));
    if (elements.quickSellBtn) elements.quickSellBtn.addEventListener('click', () => executeTrade('SHORT'));
    if (elements.quickCloseBtn) elements.quickCloseBtn.addEventListener('click', closeAllPositions);
    if (elements.quickCancelLongBtn) elements.quickCancelLongBtn.addEventListener('click', () => closeLimitOrders('LONG'));
    if (elements.quickCancelShortBtn) elements.quickCancelShortBtn.addEventListener('click', () => closeLimitOrders('SHORT'));
    
    // Slide lock toggle for quick actions
    if (elements.slideLockBtn) {
      elements.slideLockBtn.addEventListener('click', toggleSlideLock);
    }
    
    // Drag handlers for quick actions container
    if (elements.quickActionsContainer) {
      elements.quickActionsContainer.addEventListener('mousedown', handleDragStart);
      elements.quickActionsContainer.addEventListener('touchstart', handleDragStart, { passive: false });
      document.addEventListener('mousemove', handleDragMove);
      document.addEventListener('touchmove', handleDragMove, { passive: false });
      document.addEventListener('mouseup', handleDragEnd);
      document.addEventListener('touchend', handleDragEnd);
    }
    
    // Restore minimized state from previous session
    const savedMinimized = localStorage.getItem('btep_is_minimized');
    if (savedMinimized === 'true') {
      state.isMinimized = true;
      if (elements.tradeTab) elements.tradeTab.classList.add('hidden');
      if (elements.accountsTab) elements.accountsTab.classList.add('hidden');
      if (elements.minimizedView) elements.minimizedView.classList.remove('hidden');
      if (elements.minimizeBtn) elements.minimizeBtn.classList.add('hidden');
      if (elements.expandBtn) elements.expandBtn.classList.remove('hidden');
      if (elements.tabsContainer) elements.tabsContainer.classList.add('hidden');
      document.getElementById('headerContextStrip')?.classList.add('hidden');
    }

    // Load saved slide offset (must run after minimized view is visible)
    loadSlideOffset();
    
    // Account type toggle (Setup tab)
    if (elements.testnetToggle) elements.testnetToggle.addEventListener('click', () => switchAccountType('testnet'));
    if (elements.liveToggle) elements.liveToggle.addEventListener('click', () => switchAccountType('live'));

    // Trading mode quick-switch pills (Accounts tab)
    const modePaperBtn = document.getElementById('modePaperBtn');
    const modeLiveBtn = document.getElementById('modeLiveBtn');
    if (modePaperBtn) modePaperBtn.addEventListener('click', () => quickSwitchTradingMode('paper'));
    if (modeLiveBtn) modeLiveBtn.addEventListener('click', () => quickSwitchTradingMode('live'));
    
    // Disclaimer checklist progress tracking (Settings tab)
    const disclaimerChecks = document.querySelectorAll('.disclaimer-check');
    const checklistProgress = document.getElementById('checklistProgress');
    const checklistTotal = document.getElementById('checklistTotal');
    
    if (disclaimerChecks.length > 0 && checklistTotal) {
      checklistTotal.textContent = disclaimerChecks.length;
      
      disclaimerChecks.forEach(check => {
        check.addEventListener('change', () => {
          const checkedCount = document.querySelectorAll('.disclaimer-check:checked').length;
          if (checklistProgress) checklistProgress.textContent = checkedCount;
          
          // Final checkbox can only be checked if all items are checked
          if (elements.acceptDisclaimer) {
            const allChecked = checkedCount === disclaimerChecks.length;
            if (!allChecked && elements.acceptDisclaimer.checked) {
              elements.acceptDisclaimer.checked = false;
              if (elements.acceptRiskBtn) elements.acceptRiskBtn.disabled = true;
            }
          }
        });
      });
    }
    
    // Final disclaimer checkbox enables/disables Accept Risk button
    if (elements.acceptDisclaimer) elements.acceptDisclaimer.addEventListener('change', () => {
      const disclaimerChecks = document.querySelectorAll('.disclaimer-check');
      const allItemsChecked = disclaimerChecks.length === 0 || 
        document.querySelectorAll('.disclaimer-check:checked').length === disclaimerChecks.length;
      
      if (elements.acceptRiskBtn) {
        // Only enable if final checkbox is checked AND all items are checked
        if (elements.acceptDisclaimer.checked && !allItemsChecked) {
          showToast('Please check all items in the checklist first', 'warning');
          elements.acceptDisclaimer.checked = false;
          elements.acceptRiskBtn.disabled = true;
        } else {
          elements.acceptRiskBtn.disabled = !elements.acceptDisclaimer.checked;
        }
      }
    });
    
    // Accept Risk button
    if (elements.acceptRiskBtn) {
      elements.acceptRiskBtn.addEventListener('click', handleAcceptRisk);
    }
    const declineLiveSaveBtn = document.getElementById('declineLiveSaveBtn');
    if (declineLiveSaveBtn) {
      declineLiveSaveBtn.addEventListener('click', () => {
        clearLiveSaveDisclaimerFlow({
          message: 'No live profile or keys were saved. You can accept the disclaimer later when you are ready.'
        });
      });
    }

    const accLiveRiskAccept = document.getElementById('acc-live-risk-accept');
    if (accLiveRiskAccept) {
      accLiveRiskAccept.addEventListener('toggle', () => {
        if (!accLiveRiskAccept.open) return;
        document.getElementById('liveDisclaimer')?.classList.remove('hidden');
      });
    }
    
    // Old API key form (keep for backwards compatibility, but deprecate)
    if (elements.saveApiKeys) {
      elements.saveApiKeys.addEventListener('click', saveApiKeys);
    }
    if (elements.testConnection) {
      elements.testConnection.addEventListener('click', testApiConnection);
    }

    // Setup Tab - Profile Creation Form
    const setupSaveProfileBtn = document.getElementById('setupSaveProfileBtn');
    if (setupSaveProfileBtn) {
      setupSaveProfileBtn.addEventListener('click', handleSetupSaveProfile);
      setupSaveProfileBtn.disabled = true; // Disabled until test passes
    }
    
    const setupTestConnectionBtn = document.getElementById('setupTestConnectionBtn');
    if (setupTestConnectionBtn) {
      setupTestConnectionBtn.addEventListener('click', handleSetupTestConnection);
    }

    // Wire the Update API Keys modal's own test / save buttons. The modal
    // is fully self-contained — its close button uses the shared
    // data-close-setup-modal delegation and body-scroll lock.
    const updateKeysTestBtn = document.getElementById('updateKeysTestBtn');
    if (updateKeysTestBtn) {
      updateKeysTestBtn.addEventListener('click', handleUpdateKeysTest);
    }
    const updateKeysSaveBtn = document.getElementById('updateKeysSaveBtn');
    if (updateKeysSaveBtn) {
      updateKeysSaveBtn.addEventListener('click', handleUpdateKeysSave);
    }
    ['updateKeysApiKey', 'updateKeysSecretKey'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => {
          __updateKeysTestPassed = false;
          __updateKeysBinanceUid = null;
          updateKeysUpdateSaveBtnState();
          const tr = document.getElementById('updateKeysTestResult');
          if (tr) { tr.classList.add('hidden'); tr.textContent = ''; }
        });
      }
    });

    // Reset test state when API key fields change
    ['setupProfileApiKey', 'setupProfileSecretKey'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => {
          extensionConnectionTestPassed = false;
          updateSaveButtonState();
        });
      }
    });

    // Add New Profile type: form + disclaimer only (does not switch active trading or API connection).
    const setupProfileTestnetBtn = document.getElementById('setupProfileTestnetBtn');
    const setupProfileLiveBtn = document.getElementById('setupProfileLiveBtn');
    if (setupProfileTestnetBtn) {
      setupProfileTestnetBtn.addEventListener('click', () => {
        void setSetupProfileFormTypeOnly('testnet');
      });
    }
    if (setupProfileLiveBtn) {
      setupProfileLiveBtn.addEventListener('click', () => {
        void setSetupProfileFormTypeOnly('live');
      });
    }

    // Toggle visibility buttons
    document.querySelectorAll('.toggle-visibility').forEach(btn => {
      btn.addEventListener('click', () => toggleInputVisibility(btn.dataset.target));
    });
    
    // Subscription buttons. When `data-action="portal"` is set (by updateSubscriptionUI
    // for users already on an active plan), the click routes to the Stripe billing
    // portal for upgrade/downgrade instead of opening a new checkout session.
    const handlePlanButtonClick = (planId) => async (ev) => {
      const btn = ev.currentTarget;
      if (btn?.dataset?.action === 'portal') {
        return openBillingPortal(btn);
      }
      return subscribe(planId);
    };
    if (elements.subscribeMonthly) elements.subscribeMonthly.addEventListener('click', handlePlanButtonClick('pro_monthly'));
    if (elements.subscribePremium) elements.subscribePremium.addEventListener('click', handlePlanButtonClick('premium_monthly'));
    
    // Instruction tabs — legacy path. Kept for backward-compat if any tenant
    // still has the old inline markup. The new launcher buttons below replace
    // the UX with focused modals.
    if (elements.instructionTabs) {
      elements.instructionTabs.forEach(tab => {
        tab.addEventListener('click', () => switchInstructionTab(tab.dataset.instruction));
      });
    }

    // Setup modals — single document bubble delegate so open/close always work
    // (launchers live inside #appContainer; .setup-modal roots are outside it).
    if (!document.documentElement.dataset.btepSetupModalDelegate) {
      document.documentElement.dataset.btepSetupModalDelegate = '1';
      document.addEventListener('click', (e) => {
        const opener = e.target.closest('[data-open-instruction]');
        if (opener) {
          const which = opener.getAttribute('data-open-instruction');
          if (which) openSetupModal(which);
          return;
        }
        const closer = e.target.closest('[data-close-setup-modal]');
        if (closer) {
          const modal = closer.closest('.setup-modal');
          if (modal) closeSetupModal(modal);
        }
      });
    }

    // ESC closes the topmost visible setup modal. We bind once per popup
    // lifetime; setupModalEscHandler is idempotent.
    document.addEventListener('keydown', setupModalEscHandler);
    
    // Import/Export config buttons
    if (elements.exportConfigBtn) elements.exportConfigBtn.addEventListener('click', exportConfiguration);
    if (elements.importConfigBtn) elements.importConfigBtn.addEventListener('click', () => elements.importConfigFile.click());
    if (elements.importConfigFile) elements.importConfigFile.addEventListener('change', importConfiguration);
    if (elements.resetAllSettingsBtn) elements.resetAllSettingsBtn.addEventListener('click', resetAllSettings);
    
    // Save/Load default config
    if (elements.saveDefaultBtn) elements.saveDefaultBtn.addEventListener('click', saveDefaultConfig);
    if (elements.loadDefaultBtn) elements.loadDefaultBtn.addEventListener('click', loadDefaultConfig);
    
    // Input validation + autocomplete
    if (elements.symbol) {
      setupSymbolAutocomplete();
      elements.symbol.addEventListener('blur', () => {
        // Delay hide so a click on a suggestion can fire first
        setTimeout(hideSymbolSuggestions, 200);
        validateSymbolInput();
      });
    }
    if (elements.leverage) elements.leverage.addEventListener('change', validateLeverageInput);
    
    // Callback rate validation
    document.addEventListener('change', (e) => {
      if (e.target.classList.contains('callback-rate')) {
        validateCallbackRateInput(e.target);
      }
      // Take profit close percentage validation
      if (e.target.classList.contains('tp-close-pct')) {
        // Round to integer as user types
        if (e.target.value !== '' && e.target.value.includes('.')) {
          e.target.value = Math.round(parseFloat(e.target.value));
        }
        updateTakeProfitTotal();
      }
    });
    
    // Callback rate formatting - ensure decimal format (1 -> 1.0)
    document.addEventListener('blur', (e) => {
      if (e.target.classList.contains('callback-rate')) {
        const value = parseFloat(e.target.value);
        if (!isNaN(value)) {
          // Only format values that are already valid 0.1 increments.
          // Invalid inputs like 0.15 should remain visible so the user sees
          // the exact value that failed validation instead of an auto-rounded one.
          const result = ValidationModule.validateCallbackRate(e.target.value);
          if (result.valid) {
            e.target.value = value.toFixed(1);
          }
          validateCallbackRateInput(e.target);
        }
      }
    }, true);
    
    // Order type toggle - show/hide limit price field
    setupOrderTypeToggle();
    
    // Leverage calculation display and liquidation update
    if (elements.leverage) {
      elements.leverage.addEventListener('input', () => {
        // Round to integer (no decimals allowed)
        if (elements.leverage.value.includes('.')) {
          elements.leverage.value = Math.round(parseFloat(elements.leverage.value));
        }
        updateLeverageCalculations();
        updateLiquidationDisplay();
        updateMarginDisplay();
      });
    }
    
    // Notional change updates margin display
    if (elements.notional) elements.notional.addEventListener('input', updateMarginDisplay);
    
    // Initial displays update
    updateLiquidationDisplay();
    updateMarginDisplay();
    updateTakeProfitTotal();
    
    // Auto-save config on changes
    document.querySelectorAll('input, select').forEach(input => {
      input.addEventListener('change', debounce(saveCurrentConfig, 500));
    });
    
    // === Profile Management ===
    const saveProfileBtn = document.getElementById('saveProfileBtn');
    if (saveProfileBtn) saveProfileBtn.addEventListener('click', handleSaveProfile);
    
    const cancelEditProfileBtn = document.getElementById('cancelEditProfileBtn');
    if (cancelEditProfileBtn) cancelEditProfileBtn.addEventListener('click', cancelEditProfile);
    
    // Profile type toggle
    const profileTestnetBtn = document.getElementById('profileTestnetBtn');
    const profileLiveBtn = document.getElementById('profileLiveBtn');
    if (profileTestnetBtn) {
      profileTestnetBtn.addEventListener('click', () => {
        profileTestnetBtn.classList.add('active');
        profileLiveBtn.classList.remove('active');
        document.getElementById('profileType').value = 'testnet';
      });
    }
    if (profileLiveBtn) {
      profileLiveBtn.addEventListener('click', () => {
        profileLiveBtn.classList.add('active');
        profileTestnetBtn.classList.remove('active');
        document.getElementById('profileType').value = 'live';
      });
    }
    
    // Profile visibility toggles — delegate through toggleInputVisibility so
    // the eye-open / eye-off SVG swap happens in one place.
    document.querySelectorAll('.input-with-toggle .toggle-visibility').forEach(btn => {
      btn.addEventListener('click', () => toggleInputVisibility(btn.dataset.target));
    });
    
    // User menu
    const userMenuBtn = document.getElementById('userMenuBtn');
    const userDropdown = document.getElementById('userDropdown');
    if (userMenuBtn && userDropdown) {
      userMenuBtn.addEventListener('click', () => {
        userDropdown.classList.toggle('hidden');
      });
      document.addEventListener('click', (e) => {
        if (!e.target.closest('.user-menu')) {
          userDropdown.classList.add('hidden');
        }
      });
    }
    
    // Sign out: handled by bindLogoutCaptureOnce() on document (capture) so it survives races / missed attach.

    // Manage subscription → smart routing.
    //   • Subscribed users: opens the Stripe Billing Portal (upgrade/downgrade/cancel/update payment).
    //   • Unsubscribed users: scrolls to the plan cards and briefly highlights Pro so they know
    //     where to subscribe first. (The button is kept enabled so the click is not a dead-end.)
    const manageSubBtn = document.getElementById('manageSubBtn');
    if (manageSubBtn) {
      manageSubBtn.addEventListener('click', () => {
        const sub = state.subscription || {};
        const hasActive = ['active', 'trialing'].includes(sub.status)
          && (sub.plan === 'pro' || sub.plan === 'premium');

        if (hasActive) {
          return openBillingPortal(manageSubBtn);
        }

        showToast('Choose a plan below to activate billing.', 'info');
        const plans = document.querySelector('.subscription-plans');
        if (plans) {
          plans.scrollIntoView({ behavior: 'smooth', block: 'center' });
          // Briefly pulse the Pro card so the eye is drawn to a concrete next action.
          const pro = plans.querySelector('[data-plan-card="pro"]');
          if (pro) {
            pro.classList.add('pulse-attention');
            setTimeout(() => pro.classList.remove('pulse-attention'), 1600);
          }
        }
      });
    }
    
    // Multi-account upgrade button
    const upgradeMultiBtn = document.getElementById('upgradeMultiBtn');
    if (upgradeMultiBtn) {
      upgradeMultiBtn.addEventListener('click', () => subscribe('premium_monthly'));
    }
    
    // Accept risk disclaimer checklist in accounts tab
    const disclaimerChecksAccounts = document.querySelectorAll('.disclaimer-check-accounts');
    const checklistProgressAccounts = document.getElementById('checklistProgressAccounts');
    const checklistTotalAccounts = document.getElementById('checklistTotalAccounts');
    const acceptDisclaimerAccounts = document.getElementById('acceptDisclaimerAccounts');
    
    if (disclaimerChecksAccounts.length > 0 && checklistTotalAccounts) {
      checklistTotalAccounts.textContent = disclaimerChecksAccounts.length;
      
      disclaimerChecksAccounts.forEach(check => {
        check.addEventListener('change', () => {
          const checkedCount = document.querySelectorAll('.disclaimer-check-accounts:checked').length;
          if (checklistProgressAccounts) checklistProgressAccounts.textContent = checkedCount;
          
          // Final checkbox can only be checked if all items are checked
          if (acceptDisclaimerAccounts) {
            const allChecked = checkedCount === disclaimerChecksAccounts.length;
            if (!allChecked && acceptDisclaimerAccounts.checked) {
              acceptDisclaimerAccounts.checked = false;
              const btn = document.getElementById('acceptRiskBtnAccounts');
              if (btn) btn.disabled = true;
            }
          }
        });
      });
    }
    
    if (acceptDisclaimerAccounts) {
      acceptDisclaimerAccounts.addEventListener('change', () => {
        const btn = document.getElementById('acceptRiskBtnAccounts');
        const disclaimerChecksAccounts = document.querySelectorAll('.disclaimer-check-accounts');
        const allItemsChecked = disclaimerChecksAccounts.length === 0 || 
          document.querySelectorAll('.disclaimer-check-accounts:checked').length === disclaimerChecksAccounts.length;
        
        if (btn) {
          if (acceptDisclaimerAccounts.checked && !allItemsChecked) {
            showToast('Please check all items in the checklist first', 'warning');
            acceptDisclaimerAccounts.checked = false;
            btn.disabled = true;
          } else {
            btn.disabled = !acceptDisclaimerAccounts.checked;
          }
        }
      });
    }
    
    const acceptRiskBtnAccounts = document.getElementById('acceptRiskBtnAccounts');
    if (acceptRiskBtnAccounts) {
      acceptRiskBtnAccounts.addEventListener('click', async () => {
        if (acceptDisclaimerAccounts && !acceptDisclaimerAccounts.checked) {
          showToast('Please check the acknowledgment box first', 'warning');
          return;
        }
        try {
          const settings = await StorageModule.getSettings() || {};
          settings.disclaimerAccepted = true;
          settings.disclaimerAcceptedAt = Date.now();
          await StorageModule.saveSettings(settings);

          if (btepPendingUpdateKeysModalSave) {
            const p = btepPendingUpdateKeysModalSave;
            btepPendingUpdateKeysModalSave = null;
            resetAcceptRiskButtonLabel();
            try {
              await applyUpdateKeysSaveFromModalPayload(p);
              showToast('Live keys saved. Your acceptance is on file.', 'success', { action: ACTIVITY_ACTION.ACCOUNTS_KEYS_UPDATED });
            } catch (e) {
              showToast(e.message || 'Failed to save keys', 'error');
            }
            state.pendingAccountsLiveDisclaimer = false;
            document.getElementById('liveDisclaimerSection')?.classList.add('hidden');
            syncHeaderTradeEnvironmentDot();
            updateAccountIndicator();
            updateTradingModeSwitcher();
            return;
          }

          const resumeSave = btepResumeSetupSaveAfterDisclaimer;
          if (resumeSave) {
            btepDisclaimerBypassForNextSave = true;
            try {
              await handleSetupSaveProfile();
            } finally {
              btepDisclaimerBypassForNextSave = false;
            }
            resetAcceptRiskButtonLabel();
            state.pendingAccountsLiveDisclaimer = false;
            document.getElementById('liveDisclaimerSection')?.classList.add('hidden');
            syncHeaderTradeEnvironmentDot();
            updateAccountIndicator();
            updateTradingModeSwitcher();
            return;
          }

          showToast('Risk disclaimer accepted. Live trading enabled.', 'success');
          const wasPending = state.pendingAccountsLiveDisclaimer;
          state.pendingAccountsLiveDisclaimer = false;
          document.getElementById('liveDisclaimerSection')?.classList.add('hidden');
          if (wasPending) {
            await quickSwitchTradingMode('live');
          }
        } finally {
          void refreshAccountsLiveDisclaimerSection();
        }
      });
    }

    // Refresh Profiles button
    const refreshProfilesBtn = document.getElementById('refreshProfilesBtn');
    if (refreshProfilesBtn) {
      refreshProfilesBtn.addEventListener('click', async () => {
        refreshProfilesBtn.disabled = true;
        refreshProfilesBtn.innerHTML = '<span style="margin-right:6px">⏳</span> Refreshing...';
        try {
          await syncProfilesFromServer();
          state.profiles = await StorageModule.getAccounts(state.user?.uid);
          await reconcileTradingChainWithProfiles();
          renderProfiles();
          renderSetupProfiles();
          renderActiveAccountSelection();
          showToast('Profiles refreshed!', 'success', { action: ACTIVITY_ACTION.ACCOUNTS_REFRESH });
        } catch (e) {
          showToast(formatUserError(e, 'Failed to refresh profiles'), 'error', { action: ACTIVITY_ACTION.ACCOUNTS_REFRESH });
        } finally {
          refreshProfilesBtn.disabled = false;
          refreshProfilesBtn.innerHTML = '<span class="btn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M20.49 15a9 9 0 0 1-14.85 3.36L1 14"/></svg></span> Refresh Profiles';
        }
      });
    }
    
    // === Notification System ===
    if (elements.notificationBellBtn) {
      elements.notificationBellBtn.addEventListener('click', openNotificationModal);
    }
    if (elements.closeNotificationModal) {
      elements.closeNotificationModal.addEventListener('click', closeNotificationModal);
    }
    if (elements.notificationModal) {
      elements.notificationModal.addEventListener('click', (e) => {
        if (e.target === elements.notificationModal) closeNotificationModal();
      });
    }
    if (elements.markAllReadBtn) {
      elements.markAllReadBtn.addEventListener('click', markAllNotificationsRead);
    }
    if (elements.clearAllNotificationsBtn) {
      elements.clearAllNotificationsBtn.addEventListener('click', clearAllNotifications);
    }
    
    // === Logs System (Activity History) ===
    if (elements.logsBellBtn) {
      elements.logsBellBtn.addEventListener('click', openLogsModal);
    }
    if (elements.closeLogsModal) {
      elements.closeLogsModal.addEventListener('click', closeLogsModal);
    }
    if (elements.logsModal) {
      elements.logsModal.addEventListener('click', (e) => {
        if (e.target === elements.logsModal) closeLogsModal();
      });
    }
    if (elements.clearAllLogsBtn) {
      elements.clearAllLogsBtn.addEventListener('click', clearAllLogs);
    }
    if (elements.logsList) {
      elements.logsList.addEventListener('click', async (e) => {
        const btn = e.target.closest('.log-delete-btn');
        if (!btn || !elements.logsList.contains(btn)) return;
        e.preventDefault();
        e.stopPropagation();
        const id = btn.dataset.logId;
        if (!id || !state.user?.uid) return;
        await StorageModule.deleteLog(state.user.uid, id);
        await renderLogsList();
        updateLogsBadge();
      });
    }

    // Sign out: document capture handler from bindLogoutCaptureOnce() (initialize).

    // Setup shortcuts from Accounts (Plans, Add profile, Live disclaimer)
    const appRoot = document.getElementById('appContainer');
    if (appRoot && !appRoot.dataset.btepSetupJumpBound) {
      appRoot.dataset.btepSetupJumpBound = '1';
      appRoot.addEventListener('click', (e) => {
        const plansBtn = e.target.closest('[data-btep-jump-setup-plans]');
        if (plansBtn) {
          e.preventDefault();
          goToProfilesAndSetup(true);
          setTimeout(() => {
            expandSubscriptionPlansAccordion();
            document.getElementById('subscriptionSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 120);
          return;
        }
        const addBtn = e.target.closest('[data-btep-jump-setup-add-profile]');
        if (addBtn) {
          e.preventDefault();
          goToProfilesAndSetup(true);
          setTimeout(() => {
            openDetailsByIds(['acc-api-profile']);
            scrollSetupToAddProfileForm();
          }, 120);
          return;
        }
        const liveAccBtn = e.target.closest('[data-btep-jump-setup-live-accept]');
        if (liveAccBtn) {
          e.preventDefault();
          goToProfilesAndSetup(true);
          setTimeout(() => {
            openDetailsByIds(['acc-api-profile', 'acc-live-risk-accept']);
            document.getElementById('acc-live-risk-accept')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }, 120);
        }
      });
    }

    // Update notification badge on load
    updateNotificationBadge();
    updateLogsBadge();
  }

  // ========================================
  // PROFILE MANAGEMENT
  // ========================================

  /**
   * Render profiles list in the Accounts tab
   */
  async function renderProfiles() {
    const container = document.getElementById('profilesList');
    const upgradeDiv = document.getElementById('multiAccountUpgrade');
    const infoEl = document.getElementById('accountSelectionInfo');
    const planBadge = document.getElementById('currentPlanBadge');
    const planSubtitle = document.getElementById('planRowSubtitle');

    if (!container) return;

    const sub = state.subscription || {};
    const isActive = ['active', 'trialing'].includes(sub.status);
    const isPremium = state.isPremium;
    const isPro = sub.plan === 'pro' && isActive;

    // Accounts tab plan chip — matches Setup logic so users always see active vs inactive.
    if (planBadge) {
      if (isPremium) {
        planBadge.className = 'plan-badge premium';
        planBadge.textContent = 'Premium · Active';
        planBadge.title = 'Premium: up to five live accounts and copy trading.';
      } else if (sub.plan === 'pro' && isActive) {
        planBadge.className = 'plan-badge pro';
        planBadge.textContent = 'Pro · Active';
        planBadge.title = 'Pro: one live account, advanced stops and targets.';
      } else if (sub.plan === 'pro' || sub.plan === 'premium') {
        planBadge.className = sub.plan === 'premium' ? 'plan-badge premium' : 'plan-badge pro';
        planBadge.textContent = sub.plan === 'premium' ? 'Premium (inactive)' : 'Pro (inactive)';
        planBadge.title = 'Subscription is not active. Renew or resubscribe in Setup.';
      } else {
        planBadge.className = 'plan-badge free';
        planBadge.textContent = 'No Plan';
        planBadge.title = 'Subscribe in Setup to unlock live trading.';
      }
    }
    if (planSubtitle) {
      if (isPremium) {
        planSubtitle.textContent = 'Premium: multi-live execution and copy trading.';
      } else if (isPro) {
        planSubtitle.textContent = 'Pro: one live account and full trade tools below.';
      } else if (sub.plan === 'pro' || sub.plan === 'premium') {
        planSubtitle.textContent = 'Paid plan on file but not active. Check Setup, Subscription.';
      } else {
        planSubtitle.textContent = 'Paper and testnet stay free. Use Setup to subscribe for live.';
      }
    }
    
    if (state.profiles.length === 0) {
      container.innerHTML = `
        <div class="empty-profiles">
          <p>No profiles yet. Open <strong>Setup</strong>, then <strong>API keys &amp; profiles</strong>, and use <strong>Add New Profile</strong>.</p>
        </div>
      `;
      if (upgradeDiv) upgradeDiv.classList.add('hidden');
      clearTradingSessionWhenNoProfiles();
      return;
    }

    // Determine current trading mode - check which profiles are active/enabled
    let activeProfiles = state.profiles.filter(p => state.activeProfileIds.includes(p.id) && p.enabled !== false);
    if (activeProfiles.length === 0) {
      activeProfiles = state.profiles.filter(p => p.enabled !== false);
    }
    const hasLiveSelected = activeProfiles.some(p => p.type === 'live');
    const currentMode = hasLiveSelected ? 'LIVE' : 'TESTNET';
    
    // Update info text
    if (infoEl) {
      infoEl.textContent = 'Use Set main on one profile for trades and balances. Toggle ON or OFF to include accounts.';
    }
    
    // Find the main (primary) profile - load from storage first, fallback to first active
    let mainProfileId = await StorageModule.getMainAccount(state.user?.uid);
    if (!mainProfileId || !state.profiles.find(p => p.id === mainProfileId)) {
      // Fallback: first active or first enabled profile
      mainProfileId = state.activeProfileIds[0] || 
        state.profiles.find(p => p.enabled !== false)?.id || 
        state.profiles[0]?.id;
      // Persist the fallback selection
      if (mainProfileId) {
        await StorageModule.setMainAccount(state.user?.uid, mainProfileId);
      }
    }
    
    // Separate and sort profiles by type
    const testnetProfiles = state.profiles.filter(p => p.type === 'testnet');
    const liveProfiles = state.profiles.filter(p => p.type === 'live');
    
    let html = '';
    
    // Section headers: short labels + count (type badges stay on each card).
    if (testnetProfiles.length > 0) {
      html += `<div class="profile-section-header testnet-header" role="heading" aria-level="4"><span class="profile-section-header-left"><span class="profile-section-dot" aria-hidden="true"></span><span class="profile-section-title">Paper accounts</span><span class="profile-section-count">${testnetProfiles.length}</span></span></div>`;
      html += testnetProfiles.map(profile => renderUnifiedProfileCard(profile, mainProfileId)).join('');
    }

    if (liveProfiles.length > 0) {
      html += `<div class="profile-section-header live-header" role="heading" aria-level="4"><span class="profile-section-header-left"><span class="profile-section-dot" aria-hidden="true"></span><span class="profile-section-title">Live accounts</span><span class="profile-section-count">${liveProfiles.length}</span></span></div>`;
      html += liveProfiles.map(profile => renderUnifiedProfileCard(profile, mainProfileId)).join('');
    }
    
    container.innerHTML = html;
    
    // Show upgrade if not premium and has more than 1 profile
    if (upgradeDiv) {
      upgradeDiv.classList.toggle('hidden', isPremium || state.profiles.length <= 1);
    }

    // Attach main button listeners (set as primary account)
    container.querySelectorAll('.main-account-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const profileId = btn.dataset.profileId;
        await setMainProfile(profileId);
      });
    });

    // Attach toggle listeners
    container.querySelectorAll('.profile-toggle-input').forEach(input => {
      input.addEventListener('change', async (e) => {
        e.stopPropagation();
        const profileId = input.dataset.profileId;
        const enabled = input.checked;
        await toggleProfileEnabled(profileId, enabled);
      });
    });

    // Attach delete listeners
    container.querySelectorAll('.delete-btn[data-delete-profile]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await deleteProfile(btn.dataset.deleteProfile);
      });
    });

    // Attach update-keys listeners. Update Keys now opens a dedicated modal
    // popup (#updateKeysModal) instead of hijacking the Setup tab's Add
    // Profile form. The modal floats over whichever tab the user is on, so
    // there is no tab switching and the Add form stays untouched.
    container.querySelectorAll('.update-keys-btn[data-update-keys]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openUpdateKeysModal(btn.dataset.updateKeys, btn.dataset.profileName, btn.dataset.profileType);
      });
    });

    // Update connection status based on enabled profiles
    updateConnectionStatusFromProfiles();
    
    // Update account indicator based on enabled profiles
    updateAccountIndicator();

    // Sync mode switcher and copy trade UI
    updateTradingModeSwitcher();
    renderCopyTradeSection();
    void refreshAccountsLiveDisclaimerSection();
    syncAccountsAccordionUx();
    try { renderSetupProfiles(); } catch (_) {}
  }

  /**
   * Render a unified profile card with main indicator, balance, toggle, and delete
   */
  function renderUnifiedProfileCard(profile, mainProfileId) {
    const isMain = profile.id === mainProfileId;
    const isActive = state.activeProfileIds.includes(profile.id);
    const isTestnet = profile.type === 'testnet';
    const isEnabled = profile.enabled !== false;
    const balanceData = state.accountBalances[profile.id];
    const hasStaleKeys = balanceData?.staleKeys === true;
    const errorMsg = balanceData?.errorMessage ? getShortErrorMessage(balanceData.errorMessage) : 'Keys Invalid';
    const balanceHtml = getAccountBalanceHtml(profile.id);
    
    // Determine card state classes
    let cardClasses = 'profile-card unified';
    if (isMain) cardClasses += ' main-profile';
    if (isActive) cardClasses += ' active';
    if (!isEnabled) cardClasses += ' profile-disabled';
    if (hasStaleKeys) cardClasses += ' profile-stale-keys';
    
    return `
      <div class="${cardClasses}" data-profile-id="${profile.id}">
        <div class="profile-card-body">
          <div class="profile-card-head">
            <div class="profile-card-lead">
              <button class="main-account-btn ${isMain ? 'is-main' : ''}"
                      type="button"
                      data-profile-id="${profile.id}"
                      title="${isMain ? 'Main account — used for trades and balance display' : 'Set this profile as main'}"
                      aria-label="${isMain ? 'Main account' : 'Set as main account'}"
                      aria-pressed="${isMain ? 'true' : 'false'}"
                      ${!isEnabled || hasStaleKeys ? 'disabled' : ''}>
                <span class="main-account-btn__text" aria-hidden="true">${isMain ? 'Main' : 'Set main'}</span>
              </button>
              <div class="profile-card-icon ${profile.type}" aria-hidden="true">
                <span class="profile-icon-dot"></span>
              </div>
              <div class="profile-card-head-text">
                <div class="profile-card-name">${escapeHtml(profile.name)}</div>
                <div class="profile-card-meta">
                  <span class="profile-type-badge ${profile.type}">${isTestnet ? 'PAPER' : 'LIVE'}</span>
                  
                  ${hasStaleKeys ? `<span class="stale-keys-badge" title="${escapeHtml(balanceData?.errorMessage || '')}"><svg class="stale-keys-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>${escapeHtml(errorMsg)}</span>` : ''}
                </div>
              </div>
            </div>
            <aside class="profile-card-aside" aria-label="Account controls for ${escapeHtml(profile.name)}">
              <label class="profile-toggle" title="${isEnabled ? 'Disable account' : 'Enable account'}">
                <input type="checkbox" class="profile-toggle-input" data-profile-id="${profile.id}" ${isEnabled ? 'checked' : ''}>
                <span class="profile-toggle-slider"></span>
              </label>
              <span class="profile-toggle-label">${isEnabled ? 'ON' : 'OFF'}</span>
              <div class="profile-card-tools" role="group" aria-label="Keys and delete">
                <button type="button" class="profile-action-btn update-keys-btn"
                      data-update-keys="${profile.id}"
                      data-profile-name="${escapeHtml(profile.name)}"
                      data-profile-type="${profile.type}"
                      title="Update API keys"
                      aria-label="Update API keys for ${escapeHtml(profile.name)}"><svg class="update-keys-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="16" r="3.5"/><path d="M10.5 14.5 19 6"/><path d="M16.5 8.5 20 5"/><path d="M18.5 6.5 22 3"/></svg><span class="profile-tool-label">Keys</span></button>
                <button type="button" class="profile-action-btn delete-btn" data-delete-profile="${profile.id}" title="Remove this profile" aria-label="Delete profile ${escapeHtml(profile.name)}"><svg class="profile-delete-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg><span class="profile-tool-label">Remove</span></button>
              </div>
            </aside>
          </div>
          <div class="profile-balance-strip${isTestnet ? ' profile-balance-strip--paper' : ' profile-balance-strip--live'}" role="group" aria-label="Balances">${balanceHtml}</div>
        </div>
      </div>
    `;
  }

  /**
   * Set a profile as the main (primary) account
   */
  async function setMainProfile(profileId) {
    const profile = state.profiles.find(p => p.id === profileId);
    if (!profile || profile.enabled === false) return;
    
    // Persist main account selection
    await StorageModule.setMainAccount(state.user?.uid, profileId);
    
    // Move this profile to the front of activeProfileIds
    const newIds = [profileId, ...state.activeProfileIds.filter(id => id !== profileId)];
    await saveActiveProfileIds(newIds);
    await StorageModule.setActiveAccount(profileId, state.user?.uid);
    await loadAccount(profileId);

    await reconcileTradingChainWithProfiles();

    showToast(`${profile.name} set as main account`, 'success', { action: ACTIVITY_ACTION.ACCOUNTS_MAIN_SET });
    renderProfiles();
  }

  /**
   * Check if any profile is enabled and has API keys configured, then update connection status.
   * Only shows "Connected" when an active profile is loaded and verified via loadAccount().
   * Note: state.profiles don't contain raw API keys (stripped for security),
   * so we check enabled + !needsKeys as a proxy.
   */
  function updateConnectionStatusFromProfiles() {
    const hasReadyProfile = state.profiles.some(p => 
      p.enabled !== false && !p.needsKeys
    );
    // Only show connected if we also verified the connection in loadAccount
    if (!hasReadyProfile) {
      updateConnectionStatus(false);
    }
    // If hasReadyProfile is true, don't override — let loadAccount's testConnection result stand
  }

  /**
   * Toggle profile enabled/disabled state (syncs to backend)
   */
  async function toggleProfileEnabled(profileId, enabled) {
    try {
      // Update on backend
      await ApiClient.request('/profiles', {
        method: 'PATCH',
        body: JSON.stringify({ id: profileId, enabled })
      });

      // Update local state
      const profile = state.profiles.find(p => p.id === profileId);
      if (profile) {
        profile.enabled = enabled;
        // Update enabled state in local storage (don't re-encrypt keys)
        await StorageModule.updateAccountMetadata(profileId, { enabled }, state.user?.uid);
      }

      // If disabled, remove from active selection
      if (!enabled && state.activeProfileIds.includes(profileId)) {
        const newIds = state.activeProfileIds.filter(id => id !== profileId);
        await saveActiveProfileIds(newIds);
        if (newIds.length > 0) {
          await StorageModule.setActiveAccount(newIds[0], state.user?.uid);
          await loadAccount(newIds[0]);
        } else {
          // No profiles left — mark disconnected
          state.isConnected = false;
          updateConnectionStatus(false);
        }
      }

      // If re-enabled, re-configure BinanceAPI with fresh credentials and force time sync
      if (enabled) {
        try {
          // Add to activeProfileIds if not already tracked
          if (!state.activeProfileIds.includes(profileId)) {
            const newIds = [...state.activeProfileIds, profileId];
            await saveActiveProfileIds(newIds);
          }
          await StorageModule.setActiveAccount(profileId, state.user?.uid);
          await loadAccount(profileId);
          BinanceAPI.forceTimeSync();

          // If connection test failed inside loadAccount, revert toggle back to OFF
          if (!state.isConnected) {
            console.warn('[BTEP] Connection failed after enable — reverting toggle to OFF');
            // Get the actual error from most recent balance data if available
            let errMsg = 'Connection failed — account disabled';
            try {
              const creds = await StorageModule.getAccountCredentials(profileId, state.user?.uid);
              if (creds?.apiKey && creds?.secretKey) {
                BinanceAPI.configure({ apiKey: creds.apiKey, secretKey: creds.secretKey, isTestnet: profile.type === 'testnet', marketType: 'USD_FUTURES' });
                const testResult = await BinanceAPI.testConnection();
                if (!testResult.success && testResult.error) {
                  errMsg = testResult.error;
                }
              }
            } catch (_) {}
            if (profile) profile.enabled = false;
            await ApiClient.request('/profiles', {
              method: 'PATCH',
              body: JSON.stringify({ id: profileId, enabled: false })
            });
            await StorageModule.updateAccountMetadata(profileId, { enabled: false }, state.user?.uid);
            const revertIds = state.activeProfileIds.filter(id => id !== profileId);
            await saveActiveProfileIds(revertIds);
            showToast(shortToastText(errMsg), 'error', { action: ACTIVITY_ACTION.ACCOUNTS_TOGGLE });
            renderProfiles();
            updateConnectionStatusFromProfiles();
            updateAccountIndicator();
            return;
          }
        } catch (e) {
          console.warn('[BTEP] Failed to re-load account after enable:', e.message);
        }
      }

      await reconcileTradingChainWithProfiles();
      renderProfiles();
      renderActiveAccountSelection();
      updateConnectionStatusFromProfiles();
    } catch (err) {
      console.error('[BTEP] Toggle profile error:', err);
      showToast(formatUserError(err, 'Failed to toggle account.'), 'error', { action: ACTIVITY_ACTION.ACCOUNTS_TOGGLE });
      // Revert UI
      renderProfiles();
    }
  }

  /**
   * Compact slot counts under Trading profiles (same list as below for keys and toggles).
   */
  function renderSetupProfiles() {
    const countEl = document.getElementById('setupProfileCount');
    const capCallout = document.getElementById('profilesLiveCapCallout');
    if (countEl) {
      const liveUsed = countByType('live');
      const paperUsed = countByType('testnet');
      const liveMax = maxLive();
      const paperMax = maxPaper();
      if (state.profiles.length === 0) {
        countEl.textContent = '';
        countEl.classList.add('hidden');
      } else {
        countEl.classList.remove('hidden');
        countEl.textContent = `Paper ${paperUsed} of ${paperMax} · Live ${liveUsed} of ${liveMax}`;
        countEl.title = 'Profiles on this device. Keys, rename, and delete live in the list below.';
      }
    }
    if (capCallout) {
      const capText = document.getElementById('profilesLiveCapCalloutText');
      const showCap =
        state.profiles.length > 0 &&
        planFeature('liveTrading') &&
        isAddProfileLiveSlotExhausted();
      if (showCap) {
        capCallout.classList.remove('hidden');
        if (capText) capText.textContent = getLiveSlotProfilesCalloutPlain();
      } else {
        capCallout.classList.add('hidden');
        if (capText) capText.textContent = '';
      }
    }
    try { syncSetupAddProfileLiveSlotsUi(); } catch (_) {}
  }

  // ─── Update API Keys Modal ────────────────────────────────────────────
  // The modal owns its own test-passed state so it doesn't collide with the
  // "Add New Profile" form's own test state. Closing the modal resets both.
  let __updateKeysTestPassed = false;
  let __updateKeysBinanceUid = null;
  let __updateKeysCurrent = null; // { id, name, type }

  function openUpdateKeysModal(profileId, profileName, profileType) {
    const modal = document.getElementById('updateKeysModal');
    if (!modal) return;

    __updateKeysCurrent = { id: profileId, name: profileName, type: profileType };
    __updateKeysTestPassed = false;
    __updateKeysBinanceUid = null;

    const nameEl     = document.getElementById('updateKeysProfileName');
    const typeEl     = document.getElementById('updateKeysProfileType');
    const avatarEl   = document.getElementById('updateKeysAvatar');
    const apiKeyEl   = document.getElementById('updateKeysApiKey');
    const secretEl   = document.getElementById('updateKeysSecretKey');
    const saveBtn    = document.getElementById('updateKeysSaveBtn');
    const testBtn    = document.getElementById('updateKeysTestBtn');
    const testResult = document.getElementById('updateKeysTestResult');
    const errorEl    = document.getElementById('updateKeysError');
    const successEl  = document.getElementById('updateKeysSuccess');
    const hintEl     = document.getElementById('updateKeysSaveHint');

    if (nameEl)   nameEl.textContent = profileName || 'Profile';
    if (avatarEl) avatarEl.textContent = (profileName || 'A').charAt(0).toUpperCase();
    if (typeEl) {
      const label = profileType === 'live' ? 'Live' : 'Paper';
      typeEl.textContent = label;
      typeEl.classList.remove('live', 'testnet');
      typeEl.classList.add(profileType === 'live' ? 'live' : 'testnet');
    }
    if (apiKeyEl)   apiKeyEl.value = '';
    if (secretEl)   secretEl.value = '';
    if (saveBtn)    { saveBtn.disabled = true; saveBtn.textContent = 'Update Keys'; }
    if (testBtn)    { testBtn.disabled = false; testBtn.textContent = 'Test Connection'; }
    if (testResult) { testResult.classList.add('hidden'); testResult.textContent = ''; }
    if (errorEl)    { errorEl.classList.add('hidden'); errorEl.textContent = ''; }
    if (successEl)  { successEl.classList.add('hidden'); successEl.textContent = ''; }
    if (hintEl)     hintEl.classList.remove('hidden');

    modal.classList.remove('hidden');
    document.body.classList.add('setup-modal-open');

    const closeBtn = modal.querySelector('.setup-modal-close');
    if (closeBtn) {
      try { closeBtn.focus({ preventScroll: true }); } catch (_) { closeBtn.focus(); }
    }
  }

  function closeUpdateKeysModal() {
    const modal = document.getElementById('updateKeysModal');
    if (!modal) return;
    modal.classList.add('hidden');
    const anyOpen = document.querySelector('.setup-modal:not(.hidden)');
    if (!anyOpen) document.body.classList.remove('setup-modal-open');
    __updateKeysCurrent = null;
    __updateKeysTestPassed = false;
    __updateKeysBinanceUid = null;
  }

  function updateKeysUpdateSaveBtnState() {
    const saveBtn = document.getElementById('updateKeysSaveBtn');
    const hintEl  = document.getElementById('updateKeysSaveHint');
    if (!saveBtn) return;
    saveBtn.disabled = !__updateKeysTestPassed;
    if (hintEl) hintEl.classList.toggle('hidden', __updateKeysTestPassed);
  }

  async function handleUpdateKeysTest() {
    const apiKeyEl = document.getElementById('updateKeysApiKey');
    const secretEl = document.getElementById('updateKeysSecretKey');
    const testBtn  = document.getElementById('updateKeysTestBtn');
    const resultEl = document.getElementById('updateKeysTestResult');
    if (!__updateKeysCurrent) return;

    const apiKey = (apiKeyEl && apiKeyEl.value || '').trim();
    const secretKey = (secretEl && secretEl.value || '').trim();
    if (!apiKey || !secretKey) {
      if (resultEl) {
        resultEl.textContent = 'Enter both API Key and Secret Key before testing.';
        resultEl.className = '';
        resultEl.style.cssText = 'margin-top:8px;padding:8px;border-radius:6px;font-size:12px;background:rgba(239,68,68,0.10);color:#ef4444;border:1px solid rgba(239,68,68,0.30);';
        resultEl.classList.remove('hidden');
      }
      return;
    }

    __updateKeysTestPassed = false;
    __updateKeysBinanceUid = null;
    updateKeysUpdateSaveBtnState();

    if (testBtn) { testBtn.disabled = true; testBtn.textContent = 'Testing...'; }
    if (resultEl) { resultEl.classList.remove('hidden'); resultEl.textContent = 'Testing connection...'; resultEl.style.cssText = 'margin-top:8px;padding:8px;border-radius:6px;font-size:12px;background:var(--bg-tertiary);color:var(--text-secondary);'; }

    try {
      const isTestnet = __updateKeysCurrent.type === 'testnet';
      const savedConfig = BinanceAPI.getConfig ? BinanceAPI.getConfig() : null;
      BinanceAPI.initialize(apiKey, secretKey, isTestnet);
      const account = await BinanceAPI.getAccountInfo();
      if (savedConfig && BinanceAPI.initialize) {
        BinanceAPI.initialize(savedConfig.apiKey, savedConfig.secretKey, savedConfig.isTestnet);
      }
      __updateKeysTestPassed = true;
      __updateKeysBinanceUid = (account && (account.uid || account.accountId)) || null;
      if (resultEl) {
        resultEl.textContent = 'Connection successful. You can now save the updated keys.';
        resultEl.style.cssText = 'margin-top:8px;padding:8px;border-radius:6px;font-size:12px;background:rgba(34,197,94,0.10);color:#22c55e;border:1px solid rgba(34,197,94,0.30);';
      }
    } catch (err) {
      __updateKeysTestPassed = false;
      if (resultEl) {
        resultEl.textContent = (err && err.message) ? err.message : 'Connection failed. Check your keys and try again.';
        resultEl.style.cssText = 'margin-top:8px;padding:8px;border-radius:6px;font-size:12px;background:rgba(239,68,68,0.10);color:#ef4444;border:1px solid rgba(239,68,68,0.30);';
      }
    } finally {
      if (testBtn) { testBtn.disabled = false; testBtn.textContent = 'Test Connection'; }
      updateKeysUpdateSaveBtnState();
    }
  }

  async function handleUpdateKeysSave() {
    if (!__updateKeysCurrent) return;
    if (!__updateKeysTestPassed) return;

    const apiKeyEl  = document.getElementById('updateKeysApiKey');
    const secretEl  = document.getElementById('updateKeysSecretKey');
    const saveBtn   = document.getElementById('updateKeysSaveBtn');
    const errorEl   = document.getElementById('updateKeysError');
    const successEl = document.getElementById('updateKeysSuccess');

    const apiKey = (apiKeyEl && apiKeyEl.value || '').trim();
    const secretKey = (secretEl && secretEl.value || '').trim();
    const profileId = __updateKeysCurrent.id;
    const type = __updateKeysCurrent.type || 'testnet';

    if (type === 'live') {
      const st = await StorageModule.getSettings();
      if (!st?.disclaimerAccepted) {
        btepPendingUpdateKeysModalSave = { profileId, apiKey, secretKey, type };
        showToast('Accept the live risk disclaimer in Setup before saving these keys.', 'warning', { durationMs: 8000 });
        closeUpdateKeysModal();
        await openLiveDisclaimerForBlockedLiveSave();
        if (saveBtn) { saveBtn.textContent = 'Update Keys'; }
        updateKeysUpdateSaveBtnState();
        return;
      }
    }

    if (errorEl) errorEl.classList.add('hidden');
    if (successEl) successEl.classList.add('hidden');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving...'; }

    try {
      // Mirror the exact pathway used by the original inline Update Keys
      // save (see handleSetupSaveProfile → isUpdateMode branch). Writes
      // credentials to storage, clears stale-key cache, then PATCHes the
      // server so the profile is re-enabled with the new keys.
      await StorageModule.updateAccountCredentials(profileId, { apiKey, secretKey, type }, state.user?.uid);
      if (state.accountBalances[profileId]) {
        state.accountBalances[profileId].staleKeys = false;
        state.accountBalances[profileId].error = false;
      }
      const profile = state.profiles.find(p => p.id === profileId);
      if (profile) {
        profile.enabled = true;
        await StorageModule.updateAccountMetadata(profileId, { enabled: true }, state.user?.uid);
        await ApiClient.request('/profiles', {
          method: 'PATCH',
          body: JSON.stringify({ id: profileId, enabled: true, apiKey, secretKey })
        });
      }
      state.profiles = await StorageModule.getAccounts(state.user?.uid);
      await reconcileTradingChainWithProfiles();
      renderProfiles();
      renderSetupProfiles();
      renderActiveAccountSelection();

      applyPostProfileSaveAccordionLayout('other');
      const modalProfName = state.profiles.find((p) => p.id === profileId)?.name || '';
      showProfileSavedNextBanner('keys', { profileName: modalProfName });
      showToast('Keys updated.', 'success', { action: ACTIVITY_ACTION.ACCOUNTS_KEYS_UPDATED });
      closeUpdateKeysModal();
    } catch (err) {
      if (errorEl) {
        errorEl.textContent = (err && err.message) ? err.message : 'Failed to update keys. Please try again.';
        errorEl.classList.remove('hidden');
      }
      const em = (err && err.message) ? err.message : 'Failed to update keys. Please try again.';
      showToast(shortToastText(em), 'error', { action: ACTIVITY_ACTION.ACCOUNTS_KEYS_MODAL_FAIL });
    } finally {
      if (saveBtn) { saveBtn.textContent = 'Update Keys'; }
      updateKeysUpdateSaveBtnState();
    }
  }

  /**
   * Handle Save Profile from Setup tab (calls backend API)
   */
  // Track whether extension connection test passed
  let extensionConnectionTestPassed = false;
  let extensionConnectionBinanceUid = null;
  /** After user clicks Save on a live profile without disclaimer, Accept runs save again with this flag. */
  let btepDisclaimerBypassForNextSave = false;
  /** True while waiting for disclaimer accept to resume Setup Save Profile. */
  let btepResumeSetupSaveAfterDisclaimer = false;
  /** Update Keys modal: save payload held until live disclaimer is accepted. */
  let btepPendingUpdateKeysModalSave = null;

  /**
   * Header dot + mode label: grey = no profiles; amber = profiles exist but none enabled;
   * green = Paper ready/connected or connected live; red pulse = Live + enabled but not connected.
   */
  function syncHeaderTradeEnvironmentDot() {
    const dot = elements.headerStatusDot;
    if (!dot) return;
    const cluster = elements.headerStatusCluster;
    const modeEl = elements.headerStatusMode;
    const liveContext = state.accountType === 'live';
    const modeShort = liveContext ? 'Live' : 'Paper';
    const profiles = Array.isArray(state.profiles) ? state.profiles : [];
    const hasAnyProfile = profiles.length > 0;
    const hasEnabledProfile =
      hasAnyProfile && !profiles.every(p => p.enabled === false);

    dot.classList.remove(
      'live-env',
      'paper-env',
      'online',
      'offline',
      'accounts-ready',
      'header-dot--idle',
      'header-dot--needs-enable'
    );

    const setCluster = (title, modeText) => {
      if (cluster) {
        cluster.title = title;
        cluster.setAttribute('aria-label', title);
      }
      if (modeEl) modeEl.textContent = modeText || '';
    };

    if (!hasAnyProfile) {
      dot.classList.add('header-dot--idle');
      setCluster(
        'No accounts on this device. Add a profile in Setup, Paper or Live, to trade.',
        ''
      );
      return;
    }

    if (!hasEnabledProfile) {
      dot.classList.add('header-dot--needs-enable');
      setCluster(
        `${modeShort}: every saved profile is off. Turn one on under Trading profiles to trade.`,
        modeShort
      );
      return;
    }

    if (state.isConnected) {
      dot.classList.add('online');
      dot.classList.add(liveContext ? 'live-env' : 'paper-env');
      setCluster(
        liveContext
          ? 'Live: connected. Real funds. Stream active.'
          : 'Paper: connected to testnet. Stream active.',
        modeShort
      );
      return;
    }

    dot.classList.add('offline');
    dot.classList.add(liveContext ? 'live-env' : 'paper-env');
    if (liveContext) {
      setCluster(
        'Live: enabled profile but not connected. Orders will not run until the Binance stream connects.',
        modeShort
      );
    } else {
      dot.classList.add('accounts-ready');
      setCluster(
        'Paper: enabled profile. The stream connects when you trade or refresh.',
        modeShort
      );
    }
  }

  function resetAcceptRiskButtonLabel() {
    const acceptBtn = document.getElementById('acceptRiskBtn');
    if (acceptBtn?.dataset?.btepAcceptRiskLabelDefault) {
      acceptBtn.textContent = acceptBtn.dataset.btepAcceptRiskLabelDefault;
      delete acceptBtn.dataset.btepAcceptRiskLabelDefault;
    }
  }

  function clearLiveSaveDisclaimerFlow(opts = {}) {
    let cleared = false;
    if (btepResumeSetupSaveAfterDisclaimer) {
      btepResumeSetupSaveAfterDisclaimer = false;
      cleared = true;
    }
    if (btepPendingUpdateKeysModalSave) {
      btepPendingUpdateKeysModalSave = null;
      cleared = true;
    }
    resetAcceptRiskButtonLabel();
    if (cleared && opts.message && !opts.silent) {
      showToast(opts.message, 'info');
    }
  }

  async function openLiveDisclaimerForBlockedLiveSave() {
    goToProfilesAndSetup(true);
    await setSetupProfileFormTypeOnly('live');
    openDetailsByIds(['acc-api-profile', 'acc-live-risk-accept']);
    const accAccept = document.getElementById('acc-live-risk-accept');
    const wrap = document.getElementById('liveDisclaimer');
    if (wrap) wrap.classList.remove('hidden');
    const finalSection = document.getElementById('disclaimerFinalSection');
    if (finalSection) finalSection.style.removeProperty('display');
    try {
      setDisclaimerCollapsed(false);
    } catch (_) {}
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        accAccept?.querySelector?.('.setup-accordion__summary')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
    const acceptBtn = document.getElementById('acceptRiskBtn');
    if (acceptBtn && (btepResumeSetupSaveAfterDisclaimer || btepPendingUpdateKeysModalSave)) {
      if (!acceptBtn.dataset.btepAcceptRiskLabelDefault) {
        acceptBtn.dataset.btepAcceptRiskLabelDefault = acceptBtn.textContent.trim();
      }
      acceptBtn.textContent = btepPendingUpdateKeysModalSave
        ? 'Accept disclaimer and save live keys'
        : 'Accept disclaimer and save live profile';
    }
  }

  async function applyUpdateKeysSaveFromModalPayload(p) {
    const profileId = p.profileId;
    const { apiKey, secretKey, type } = p;
    await StorageModule.updateAccountCredentials(profileId, { apiKey, secretKey, type }, state.user?.uid);
    if (state.accountBalances[profileId]) {
      state.accountBalances[profileId].staleKeys = false;
      state.accountBalances[profileId].error = false;
    }
    const profile = state.profiles.find(pr => pr.id === profileId);
    if (profile) {
      profile.enabled = true;
      await StorageModule.updateAccountMetadata(profileId, { enabled: true }, state.user?.uid);
      await ApiClient.request('/profiles', {
        method: 'PATCH',
        body: JSON.stringify({ id: profileId, enabled: true, apiKey, secretKey })
      });
    }
    state.profiles = await StorageModule.getAccounts(state.user?.uid);
    await reconcileTradingChainWithProfiles();
    renderProfiles();
    renderSetupProfiles();
    renderActiveAccountSelection();
    applyPostProfileSaveAccordionLayout('other');
    const modalProfName = state.profiles.find(pr => pr.id === profileId)?.name || '';
    showProfileSavedNextBanner('keys', { profileName: modalProfName });
  }

  /**
   * Check if a Binance account UID is already used by another profile.
   * Actively fetches UIDs for existing profiles that don't have one stored.
   * Falls back to API key comparison when UIDs are unavailable (e.g. testnet).
   * @param {string|null} newUid - UID of the new keys being saved
   * @param {string|null} excludeId - Profile ID being edited (exclude from check)
   * @param {string|null} newApiKey - API key of the new profile (fallback check)
   * @returns {object|null} - The duplicate profile, or null if no duplicate
   */
  async function checkDuplicateBinanceAccount(newUid, excludeId = null, newApiKey = null) {
    const existingProfiles = await StorageModule.getAccounts(state.user?.uid);

    // Save current BinanceAPI config to restore after checking
    const savedConfig = BinanceAPI.getConfig ? BinanceAPI.getConfig() : null;

    try {
      for (const profile of existingProfiles) {
        if (profile.id === excludeId) continue;
        if (profile.needsKeys) continue;

        let profileUid = profile.binanceUid;

        // If this profile has no stored UID, fetch it now and backfill
        if (!profileUid) {
          try {
            const creds = await StorageModule.getAccountCredentials(profile.id, state.user?.uid);
            if (creds.apiKey && creds.secretKey) {
              // Fallback: if no UID available, compare API keys directly
              if (!newUid && newApiKey && creds.apiKey && creds.apiKey.trim() === newApiKey.trim()) {
                return profile; // same API key = same account
              }
              BinanceAPI.configure({
                apiKey: creds.apiKey,
                secretKey: creds.secretKey,
                isTestnet: profile.type === 'testnet',
                marketType: 'USD_FUTURES'
              });
              profileUid = profile.type === 'testnet' && typeof BinanceAPI.fetchSpotAccountUid === 'function'
                ? await BinanceAPI.fetchSpotAccountUid()
                : await BinanceAPI.getAccountUid();
              // Backfill for future checks
              if (profileUid) {
                await StorageModule.updateAccountMetadata(profile.id, { binanceUid: profileUid }, state.user?.uid);
              } else if (newApiKey && creds.apiKey && creds.apiKey.trim() === newApiKey.trim()) {
                // UID fetch failed for both — fall back to API key match
                return profile;
              }
            }
          } catch (e) {
            console.warn(`[BTEP] Could not fetch UID for profile ${profile.name}:`, e.message);
            // Even on error, check API key match as last resort
            try {
              const creds = await StorageModule.getAccountCredentials(profile.id, state.user?.uid);
              if (newApiKey && creds.apiKey && creds.apiKey.trim() === newApiKey.trim()) {
                return profile;
              }
            } catch (_) {}
            continue;
          }
        }

        if (profileUid && newUid && profileUid === newUid) {
          return profile; // duplicate found
        }
      }
      return null; // no duplicate
    } finally {
      // Restore BinanceAPI config
      if (savedConfig) {
        BinanceAPI.configure(savedConfig);
      }
    }
  }

  async function handleSetupSaveProfile() {
    const nameEl = document.getElementById('setupProfileName');
    const typeEl = document.getElementById('setupProfileType');
    const apiKeyEl = document.getElementById('setupProfileApiKey');
    const secretKeyEl = document.getElementById('setupProfileSecretKey');
    const errorEl = document.getElementById('setupProfileError');
    const successEl = document.getElementById('setupProfileSuccess');
    const btn = document.getElementById('setupSaveProfileBtn');
    const markProfileFormError = (msg, toastKind = 'warning') => {
      if (errorEl) { errorEl.textContent = msg; errorEl.classList.remove('hidden'); }
      syncAccountsAccordionUx();
      showToast(shortToastText(msg), toastKind, { action: ACTIVITY_ACTION.ACCOUNTS_PROFILE_FORM });
    };

    // Check if we're in update-keys mode
    const updateKeysId = btn?.dataset.updateKeysId || null;
    const isUpdateMode = !!updateKeysId;

    const name = nameEl?.value.trim();
    const type = typeEl?.value || 'testnet';
    const apiKey = apiKeyEl?.value.trim();
    const secretKey = secretKeyEl?.value.trim();
    
    // Hide previous messages
    if (errorEl) errorEl.classList.add('hidden');
    if (successEl) successEl.classList.add('hidden');
    
    // Validation
    if (!name) {
      markProfileFormError('Profile name is required');
      return;
    }
    if (!apiKey) {
      markProfileFormError('API Key is required');
      return;
    }
    if (!secretKey) {
      markProfileFormError('Secret Key is required');
      return;
    }
    if (!extensionConnectionTestPassed) {
      markProfileFormError('You must test the connection first. Click "Test Connection".');
      return;
    }

    // Per-plan caps (Free: 0 live + 5 paper; Pro: 1 live + 5 paper; Premium: 5 live + 1 paper)
    if (type === 'live') {
      if (!planFeature('liveTrading')) {
        markProfileFormError('Live trading requires an active subscription. Choose Pro or Premium to continue.');
        return;
      }
      if (countByType('live') >= maxLive()) {
        const detail = state.planId === 'pro'
          ? getLiveSlotCapHintPlain()
          : `Your plan allows up to ${maxLive()} live account(s). Remove one in Trading profiles to add another.`;
        markProfileFormError(detail);
        void syncSetupAddProfileLiveSlotsUi();
        document.getElementById('setupLiveSlotsHint')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
    } else {
      if (countByType('testnet') >= maxPaper()) {
        markProfileFormError(`Maximum ${maxPaper()} paper account(s) reached. Delete one first.`);
        return;
      }
    }

    // Check for duplicate Binance account
    const dupCheckUid = extensionConnectionBinanceUid;
    if (dupCheckUid) {
      const duplicate = await checkDuplicateBinanceAccount(dupCheckUid, null, apiKey);
      if (duplicate) {
        markProfileFormError(`This Binance account is already connected as "${duplicate.name}". Only add keys for accounts you own or are authorized to trade; each profile must be a different Binance identity (or an allowed sub-account).`);
        return;
      }
    } else {
      // No UID from test - try to fetch now for the check
      try {
        BinanceAPI.configure({
          apiKey, secretKey,
          isTestnet: type === 'testnet',
          marketType: 'USD_FUTURES'
        });
        let freshUid = await BinanceAPI.getAccountUid();
        if (!freshUid && type === 'testnet' && typeof BinanceAPI.fetchSpotAccountUid === 'function') {
          freshUid = await BinanceAPI.fetchSpotAccountUid();
        }
        if (freshUid) {
          const duplicate = await checkDuplicateBinanceAccount(freshUid, null, apiKey);
          if (duplicate) {
            markProfileFormError(`This Binance account is already connected as "${duplicate.name}". Only add keys for accounts you own or are authorized to trade; each profile must be a different Binance identity (or an allowed sub-account).`);
            return;
          }
          extensionConnectionBinanceUid = freshUid;
        } else {
          // No UID available (testnet) - check by API key
          const duplicate = await checkDuplicateBinanceAccount(null, null, apiKey);
          if (duplicate) {
            markProfileFormError(`This API key is already connected as "${duplicate.name}". Only use keys you own or are authorized to use; duplicate Binance identities are blocked.`);
            return;
          }
        }
      } catch (e) {
        console.warn('[BTEP] Could not fetch UID for duplicate check:', e.message);
        // Still check by API key as fallback
        const duplicate = await checkDuplicateBinanceAccount(null, null, apiKey);
        if (duplicate) {
          markProfileFormError(`This API key is already connected as "${duplicate.name}". Only use keys you own or are authorized to use; duplicate Binance identities are blocked.`);
          return;
        }
      }
    }

    if (type === 'live') {
      const settings = await StorageModule.getSettings();
      if (!settings?.disclaimerAccepted && !btepDisclaimerBypassForNextSave) {
        btepResumeSetupSaveAfterDisclaimer = true;
        markProfileFormError(
          'Live profiles use real funds on the exchange. Read the risk disclaimer below and accept it to finish saving. Your API keys are not stored until you do.'
        );
        showToast(
          'Open Accept live disclaimer below, complete the checklist, then Save again. Nothing is stored until you accept.',
          'warning',
          { durationMs: 10000 }
        );
        await openLiveDisclaimerForBlockedLiveSave();
        return;
      }
    }
    btepResumeSetupSaveAfterDisclaimer = false;

    // Disable button and show loading (spinner + dim) so the save has visible motion
    if (btn) {
      btn.disabled = true;
      btn.classList.add('btn-saving');
      btn.innerHTML = '<span class="inline-spinner" aria-hidden="true"></span> Saving…';
    }
    
    try {
      if (isUpdateMode) {
        // UPDATE KEYS MODE: update credentials on existing profile
        await StorageModule.updateAccountCredentials(updateKeysId, { apiKey, secretKey, type }, state.user?.uid);
        // Mark stale keys as resolved in local balance cache
        if (state.accountBalances[updateKeysId]) {
          state.accountBalances[updateKeysId].staleKeys = false;
          state.accountBalances[updateKeysId].error = false;
        }
        // Re-enable the profile
        const profile = state.profiles.find(p => p.id === updateKeysId);
        if (profile) {
          profile.enabled = true;
          await StorageModule.updateAccountMetadata(updateKeysId, { enabled: true }, state.user?.uid);
          await ApiClient.request('/profiles', {
            method: 'PATCH',
            body: JSON.stringify({ id: updateKeysId, enabled: true, apiKey, secretKey })
          });
        }
        extensionConnectionTestPassed = false;
        extensionConnectionBinanceUid = null;
        state.profiles = await StorageModule.getAccounts(state.user?.uid);
        await reconcileTradingChainWithProfiles();
        renderProfiles();
        renderSetupProfiles();
        renderActiveAccountSelection();
        // Legacy inline update-keys reset (kept for back-compat — the new
        // flow opens a dedicated modal, but if an old code path ever lands
        // here we still reset the form cleanly).
        const heading = document.querySelector('.profile-form-section h4');
        if (heading) heading.textContent = 'Add New Profile';
        if (btn) delete btn.dataset.updateKeysId;
        if (nameEl) nameEl.value = '';
        if (apiKeyEl) apiKeyEl.value = '';
        if (secretKeyEl) secretKeyEl.value = '';
        updateSaveButtonState();
        if (successEl) {
          successEl.textContent = 'Keys updated successfully. Account re-enabled.';
          successEl.classList.remove('hidden');
          setTimeout(() => successEl.classList.add('hidden'), 5000);
        }
        applyPostProfileSaveAccordionLayout('other');
        const updatedProfName = state.profiles.find((p) => p.id === updateKeysId)?.name || '';
        showProfileSavedNextBanner('keys', { profileName: updatedProfName });
        showToast('Keys updated.', 'success', { action: ACTIVITY_ACTION.ACCOUNTS_KEYS_UPDATED });
      } else {
        const priorProfileCount = state.profiles.length;
        // CREATE MODE: Call backend API to create profile (include binanceUid for server-side duplicate check)
        const result = await ApiClient.saveProfile({ name, type, apiKey, secretKey, binanceUid: extensionConnectionBinanceUid || null });
      
        if (result.error) {
          throw new Error(result.error);
        }
      
        extensionConnectionTestPassed = false;
      
        // Sync profiles from server to get the new one
        await syncProfilesFromServer();
        state.profiles = await StorageModule.getAccounts(state.user?.uid);

        // Store Binance UID on the newly created profile for duplicate detection (local cache)
        const savedBinanceUid = extensionConnectionBinanceUid;
        if (extensionConnectionBinanceUid && result.profileId) {
          await StorageModule.updateAccountMetadata(result.profileId, { binanceUid: extensionConnectionBinanceUid }, state.user?.uid);
          state.profiles = await StorageModule.getAccounts(state.user?.uid);
        }
        extensionConnectionBinanceUid = null;

        await reconcileTradingChainWithProfiles();

        // Update UI
        renderProfiles();
        renderSetupProfiles();
        renderActiveAccountSelection();

        // Clear form
        if (nameEl) nameEl.value = '';
        if (apiKeyEl) apiKeyEl.value = '';
        if (secretKeyEl) secretKeyEl.value = '';
      
        await setSetupProfileFormTypeOnly('testnet');
      
        // Reset save button state
        updateSaveButtonState();
      
        // Show success
        const savedUidDisplay = savedBinanceUid ? ` (UID: ${savedBinanceUid})` : '';
        if (successEl) {
          successEl.textContent = `Profile created successfully!${savedUidDisplay}`;
          successEl.classList.remove('hidden');
          setTimeout(() => successEl.classList.add('hidden'), 5000);
        }
      
        const isFirstProfile = priorProfileCount === 0 && state.profiles.length === 1;
        applyPostProfileSaveAccordionLayout(isFirstProfile ? 'first' : 'other');
        showProfileSavedNextBanner(isFirstProfile ? 'first' : 'another', { profileName: name });
        if (isFirstProfile) {
          showToast('First profile saved.', 'success', {
            action: ACTIVITY_ACTION.ACCOUNTS_PROFILE_FIRST,
            durationMs: 4800
          });
        } else {
          showToast(`Profile saved${savedUidDisplay}`, 'success', { action: ACTIVITY_ACTION.ACCOUNTS_PROFILE_SAVED });
        }
      }
      
    } catch (err) {
      console.error('[BTEP] Save profile error:', err);
      markProfileFormError(err.message || 'Failed to save profile', 'error');
    } finally {
      if (btn) {
        btn.classList.remove('btn-saving');
        btn.disabled = false;
        btn.textContent = btn.dataset.updateKeysId ? 'Update Keys' : 'Save Profile';
      }
    }
  }

  /**
   * Update save button state based on test status
   */
  function updateSaveButtonState() {
    const btn = document.getElementById('setupSaveProfileBtn');
    const hint = document.getElementById('setupSaveHint');
    const typeEl = document.getElementById('setupProfileType');
    const typeNow = typeEl?.value || 'testnet';
    const liveCapLock =
      typeNow === 'live' &&
      planFeature('liveTrading') &&
      isAddProfileLiveSlotExhausted();
    if (btn) {
      btn.disabled = liveCapLock || !extensionConnectionTestPassed;
      if (liveCapLock) {
        btn.title = getLiveSlotCapHintPlain();
      } else {
        btn.title = extensionConnectionTestPassed ? '' : 'Test connection first';
      }
    }
    if (hint) {
      // Render an SVG warning icon + text instead of the legacy unicode glyph
      // so it matches the production icon language used in the disclaimer and
      // setup-modal callouts.
      if (extensionConnectionTestPassed) {
        hint.innerHTML = '';
      } else {
        hint.innerHTML = '<span class="save-hint-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></span>Test the connection before saving.';
      }
      hint.classList.toggle('hidden', extensionConnectionTestPassed);
    }
  }

  /**
   * Test connection with API keys from Setup tab
   */
  async function handleSetupTestConnection() {
    const typeEl = document.getElementById('setupProfileType');
    const apiKeyEl = document.getElementById('setupProfileApiKey');
    const secretKeyEl = document.getElementById('setupProfileSecretKey');
    const errorEl = document.getElementById('setupProfileError');
    const successEl = document.getElementById('setupProfileSuccess');
    const btn = document.getElementById('setupTestConnectionBtn');
    const markTestErr = (msg) => {
      if (errorEl) { errorEl.textContent = msg; errorEl.classList.remove('hidden'); }
      syncAccountsAccordionUx();
      showToast(shortToastText(msg), 'error', { action: ACTIVITY_ACTION.ACCOUNTS_CONNECTION_FAIL });
    };

    const type = typeEl?.value || 'testnet';
    const apiKey = apiKeyEl?.value.trim();
    const secretKey = secretKeyEl?.value.trim();
    const marketType = elements.marketType?.value || 'USD_FUTURES';
    
    // Hide previous messages
    if (errorEl) errorEl.classList.add('hidden');
    if (successEl) successEl.classList.add('hidden');
    
    if (!apiKey || !secretKey) {
      markTestErr('Enter API Key and Secret Key to test');
      return;
    }

    if (type === 'live' && planFeature('liveTrading') && isAddProfileLiveSlotExhausted()) {
      markTestErr(getLiveSlotCapHintPlain());
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Testing...';
    }

    extensionConnectionTestPassed = false;
    extensionConnectionBinanceUid = null;
    
    try {
      // Strategy: Try direct browser connection first (faster, no Vercel geo-restriction issues)
      // Fall back to backend if direct fails
      let result = null;
      let directErrMsg = null;
      const configSnapshotBeforeTest = typeof BinanceAPI.getConfig === 'function' ? BinanceAPI.getConfig() : null;

      // Attempt 1: Direct from browser using BinanceAPI module
      try {
        BinanceAPI.configure({
          apiKey,
          secretKey,
          isTestnet: type === 'testnet',
          marketType: marketType
        });
        const directResult = await BinanceAPI.testConnection();
        if (directResult.success) {
          result = directResult;
        } else {
          directErrMsg = directResult.error || null;
        }
      } catch (directErr) {
        directErrMsg = directErr.message;
        console.warn('[BTEP] Direct connection test failed, trying backend:', directErr.message);
      }

      // Paper selected but keys are actually Live: Futures testnet fails; Live probe succeeds.
      if (type === 'testnet' && (!result || !result.success)) {
        const emsg = `${directErrMsg || ''} ${(result && result.error) || ''}`.toLowerCase();
        const maybeWrongEnv = emsg.includes('invalid') || emsg.includes('-2015') || emsg.includes('-2008') || emsg.includes('rejected') || emsg.includes('signature') || emsg.includes('api-key');
        if (maybeWrongEnv) {
          try {
            BinanceAPI.configure({ apiKey, secretKey, isTestnet: false, marketType });
            const liveProbe = await BinanceAPI.testConnection();
            if (liveProbe && liveProbe.success) {
              markTestErr('These keys work on Binance Live (real funds), not on the official futures/spot testnets. Switch type to Live (subscription required to save a live profile), or create separate Paper keys on testnet.binancefuture.com (USD-M) or testnet.binance.vision (spot) — not demo.binance.com.');
              return;
            }
          } catch (_) { /* ignore */ }
          finally {
            if (configSnapshotBeforeTest) BinanceAPI.configure(configSnapshotBeforeTest);
            else {
              BinanceAPI.configure({ apiKey, secretKey, isTestnet: true, marketType });
            }
          }
        }
      }

      // Attempt 2: Via backend (if direct failed)
      if (!result || !result.success) {
        try {
          const backendResult = await ApiClient.request('/test-connection', {
            method: 'POST',
            body: JSON.stringify({ apiKey, secretKey, type, marketType })
          });
          if (backendResult.success) {
            result = backendResult;
          } else if (!result) {
            // Suppress geo-restriction backend errors — the direct test is more reliable
            const isGeoError = (backendResult.error || '').includes('geo-restricted');
            result = {
              success: false,
              error: isGeoError
                ? (directErrMsg || `Connection failed. Check key/secret and Paper vs Live. Paper keys must be from testnet.binancefuture.com or testnet.binance.vision — not demo.binance.com or live keys.`)
                : backendResult.error
            };
          }
        } catch (backendErr) {
          console.warn('[BTEP] Backend connection test also failed:', backendErr.message);
          if (!result) {
            result = { success: false, error: directErrMsg || 'Connection test failed. Check your API key and secret, and ensure the correct account type is selected.' };
          }
        }
      }

      if (result && result.success) {
        extensionConnectionTestPassed = true;
        extensionConnectionBinanceUid = result.accountUid != null ? String(result.accountUid) : null;
        if (!extensionConnectionBinanceUid) {
          try {
            BinanceAPI.configure({ apiKey, secretKey, isTestnet: type === 'testnet', marketType });
            extensionConnectionBinanceUid = await BinanceAPI.getAccountUid();
          } catch (e) { /* ignore */ }
        }
        if (!extensionConnectionBinanceUid && type === 'testnet' && typeof BinanceAPI.fetchSpotAccountUid === 'function') {
          try {
            BinanceAPI.configure({ apiKey, secretKey, isTestnet: true, marketType });
            const sid = await BinanceAPI.fetchSpotAccountUid();
            if (sid) extensionConnectionBinanceUid = String(sid);
          } catch (e) { /* Spot testnet may be disabled on this key — duplicate check falls back to exact API key */ }
        }
        updateSaveButtonState();
        if (successEl) {
          // SVG check + plain text — matches the production icon language and
          // avoids the legacy unicode ✓ that didn't pair visually with the
          // surrounding UI.
          const uidDisplay = extensionConnectionBinanceUid ? ` &middot; Account UID: ${escapeHtml(String(extensionConnectionBinanceUid))}` : '';
          const balanceStr = parseFloat(result.balance || 0).toFixed(2);
          const freeLiveNote = type === 'live' && !planFeature('liveTrading')
            ? ` <span class="conn-success-note">Live keys verified — subscribe in <strong>Setup → Plans</strong> before you can save a live profile on the Free plan.</span>`
            : '';
          successEl.innerHTML = `<svg class="conn-success-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg><span class="conn-success-text">Connection successful. Balance: <strong>${balanceStr} USDT</strong>${uidDisplay}${freeLiveNote}</span>`;
          successEl.classList.remove('hidden');
        }
        showToast('API connection verified!', 'success', { action: ACTIVITY_ACTION.ACCOUNTS_CONNECTION_OK });
      } else {
        throw new Error((result && result.error) || 'Connection failed');
      }
    } catch (err) {
      console.error('[BTEP] Test connection error:', err);
      extensionConnectionTestPassed = false;
      extensionConnectionBinanceUid = null;
      updateSaveButtonState();
      let errMsg = err.message || 'Connection test failed';
      if (type === 'testnet') {
        errMsg += ' For Paper, keys must be issued on Binance testnets: testnet.binancefuture.com (futures) or testnet.binance.vision (spot). Keys from demo.binance.com or from a live Binance account will fail here while Paper is selected.';
      }
      markTestErr(errMsg);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Test Connection';
      }
      syncAccountsAccordionUx();
    }
  }

  /**
   * Render a single account item for the selection list
   */
  function renderAccountItem(profile, inputType) {
    const isEnabled = profile.enabled !== false;
    const balanceHtml = getAccountBalanceHtml(profile.id);
    if (profile.needsKeys) {
      return `
        <div class="active-account-item disabled" title="Connect API keys first" style="opacity:0.45;cursor:not-allowed;">
          <input type="${inputType}" name="activeProfile" value="${profile.id}" disabled>
          <div class="account-main">
            <span class="account-label">${escapeHtml(profile.name)}</span>
            <div class="account-balances">${balanceHtml}</div>
          </div>
          <span class="account-type">
            <span class="needs-keys-badge"><svg class="stale-keys-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>Connect Keys</span>
          </span>
        </div>
      `;
    }
    // Check for stale/deleted API keys
    const balanceData = state.accountBalances[profile.id];
    if (balanceData?.staleKeys) {
      const errorMsg = balanceData?.errorMessage ? getShortErrorMessage(balanceData.errorMessage) : 'Keys Invalid';
      return `
        <div class="active-account-item disabled" title="${escapeHtml(balanceData?.errorMessage || 'API keys may have been deleted or revoked on Binance')}" style="opacity:0.55;cursor:not-allowed;">
          <input type="${inputType}" name="activeProfile" value="${profile.id}" disabled>
          <div class="account-main">
            <span class="account-label">${escapeHtml(profile.name)}</span>
            <div class="account-balances">${balanceHtml}</div>
          </div>
          <span class="account-type">
            <span class="needs-keys-badge"><svg class="stale-keys-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>${escapeHtml(errorMsg)}</span>
          </span>
        </div>
      `;
    }
    if (!isEnabled) {
      return `
        <div class="active-account-item disabled" title="Account disabled. Enable it in the Accounts tab." style="opacity:0.45;cursor:not-allowed;">
          <input type="${inputType}" name="activeProfile" value="${profile.id}" disabled>
          <div class="account-main">
            <span class="account-label">${escapeHtml(profile.name)}</span>
            <div class="account-balances">${balanceHtml}</div>
          </div>
          <span class="account-type">
            <span class="profile-type-badge disabled-badge">OFF</span>
          </span>
        </div>
      `;
    }
    const isSelected = state.activeProfileIds.includes(profile.id);
    const typeLabel = profile.type === 'live' ? 'Live' : 'Paper';
    return `
      <div class="active-account-item ${isSelected ? 'selected' : ''}" data-profile-id="${profile.id}">
        <input type="${inputType}" name="activeProfile" ${isSelected ? 'checked' : ''} value="${profile.id}">
        <div class="account-main">
          <span class="account-label">${escapeHtml(profile.name)}</span>
          <div class="account-balances">${balanceHtml}</div>
        </div>
        <span class="account-type">
          <span class="profile-type-badge ${profile.type}">${typeLabel}</span>
        </span>
      </div>
    `;
  }

  function formatBalanceValue(value) {
    const n = parseFloat(value);
    if (!Number.isFinite(n)) return '--';
    return n.toFixed(2);
  }

  function balanceChipRow(label, valueHtml, extraClass = '') {
    const ec = extraClass ? ` ${extraClass}` : '';
    return `<span class="balance-chip${ec}"><span class="balance-chip-label">${label}</span><span class="balance-chip-value">${valueHtml}</span></span>`;
  }

  function getAccountBalanceHtml(profileId) {
    if (state.isRefreshingBalances && !state.accountBalances[profileId]) {
      return balanceChipRow('Spot', '…') + balanceChipRow('Futures', '…');
    }

    const balance = state.accountBalances[profileId];
    if (!balance) {
      return balanceChipRow('Spot', '— USDT') + balanceChipRow('Futures', '— USDT');
    }

    if (balance.error) {
      if (balance.staleKeys) {
        const errorMsg = balance.errorMessage ? getShortErrorMessage(balance.errorMessage) : 'API keys invalid';
        return `<span class="balance-chip balance-chip--full stale-keys" title="${escapeHtml(balance.errorMessage || '')}"><span class="balance-chip-label">Balance</span><span class="balance-chip-value balance-chip-value--error"><svg class="stale-keys-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>${escapeHtml(errorMsg)}</span></span>`;
      }
      return '<span class="balance-chip balance-chip--full error-balance"><span class="balance-chip-label">Balance</span><span class="balance-chip-value balance-chip-value--error"><svg class="stale-keys-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>Connection error</span></span>';
    }

    return balanceChipRow('Spot', `${formatBalanceValue(balance.spot)} USDT`) +
      balanceChipRow('Futures', `${formatBalanceValue(balance.futures)} USDT`);
  }

  /**
   * Check if an error message indicates deleted/invalid API keys on Binance.
   * Binance error codes: -2015 = Invalid API-key/ip/permissions, -2008 = Invalid Api-Key ID
   */
  function isStaleKeyError(errorMsg) {
    if (!errorMsg) return false;
    const msg = errorMsg.toLowerCase();
    return msg.includes('-2015') || msg.includes('-2008') ||
      msg.includes('invalid api-key') || msg.includes('invalid api key') ||
      msg.includes('api-key format invalid') || msg.includes('api key does not exist');
  }

  /**
   * Convert API error message to a short user-friendly message
   */
  function getShortErrorMessage(errorMsg) {
    if (!errorMsg) return 'Error';
    const msg = errorMsg.toLowerCase();
    
    // IP restriction errors
    if (msg.includes('ip') && (msg.includes('restrict') || msg.includes('whitelist') || msg.includes('not allowed'))) {
      return 'IP Not Whitelisted';
    }
    if (msg.includes('-2015') && msg.includes('ip')) {
      return 'IP Not Whitelisted';
    }
    
    // Invalid/deleted API key errors
    if (msg.includes('-2015') || msg.includes('invalid api-key') || msg.includes('invalid api key')) {
      return 'Invalid API Key';
    }
    if (msg.includes('-2008') || msg.includes('api key does not exist') || msg.includes('api-key format invalid')) {
      return 'API Key Deleted';
    }
    
    // Permission errors
    if (msg.includes('permission') || msg.includes('unauthorized')) {
      return 'No Permission';
    }
    
    // Network/connection errors
    if (msg.includes('timeout') || msg.includes('network') || msg.includes('econnrefused')) {
      return 'Connection Failed';
    }
    
    // Rate limit
    if (msg.includes('rate limit') || msg.includes('-1015')) {
      return 'Rate Limited';
    }
    
    // Generic - truncate if too long
    if (errorMsg.length > 20) {
      return errorMsg.substring(0, 17) + '...';
    }
    return errorMsg;
  }

  async function refreshAccountBalances() {
    if (state.isRefreshingBalances || !state.profiles || state.profiles.length === 0) return;
    state.isRefreshingBalances = true;

    try {
      const balances = { ...state.accountBalances };

      for (const profile of state.profiles) {
        if (profile.needsKeys) {
          balances[profile.id] = { error: true };
          continue;
        }

        // Decrypt credentials (state.profiles don't contain raw keys)
        let credentials;
        try {
          credentials = await StorageModule.getAccountCredentials(profile.id, state.user?.uid);
        } catch (e) {
          balances[profile.id] = { error: true, staleKeys: false, errorMessage: 'Failed to decrypt credentials' };
          continue;
        }

        if (!credentials.apiKey || !credentials.secretKey) {
          balances[profile.id] = { error: true };
          continue;
        }

        const baseConfig = {
          apiKey: credentials.apiKey,
          secretKey: credentials.secretKey,
          isTestnet: profile.type === 'testnet'
        };

        BinanceAPI.configure({ ...baseConfig, marketType: 'SPOT' });
        const spotResult = await BinanceAPI.testConnection();

        BinanceAPI.configure({ ...baseConfig, marketType: 'USD_FUTURES' });
        const futuresResult = await BinanceAPI.testConnection();

        // Backfill binanceUid if not stored yet
        if (!profile.binanceUid && futuresResult.accountUid) {
          await StorageModule.updateAccountMetadata(profile.id, { binanceUid: futuresResult.accountUid }, state.user?.uid);
          profile.binanceUid = futuresResult.accountUid;
        }

        balances[profile.id] = {
          spot: spotResult.success ? parseFloat(spotResult.balance || 0) : null,
          futures: futuresResult.success ? parseFloat(futuresResult.balance || 0) : null,
          error: !(spotResult.success || futuresResult.success),
          errorMessage: !(spotResult.success || futuresResult.success)
            ? (futuresResult.error || spotResult.error || 'Connection failed')
            : null,
          staleKeys: !(spotResult.success || futuresResult.success) && isStaleKeyError(futuresResult.error || spotResult.error)
        };
      }

      state.accountBalances = balances;
      renderActiveAccountSelection();
    } catch (error) {
      console.warn('[BTEP] refreshAccountBalances failed:', error.message);
    } finally {
      state.isRefreshingBalances = false;

      // Restore configured active account after temporary balance checks.
      try {
        const activeAccountId = await StorageModule.getActiveAccount(state.user?.uid);
        if (activeAccountId) {
          await loadAccount(activeAccountId);
        }
      } catch (restoreErr) {
        console.warn('[BTEP] Failed to restore active account after balance refresh:', restoreErr.message);
      }

      renderActiveAccountSelection();
    }
  }

  /**
   * Console log trade history and positions for active accounts
   */
  async function logActiveAccountsHistory() {
    console.log('[BTEP] ========== ACTIVE ACCOUNTS HISTORY ==========');
    
    if (!state.activeProfileIds || state.activeProfileIds.length === 0) {
      console.log('[BTEP] No active profiles selected');
      return;
    }
    
    for (const profileId of state.activeProfileIds) {
      const profile = state.profiles.find(p => p.id === profileId);
      if (!profile) {
        console.log(`[BTEP] Profile ${profileId} - Not found`);
        continue;
      }
      
      // Decrypt credentials for this profile
      let credentials;
      try {
        credentials = await StorageModule.getAccountCredentials(profileId, state.user?.uid);
      } catch (e) {
        console.log(`[BTEP] Profile ${profileId} - Missing API keys`);
        continue;
      }
      
      if (!credentials.apiKey || !credentials.secretKey) {
        console.log(`[BTEP] Profile ${profileId} - Missing API keys`);
        continue;
      }
      
      console.log(`[BTEP] ===== Profile: ${profile.name} (${profile.type}) =====`);
      
      // Configure BinanceAPI for this profile
      const baseConfig = {
        apiKey: credentials.apiKey,
        secretKey: credentials.secretKey,
        isTestnet: profile.type !== 'live'
      };
      
      // Test USD-M Futures
      try {
        BinanceAPI.configure({ ...baseConfig, marketType: 'USD_FUTURES' });
        
        // Get positions
        const positions = await BinanceAPI.getPositions();
        const activePositions = positions.filter(p => parseFloat(p.positionAmt) !== 0);
        console.log(`[BTEP] USD-M Futures Positions (${activePositions.length}):`, activePositions);
        
        // Get open orders
        const openOrders = await BinanceAPI.getOpenOrders();
        console.log(`[BTEP] USD-M Futures Open Orders (${openOrders.length}):`, openOrders);
        
        // Get trade history
        const trades = await BinanceAPI.getUserTrades(null, 20);
        console.log(`[BTEP] USD-M Futures Recent Trades (${trades.length}):`, trades);
        
      } catch (err) {
        console.error(`[BTEP] USD-M Futures Error for ${profile.name}:`, err.message);
      }
      
      // Test Spot
      try {
        BinanceAPI.configure({ ...baseConfig, marketType: 'SPOT' });
        
        // Get open orders
        const spotOrders = await BinanceAPI.getOpenOrders();
        console.log(`[BTEP] Spot Open Orders (${spotOrders.length}):`, spotOrders);
        
        // Get trade history (requires symbol for spot)
        // Skip spot trades since symbol is required
        
      } catch (err) {
        console.error(`[BTEP] Spot Error for ${profile.name}:`, err.message);
      }
    }
    
    console.log('[BTEP] ========== END HISTORY ==========');
  }

  /**
   * Render active account selection - now unified with renderProfiles
   */
  function renderActiveAccountSelection() {
    // Unified view: just call renderProfiles which handles everything now
    renderProfiles();
  }

  /**
   * Update account indicator based on active profiles
   * Shows LIVE if any live accounts are selected/enabled, otherwise TESTNET
   */
  function updateAccountIndicator() {
    const badge = elements.accountIndicator?.querySelector('.account-badge');
    
    // First check SELECTED profiles for trading
    const selectedProfiles = state.profiles.filter(p => state.activeProfileIds.includes(p.id) && p.enabled !== false);
    let hasLiveAccount = selectedProfiles.some(p => p.type === 'live');
    let hasTestnetAccount = selectedProfiles.some(p => p.type === 'testnet');
    
    // If no profiles are selected, check ENABLED profiles
    if (selectedProfiles.length === 0) {
      const enabledProfiles = state.profiles.filter(p => p.enabled !== false);
      hasLiveAccount = enabledProfiles.some(p => p.type === 'live');
      hasTestnetAccount = enabledProfiles.some(p => p.type === 'testnet');
    }
    
    // Prioritize LIVE over TESTNET if both are present
    if (hasLiveAccount) {
      if (badge) { badge.className = 'account-badge live'; badge.textContent = 'LIVE'; }
      state.accountType = 'live';
    } else if (hasTestnetAccount) {
      if (badge) { badge.className = 'account-badge testnet'; badge.textContent = 'TESTNET'; }
      state.accountType = 'testnet';
    } else {
      if (badge) { badge.className = 'account-badge testnet'; badge.textContent = 'NO ACCOUNT'; }
      state.accountType = 'testnet';
    }
    
    // Update Trade tab label to show LIVE, PAPER, or NO ACCOUNT
    if (elements.tradeTabBtn) {
      const allOff = state.profiles.length > 0 && state.profiles.every(p => p.enabled === false);
      const noProfiles = state.profiles.length === 0;
      if (allOff || noProfiles) {
        elements.tradeTabBtn.innerHTML = '<span class="no-account-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg></span><span class="no-account-text">NO ACCOUNT</span>';
        elements.tradeTabBtn.classList.add('no-account');
        elements.tradeTabBtn.classList.remove('paper-mode', 'live-mode');
      } else {
        const isLive = state.accountType === 'live';
        elements.tradeTabBtn.textContent = isLive ? 'LIVE' : 'PAPER';
        elements.tradeTabBtn.classList.remove('no-account', 'paper-mode', 'live-mode');
        elements.tradeTabBtn.classList.add(isLive ? 'live-mode' : 'paper-mode');
      }
    }
    
    // Do not sync Setup API Connection toggles here — they follow loadAccount / switchAccountType /
    // syncSetupFormToTradingIntent. Syncing from selection alone breaks manual Paper/Live clicks in Setup.
    syncHeaderTradeEnvironmentDot();
  }

  /**
   * Handle account selection change (multi-select limits depend on plan).
   */
  async function handleAccountSelection() {
    const container = document.getElementById('activeAccountsList');
    if (!container) return;
    const checkedInputs = container.querySelectorAll('input:checked');
    let selectedIds = Array.from(checkedInputs).map(input => input.value);
    
    if (!planFeature('liveTrading') && selectedIds.length > 1) {
      showToast('Upgrade to Pro or Premium to select multiple accounts for trading.', 'warning', { action: ACTIVITY_ACTION.ACCOUNTS_SELECTION });
      renderActiveAccountSelection();
      return;
    }

    const maxTradingSelections = state.isPremium ? 5 : (planFeature('liveTrading') ? 2 : 1);
    if (selectedIds.length > maxTradingSelections) {
      showToast(`Your plan allows up to ${maxTradingSelections} profile(s) selected at once for trading.`, 'warning', { action: ACTIVITY_ACTION.ACCOUNTS_SELECTION });
      renderActiveAccountSelection();
      return;
    }
    
    await saveActiveProfileIds(selectedIds);
    await reconcileTradingChainWithProfiles();

    const finalIds = state.activeProfileIds;
    // Check if any live accounts selected (need subscription check)
    const hasLiveAccount = state.profiles.some(p => finalIds.includes(p.id) && p.type === 'live');
    if (hasLiveAccount) {
      const hasAccess = await StorageModule.hasPremiumAccess();
      if (!hasAccess) {
        showToast('Live profiles need an active subscription. Open Setup, then Plans.', 'warning', { action: ACTIVITY_ACTION.ACCOUNTS_SELECTION });
      }
      
      const settings = await StorageModule.getSettings();
      if (!settings.disclaimerAccepted) {
        state.pendingAccountsLiveDisclaimer = true;
      } else {
        state.pendingAccountsLiveDisclaimer = false;
      }
    } else {
      state.pendingAccountsLiveDisclaimer = false;
    }
    await refreshAccountsLiveDisclaimerSection();

    renderActiveAccountSelection();

    const hasPaperSel = state.profiles.some(p => finalIds.includes(p.id) && p.type === 'testnet');
    let modeText = 'TESTNET';
    if (hasLiveAccount && hasPaperSel) modeText = 'LIVE + PAPER';
    else if (hasLiveAccount) modeText = 'LIVE';
    showToast(`${finalIds.length} account(s) selected for trading (${modeText})`, 'success');
    renderCopyTradeSection();
  }

  /**
   * Handle save profile
   */
  async function handleSaveProfile() {
    const name = document.getElementById('profileName').value.trim();
    const type = document.getElementById('profileType').value;
    const apiKey = document.getElementById('profileApiKey').value.trim();
    const secretKey = document.getElementById('profileSecretKey').value.trim();
    const editId = document.getElementById('editProfileId').value;
    const errorEl = document.getElementById('profileFormError');
    
    if (!name) {
      showProfileError('Please enter a profile name.');
      return;
    }
    if (!apiKey || !secretKey) {
      showProfileError('Please enter both API Key and Secret Key.');
      return;
    }
    if (apiKey.length < 20 || secretKey.length < 20) {
      showProfileError('Invalid API key format.');
      return;
    }
    
    // Per-plan caps
    if (!editId) {
      if (type === 'live') {
        if (!planFeature('liveTrading')) {
          showProfileError('Live trading requires an active subscription. Choose Pro or Premium to continue.');
          return;
        }
        if (countByType('live') >= maxLive()) {
          const detail = state.planId === 'pro'
            ? getLiveSlotCapHintPlain()
            : `Your plan allows up to ${maxLive()} live account(s). Remove one in Trading profiles to add another.`;
          showProfileError(detail);
          void syncSetupAddProfileLiveSlotsUi();
          document.getElementById('setupLiveSlotsHint')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          return;
        }
      } else {
        if (countByType('testnet') >= maxPaper()) {
          showProfileError(`Maximum ${maxPaper()} paper account(s) allowed. Delete one to add another.`);
          return;
        }
      }
    }

    // Check live account requires subscription (belt-and-suspenders)
    if (type === 'live') {
      const hasAccess = await StorageModule.hasPremiumAccess();
      if (!hasAccess) {
        showProfileError('Live trading requires an active subscription.');
        return;
      }
    }
    
    errorEl?.classList.add('hidden');
    
    try {
      // Test connection before saving
      BinanceAPI.configure({
        apiKey,
        secretKey,
        isTestnet: type === 'testnet',
        marketType: elements.marketType?.value || 'USD_FUTURES'
      });
      
      const testResult = await BinanceAPI.testConnection();
      if (!testResult.success) {
        showProfileError(`Connection failed: ${testResult.error}`);
        return;
      }

      // Check for duplicate Binance account (same UID = same account, different API keys)
      const binanceUid = testResult.accountUid != null ? String(testResult.accountUid) : await BinanceAPI.getAccountUid();
      const duplicate = await checkDuplicateBinanceAccount(binanceUid, editId || null, apiKey);
      if (duplicate) {
        showProfileError(`This Binance account is already connected as "${duplicate.name}". Only add keys for accounts you own or are authorized to trade; each profile must be a different Binance identity (or an allowed sub-account).`);
        return;
      }
      // If no UID and no duplicate found by UID, also check by API key for testnet
      if (!binanceUid) {
        const apiKeyDup = await checkDuplicateBinanceAccount(null, editId || null, apiKey);
        if (apiKeyDup) {
          showProfileError(`This API key is already connected as "${apiKeyDup.name}". Only use keys you own or are authorized to use; duplicate Binance identities are blocked.`);
          return;
        }
      }
      
      // Save account (per-user, keyed by UID)
      const accountId = await StorageModule.saveAccount({
        id: editId || undefined,
        apiKey,
        secretKey,
        type,
        name,
        binanceUid: binanceUid || null
      }, state.user?.uid);

      // Sync profile (including API keys) to Firestore for backup
      if (state.user) {
        try {
          const token = await FirebaseAuth.getIdToken();
          const stored = await chrome.storage.local.get(['btep_backend_url']);
          const baseUrl = (stored.btep_backend_url || 'https://binanceconnect.vercel.app').replace(/\/api$/, '');
          await fetch(`${baseUrl}/api/profiles`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ id: editId || accountId, name, type, apiKey, secretKey, binanceUid: binanceUid || null })
          });
        } catch (syncErr) {
          console.warn('Profile sync to server failed (local save succeeded):', syncErr.message);
        }
      }

      const uidMsg = binanceUid ? ` (UID: ${binanceUid})` : '';
      showToast(editId ? `Profile updated!${uidMsg}` : `Profile saved!${uidMsg}`, 'success');
      
      // Clear form
      clearProfileForm();
      
      // Reload profiles
      state.profiles = await StorageModule.getAccounts(state.user?.uid);
      await reconcileTradingChainWithProfiles();
      renderProfiles();
      renderActiveAccountSelection();
      await loadSavedAccounts();
      
    } catch (error) {
      showProfileError(`Error: ${error.message}`);
    }
  }

  /**
   * Edit a profile - populate form with existing data
   */
  async function editProfile(profileId) {
    const profile = state.profiles.find(p => p.id === profileId);
    if (!profile) return;
    
    document.getElementById('profileFormTitle').textContent = 'Edit Profile';
    document.getElementById('profileName').value = profile.name;
    document.getElementById('profileType').value = profile.type;
    document.getElementById('editProfileId').value = profile.id;
    
    // Set type toggle
    const testnetBtn = document.getElementById('profileTestnetBtn');
    const liveBtn = document.getElementById('profileLiveBtn');
    testnetBtn.classList.toggle('active', profile.type === 'testnet');
    liveBtn.classList.toggle('active', profile.type === 'live');
    
    // API keys need to be re-entered for security
    document.getElementById('profileApiKey').value = '';
    document.getElementById('profileApiKey').placeholder = 'Re-enter API Key to update';
    document.getElementById('profileSecretKey').value = '';
    document.getElementById('profileSecretKey').placeholder = 'Re-enter Secret Key to update';
    
    document.getElementById('cancelEditProfileBtn').classList.remove('hidden');
    document.getElementById('saveProfileBtn').textContent = 'Update Profile';
    
    // Scroll to form
    document.querySelector('.profile-form-section')?.scrollIntoView({ behavior: 'smooth' });
  }

  /**
   * Cancel editing a profile
   */
  function cancelEditProfile() {
    clearProfileForm();
  }

  /**
   * Clear the profile form
   */
  function clearProfileForm() {
    document.getElementById('profileFormTitle').textContent = 'Add New Profile';
    document.getElementById('profileName').value = '';
    document.getElementById('profileApiKey').value = '';
    document.getElementById('profileApiKey').placeholder = 'Enter your API Key';
    document.getElementById('profileSecretKey').value = '';
    document.getElementById('profileSecretKey').placeholder = 'Enter your Secret Key';
    document.getElementById('profileType').value = 'testnet';
    document.getElementById('editProfileId').value = '';
    document.getElementById('cancelEditProfileBtn').classList.add('hidden');
    document.getElementById('saveProfileBtn').textContent = 'Save Profile';
    document.getElementById('profileFormError')?.classList.add('hidden');
    
    // Reset type toggle
    document.getElementById('profileTestnetBtn')?.classList.add('active');
    document.getElementById('profileLiveBtn')?.classList.remove('active');
  }

  /**
   * Delete a profile
   */
  async function deleteProfile(profileId) {
    if (!confirm('Delete this profile? This cannot be undone.')) return;
    
    await StorageModule.deleteAccount(profileId, state.user?.uid);

    // Sync delete to Firestore
    if (state.user) {
      try {
        const token = await FirebaseAuth.getIdToken();
        const stored = await chrome.storage.local.get(['btep_backend_url']);
        const baseUrl = (stored.btep_backend_url || 'https://binanceconnect.vercel.app').replace(/\/api$/, '');
        await fetch(`${baseUrl}/api/profiles?id=${encodeURIComponent(profileId)}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${token}` }
        });
      } catch (syncErr) {
        console.warn('Profile delete sync failed (local delete succeeded):', syncErr.message);
      }
    }
    
    // Remove from active selections
    state.activeProfileIds = state.activeProfileIds.filter(id => id !== profileId);
    await saveActiveProfileIds(state.activeProfileIds);
    
    // Reload
    state.profiles = await StorageModule.getAccounts(state.user?.uid);
    await pruneCopyAllocationsToExistingProfiles();
    await reconcileTradingChainWithProfiles();
    renderProfiles();
    renderSetupProfiles();
    renderActiveAccountSelection();
    await loadSavedAccounts();

    const noneLeft = state.profiles.length === 0;
    showToast(
      noneLeft ? 'Profile deleted. No accounts left on this device. Add one in Setup when you are ready.' : 'Profile removed.',
      'success',
      { action: ACTIVITY_ACTION.ACCOUNTS_PROFILE_DELETED }
    );
  }

  /**
   * Accounts tab Paper / Live pills.
   * Paper (all plans): activate a paper profile if possible, then open Setup with testnet + Add Profile.
   * Live (free): Subscription section only.
   * Live (paid): disclaimer in Setup if needed; else activate live profile, sync Setup to Live + Add Profile.
   */
  async function quickSwitchTradingMode(target) {
    const targetType = target === 'live' ? 'live' : 'testnet';
    const canUseLive = planFeature('liveTrading');

    if (target === 'live' && !canUseLive) {
      goToProfilesAndSetup(true);
      setTimeout(() => {
        expandSubscriptionPlansAccordion();
        document.getElementById('subscriptionSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
      return;
    }

    // Paper: every plan — Setup + testnet add-profile (and select a paper account when one exists)
    if (target === 'paper') {
      const paperList = state.profiles.filter(p => p.type === 'testnet');
      let activeName = '';
      if (paperList.length > 0) {
        const enabledCandidate = paperList.find(p => p.enabled !== false);
        const chosen = enabledCandidate || paperList[0];
        if (!enabledCandidate) {
          chosen.enabled = true;
          await StorageModule.saveAccount(chosen, state.user?.uid);
          state.profiles = await StorageModule.getAccounts(state.user?.uid);
        }
        await saveActiveProfileIds([chosen.id]);
        await reconcileTradingChainWithProfiles();
        activeName = chosen.name;
      }
      goToProfilesAndSetup(true);
      await syncSetupFormToTradingIntent('testnet');
      state.pendingAccountsLiveDisclaimer = false;
      await refreshAccountsLiveDisclaimerSection();
      scrollSetupToAddProfileForm();
      setTimeout(() => document.getElementById('setupProfileName')?.focus(), 150);
      updateAccountIndicator();
      updateTradingModeSwitcher();
      renderActiveAccountSelection();
      renderCopyTradeSection();
      return;
    }

    const candidates = state.profiles.filter(p => p.type === 'live' && p.enabled !== false);

    if (candidates.length === 0) {
      goToProfilesAndSetup(true);
      setTimeout(async () => {
        await syncSetupFormToTradingIntent('live');
        state.accountType = 'live';
        const s = await StorageModule.getSettings();
        openDetailsByIds(
          s?.disclaimerAccepted
            ? ['acc-api-profile']
            : ['acc-api-profile', 'acc-live-risk-accept']
        );
        if (s?.disclaimerAccepted) {
          scrollSetupToAddProfileForm();
        }
        updateTradingModeSwitcher();
        syncHeaderTradeEnvironmentDot();
        document.getElementById('setupProfileName')?.focus();
      }, 100);
      return;
    }

    if (target === 'live') {
      const settings = await StorageModule.getSettings();
      if (!settings?.disclaimerAccepted) {
        state.pendingAccountsLiveDisclaimer = false;
        await refreshAccountsLiveDisclaimerSection();
        goToProfilesAndSetup(true);
        await syncSetupFormToTradingIntent('live');
        state.accountType = 'live';
        setTimeout(() => {
          openDetailsByIds(['acc-api-profile', 'acc-live-risk-accept']);
          updateTradingModeSwitcher();
          syncHeaderTradeEnvironmentDot();
        }, 140);
        return;
      }
      state.pendingAccountsLiveDisclaimer = false;
    }

    const profile = candidates[0];
    await saveActiveProfileIds([profile.id]);
    await reconcileTradingChainWithProfiles();

    await syncSetupFormToTradingIntent(targetType);
    goToProfilesAndSetup(true);
    setTimeout(() => {
      try {
        openDetailsByIds(['acc-profiles', 'acc-api-profile']);
        document.getElementById('acc-profiles')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (_) {}
      const cap = isAddProfileLiveSlotExhausted();
      if (cap && planFeature('liveTrading')) {
        showToast(getLiveSlotCapHintPlain(), 'warning', { durationMs: 8200, action: ACTIVITY_ACTION.ACCOUNTS_PROFILE_FORM });
      } else {
        showToast(
          'Live is active for your saved account. To add another profile, expand API keys & profiles below (within your plan limits).',
          'info',
          { durationMs: 7200 }
        );
      }
    }, 140);

    updateAccountIndicator();
    updateTradingModeSwitcher();
    renderActiveAccountSelection();
    renderCopyTradeSection();

    state.pendingAccountsLiveDisclaimer = false;
    await refreshAccountsLiveDisclaimerSection();
  }

  /** Build up to maxN selected ids, prioritizing live profiles (paid / live-tradable flows). */
  function buildTradingSelectionPrioritizingLive(enabled, maxN) {
    const lives = enabled.filter(p => p.type === 'live');
    const papers = enabled.filter(p => p.type === 'testnet');
    const out = [];
    for (const p of lives) {
      if (out.length >= maxN) break;
      out.push(p.id);
    }
    for (const p of papers) {
      if (out.length >= maxN) break;
      out.push(p.id);
    }
    if (out.length === 0 && enabled[0]) out.push(enabled[0].id);
    return out;
  }

  /** Default selection when nothing valid is stored: paper-first if live is not tradable. */
  function buildDefaultTradingSelection(enabled, maxN, liveTradable) {
    if (!liveTradable) {
      const papers = enabled.filter(p => p.type === 'testnet');
      if (papers.length) {
        return papers.slice(0, maxN).map(p => p.id);
      }
      return enabled.slice(0, Math.min(maxN, enabled.length)).map(p => p.id);
    }
    return buildTradingSelectionPrioritizingLive(enabled, maxN);
  }

  /**
   * Canonical order: main account first (if part of selection), then remaining lives, then paper.
   */
  function orderTradingProfileIds(ids, mainId, enabledById) {
    const uniq = [...new Set(ids.filter(id => enabledById.has(id)))];
    if (uniq.length === 0) return [];
    const out = [];
    if (mainId && uniq.includes(mainId)) out.push(mainId);
    const rest = uniq.filter(id => !out.includes(id));
    const lives = rest.filter(id => enabledById.get(id)?.type === 'live');
    const papers = rest.filter(id => enabledById.get(id)?.type === 'testnet');
    const others = rest.filter(id => !lives.includes(id) && !papers.includes(id));
    out.push(...lives, ...papers, ...others);
    return out;
  }

  /**
   * Keep trading selection, main account, active Binance profile, and mode indicators aligned
   * with enabled profiles (single enabled profile always drives mode; empty selection defaults to live-first when tradable).
   */
  async function reconcileTradingChainWithProfiles() {
    if (!state.user?.uid) return;
    const uid = state.user.uid;
    const enabled = state.profiles.filter(p => p.enabled !== false);
    if (!enabled.length) {
      state.activeProfileIds = [];
      await saveActiveProfileIds([]);
      try {
        await StorageModule.setMainAccount(uid, null);
      } catch (_) {}
      if (state.profiles.length === 0 && Object.keys(state.copyAllocations || {}).length) {
        state.copyAllocations = {};
        try {
          await StorageModule.saveCopyAllocations(uid, {});
        } catch (_) {}
      }
      updateAccountIndicator();
      updateTradingModeSwitcher();
      updateHeaderContextStrip();
      syncHeaderTradeEnvironmentDot();
      return;
    }

    const liveTradable = planFeature('liveTrading');
    const maxN = state.isPremium ? 5 : (liveTradable ? 2 : 1);
    const enabledById = new Map(enabled.map(p => [p.id, p]));
    const liveEn = enabled.filter(p => p.type === 'live');

    if (enabled.length === 1) {
      const p = enabled[0];
      await saveActiveProfileIds([p.id]);
      await StorageModule.setMainAccount(uid, p.id);
      await StorageModule.setActiveAccount(p.id, uid);
      await loadAccount(p.id);
      updateAccountIndicator();
      updateTradingModeSwitcher();
      updateHeaderContextStrip();
      return;
    }

    let mainId = await StorageModule.getMainAccount(uid);
    let next = state.activeProfileIds.filter(id => enabledById.has(id));

    if (next.length === 0) {
      if (liveTradable && liveEn.length > 0) {
        next = buildTradingSelectionPrioritizingLive(enabled, maxN);
      } else {
        next = buildDefaultTradingSelection(enabled, maxN, liveTradable);
      }
    }

    // Stored "main" must be one of the selected trading profiles (e.g. paper-only after Accounts → Paper).
    if (next.length > 0 && mainId && enabledById.has(mainId) && !next.includes(mainId)) {
      mainId = next.find(id => enabledById.get(id)?.type === 'live') || next[0];
      await StorageModule.setMainAccount(uid, mainId);
    }

    const mainValid = mainId && enabledById.has(mainId);
    if (!mainValid) {
      const pickLive = next.find(id => enabledById.get(id)?.type === 'live');
      const preferLive = liveTradable && (pickLive || liveEn[0]);
      mainId = preferLive ? (pickLive || liveEn[0].id) : (next[0] || enabled[0].id);
      await StorageModule.setMainAccount(uid, mainId);
    }

    let ordered = orderTradingProfileIds(next, mainId, enabledById);
    if (ordered.length > maxN) {
      ordered = ordered.slice(0, maxN);
      if (mainId && !ordered.includes(mainId)) {
        mainId = ordered.find(id => enabledById.get(id)?.type === 'live') || ordered[0];
        await StorageModule.setMainAccount(uid, mainId);
        ordered = orderTradingProfileIds(ordered, mainId, enabledById);
      }
    }

    await saveActiveProfileIds(ordered);

    const lead = ordered[0];
    if (lead) {
      await StorageModule.setActiveAccount(lead, uid);
      await loadAccount(lead);
    }

    updateAccountIndicator();
    updateTradingModeSwitcher();
    updateHeaderContextStrip();
  }

  /**
   * Update the PAPER / LIVE pill buttons to reflect current active mode
   */
  function updateTradingModeSwitcher() {
    const paperBtn = document.getElementById('modePaperBtn');
    const liveBtn = document.getElementById('modeLiveBtn');
    const modeDisplay = document.getElementById('currentModeDisplay');
    const modeLabel = document.getElementById('currentModeLabel');
    if (!paperBtn || !liveBtn) return;

    const enabledProfiles = state.profiles.filter(p => p.enabled !== false);
    const allOff = state.profiles.length > 0 && enabledProfiles.length === 0;
    const noProfiles = state.profiles.length === 0;
    const selected = state.profiles.filter(p => state.activeProfileIds.includes(p.id) && p.enabled !== false);
    const isLive = selected.some(p => p.type === 'live');

    // Update pill buttons (no profiles: intent from state.accountType + plan; else from selection)
    if (!noProfiles) {
      paperBtn.classList.toggle('active', !isLive && !allOff);
      liveBtn.classList.toggle('active', isLive && !allOff);
    }

    // Update current mode display bar
    if (modeDisplay && modeLabel) {
      modeDisplay.classList.remove('paper-mode', 'live-mode', 'no-mode');
      
      if (noProfiles) {
        const canLive = planFeature('liveTrading');
        const wantLive = state.accountType === 'live' && canLive;
        paperBtn.classList.toggle('active', !wantLive);
        liveBtn.classList.toggle('active', wantLive);
        modeLabel.textContent = 'NO ACCOUNTS';
        modeDisplay.classList.add('no-mode');
      } else if (allOff) {
        modeLabel.textContent = 'NO ACTIVE ACCOUNT';
        modeDisplay.classList.add('no-mode');
      } else if (isLive) {
        modeLabel.textContent = 'LIVE';
        modeDisplay.classList.add('live-mode');
      } else {
        modeLabel.textContent = 'PAPER';
        modeDisplay.classList.add('paper-mode');
      }
    }
    updateHeaderContextStrip();
  }

  /**
   * Compact Trade-tab strip: current mode + plan (always visible psychology anchor).
   */
  function updateHeaderContextStrip() {
    const modeEl = document.getElementById('headerModeStrip');
    const planEl = document.getElementById('headerPlanStrip');
    if (!modeEl || !planEl) return;
    const ml = document.getElementById('currentModeLabel');
    modeEl.textContent = (ml?.textContent || 'PAPER').trim() || 'PAPER';
    const badge = document.getElementById('currentPlanBadge');
    planEl.textContent = (badge?.textContent || 'Free').trim() || 'Free';
  }

  /**
   * Render the Copy Trading status section
   */
  function renderCopyTradeSection() {
    const statusEl = document.getElementById('copyTradingStatus');
    if (!statusEl) return;

    const isPremium = state.isPremium;

    if (!isPremium) {
      // Get dynamic pricing
      const pricing = PaymentModule ? PaymentModule.getPricing() : { premium_monthly: { price: 79 } };
      const premiumPrice = pricing.premium_monthly?.price || 79;
      
      statusEl.innerHTML = `
        <div class="copy-trade-upgrade">
          <p><span class="inline-lock-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span><strong>Premium feature.</strong> Copy your trades to up to 5 accounts at once.</p>
          <p class="copy-trade-hint">Works with multiple Paper or multiple Live accounts (not mixed).</p>
          <button class="btn btn-primary" id="copyTradeUpgradeBtn">Upgrade to Premium for $${premiumPrice}/mo</button>
        </div>
      `;
      const upgradeBtn = document.getElementById('copyTradeUpgradeBtn');
      if (upgradeBtn) upgradeBtn.addEventListener('click', () => subscribe('premium_monthly'));
      return;
    }

    const activeProfiles = state.profiles.filter(p =>
      state.activeProfileIds.includes(p.id) && p.enabled !== false
    );

    if (activeProfiles.length <= 1) {
      statusEl.innerHTML = `
        <div class="copy-trade-inactive">
          <span class="copy-trade-dot inactive"></span>
          <span>Inactive. Enable <strong>2+ accounts</strong> (same type) to copy trades.</span>
        </div>
        <p class="copy-trade-hint">Tip: Toggle ON multiple Paper or multiple Live accounts above.</p>
      `;
      return;
    }

    // Check if mixed types (shouldn't happen but verify)
    const hasTestnet = activeProfiles.some(p => p.type === 'testnet');
    const hasLive = activeProfiles.some(p => p.type === 'live');
    
    if (hasTestnet && hasLive) {
      statusEl.innerHTML = `
        <div class="copy-trade-inactive">
          <span class="copy-trade-dot warning"></span>
          <span><span class="inline-warn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></span>Mixed accounts. Select only Paper or only Live accounts.</span>
        </div>
      `;
      return;
    }

    const accountList = activeProfiles.map(p =>
      `<div class="copy-account-chip ${p.type}"><span class="profile-icon-dot ${p.type}" aria-hidden="true"></span>${escapeHtml(p.name)}</div>`
    ).join('');

    // Build allocation rows with per-account % input
    const allocationRows = activeProfiles.map(p => {
      const saved = state.copyAllocations?.[p.id];
      const pct = saved != null ? saved : 100;
      return `<div class="copy-alloc-row">
        <span class="copy-alloc-name"><span class="profile-icon-dot ${p.type}" aria-hidden="true"></span>${escapeHtml(p.name)}</span>
        <div class="copy-alloc-input-wrap">
          <input type="number" class="copy-alloc-input" data-profile-id="${p.id}" min="1" max="200" step="5" value="${pct}" />
          <span class="copy-alloc-pct">%</span>
        </div>
      </div>`;
    }).join('');

    statusEl.innerHTML = `
      <div class="copy-trade-active">
        <span class="copy-trade-dot active"></span>
        <span><strong>Copy mode is ON.</strong> Your next trade runs on <strong>${activeProfiles.length}</strong> enabled accounts (up to five).</span>
      </div>
      <div class="copy-alloc-section">
        <div class="copy-alloc-label">Notional % per account (optional)</div>
        ${allocationRows}
        <div class="copy-alloc-hint">100% = same notional as the Trade tab. Lower % for smaller accounts. Failed accounts are skipped with an alert; others still trade.</div>
      </div>
    `;

    // Attach change listeners to save allocations
    statusEl.querySelectorAll('.copy-alloc-input').forEach(input => {
      input.addEventListener('change', () => {
        if (!state.copyAllocations) state.copyAllocations = {};
        let val = parseInt(input.value, 10);
        if (isNaN(val) || val < 1) val = 1;
        if (val > 200) val = 200;
        input.value = val;
        state.copyAllocations[input.dataset.profileId] = val;
        // Persist to storage
        StorageModule.saveCopyAllocations(state.user?.uid, state.copyAllocations);
      });
    });
  }

  /**
   * Show profile form error
   */
  function showProfileError(msg) {
    const el = document.getElementById('profileFormError');
    if (el) {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  /**
   * Escape HTML for safe rendering
   */
  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  /**
   * Simple time ago display
   */
  function timeAgo(timestamp) {
    const diff = Date.now() - timestamp;
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  /**
   * Update margin display (Margin = Notional / Leverage)
   */
  function updateMarginDisplay() {
    const notional = parseFloat(elements.notional.value) || 0;
    const leverage = getEffectiveLeverageForUi();
    const margin = leverage > 0 ? notional / leverage : 0;
    
    const marginDisplay = document.getElementById('marginDisplay');
    if (marginDisplay) {
      marginDisplay.innerHTML = `<strong>Margin:</strong> ${margin.toFixed(8)} USDT`;
    }
  }

  function getEffectiveLeverageForUi() {
    const isSpot = (elements.marketType?.value || 'USD_FUTURES') === 'SPOT';
    if (isSpot) {
      return 1;
    }

    const leverage = parseFloat(elements.leverage?.value);
    return Number.isFinite(leverage) && leverage > 0 ? leverage : 0;
  }

  function setDisabledNumericDisplay(input, disabled) {
    // No-op: always show real input boxes
  }

  function applyZeroLabel(input) {
    // No-op: always show real input boxes
  }

  function removeZeroLabel(input) {
    // No-op
  }

  function applyZeroLabelsForContainer(container) {
    // No-op
  }

  function setDisabledNumericDisplayForContainer(container, disabled) {
    // No-op: always show real input boxes
  }

  function refreshDisabledNumericDisplays() {
    // No-op: always show real input boxes
    // Remove any lingering zero-labels or disabled-zero-labels from the DOM
    document.querySelectorAll('.disabled-zero-label, .zero-label').forEach(el => el.remove());
    document.querySelectorAll('input[type="number"]').forEach(input => {
      if (input.style.display === 'none' && !input.closest('.hidden') && !input.closest('.collapsed')) {
        input.style.display = '';
      }
    });
  }

  /**
   * Setup toggle button listeners
   */
  function setupToggleListeners() {
    // Find all toggle switches
    document.querySelectorAll('.toggle-switch').forEach(toggleSwitch => {
      const options = toggleSwitch.querySelectorAll('.toggle-option');
      const hiddenInput = toggleSwitch.parentElement.querySelector('input[type="hidden"]');
      
      // Skip account type toggles — they are managed by switchAccountType / quickSwitchTradingMode
      const isAccountTypeToggle = Array.from(options).some(o => 
        ['testnetToggle','liveToggle','setupProfileTestnetBtn','setupProfileLiveBtn','modePaperBtn','modeLiveBtn'].includes(o.id)
      );
      if (isAccountTypeToggle) return;
      
      options.forEach(option => {
        option.addEventListener('click', () => {
          options.forEach(o => o.classList.remove('active'));
          option.classList.add('active');
          
          if (hiddenInput) {
            hiddenInput.value = option.dataset.value;
            hiddenInput.dispatchEvent(new Event('change'));

            // When margin mode toggle is clicked, immediately switch on Binance
            if (hiddenInput.id === 'marginMode') {
              switchMarginModeOnBinance(option.dataset.value);
            }
            
            // When hedge mode toggle is clicked, immediately switch position mode on Binance
            if (hiddenInput.id === 'hedgeMode') {
              switchPositionModeOnBinance(option.dataset.value === 'true');
            }

            // When market type toggle is clicked, reconfigure API so symbol cache resets
            if (hiddenInput.id === 'marketType') {
              BinanceAPI.configure({ marketType: option.dataset.value });
              hideSymbolSuggestions();
              applyMarketTypeMode(true);
            }
          }
        });
      });
    });
  }

  function setToggleDisabled(inputId, disabled) {
    const hiddenInput = document.getElementById(inputId);
    const toggleSwitch = hiddenInput?.parentElement?.querySelector('.toggle-switch');
    if (!toggleSwitch) return;

    toggleSwitch.classList.toggle('disabled-toggle', disabled);
    toggleSwitch.querySelectorAll('.toggle-option').forEach(btn => {
      btn.disabled = disabled;
    });
  }

  function applyMarketTypeMode(showModeToast = false) {
    const marketType = elements.marketType?.value || 'USD_FUTURES';
    const isSpot = marketType === 'SPOT';

    // Lock futures-only toggles in Spot mode.
    setToggleDisabled('marginMode', isSpot);
    setToggleDisabled('hedgeMode', isSpot);

    if (isSpot) {
      setToggleValue('marginMode', 'ISOLATED');
      setToggleValue('hedgeMode', 'false');

      if (elements.leverage) {
        elements.leverage.disabled = true;
        elements.leverage.title = 'Leverage is not used in Spot mode';
      }

      if (elements.reduceOnly) {
        elements.reduceOnly.checked = false;
        elements.reduceOnly.disabled = true;
        elements.reduceOnly.title = 'Reduce Only is futures-only';
      }

      if (elements.enableMarketStopLevels) {
        elements.enableMarketStopLevels.checked = false;
        elements.enableMarketStopLevels.disabled = true;
      }
      const marketStopLevelsContent = document.getElementById('marketStopLevelsContent');
      if (marketStopLevelsContent) {
        marketStopLevelsContent.classList.add('hidden');
      }

      if (elements.enableTrailingStop) {
        elements.enableTrailingStop.checked = false;
        elements.enableTrailingStop.disabled = true;
      }

      if (elements.breakevenProtection) {
        elements.breakevenProtection.checked = false;
        elements.breakevenProtection.disabled = true;
      }
      if (elements.feeProtection) {
        elements.feeProtection.checked = false;
        elements.feeProtection.disabled = true;
      }
      if (elements.breakevenFields) elements.breakevenFields.classList.add('hidden');
      if (elements.feeProtectionFields) elements.feeProtectionFields.classList.add('hidden');

      // Visually grey out futures-only sections in Spot mode
      const breakevenSection = document.querySelector('.breakeven-section');
      const feeProtectionSection = document.querySelector('.fee-protection-section');
      const marketStopLevelsSection = document.querySelector('.market-stop-levels-section');
      const trailingStopSection = document.getElementById('trailingStopContent')?.closest('.section.collapsible');
      if (breakevenSection) breakevenSection.classList.add('spot-disabled');
      if (feeProtectionSection) feeProtectionSection.classList.add('spot-disabled');
      if (marketStopLevelsSection) marketStopLevelsSection.classList.add('spot-disabled');
      if (trailingStopSection) trailingStopSection.classList.add('spot-disabled');

      // Replace enable checkboxes with ❌ icon tooltip
      [breakevenSection, feeProtectionSection, marketStopLevelsSection, trailingStopSection].forEach(sec => {
        if (!sec) return;
        const lbl = sec.querySelector('.checkbox-label.inline');
        if (lbl) lbl.classList.add('spot-no-support');
      });
      // Collapse trailing stop section
      const trailingStopContent = document.getElementById('trailingStopContent');
      if (trailingStopContent) trailingStopContent.classList.add('collapsed');

      // Spot-mode button labels. Preserve the SVG chevron icons that match the
      // production icon language (set up statically in popup.html) — writing
      // textContent or overwriting innerHTML with a unicode triangle would
      // wipe out those SVGs and regress the icon unification.
      const UP_SVG = '<span class="btn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 15 12 9 18 15"/></svg></span>';
      const DN_SVG = '<span class="btn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></span>';
      if (elements.buyLongBtn) elements.buyLongBtn.innerHTML = `${UP_SVG}BUY Spot`;
      if (elements.sellShortBtn) elements.sellShortBtn.innerHTML = `${DN_SVG}SELL Spot (Exit)`;
      if (elements.quickBuyBtn) elements.quickBuyBtn.innerHTML = `${UP_SVG}BUY Spot`;
      if (elements.quickSellBtn) elements.quickSellBtn.innerHTML = `${DN_SVG}SELL Spot`;

      if (elements.closeLimitLongBtn) {
        elements.closeLimitLongBtn.disabled = true;
        elements.closeLimitLongBtn.title = 'LONG/SHORT limit buckets are futures-only';
      }
      if (elements.closeLimitShortBtn) {
        elements.closeLimitShortBtn.disabled = true;
        elements.closeLimitShortBtn.title = 'LONG/SHORT limit buckets are futures-only';
      }

      if (elements.liquidationDisplay) {
        elements.liquidationDisplay.classList.add('hidden');
      }

      if (showModeToast) {
        showToast('Spot mode: Hedge/Leverage/Trailing/Breakeven/Fee features disabled', 'info');
      }
    } else {
      if (elements.leverage) {
        elements.leverage.disabled = false;
        elements.leverage.title = '';
      }

      if (elements.reduceOnly) {
        elements.reduceOnly.disabled = false;
        elements.reduceOnly.title = '';
      }

      if (elements.enableMarketStopLevels) {
        elements.enableMarketStopLevels.disabled = false;
      }
      const marketStopLevelsContent = document.getElementById('marketStopLevelsContent');
      if (marketStopLevelsContent) {
        marketStopLevelsContent.classList.toggle('hidden', !elements.enableMarketStopLevels?.checked);
      }

      if (elements.enableTrailingStop) elements.enableTrailingStop.disabled = false;
      if (elements.breakevenProtection) elements.breakevenProtection.disabled = false;
      if (elements.feeProtection) elements.feeProtection.disabled = false;

      // Remove Spot visual greying from futures-only sections
      const breakevenSection = document.querySelector('.breakeven-section');
      const feeProtectionSection = document.querySelector('.fee-protection-section');
      const marketStopLevelsSection = document.querySelector('.market-stop-levels-section');
      const trailingStopSection = document.getElementById('trailingStopContent')?.closest('.section.collapsible');
      if (breakevenSection) breakevenSection.classList.remove('spot-disabled');
      if (feeProtectionSection) feeProtectionSection.classList.remove('spot-disabled');
      if (marketStopLevelsSection) marketStopLevelsSection.classList.remove('spot-disabled');
      if (trailingStopSection) trailingStopSection.classList.remove('spot-disabled');

      // Restore enable checkboxes
      [breakevenSection, feeProtectionSection, marketStopLevelsSection, trailingStopSection].forEach(sec => {
        if (!sec) return;
        const lbl = sec.querySelector('.checkbox-label.inline');
        if (lbl) lbl.classList.remove('spot-no-support');
      });

      // Futures-mode labels. Same SVG-preserving approach as the spot branch.
      const UP_SVG = '<span class="btn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 15 12 9 18 15"/></svg></span>';
      const DN_SVG = '<span class="btn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></span>';
      if (elements.buyLongBtn) elements.buyLongBtn.innerHTML = `${UP_SVG}BUY / LONG`;
      if (elements.sellShortBtn) elements.sellShortBtn.innerHTML = `${DN_SVG}SELL / SHORT`;
      if (elements.quickBuyBtn) elements.quickBuyBtn.innerHTML = `${UP_SVG}BUY / LONG`;
      if (elements.quickSellBtn) elements.quickSellBtn.innerHTML = `${DN_SVG}SELL / SHORT`;

      if (elements.closeLimitLongBtn) {
        elements.closeLimitLongBtn.disabled = false;
        elements.closeLimitLongBtn.title = '';
      }
      if (elements.closeLimitShortBtn) {
        elements.closeLimitShortBtn.disabled = false;
        elements.closeLimitShortBtn.title = '';
      }

      if (elements.liquidationDisplay) {
        elements.liquidationDisplay.classList.remove('hidden');
      }
    }

    refreshDisabledNumericDisplays();
    updateLeverageCalculations();
    updateLiquidationDisplay();
    updateMarginDisplay();
  }

  /**
   * Immediately switch margin type on Binance when the user clicks Isolated / Cross.
   * For ISOLATED: first disables Multi-Assets Mode, then sets ISOLATED.
   * For CROSSED: sets CROSSED directly.
   */
  async function switchMarginModeOnBinance(marginType) {
    const symbol = (elements.symbol?.value || '').trim().toUpperCase();
    if (!symbol) {
      showToast('Enter a symbol before switching margin mode', 'warning');
      return;
    }

    const marketType = elements.marketType?.value || 'USD_FUTURES';
    if (marketType === 'SPOT') {
      // Spot doesn't support margin type switching
      return;
    }

    try {
      // Configure BinanceAPI with the active account credentials
      const activeAccountId = await StorageModule.getActiveAccount(state.user?.uid);
      if (!activeAccountId) {
        showToast('No active account selected', 'warning');
        return;
      }

      const credentials = await StorageModule.getAccountCredentials(activeAccountId, state.user?.uid);
      if (!credentials || !credentials.apiKey || !credentials.secretKey) {
        showToast('No API credentials found for active account', 'warning');
        return;
      }

      BinanceAPI.configure({
        apiKey: credentials.apiKey,
        secretKey: credentials.secretKey,
        isTestnet: credentials.type === 'testnet',
        marketType: marketType
      });
      BinanceAPI.forceTimeSync();

      const result = await BinanceAPI.setMarginType(symbol, marginType);

      showToast(`${marginType === 'ISOLATED' ? 'Isolated' : 'Cross'} margin`, 'success');
    } catch (err) {
      console.error('[BTEP] Failed to switch margin mode:', err);
      showToast(formatUserError(err, 'Failed to switch margin mode.'), 'error');
    }
  }

  /**
   * Immediately switch position mode on Binance when the user clicks One-Way / Hedge.
   * This is done ONCE when toggled, not during every trade.
   * This avoids error -4067 when switching modes with open orders.
   */
  async function switchPositionModeOnBinance(hedgeMode) {
    const marketType = elements.marketType?.value || 'USD_FUTURES';
    if (marketType === 'SPOT') {
      // Spot doesn't support position modes
      return;
    }

    try {
      // Configure BinanceAPI with the active account credentials
      const activeAccountId = await StorageModule.getActiveAccount(state.user?.uid);
      if (!activeAccountId) {
        showToast('No active account selected', 'warning');
        return;
      }

      const credentials = await StorageModule.getAccountCredentials(activeAccountId, state.user?.uid);
      if (!credentials || !credentials.apiKey || !credentials.secretKey) {
        showToast('No API credentials found for active account', 'warning');
        return;
      }

      BinanceAPI.configure({
        apiKey: credentials.apiKey,
        secretKey: credentials.secretKey,
        isTestnet: credentials.type === 'testnet',
        marketType: marketType
      });
      BinanceAPI.forceTimeSync();

      const result = await BinanceAPI.setPositionMode(hedgeMode);

      if (result.warning) {
        showToast(result.warning, 'warning');
      } else {
        showToast(`${hedgeMode ? 'Hedge' : 'One-Way'} mode`, 'success');
      }
    } catch (err) {
      console.error('[BTEP] Failed to switch position mode:', err);
      showToast(formatUserError(err, 'Failed to switch position mode.'), 'error');
    }
  }

  /**
   * Setup tooltips for help icons
   * Only uses CSS ::after tooltip (data-tooltip attribute).
   * Do NOT set title attribute — it causes a duplicate native browser tooltip.
   */
  function setupTooltips() {
    document.querySelectorAll('.help-icon').forEach(icon => {
      // Remove any native title to prevent double tooltip
      if (icon.title) icon.removeAttribute('title');
    });
  }

  /** First tabindex reserved for primary BUY/SELL / cancel row (see popup.html). */
  const TRADE_PRIMARY_TABINDEX = 50;

  /**
   * Keep Market Stop / Trailing / Take Profit fields in a contiguous tabindex range
   * so Tab never jumps from Level 1 to "Add level" while skipping Level 2+ inputs.
   */
  function syncTradeRiskStackTabIndices() {
    let t = 20;
    function assign(el) {
      if (!el || typeof el.setAttribute !== 'function') return;
      el.setAttribute('tabindex', String(t++));
    }

    assign(elements.enableMarketStopLevels);
    document.querySelectorAll('#marketStopLevels .stop-level').forEach((row) => {
      assign(row.querySelector('.trigger-pct'));
      assign(row.querySelector('.new-stop-pct'));
    });
    assign(elements.addMarketStopLevel);

    assign(elements.enableTrailingStop);
    document.querySelectorAll('#trailingStopLevels .trailing-level').forEach((row) => {
      assign(row.querySelector('.profit-pct'));
      assign(row.querySelector('.callback-rate'));
    });
    assign(elements.addTrailingLevel);

    assign(elements.enableTakeProfit);
    document.querySelectorAll('#takeProfitLevels .tp-level').forEach((row) => {
      assign(row.querySelector('.tp-target'));
      assign(row.querySelector('.tp-close-pct'));
    });
    assign(elements.addTakeProfitLevel);

    if (t > TRADE_PRIMARY_TABINDEX) {
      console.warn('[BTEP] Risk stack tabindex overflow:', t - 1, '>=', TRADE_PRIMARY_TABINDEX);
    }
  }

  function assertMinimizedQuickActionsLocked() {
    if (state.isMinimized && !state.slideLocked) {
      showToast(MINIMIZED_SLIDE_LOCK_TOAST, 'error', { action: ACTIVITY_ACTION.TRADE_VALIDATION });
      return false;
    }
    return true;
  }

  /**
   * Set tabindex="-1" on elements that shouldn't receive Tab focus:
   * remove-level buttons, section-header collapse triggers, theme toggle, etc.
   * Called once on init and after dynamic levels are added.
   */
  function setupTabSkips() {
    // Remove-level buttons — users click these, not tab to them
    document.querySelectorAll('.remove-level-btn').forEach(btn => {
      btn.setAttribute('tabindex', '-1');
    });
    // Section header collapse triggers (the h3/header area is clickable, not tabbable)
    document.querySelectorAll('.section-header .collapse-icon').forEach(el => {
      el.setAttribute('tabindex', '-1');
    });
    // Slide lock button
    const slideLock = document.getElementById('slideLockBtn');
    if (slideLock) slideLock.setAttribute('tabindex', '-1');

    syncTradeRiskStackTabIndices();
  }

  /**
   * Setup order type toggle to show/hide limit price field
   */
  function setupOrderTypeToggle() {
    const orderTypeToggle = document.querySelector('#orderType')?.parentElement?.querySelector('.toggle-switch');
    if (!orderTypeToggle) return;
    
    const options = orderTypeToggle.querySelectorAll('.toggle-option');
    options.forEach(option => {
      option.addEventListener('click', () => {
        const isLimit = option.dataset.value === 'LIMIT';
        if (elements.limitPriceRow) {
          elements.limitPriceRow.classList.toggle('hidden', !isLimit);
        }
      });
    });
  }

  /**
   * Update liquidation display based on leverage
   * Liquidation % = 100% / leverage
   */
  function updateLiquidationDisplay() {
    const leverage = getEffectiveLeverageForUi();
    const liquidationPct = leverage > 0 ? (100 / leverage).toFixed(2) : '0.0';
    
    if (elements.liquidationPct) {
      elements.liquidationPct.textContent = `${liquidationPct}%`;
    }
    
    // Update visual indicator based on risk level
    if (elements.liquidationDisplay) {
      elements.liquidationDisplay.classList.remove('low-risk', 'medium-risk', 'high-risk', 'extreme-risk');

      if (leverage <= 0) {
        return;
      }

      if (leverage <= 5) {
        elements.liquidationDisplay.classList.add('low-risk');
      } else if (leverage <= 20) {
        elements.liquidationDisplay.classList.add('medium-risk');
      } else if (leverage <= 50) {
        elements.liquidationDisplay.classList.add('high-risk');
      } else {
        elements.liquidationDisplay.classList.add('extreme-risk');
      }
    }
  }

  const MAIN_TABS = new Set(['trade', 'accounts']);

  /**
   * No profiles yet: Pro/Premium → Live add-profile intent; Free → Paper. Keeps pills + form aligned.
   */
  async function applyEmptySetupModePreference() {
    try {
      const preferLive = planFeature('liveTrading');
      const t = preferLive ? 'live' : 'testnet';
      state.accountType = t;
      await syncSetupFormToTradingIntent(t);
      updateTradingModeSwitcher();
      syncHeaderTradeEnvironmentDot();
    } catch (e) {
      console.warn('[BTEP] applyEmptySetupModePreference:', e?.message || e);
    }
  }

  /**
   * Profiles tab now includes Setup (merged). Optionally scroll to the setup stack.
   */
  function goToProfilesAndSetup(scrollToSetup) {
    state.pendingSetupAccordionOpen = !!scrollToSetup;
    switchTab('accounts');
  }

  /**
   * Switch between tabs
   */
  function switchTab(tabName) {
    if (!tabName || !MAIN_TABS.has(tabName)) {
      showToast('That section is not available.', 'error');
      console.warn('[BTEP] switchTab: invalid tab', tabName);
      return;
    }

    if (elements.tabs) {
      elements.tabs.forEach(tab => {
        const on = tab.dataset.tab === tabName;
        tab.classList.toggle('active', on);
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }

    if (elements.tradeTab) elements.tradeTab.classList.toggle('active', tabName === 'trade');
    if (elements.accountsTab) elements.accountsTab.classList.toggle('active', tabName === 'accounts');

    state.activeTab = tabName;

    if (tabName === 'trade') {
      state.pendingSetupAccordionOpen = false;
      closeAllAccountsSetupAccordions();
      hideProfileSavedNextBanner();
    }

    // Trade tab: re-sync subscription + plan gates from local storage every
    // time the user lands here so Pro / Premium unlocks (import/export,
    // multi-level TP, copy trade, etc.) always match the latest cached
    // subscription without requiring a popup reload.
    if (tabName === 'trade') {
      void (async () => {
        try {
          if (state.user && StorageModule.getSubscription) {
            state.subscription = await StorageModule.getSubscription();
          }
          refreshPlanState();
          applyFeatureGates();
          renderCopyTradeSection();
          updateTradingModeSwitcher();
          try { updateSubscriptionUI(); } catch (_) {}
        } catch (e) {
          console.warn('[BTEP] Trade tab refresh failed:', e);
          showToast(formatUserError(e, 'Could not refresh Trade tab. Try the Setup tab.'), 'error');
          try {
            refreshPlanState();
            applyFeatureGates();
            renderCopyTradeSection();
          } catch (_) {}
        }
      })();
    }

    if (tabName === 'accounts') {
      try {
        renderProfiles();
        renderActiveAccountSelection();
        refreshAccountBalances();
        syncAllHistory();
        renderSetupProfiles();
      } catch (e) {
        console.warn('[BTEP] Accounts tab refresh failed:', e);
        showToast(formatUserError(e, 'Could not refresh Accounts tab.'), 'error');
      }
      requestAnimationFrame(() => {
        try {
          if (state.pendingSetupAccordionOpen) {
            state.pendingSetupAccordionOpen = false;
            closeAllAccountsSetupAccordions();
            const empty = !Array.isArray(state.profiles) || state.profiles.length === 0;
            if (empty) {
              openDetailsByIds([...ACCOUNTS_SETUP_UX.setupScrollOpens]);
              document.getElementById('settingsTab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              void applyEmptySetupModePreference();
            } else {
              openDetailsByIds(['acc-profiles', ...ACCOUNTS_SETUP_UX.setupScrollOpens]);
              document.getElementById('settingsTab')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
          } else if (Array.isArray(state.profiles) && state.profiles.length === 0) {
            closeAllAccountsSetupAccordions();
            openDetailsByIds([...ACCOUNTS_SETUP_UX.setupScrollOpens]);
            document.getElementById('settingsTab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            void applyEmptySetupModePreference();
          } else {
            /* Setup tab with existing profiles: Trading profiles + API keys (unchanged) */
            closeAllAccountsSetupAccordions();
            openDetailsByIds(['acc-profiles', ...ACCOUNTS_SETUP_UX.setupScrollOpens]);
            document.getElementById('settingsTab')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        } catch (_) {}
      });
    }
  }

  /**
   * Toggle minimize view
   */
  function toggleMinimize() {
    state.isMinimized = !state.isMinimized;
    
    if (elements.tradeTab) elements.tradeTab.classList.toggle('hidden', state.isMinimized);
    if (elements.accountsTab) elements.accountsTab.classList.toggle('hidden', state.isMinimized);
    if (elements.minimizedView) elements.minimizedView.classList.toggle('hidden', !state.isMinimized);
    if (elements.minimizeBtn) elements.minimizeBtn.classList.toggle('hidden', state.isMinimized);
    if (elements.expandBtn) elements.expandBtn.classList.toggle('hidden', !state.isMinimized);
    if (elements.tabsContainer) elements.tabsContainer.classList.toggle('hidden', state.isMinimized);
    document.getElementById('headerContextStrip')?.classList.toggle('hidden', state.isMinimized);

    // Persist minimized state so position is restored on next open
    localStorage.setItem('btep_is_minimized', state.isMinimized ? 'true' : 'false');
  }

  /**
   * Toggle slide lock for quick actions
   */
  function toggleSlideLock() {
    state.slideLocked = !state.slideLocked;
    
    const btn = elements.slideLockBtn;
    const container = elements.quickActionsContainer;
    
    if (btn) {
      btn.classList.toggle('locked', state.slideLocked);
      const unlockedIcon = btn.querySelector('.lock-icon-unlocked');
      const lockedIcon = btn.querySelector('.lock-icon-locked');
      if (unlockedIcon) unlockedIcon.classList.toggle('hidden', state.slideLocked);
      if (lockedIcon) lockedIcon.classList.toggle('hidden', !state.slideLocked);
    }
    
    if (container) {
      container.classList.toggle('draggable', !state.slideLocked);
    }
    
    // Save lock state
    localStorage.setItem('btep_slide_locked', state.slideLocked ? 'true' : 'false');
  }

  /**
   * Load saved slide offset from storage
   */
  function loadSlideOffset() {
    const savedOffset = localStorage.getItem('btep_slide_offset');
    const savedLocked = localStorage.getItem('btep_slide_locked');
    
    if (savedOffset !== null) {
      state.slideOffset = parseFloat(savedOffset) || 0;
      applySlideOffset();
    }
    
    if (savedLocked !== null) {
      state.slideLocked = savedLocked === 'true';
    } else {
      state.slideLocked = true; // Default to locked
    }
    
    // Update UI to reflect lock state
    const btn = elements.slideLockBtn;
    const container = elements.quickActionsContainer;
    
    if (btn) {
      btn.classList.toggle('locked', state.slideLocked);
      const unlockedIcon = btn.querySelector('.lock-icon-unlocked');
      const lockedIcon = btn.querySelector('.lock-icon-locked');
      if (unlockedIcon) unlockedIcon.classList.toggle('hidden', state.slideLocked);
      if (lockedIcon) lockedIcon.classList.toggle('hidden', !state.slideLocked);
    }
    
    if (container) {
      container.classList.toggle('draggable', !state.slideLocked);
    }
  }

  /**
   * Apply the current slide offset to the container
   */
  function applySlideOffset() {
    if (elements.quickActionsContainer) {
      elements.quickActionsContainer.style.transform = `translateY(${state.slideOffset}px)`;
    }
  }

  /**
   * Handle drag start for quick actions
   */
  function handleDragStart(e) {
    if (state.slideLocked) return;
    
    // Prevent default to stop text selection
    e.preventDefault();
    
    state.isDragging = true;
    state.didDrag = false;
    state.dragStartY = e.type === 'touchstart' ? e.touches[0].clientY : e.clientY;
    state.dragStartOffset = state.slideOffset;
    
    if (elements.quickActionsContainer) {
      elements.quickActionsContainer.classList.add('dragging');
    }
  }

  /**
   * Handle drag move for quick actions
   */
  function handleDragMove(e) {
    if (!state.isDragging || state.slideLocked) return;
    
    e.preventDefault();
    
    const clientY = e.type === 'touchmove' ? e.touches[0].clientY : e.clientY;
    const deltaY = clientY - state.dragStartY;
    let newOffset = state.dragStartOffset + deltaY;
    
    // Clamp offset to keep container fully within the viewport and below the header
    const container = elements.quickActionsContainer;
    if (container) {
      const rect = container.getBoundingClientRect();
      // Natural (un-transformed) top/bottom in viewport
      const naturalTop = rect.top - state.slideOffset;
      const naturalBottom = rect.bottom - state.slideOffset;
      // Use the header's bottom edge as the upper boundary so buttons never slide over it
      const header = document.querySelector('.header');
      const topBoundary = header ? header.getBoundingClientRect().bottom : 0;
      // Prevent going above the header
      if (naturalTop + newOffset < topBoundary) {
        newOffset = topBoundary - naturalTop;
      }
      // Prevent going below bottom of viewport
      if (naturalBottom + newOffset > window.innerHeight) {
        newOffset = window.innerHeight - naturalBottom;
      }
    }
    
    state.slideOffset = newOffset;
    state.didDrag = true;
    applySlideOffset();
  }

  /**
   * Handle drag end for quick actions
   */
  function handleDragEnd() {
    if (!state.isDragging) return;
    
    state.isDragging = false;
    
    if (elements.quickActionsContainer) {
      elements.quickActionsContainer.classList.remove('dragging');
    }
    
    // If the user actually dragged (moved the panel), suppress the next click
    // to prevent accidental trade execution on BUY/SELL buttons
    if (state.didDrag) {
      state.didDrag = false;
      document.addEventListener('click', function suppressClick(e) {
        if (e.target.closest('#setupFooterSignOutBtn, #logoutBtn, #signOutHeaderBtn, [data-btep-sign-out], .setup-footer-signout__btn, .setup-footer-signout, .header-sign-out-btn')) {
          document.removeEventListener('click', suppressClick, true);
          return;
        }
        e.stopImmediatePropagation();
        document.removeEventListener('click', suppressClick, true);
      }, true);
    }
    
    // Save the offset
    localStorage.setItem('btep_slide_offset', state.slideOffset.toString());
  }

  /**
   * Toggle collapsible section
   */
  function syncCollapseIcon(section) {
    const icon = section?.previousElementSibling?.querySelector('.collapse-icon');
    if (icon && section) {
      icon.style.transform = section.classList.contains('collapsed') ? 'rotate(-90deg)' : 'rotate(0)';
    }
  }

  /**
   * Toggle collapsible section
   */
  function toggleSection(sectionId) {
    const section = document.getElementById(sectionId);
    if (!section) return;
    section.classList.toggle('collapsed');
    syncCollapseIcon(section);
  }

  /**
   * Toggle section content based on checkbox
   */
  function toggleSectionContent(sectionId, show) {
    const section = document.getElementById(sectionId);
    if (!section) return;

    if (show) {
      section.classList.remove('collapsed');
    } else {
      section.classList.add('collapsed');
    }

    syncCollapseIcon(section);
  }

  /**
   * Default trading configuration
   * Empty defaults — form starts blank, user must fill in values
   */
  const DEFAULT_CONFIG = {
    marginMode: '',
    hedgeMode: '',
    marketType: '',
    orderType: '',
    limitPrice: null,
    symbol: '',
    notional: '',
    leverage: '',
    slippage: '',
    reduceOnly: false,
    stopLoss: {
      enabled: false,
      initialStopLossEnabled: false,
      initialStopLoss: '',
      goodTillCancel: false,
      reduceOnly: false,
      closeOnTrigger: false,
      levelsEnabled: false,
      levels: []
    },
    trailingStop: {
      enabled: false,
      levels: [],
      breakevenProtection: {
        enabled: false,
        triggerPct: ''
      },
      feeProtection: {
        enabled: false,
        triggerPct: '',
        protectedPct: ''
      }
    },
    takeProfit: {
      enabled: false,
      levels: []
    }
  };

  /**
   * Populate trade form with saved config only
   * If no saved config exists, form stays empty (placeholders show)
   */
  function populateTradeForm() {
    const config = state.tradeConfig;
    
    // If no saved config, leave form blank
    if (!config) {
      // Just update section visibility and calculations
      toggleSectionContent('stopLossContent', false);
      toggleSectionContent('trailingStopContent', false);
      toggleSectionContent('takeProfitContent', false);
      elements.breakevenFields.classList.add('hidden');
      elements.feeProtectionFields.classList.add('hidden');
      if (elements.limitPriceRow) elements.limitPriceRow.classList.add('hidden');
      updateLeverageCalculations();
      updateLiquidationDisplay();
      applyMarketTypeMode(false);
      refreshDisabledNumericDisplays();
      return;
    }
    
    // Set toggle values from saved config
    setToggleValue('marginMode', config.marginMode || '');
    setToggleValue('hedgeMode', (config.hedgeMode || '').toString());
    setToggleValue('marketType', config.marketType || '');
    setToggleValue('orderType', config.orderType || '');
    
    // Set form values from saved config (prefer raw values for form display)
    elements.symbol.value = config.symbol || '';
    elements.notional.value = config.notionalRaw ?? config.notional ?? '';
    elements.leverage.value = config.leverageRaw ?? config.leverage ?? '';
    elements.slippage.value = config.slippageRaw ?? config.slippage ?? '';
    elements.reduceOnly.checked = config.reduceOnly || false;
    
    // Limit price (for limit orders)
    if (elements.limitPrice && config.limitPrice != null) {
      elements.limitPrice.value = config.limitPrice;
    }
    // Time in Force
    if (elements.limitTimeInForce && config.timeInForce) {
      elements.limitTimeInForce.value = config.timeInForce;
    }
    if (elements.limitPriceRow) {
      elements.limitPriceRow.classList.toggle('hidden', config.orderType !== 'LIMIT');
    }
    
    // Stop loss
    elements.enableStopLoss.checked = config.stopLoss?.enabled || false;
    elements.enableInitialStopLoss.checked = config.stopLoss?.initialStopLossEnabled || false;
    // Use raw value for form display, fallback to complex object's value
    const initialStopVal = config.stopLoss?.initialStopLossRaw ?? 
                          (typeof config.stopLoss?.initialStopLoss === 'object' 
                            ? config.stopLoss?.initialStopLoss?.value 
                            : config.stopLoss?.initialStopLoss) ?? '';
    elements.initialStopLoss.value = initialStopVal;
    
    // Stop loss settings (Good Till Cancel, Reduce Only, Close on Trigger)
    if (elements.goodTillCancel) {
      elements.goodTillCancel.checked = config.stopLoss?.goodTillCancel || false;
    }
    if (elements.reduceOnlyStop) {
      elements.reduceOnlyStop.checked = config.stopLoss?.reduceOnly || false;
    }
    if (elements.closeOnTrigger) {
      elements.closeOnTrigger.checked = config.stopLoss?.closeOnTrigger || false;
    }
    
    // Populate market stop levels
    elements.enableMarketStopLevels.checked = config.stopLoss?.levelsEnabled || false;
    populateMarketStopLevels(config.stopLoss?.levels || []);
    
    // Trailing stop
    elements.enableTrailingStop.checked = config.trailingStop?.enabled || false;
    
    // Populate trailing stop levels
    populateTrailingStopLevels(config.trailingStop?.levels || []);
    
    // Breakeven protection
    const breakevenConfig = config.trailingStop?.breakevenProtection || {};
    elements.breakevenProtection.checked = breakevenConfig.enabled || false;
    elements.breakevenTrigger.value = breakevenConfig.triggerPct ?? '';
    
    // Fee protection with trigger
    const feeConfig = config.trailingStop?.feeProtection || {};
    elements.feeProtection.checked = feeConfig.enabled || false;
    elements.feeProtectionTrigger.value = feeConfig.triggerPct ?? '';
    
    // Take profit
    elements.enableTakeProfit.checked = config.takeProfit?.enabled || false;
    
    // Populate take profit levels
    populateTakeProfitLevels(config.takeProfit?.levels || []);
    
    // Update section visibility
    toggleSectionContent('stopLossContent', elements.enableStopLoss.checked);
    toggleSectionContent('trailingStopContent', elements.enableTrailingStop.checked);
    toggleSectionContent('takeProfitContent', elements.enableTakeProfit.checked);
    
    // Toggle initial stop loss content visibility
    const initialStopLossContent = document.getElementById('initialStopLossContent');
    if (initialStopLossContent) {
      initialStopLossContent.classList.toggle('hidden', !elements.enableInitialStopLoss.checked);
    }
    
    // Toggle market stop levels content visibility
    const marketStopLevelsContent = document.getElementById('marketStopLevelsContent');
    if (marketStopLevelsContent) {
      marketStopLevelsContent.classList.toggle('hidden', !elements.enableMarketStopLevels.checked);
    }
    
    elements.breakevenFields.classList.toggle('hidden', !elements.breakevenProtection.checked);
    elements.feeProtectionFields.classList.toggle('hidden', !elements.feeProtection.checked);
    
    updateLeverageCalculations();
    updateLiquidationDisplay();
    applyMarketTypeMode(false);
    refreshDisabledNumericDisplays();
    setupTabSkips();
  }

  /**
   * Populate market stop levels from config
   */
  function populateMarketStopLevels(levels) {
    if (!levels || levels.length === 0) return;
    
    const container = elements.marketStopLevels;
    
    // First, populate level 1 if it exists
    const firstLevel = container.querySelector('.stop-level[data-level="1"]');
    if (firstLevel && levels[0]) {
      firstLevel.querySelector('.trigger-pct').value = levels[0].triggerPct ?? '';
      firstLevel.querySelector('.new-stop-pct').value = levels[0].newStopPct ?? '';
    }
    
    // Add additional levels (2 and 3) if they exist in config
    for (let i = 1; i < levels.length && i < 3; i++) {
      addMarketStopLevel();
      const newLevelEl = container.querySelector(`.stop-level[data-level="${i + 1}"]`);
      if (newLevelEl && levels[i]) {
        newLevelEl.querySelector('.trigger-pct').value = levels[i].triggerPct ?? '';
        newLevelEl.querySelector('.new-stop-pct').value = levels[i].newStopPct ?? '';
      }
    }
  }

  /**
   * Populate trailing stop levels from config
   */
  function populateTrailingStopLevels(levels) {
    if (!levels || levels.length === 0) return;
    
    const container = elements.trailingStopLevels;
    
    // First, populate level 1 if it exists
    const firstLevel = container.querySelector('.trailing-level[data-level="1"]');
    if (firstLevel && levels[0]) {
      firstLevel.querySelector('.profit-pct').value = levels[0].profitPct ?? '';
      firstLevel.querySelector('.callback-rate').value = levels[0].callbackRate ?? '';
    }
    
    // Add additional levels (2 and 3) if they exist in config
    for (let i = 1; i < levels.length && i < 3; i++) {
      addTrailingLevel();
      const newLevelEl = container.querySelector(`.trailing-level[data-level="${i + 1}"]`);
      if (newLevelEl && levels[i]) {
        newLevelEl.querySelector('.profit-pct').value = levels[i].profitPct ?? '';
        newLevelEl.querySelector('.callback-rate').value = levels[i].callbackRate ?? '';
      }
    }
  }

  /**
   * Populate take profit levels from config
   */
  function populateTakeProfitLevels(levels) {
    if (!levels || levels.length === 0) return;
    
    const container = elements.takeProfitLevels;
    
    // First, populate level 1 if it exists
    const firstLevel = container.querySelector('.tp-level[data-level="1"]');
    if (firstLevel && levels[0]) {
      firstLevel.querySelector('.tp-target').value = levels[0].targetPct ?? '';
      // Prefer raw value for form display
      firstLevel.querySelector('.tp-close-pct').value = levels[0].closePctRaw ?? levels[0].closePct ?? '';
    }
    
    // Add additional levels (2 and 3) if they exist in config
    for (let i = 1; i < levels.length && i < 3; i++) {
      addTakeProfitLevel();
      const newLevelEl = container.querySelector(`.tp-level[data-level="${i + 1}"]`);
      if (newLevelEl && levels[i]) {
        newLevelEl.querySelector('.tp-target').value = levels[i].targetPct ?? '';
        // Prefer raw value for form display
        newLevelEl.querySelector('.tp-close-pct').value = levels[i].closePctRaw ?? levels[i].closePct ?? '';
      }
    }
    
    // Update total display
    updateTakeProfitTotal();
  }

  /**
   * Clear extra levels (keep only level 1) - used before importing config
   */
  function clearExtraLevels() {
    // Clear market stop levels (keep level 1)
    const stopLevels = elements.marketStopLevels.querySelectorAll('.stop-level:not([data-level="1"])');
    stopLevels.forEach(level => level.remove());
    
    // Clear level 1 values
    const stopLevel1 = elements.marketStopLevels.querySelector('.stop-level[data-level="1"]');
    if (stopLevel1) {
      stopLevel1.querySelector('.trigger-pct').value = '';
      stopLevel1.querySelector('.new-stop-pct').value = '';
    }
    
    // Clear trailing stop levels (keep level 1)
    const trailingLevels = elements.trailingStopLevels.querySelectorAll('.trailing-level:not([data-level="1"])');
    trailingLevels.forEach(level => level.remove());
    
    // Clear level 1 values
    const trailingLevel1 = elements.trailingStopLevels.querySelector('.trailing-level[data-level="1"]');
    if (trailingLevel1) {
      trailingLevel1.querySelector('.profit-pct').value = '';
      trailingLevel1.querySelector('.callback-rate').value = '';
    }
    
    // Clear take profit levels (keep level 1)
    const tpLevels = elements.takeProfitLevels.querySelectorAll('.tp-level:not([data-level="1"])');
    tpLevels.forEach(level => level.remove());
    
    // Clear level 1 values
    const tpLevel1 = elements.takeProfitLevels.querySelector('.tp-level[data-level="1"]');
    if (tpLevel1) {
      tpLevel1.querySelector('.tp-target').value = '';
      tpLevel1.querySelector('.tp-close-pct').value = '';
    }
    setupTabSkips();
  }

  /**
   * Set toggle button value
   */
  function setToggleValue(inputId, value) {
    const hiddenInput = document.getElementById(inputId);
    if (hiddenInput) {
      hiddenInput.value = value;
      
      const toggleSwitch = hiddenInput.parentElement.querySelector('.toggle-switch');
      if (toggleSwitch) {
        toggleSwitch.querySelectorAll('.toggle-option').forEach(option => {
          option.classList.toggle('active', option.dataset.value === value);
        });
      }
    }
  }

  /**
   * Add market stop level
   */
  function addMarketStopLevel() {
    const container = elements.marketStopLevels;
    const levels = container.querySelectorAll('.stop-level');
    const newLevel = levels.length + 1;
    
    if (newLevel > 3) {
      showToast('Maximum 3 market stop levels allowed', 'warning');
      return;
    }
    
    const levelHtml = `
      <div class="stop-level" data-level="${newLevel}">
        <div class="level-header">
          <span>Level ${newLevel}</span>
          <button class="remove-level-btn" data-remove="${newLevel}" aria-label="Remove level"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="market-stop-trigger-label">Trigger (ROI%)<span class="help-icon" data-tooltip="Trigger percentage based on ROI%. Divide by leverage for price based trigger.">?</span></label>
            <input type="number" class="input-field trigger-pct" placeholder="0" min="0" step="0.1" data-input-type="percentage">
          </div>
          <div class="form-group">
            <label class="market-stop-newstop-label">New Stop Loss (ROI%)<span class="help-icon" data-tooltip="Places stop loss at percentage based ROI%. Divide by leverage for price based movement.">?</span></label>
            <input type="number" class="input-field new-stop-pct" placeholder="0" min="0" step="0.1" data-input-type="percentage">
          </div>
        </div>
        <div class="leverage-calc stop-calc hidden"></div>
      </div>
    `;
    
    container.insertAdjacentHTML('beforeend', levelHtml);
    
    // Show remove buttons for all levels except first
    updateRemoveButtons(container, '.stop-level');
    // (remove listener handled by delegated listener on container)

    // Focus the new level's first input (Trigger ROI%)
    const newLevelEl = container.querySelector(`.stop-level[data-level="${newLevel}"]`);
    const firstInput = newLevelEl?.querySelector('.trigger-pct');
    if (firstInput) {
      firstInput.scrollIntoView({ block: 'nearest' });
      firstInput.focus();
      setTimeout(() => firstInput.focus(), 0);
      setTimeout(() => firstInput.focus(), 80);
    }
    setupTabSkips();
  }

  /**
   * Add trailing stop level
   */
  function addTrailingLevel() {
    const container = elements.trailingStopLevels;
    const levels = container.querySelectorAll('.trailing-level');
    const newLevel = levels.length + 1;
    
    if (newLevel > 3) {
      showToast('Maximum 3 trailing stop levels allowed', 'warning');
      return;
    }
    
    const levelHtml = `
      <div class="trailing-level" data-level="${newLevel}">
        <div class="level-header">
          <span>Level ${newLevel}</span>
          <button class="remove-level-btn" data-remove="${newLevel}" aria-label="Remove level"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="trailing-activation-label">Trigger (ROI%)<span class="help-icon" data-tooltip="Trigger percentage based on ROI%. Divide by leverage for price based trigger.">?</span></label>
            <input type="number" class="input-field profit-pct" placeholder="0" min="0" step="0.1" data-input-type="percentage">
          </div>
          <div class="form-group">
            <label class="trailing-callback-label">Callback Rate %<span class="help-icon" data-tooltip="Percentage a trade can reverse from the peak before closing. Price Based Percent, Min 0.1%.">?</span></label>
            <input type="number" class="input-field callback-rate" placeholder="0" min="0" max="5" step="0.1" data-input-type="percentage">
            <div class="error-message callback-error"></div>
          </div>
        </div>
      </div>
    `;
    
    container.insertAdjacentHTML('beforeend', levelHtml);
    updateRemoveButtons(container, '.trailing-level');
    // (remove listener handled by delegated listener on container)

    // Focus the new level's first input (Trigger ROI%)
    const newLevelEl = container.querySelector(`.trailing-level[data-level="${newLevel}"]`);
    const firstInput = newLevelEl?.querySelector('.profit-pct');
    if (firstInput) {
      firstInput.scrollIntoView({ block: 'nearest' });
      firstInput.focus();
      setTimeout(() => firstInput.focus(), 0);
      setTimeout(() => firstInput.focus(), 80);
    }

    setupTabSkips();
    setupTooltips();
    updateLeverageCalculations();
  }

  /**
   * Add take profit level
   */
  function addTakeProfitLevel() {
    const container = elements.takeProfitLevels;
    const levels = container.querySelectorAll('.tp-level');
    const newLevel = levels.length + 1;
    
    if (newLevel > 3) {
      showToast('Maximum 3 take profit levels allowed', 'warning');
      return;
    }
    
    // Calculate remaining percentage
    const levelHtml = `
      <div class="tp-level" data-level="${newLevel}">
        <div class="level-header">
          <span>Level ${newLevel}</span>
          <button class="remove-level-btn" data-remove="${newLevel}" aria-label="Remove level"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="tp-target-label">Trigger (ROI%)<span class="help-icon" data-tooltip="Trigger percentage based on ROI%. Divide by leverage for price based trigger.">?</span></label>
            <input type="number" class="input-field tp-target" placeholder="0" min="0" step="0.1" data-input-type="percentage">
          </div>
          <div class="form-group">
            <label>Close %<span class="help-icon" data-tooltip="Percentage of position closed at Take Profit Trigger">?</span></label>
            <input type="number" class="input-field tp-close-pct" placeholder="0" min="0" max="100" step="1">
          </div>
        </div>
      </div>
    `;
    
    container.insertAdjacentHTML('beforeend', levelHtml);
    updateRemoveButtons(container, '.tp-level');
    // (remove listener handled by delegated listener on container)
    
    // Add change listener for TP percentage validation
    const newCloseInput = container.querySelector(`.tp-level[data-level="${newLevel}"] .tp-close-pct`);
    newCloseInput.addEventListener('change', updateTakeProfitTotal);

    // Focus the new level's first input (Trigger ROI%)
    const newLevelEl = container.querySelector(`.tp-level[data-level="${newLevel}"]`);
    const firstInput = newLevelEl?.querySelector('.tp-target');
    if (firstInput) {
      firstInput.scrollIntoView({ block: 'nearest' });
      firstInput.focus();
      setTimeout(() => firstInput.focus(), 0);
      setTimeout(() => firstInput.focus(), 80);
    }

    setupTabSkips();
    updateLeverageCalculations();
    updateTakeProfitTotal();
  }

  /**
   * Update take profit total display and validate 100% rule
   */
  function updateTakeProfitTotal() {
    const container = elements.takeProfitLevels;
    const inputs = container.querySelectorAll('.tp-close-pct');
    let total = 0;
    
    inputs.forEach(input => {
      total += parseInt(input.value) || 0;
    });
    
    const totalDisplay = document.getElementById('tpTotalPct');
    const statusDisplay = document.getElementById('tpStatus');
    
    if (totalDisplay) {
      totalDisplay.textContent = `${total}%`;
      totalDisplay.style.color = total === 100 ? 'var(--accent-green)' : 'var(--accent-red)';
    }
    
    if (statusDisplay) {
      // Icons are inline SVGs so they match the global production icon language
      // (Feather-style, single stroke weight). Colour comes from the
      // .tp-status.{valid|invalid} class, never from the SVG's fill/stroke.
      const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
      const WARN_SVG  = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

      if (total === 100) {
        statusDisplay.innerHTML = CHECK_SVG;
        statusDisplay.className = 'tp-status valid';
        statusDisplay.setAttribute('aria-label', 'Valid: totals 100%');
      } else if (total > 100) {
        statusDisplay.innerHTML = `${WARN_SVG}<span class="tp-status-text">Over 100%</span>`;
        statusDisplay.className = 'tp-status invalid';
        statusDisplay.setAttribute('aria-label', 'Invalid: over 100%');
      } else {
        statusDisplay.innerHTML = `${WARN_SVG}<span class="tp-status-text">${100 - total}% remaining</span>`;
        statusDisplay.className = 'tp-status invalid';
        statusDisplay.setAttribute('aria-label', `Invalid: ${100 - total}% remaining`);
      }
    }
  }

  /**
   * Remove a level
   */
  function removeLevel(container, level, selector) {
    const levelEl = container.querySelector(`${selector}[data-level="${level}"]`);
    if (levelEl) {
      levelEl.remove();
      renumberLevels(container, selector);
      if (selector === '.tp-level') {
        updateTakeProfitTotal();
      }
    }
  }

  /**
   * Renumber levels after removal
   */
  function renumberLevels(container, selector) {
    const levels = container.querySelectorAll(selector);
    levels.forEach((level, index) => {
      const newNum = index + 1;
      level.dataset.level = newNum;
      level.querySelector('.level-header span').textContent = `Level ${newNum}`;
      level.querySelector('.remove-level-btn').dataset.remove = newNum;
    });
    updateRemoveButtons(container, selector);
    if (selector === '.tp-level') {
      updateTakeProfitTotal();
    }
    setupTabSkips();
  }

  /**
   * Update remove buttons visibility
   */
  function updateRemoveButtons(container, selector) {
    const levels = container.querySelectorAll(selector);
    levels.forEach((level, index) => {
      const removeBtn = level.querySelector('.remove-level-btn');
      removeBtn.classList.toggle('hidden', levels.length === 1);
    });
  }

  /**
   * Symbol autocomplete setup
   */
  function setupSymbolAutocomplete() {
    const input = elements.symbol;
    const suggestionsEl = document.getElementById('symbolSuggestions');
    if (!input || !suggestionsEl) return;

    let debounceTimer = null;
    let activeIndex = -1;

    function getSuggestionItems() {
      return suggestionsEl.querySelectorAll('.symbol-suggestion-item');
    }

    function setActiveItem(index) {
      const items = getSuggestionItems();
      items.forEach(el => el.classList.remove('active'));
      if (index >= 0 && index < items.length) {
        items[index].classList.add('active');
        items[index].scrollIntoView({ block: 'nearest' });
      }
      activeIndex = index;
    }

    function selectSymbol(symbol) {
      input.value = symbol;
      hideSymbolSuggestions();
      // Clear any prior error and validate
      const errorEl = document.getElementById('symbolError');
      if (errorEl) { errorEl.textContent = ''; errorEl.classList.remove('show'); }
      input.classList.remove('error');
      validateSymbolInput();
    }

    function renderSuggestions(results) {
      suggestionsEl.innerHTML = '';
      activeIndex = -1;
      if (!results.length) {
        hideSymbolSuggestions();
        return;
      }
      results.forEach(item => {
        const div = document.createElement('div');
        div.className = 'symbol-suggestion-item';
        div.innerHTML =
          `<span class="symbol-suggestion-name">${item.symbol}</span>` +
          `<span class="symbol-suggestion-pair">${item.baseAsset}/${item.quoteAsset}</span>`;
        div.addEventListener('mousedown', (e) => {
          e.preventDefault(); // prevent blur before click fires
          selectSymbol(item.symbol);
        });
        suggestionsEl.appendChild(div);
      });
      suggestionsEl.classList.remove('hidden');
    }

    input.addEventListener('input', () => {
      // Auto-uppercase and strip slashes/spaces
      const pos = input.selectionStart;
      input.value = input.value.toUpperCase().replace(/[\/\s]+/g, '');
      try { input.setSelectionRange(pos, pos); } catch (_) {}

      const query = input.value.trim();
      clearTimeout(debounceTimer);

      if (!query) {
        hideSymbolSuggestions();
        return;
      }

      debounceTimer = setTimeout(async () => {
        try {
          const results = await BinanceAPI.searchSymbols(query);
          renderSuggestions(results);
        } catch (_) {
          hideSymbolSuggestions();
        }
      }, 220);
    });

    input.addEventListener('keydown', (e) => {
      const items = getSuggestionItems();
      if (suggestionsEl.classList.contains('hidden') || !items.length) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveItem(Math.min(activeIndex + 1, items.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveItem(Math.max(activeIndex - 1, 0));
      } else if (e.key === 'Enter') {
        if (activeIndex >= 0 && activeIndex < items.length) {
          e.preventDefault();
          const sym = items[activeIndex].querySelector('.symbol-suggestion-name').textContent;
          selectSymbol(sym);
        }
      } else if (e.key === 'Escape') {
        hideSymbolSuggestions();
      }
    });

    // When market type changes, clear the cache so a fresh fetch is done for the new market
    document.querySelectorAll('[data-value="FUTURES"],[data-value="SPOT"],[data-value="COIN_FUTURES"]').forEach(btn => {
      btn.addEventListener('click', () => {
        hideSymbolSuggestions();
      });
    });

    // Close on outside click
    document.addEventListener('click', (e) => {
      if (!input.contains(e.target) && !suggestionsEl.contains(e.target)) {
        hideSymbolSuggestions();
      }
    });
  }

  function hideSymbolSuggestions() {
    const suggestionsEl = document.getElementById('symbolSuggestions');
    if (suggestionsEl) {
      suggestionsEl.classList.add('hidden');
      suggestionsEl.innerHTML = '';
    }
  }

  /**
   * Validate symbol input
   */
  async function validateSymbolInput() {
    // Uppercase and strip slashes/spaces (handles e.g. DOGE/USDT → DOGEUSDT)
    const symbol = elements.symbol.value.replace(/[\/\s]+/g, '').trim().toUpperCase();
    const errorEl = document.getElementById('symbolError');
    
    if (!symbol) {
      elements.symbol.classList.remove('error');
      errorEl.classList.remove('show');
      return;
    }
    
    elements.symbol.value = symbol;
    
    try {
      const result = await BinanceAPI.validateSymbol(symbol);
      
      if (result.valid) {
        elements.symbol.classList.remove('error');
        errorEl.classList.remove('show');
      } else {
        elements.symbol.classList.add('error');
        errorEl.textContent = result.error;
        errorEl.classList.add('show');
      }
    } catch (error) {
      elements.symbol.classList.add('error');
      errorEl.textContent = 'Unable to validate symbol';
      errorEl.classList.add('show');
    }
  }

  /**
   * Validate leverage input
   */
  function validateLeverageInput() {
    const value = parseInt(elements.leverage.value);
    const errorEl = document.getElementById('leverageError');
    
    const result = ValidationModule.validateLeverage(value);
    
    if (!result.valid) {
      elements.leverage.classList.add('error');
      errorEl.textContent = result.error;
      errorEl.classList.add('show');
    } else {
      elements.leverage.classList.remove('error');
      errorEl.classList.remove('show');
    }
    
    updateLeverageCalculations();
  }

  /**
   * Validate callback rate input
   */
  function validateCallbackRateInput(input) {
    const rawValue = input.value.trim();
    const value = parseFloat(rawValue);
    const errorEl = input.parentElement.querySelector('.callback-error');

    // Optional levels may be intentionally left blank; don't show hard errors for empty values.
    if (rawValue === '') {
      input.classList.remove('error');
      errorEl.classList.remove('show');
      errorEl.textContent = '';
      return;
    }
    
    const result = ValidationModule.validateCallbackRate(value);
    
    if (!result.valid) {
      input.classList.add('error');
      errorEl.textContent = result.error;
      errorEl.classList.add('show');
    } else {
      // Format valid value to 1 decimal place
      input.value = value.toFixed(1);
      input.classList.remove('error');
      errorEl.classList.remove('show');
    }
  }

  /**
   * Update leverage calculations display
   * Shows how leverage affects stop loss, fees, and profit calculations
   * 
   * KEY LEVERAGE CONSTRAINTS:
   * 1. Initial Stop Loss: Divided by leverage for actual price movement
   *    Example: 4% SL with 10x = 0.4% price movement
   * 
   * 2. Callback Rate: NOT affected by leverage (price-based)
   *    Example: 2% callback = price must move 2% from the peak
   * 
   * 3. Fee Impact: Multiplied by leverage
   *    Example: ~ 0.1% base fee × 10x = 1% effective fee on account
   */
  function updateLeverageCalculations() {
    const leverage = getEffectiveLeverageForUi();
    const baseFee = 0.1; // 0.1% base trading fee
    const effectiveFee = baseFee * leverage;
    
    // Initial stop loss calc display removed
    const calcEl = document.getElementById('initialStopCalc');
    if (calcEl) calcEl.innerHTML = '';
    
    // Trailing stop levels - calc display removed
    document.querySelectorAll('.trailing-level').forEach(level => {
      const calcEl = level.querySelector('.profit-calc');
      if (calcEl) calcEl.innerHTML = '';
    });
    
    // Take profit levels - margin return display removed
    document.querySelectorAll('.tp-level').forEach(level => {
      const calcEl = level.querySelector('.tp-calc');
      if (calcEl) calcEl.innerHTML = '';
    });
    
    // Market stop levels - calc display removed
    document.querySelectorAll('.stop-level').forEach(level => {
      const calcEl = level.querySelector('.stop-calc');
      if (calcEl) calcEl.innerHTML = '';
    });
  }

  /**
   * Save current configuration
   */
  async function saveCurrentConfig() {
    const config = gatherTradeConfig();
    await StorageModule.saveTradeConfig(config);
    state.tradeConfig = config;
  }

  /**
   * Save current config as user default (persists across refresh/sign-out/sign-in)
   */
  async function saveDefaultConfig() {
    try {
      const config = gatherTradeConfig();
      await StorageModule.saveDefaultTradeConfig(config);
      showToast('Default parameters saved', 'success');
    } catch (error) {
      console.error('Save defaults failed:', error);
      showToast('Failed to save defaults', 'error');
    }
  }

  /**
   * Load user-saved default config and apply to form
   */
  async function loadDefaultConfig() {
    try {
      const config = await StorageModule.getDefaultSavedConfig();
      if (!config) {
        showToast('No saved defaults found', 'error');
        return;
      }
      applyConfigToForm(config);
      await StorageModule.saveTradeConfig(config);
      state.tradeConfig = config;
      applyMarketTypeMode(false);
      refreshDisabledNumericDisplays();
      showToast('Default parameters loaded', 'success');
    } catch (error) {
      console.error('Load defaults failed:', error);
      showToast('Failed to load defaults', 'error');
    }
  }

  /**
   * Export configuration to JSON file
   */
  function exportConfiguration() {
    try {
      const config = gatherTradeConfig();
      
      // Add metadata
      const exportData = {
        version: '1.0',
        exportedAt: new Date().toISOString(),
        extensionName: 'Trade Executor Pro',
        config: config
      };
      
      // Create blob and download
      const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      
      const a = document.createElement('a');
      a.href = url;
      a.download = `trade-config-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      showToast('Configuration exported successfully', 'success');
    } catch (error) {
      console.error('Export failed:', error);
      showToast('Failed to export configuration', 'error');
    }
  }

  /**
   * Import configuration from JSON file
   */
  async function resetAllSettings() {
    state.tradeConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    await StorageModule.saveTradeConfig(state.tradeConfig);
    applyConfigToForm(state.tradeConfig);
    applyMarketTypeMode(false);
    refreshDisabledNumericDisplays();
    showToast('All settings reset to defaults', 'success');
  }

  function importConfiguration(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    
    reader.onload = async (e) => {
      try {
        const importData = JSON.parse(e.target.result);
        
        // Validate import data
        if (!importData.config) {
          throw new Error('Invalid configuration file');
        }
        
        const config = importData.config;
        
        // Apply configuration to form
        applyConfigToForm(config);
        
        // Save to storage
        await StorageModule.saveTradeConfig(config);
        state.tradeConfig = config;
        
        showToast('Configuration imported successfully', 'success');
      } catch (error) {
        console.error('Import failed:', error);
        showToast('Failed to import configuration: Invalid file format', 'error');
      }
      
      // Reset file input so same file can be imported again
      event.target.value = '';
    };
    
    reader.onerror = () => {
      showToast('Failed to read file', 'error');
      event.target.value = '';
    };
    
    reader.readAsText(file);
  }

  /**
   * Apply configuration to form elements
   */
  function applyConfigToForm(config) {
    // Clear existing extra levels before importing (keep only level 1)
    clearExtraLevels();
    
    // Basic fields (prefer raw values for form display)
    if (config.symbol != null) elements.symbol.value = config.symbol;
    if (config.notional != null || config.notionalRaw != null) {
      elements.notional.value = config.notionalRaw ?? config.notional;
    }
    if (config.leverage != null || config.leverageRaw != null) {
      elements.leverage.value = config.leverageRaw ?? config.leverage;
    }
    if (config.slippage != null || config.slippageRaw != null) {
      elements.slippage.value = config.slippageRaw ?? config.slippage;
    }
    if (config.reduceOnly !== undefined) elements.reduceOnly.checked = config.reduceOnly;
    
    // Set toggle values (margin mode, hedge mode, market type, order type)
    setToggleValue('marginMode', config.marginMode ?? 'ISOLATED');
    setToggleValue('hedgeMode', config.hedgeMode ? 'true' : 'false');
    setToggleValue('marketType', config.marketType ?? 'USD_FUTURES');
    if (config.orderType != null) setToggleValue('orderType', config.orderType);
    
    // Limit price
    if (elements.limitPrice && config.limitPrice != null) {
      elements.limitPrice.value = config.limitPrice;
    }
    // Time in Force
    if (elements.limitTimeInForce && config.timeInForce) {
      elements.limitTimeInForce.value = config.timeInForce;
    }
    
    // Stop Loss
    if (config.stopLoss) {
      elements.enableStopLoss.checked = config.stopLoss.enabled ?? false;
      // Use raw value for form display, fallback to complex object's value
      const initialStopVal = config.stopLoss.initialStopLossRaw ?? 
                            (typeof config.stopLoss.initialStopLoss === 'object' 
                              ? config.stopLoss.initialStopLoss?.value 
                              : config.stopLoss.initialStopLoss) ?? '';
      if (initialStopVal) elements.initialStopLoss.value = initialStopVal;
      if (elements.goodTillCancel) elements.goodTillCancel.checked = config.stopLoss.goodTillCancel ?? true;
      if (elements.reduceOnlyStop) elements.reduceOnlyStop.checked = config.stopLoss.reduceOnly ?? true;
      if (elements.closeOnTrigger) elements.closeOnTrigger.checked = config.stopLoss.closeOnTrigger ?? false;
      
      // Enable Initial Stop Loss checkbox based on saved state
      if (elements.enableInitialStopLoss) {
        elements.enableInitialStopLoss.checked = config.stopLoss.initialStopLossEnabled ?? true;
        const initialFields = document.getElementById('initialStopLossContent');
        if (initialFields) {
          initialFields.classList.toggle('hidden', !elements.enableInitialStopLoss.checked);
        }
      }
      
      // Enable Multi-Level checkbox if levels exist
      if (elements.enableMultiLevel && config.stopLoss.levels && config.stopLoss.levels.length > 0) {
        elements.enableMultiLevel.checked = true;
        const levelFields = document.getElementById('multiLevelContent');
        if (levelFields) levelFields.classList.remove('hidden');
      }
      
      if (config.stopLoss.levels) populateMarketStopLevels(config.stopLoss.levels);
      toggleSectionContent('stopLossContent', config.stopLoss.enabled);
    }
    
    // Trailing Stop
    if (config.trailingStop) {
      elements.enableTrailingStop.checked = config.trailingStop.enabled ?? false;
      if (config.trailingStop.levels) populateTrailingStopLevels(config.trailingStop.levels);
      
      // Breakeven protection
      if (config.trailingStop.breakevenProtection) {
        elements.breakevenProtection.checked = config.trailingStop.breakevenProtection.enabled ?? false;
        // Use triggerPct for form display
        elements.breakevenTrigger.value = config.trailingStop.breakevenProtection.triggerPct ?? '';
        elements.breakevenFields.classList.toggle('hidden', !elements.breakevenProtection.checked);
      }
      
      // Fee protection
      if (config.trailingStop.feeProtection) {
        elements.feeProtection.checked = config.trailingStop.feeProtection.enabled ?? false;
        // Use triggerPct for form display
        if (elements.feeProtectionTrigger) {
          elements.feeProtectionTrigger.value = config.trailingStop.feeProtection.triggerPct ?? '';
        }
        elements.feeProtectionFields.classList.toggle('hidden', !elements.feeProtection.checked);
      }
      
      toggleSectionContent('trailingStopContent', config.trailingStop.enabled);
    }
    
    // Take Profit
    if (config.takeProfit) {
      elements.enableTakeProfit.checked = config.takeProfit.enabled ?? false;
      if (config.takeProfit.levels) populateTakeProfitLevels(config.takeProfit.levels);
      toggleSectionContent('takeProfitContent', config.takeProfit.enabled);
    }
    
    // Update displays
    updateLeverageCalculations();
    updateLiquidationDisplay();
    updateMarginDisplay();
    updateTakeProfitTotal();
    applyMarketTypeMode(false);
  }

  /**
   * Set toggle button value
   */
  function setToggleValue(inputId, value) {
    const hiddenInput = document.getElementById(inputId);
    if (!hiddenInput) return;
    
    hiddenInput.value = value;
    
    const toggleSwitch = hiddenInput.parentElement?.querySelector('.toggle-switch');
    if (toggleSwitch) {
      const options = toggleSwitch.querySelectorAll('.toggle-option');
      options.forEach(option => {
        option.classList.toggle('active', option.dataset.value === String(value));
      });
    }
  }

  /**
   * Gather trade configuration from form
   */
  /**
   * Helper function to get the active input value (percentage or price)
   * Returns an object with { type: 'percentage'|'price', value: number }
   */
  function getActiveInputValue(pctInput, priceInput) {
    if (!pctInput) return { type: 'percentage', value: 0 };
    if (!priceInput || !pctInput.classList.contains('hidden')) {
      return { type: 'percentage', value: parseFloat(pctInput.value) || 0 };
    }
    return { type: 'price', value: parseFloat(priceInput.value) || 0 };
  }

  /**
   * Gather trade configuration from UI
   */
  function gatherTradeConfig() {
    const isSpotMode = (elements.marketType?.value || 'USD_FUTURES') === 'SPOT';
    // Get entry price for calculations
    const entryPrice = elements.orderType?.value === 'LIMIT' 
      ? parseFloat(elements.limitPrice?.value) || 0 
      : null; // Will be determined at market execution time
    
    // Get initial stop loss (percentage or price)
    const initialStopLossData = getActiveInputValue(
      elements.initialStopLoss, 
      elements.initialStopLossPrice
    );
    
    // Get breakeven trigger (percentage or price)
    const breakevenTriggerData = getActiveInputValue(
      elements.breakevenTrigger,
      elements.breakevenTriggerPrice
    );
    
    // Get fee protection trigger (percentage or price)
    const feeProtectionTriggerData = getActiveInputValue(
      elements.feeProtectionTrigger,
      elements.feeProtectionTriggerPrice
    );
    
    // Gather stop loss levels
    const stopLossLevels = [];
    document.querySelectorAll('.stop-level').forEach(level => {
      const triggerPctInput = level.querySelector('.trigger-pct');
      const triggerPrice = level.querySelector('.trigger-price');
      const newStopPctInput = level.querySelector('.new-stop-pct');
      const newStopPrice = level.querySelector('.new-stop-price');
      
      const triggerData = getActiveInputValue(triggerPctInput, triggerPrice);
      const newStopData = getActiveInputValue(newStopPctInput, newStopPrice);
      
      // Always save level data for form restoration (even if empty)
      stopLossLevels.push({ 
        trigger: triggerData,
        newStop: newStopData,
        // Raw values for form restoration
        triggerPct: triggerPctInput?.value || '',
        newStopPct: newStopPctInput?.value || ''
      });
    });
    
    // Gather trailing stop levels
    const trailingStopLevels = [];
    document.querySelectorAll('.trailing-level').forEach(level => {
      const profitPctInput = level.querySelector('.profit-pct');
      const profitPrice = level.querySelector('.profit-price');
      const callbackRateInput = level.querySelector('.callback-rate');
      const callbackPrice = level.querySelector('.callback-price');
      
      const activationData = getActiveInputValue(profitPctInput, profitPrice);
      const callbackData = getActiveInputValue(callbackRateInput, callbackPrice);
      
      // Always save level data for form restoration (even if empty)
      trailingStopLevels.push({ 
        activation: activationData,
        callback: callbackData,
        // Raw values for form restoration
        profitPct: profitPctInput?.value || '',
        callbackRate: callbackRateInput?.value || ''
      });
    });
    
    // Gather take profit levels
    const takeProfitLevels = [];
    document.querySelectorAll('.tp-level').forEach(level => {
      const targetPctInput = level.querySelector('.tp-target');
      const targetPrice = level.querySelector('.tp-target-price');
      const closePctInput = level.querySelector('.tp-close-pct');
      
      const targetData = getActiveInputValue(targetPctInput, targetPrice);
      const closeValue = Math.round(parseFloat(closePctInput?.value) || 0);
      
      // Always save level data for form restoration (even if empty)
      takeProfitLevels.push({ 
        target: targetData,
        closePct: closeValue,
        // Raw values for form restoration
        targetPct: targetPctInput?.value || '',
        closePctRaw: closePctInput?.value || ''
      });
    });
    
    return {
      marginMode: isSpotMode ? 'ISOLATED' : elements.marginMode.value,
      hedgeMode: isSpotMode ? false : (elements.hedgeMode.value === 'true'),
      marketType: elements.marketType.value,
      orderType: elements.orderType?.value || 'MARKET',
      limitPrice: entryPrice,
      timeInForce: elements.limitTimeInForce?.value || 'GTC',
      symbol: elements.symbol.value.trim().toUpperCase(),
      notional: parseFloat(elements.notional.value) || 0,
      // Also save raw notional for form restoration
      notionalRaw: elements.notional.value || '',
      leverage: isSpotMode ? 1 : (parseInt(elements.leverage.value) || 10),
      // Also save raw leverage for form restoration  
      leverageRaw: elements.leverage.value || '',
      slippage: parseFloat(elements.slippage.value) || 0.1,
      // Also save raw slippage for form restoration
      slippageRaw: elements.slippage.value || '',
      reduceOnly: isSpotMode ? false : elements.reduceOnly.checked,
      stopLoss: {
        enabled: elements.enableStopLoss.checked,
        initialStopLossEnabled: elements.enableInitialStopLoss.checked,
        initialStopLoss: initialStopLossData,
        // Raw value for form restoration
        initialStopLossRaw: elements.initialStopLoss?.value || '',
        goodTillCancel: elements.goodTillCancel?.checked ?? true,
        reduceOnly: elements.reduceOnlyStop?.checked ?? true,
        closeOnTrigger: elements.closeOnTrigger?.checked ?? false,
        levelsEnabled: isSpotMode ? false : elements.enableMarketStopLevels.checked,
        levels: isSpotMode ? [] : stopLossLevels
      },
      trailingStop: {
        enabled: isSpotMode ? false : elements.enableTrailingStop.checked,
        levels: isSpotMode ? [] : trailingStopLevels,
        breakevenProtection: {
          enabled: isSpotMode ? false : elements.breakevenProtection.checked,
          trigger: breakevenTriggerData,
          // Raw value for form restoration
          triggerPct: elements.breakevenTrigger?.value || ''
        },
        feeProtection: {
          enabled: isSpotMode ? false : elements.feeProtection.checked,
          trigger: feeProtectionTriggerData,
          // Raw value for form restoration
          triggerPct: elements.feeProtectionTrigger?.value || '',
          protectedPct: 0.15  // Fixed 0.15% above entry to lock profit
        }
      },
      takeProfit: {
        enabled: elements.enableTakeProfit.checked,
        levels: takeProfitLevels
      }
    };
  }

  /**
   * Execute trade
   * Implements all the trading logic with proper leverage constraints:
   * 1. Initial Stop Loss: % divided by leverage for actual price movement
   * 2. Market Stop Levels: Dynamic stop loss adjustment when profit triggers reached
   * 3. Trailing Stop: Callback rate is price-based (NOT affected by leverage)
   * 4. Breakeven Protection: Move stop to entry when TP is hit
   * 5. Fee Protection: Account for leverage-multiplied fees
   * 6. Take Profit: Multiple levels with % of position to close
   */
  let isTradeExecuting = false; // Lock to prevent double-click duplicate orders
  
  async function executeTrade(action) {
    // Prevent duplicate orders from double-clicks
    if (isTradeExecuting) {
      console.warn('[BTEP] Trade already executing - ignoring duplicate click');
      return;
    }
    if (!assertMinimizedQuickActionsLocked()) return;
    isTradeExecuting = true;

    // Gather and validate config
    const config = gatherTradeConfig();

    // Spot has no shorting. In Spot mode, SHORT action is treated as exit to quote asset.
    if (config.marketType === 'SPOT' && action === 'SHORT') {
      await executeSpotExit(config.symbol);
      isTradeExecuting = false;
      return;
    }
    
    // Basic validation
    if (!config.symbol) {
      showToast('Please enter a symbol', 'error', { action: ACTIVITY_ACTION.TRADE_VALIDATION });
      elements.symbol.focus();
      isTradeExecuting = false;
      return;
    }
    
    if (!config.notional || config.notional < 5) {
      showToast('Minimum notional is 5 USDT', 'error', { action: ACTIVITY_ACTION.TRADE_VALIDATION });
      elements.notional.focus();
      isTradeExecuting = false;
      return;
    }
    
    // Show loading and disable trade buttons to prevent double-clicks
    showLoading(true);
    setTradeButtonsEnabled(false);
    
    try {
      // Validate full config with leverage constraints
      const validation = await ValidationModule.validateTradeConfig(config, BinanceAPI);
      
      if (!validation.valid) {
        showLoading(false);
        isTradeExecuting = false;
        validation.errors.forEach(err => {
          showToast(`${err.field}: ${err.error}`, 'error', { action: ACTIVITY_ACTION.TRADE_VALIDATION });
        });
        return;
      }
      
      // Log warnings to console; only show critical ones as toasts
      validation.warnings.forEach(warning => {
        console.log('Trade warning:', warning);
      });
      
      // Show calculation details if available
      if (validation.calculations) {
        console.log('Trade Calculations:', validation.calculations);
      }
      
      // Multi-account execution for Premium users
      if (state.isPremium && state.activeProfileIds.length > 1) {
        await executeTradeMultiAccount(action, config);
      } else {
        await executeTradeOnAccount(action, config);
      }
      
    } catch (error) {
      showLoading(false);
      
      // Provide user-friendly messages for common Binance API errors
      const code = error.code;
      let userMsg = error.message;
      if (code === -2015) {
        userMsg = 'API key rejected (IP restriction or expired keys). Please re-connect your account in Setup.';
        updateConnectionStatus(false);
      } else if (code === -1021 || code === -1022) {
        userMsg = 'Signature/timestamp error. Retried automatically but still failed. Please try again.';
      }
      
      showToast(`Trade failed: ${userMsg}`, 'error', { action: ACTIVITY_ACTION.TRADE_FAILED });
    } finally {
      // Always release the trade execution lock and re-enable buttons
      isTradeExecuting = false;
      setTradeButtonsEnabled(true);
    }
  }

  /**
   * Enable/disable trade buttons to prevent double-clicks during execution
   */
  function setTradeButtonsEnabled(enabled) {
    const buttons = [
      elements.buyLongBtn,
      elements.sellShortBtn,
      elements.quickBuyBtn,
      elements.quickSellBtn
    ];
    
    buttons.forEach(btn => {
      if (btn) {
        btn.disabled = !enabled;
        if (enabled) {
          btn.classList.remove('btn-disabled');
        } else {
          btn.classList.add('btn-disabled');
        }
      }
    });
  }

  async function executeSpotExit(symbol) {
    if (!symbol) {
      showToast('Please enter a symbol to exit Spot holdings', 'error', { action: ACTIVITY_ACTION.TRADE_VALIDATION });
      return;
    }

    showLoading(true);
    try {
      const startTime = performance.now();
      const result = await BinanceAPI.exitSpotPosition(symbol);
      const elapsed = performance.now() - startTime;
      showLoading(false);

      showToast(
        `Sold ${result.soldQuantity} ${result.baseAsset} -> ${result.quoteAsset} (${elapsed.toFixed(0)}ms)`,
        'success',
        { action: ACTIVITY_ACTION.TRADE_SPOT_EXIT }
      );
    } catch (error) {
      showLoading(false);
      showToast(`Spot exit failed: ${error.message}`, 'error', { action: ACTIVITY_ACTION.TRADE_FAILED });
    }
  }

  /**
   * After a trade is placed, fetch ALL history from Binance and save to Firebase.
   * Discovers traded symbols automatically — no symbol parameter needed.
   */
  async function fetchAndSaveTradeHistory(symbol, action, config, result) {
    try {
      const marketType = config.marketType || 'USD_FUTURES';
      console.log(`[BTEP History] Saving trade: ${action} ${symbol} (${marketType})...`);

      // Get current active profile info
      const activeProfileId = state.activeProfileIds?.[0] || null;
      const activeProfile = activeProfileId ? state.profiles.find(p => p.id === activeProfileId) : null;

      // Get income history (no symbol needed) and discover all traded symbols
      let incomeData = [];
      let tradedSymbols = [symbol]; // Start with the current symbol
      try {
        incomeData = await BinanceAPI.getIncomeHistory({ limit: 1000 });
        // Discover additional symbols from income
        const incomeSymbols = [...new Set(incomeData.filter(r => r.symbol).map(r => r.symbol))];
        tradedSymbols = [...new Set([symbol, ...incomeSymbols])];
      } catch (e) {
        console.warn('[BTEP History] Income history fetch failed:', e.message);
      }

      // Fetch trades, orders, and positions for all discovered symbols
      const allTrades = [];
      const allOrders = [];
      for (const sym of tradedSymbols) {
        try {
          const [trades, orders] = await Promise.allSettled([
            BinanceAPI.getUserTrades(sym, 100),
            BinanceAPI.getAllOrders(sym, 100)
          ]);
          if (trades.status === 'fulfilled') allTrades.push(...trades.value);
          if (orders.status === 'fulfilled') allOrders.push(...orders.value);
        } catch (e) {
          // skip failed symbols
        }
      }

      // Get positions (no symbol needed)
      let positionsData = [];
      if (marketType !== 'SPOT') {
        try { positionsData = await BinanceAPI.getPositions(); } catch (e) {}
      }

      console.log(`[BTEP History] Trade data collected — ${tradedSymbols.length} symbols, ${allTrades.length} trades, ${allOrders.length} orders, ${incomeData.length} income`);

      // Build history record
      const historyRecord = {
        type: 'trade',
        profileId: activeProfileId,
        profileName: activeProfile?.name || null,
        symbol,
        side: action,
        marketType,
        entryOrderId: result.entry?.orderId || null,
        entryPrice: result.entry?.price ? parseFloat(result.entry.price) : null,
        quantity: result.entry?.executedQty ? parseFloat(result.entry.executedQty) : null,
        leverage: config.leverage || 1,
        marginMode: config.marginMode || 'ISOLATED',
        hedgeMode: config.hedgeMode || false,
        stopLoss: config.stopLoss || null,
        trailingStop: config.trailingStop || null,
        takeProfit: config.takeProfit || null,
        binanceIncome: incomeData.slice(0, 200),
        binanceTrades: allTrades.slice(0, 200),
        binanceOrders: allOrders.slice(0, 200),
        binancePositions: positionsData,
        tradedSymbols,
        executedAt: new Date().toISOString()
      };

      const saveResult = await ApiClient.request('/sync-history', {
        method: 'POST',
        body: JSON.stringify(historyRecord)
      });

      if (saveResult.tradeId) {
        console.log(`%c[BTEP History] ✓ Trade saved successfully! ID: ${saveResult.tradeId} — ${tradedSymbols.length} symbols`, 'color: #2196F3; font-weight: bold');
      } else {
        console.log(`%c[BTEP History] ✓ Trade history synced to Firebase — ${tradedSymbols.length} symbols`, 'color: #4CAF50; font-weight: bold');
      }
    } catch (err) {
      console.error(`[BTEP History] ✗ Failed to save trade history:`, err.message);
    }
  }

  /**
   * Sync all trade history to Firebase for active profiles.
   * Discovers symbols automatically from income history.
   * Called on startup and when switching to Accounts tab.
   */
  async function syncAllHistory() {
    if (!state.activeProfileIds || state.activeProfileIds.length === 0) {
      console.log('[BTEP History] No active profiles — skipping sync');
      return;
    }

    console.log(`[BTEP History] Starting history sync for ${state.activeProfileIds.length} profile(s)...`);

    for (const profileId of state.activeProfileIds) {
      const profile = state.profiles.find(p => p.id === profileId);
      if (!profile || profile.needsKeys) {
        console.log(`[BTEP History] Skipping profile ${profile?.name || profileId} — needs keys`);
        continue;
      }

      let credentials;
      try {
        credentials = await StorageModule.getAccountCredentials(profileId, state.user?.uid);
      } catch (e) {
        console.warn(`[BTEP History] Could not load credentials for "${profile.name}":`, e.message);
        continue;
      }
      if (!credentials.apiKey || !credentials.secretKey) {
        console.log(`[BTEP History] Skipping "${profile.name}" — missing API keys`);
        continue;
      }

      const baseConfig = {
        apiKey: credentials.apiKey,
        secretKey: credentials.secretKey,
        isTestnet: profile.type === 'testnet'
      };

      const profileLabel = `"${profile.name}" (${profile.type.toUpperCase()})`;

      // Sync USD-M Futures history
      try {
        BinanceAPI.configure({ ...baseConfig, marketType: 'USD_FUTURES' });
        console.log(`[BTEP History] Fetching USD-M Futures data for ${profileLabel}...`);

        const [income, positions] = await Promise.allSettled([
          BinanceAPI.getIncomeHistory({ limit: 1000 }),
          BinanceAPI.getPositions()
        ]);

        const incomeData = income.status === 'fulfilled' ? income.value : [];
        const positionsData = positions.status === 'fulfilled' ? positions.value : [];

        // Discover symbols from income
        const symbols = [...new Set(incomeData.filter(r => r.symbol).map(r => r.symbol))];

        console.log(`[BTEP History] ${profileLabel} — Found ${incomeData.length} income records, ${symbols.length} symbols, ${positionsData.length} positions`);

        // Pull trades and orders for each symbol
        const allTrades = [];
        const allOrders = [];
        for (const sym of symbols) {
          const [trades, orders] = await Promise.allSettled([
            BinanceAPI.getUserTrades(sym, 100),
            BinanceAPI.getAllOrders(sym, 100)
          ]);
          if (trades.status === 'fulfilled') allTrades.push(...trades.value);
          if (orders.status === 'fulfilled') allOrders.push(...orders.value);
        }

        console.log(`[BTEP History] ${profileLabel} — Collected ${allTrades.length} trades, ${allOrders.length} orders across ${symbols.length} symbols`);

        if (incomeData.length > 0 || allTrades.length > 0 || allOrders.length > 0) {
          const syncResult = await ApiClient.request('/sync-history', {
            method: 'POST',
            body: JSON.stringify({
              type: 'sync',
              profileId,
              profileName: profile.name,
              marketType: 'USD_FUTURES',
              binanceIncome: incomeData.slice(0, 500),
              binanceTrades: allTrades.slice(0, 500),
              binanceOrders: allOrders.slice(0, 500),
              binancePositions: positionsData,
              tradedSymbols: symbols,
              syncedAt: new Date().toISOString()
            })
          });

          console.log('[BTEP History] Server response:', JSON.stringify(syncResult));

          if (syncResult.hasChanges === false) {
            console.log(`%c[BTEP History] ✓ ${profileLabel} — History collection is up to date (no new items)`, 'color: #4CAF50; font-weight: bold');
          } else {
            const c = syncResult.counts || {};
            const parts = [];
            if (c.income && c.income.current !== c.income.previous) parts.push(`income: ${c.income.previous}→${c.income.current}`);
            if (c.trades && c.trades.current !== c.trades.previous) parts.push(`trades: ${c.trades.previous}→${c.trades.current}`);
            if (c.orders && c.orders.current !== c.orders.previous) parts.push(`orders: ${c.orders.previous}→${c.orders.current}`);
            console.log(`%c[BTEP History] ✓ ${profileLabel} — History saved successfully! Changes: ${parts.join(', ') || 'updated'}`, 'color: #2196F3; font-weight: bold');
          }
        } else {
          console.log(`[BTEP History] ${profileLabel} — No history data found on Binance (empty account)`);
        }
      } catch (err) {
        console.error(`[BTEP History] ✗ ${profileLabel} — Sync failed:`, err.message);
      }
    }

    console.log('[BTEP History] Sync complete for all profiles');

    // Restore active account config
    try {
      const activeAccountId = await StorageModule.getActiveAccount(state.user?.uid);
      if (activeAccountId) await loadAccount(activeAccountId);
    } catch (e) {}
  }

  /**
   * Execute trade on multiple accounts simultaneously (Premium)
   * - Uses percentage-based notional relative to main account
   * - Checks wallet balances before trading
   * - Handles failures gracefully with notifications
   * - Detects duplicate API accounts
   */
  async function executeTradeMultiAccount(action, config) {
    const accounts = await StorageModule.getAccounts(state.user?.uid);
    const activeAccounts = accounts.filter(a => 
      state.activeProfileIds.includes(a.id) && a.enabled !== false
    );
    
    if (activeAccounts.length === 0) {
      showLoading(false);
      showToast('No active & enabled accounts selected', 'error', { action: ACTIVITY_ACTION.TRADE_VALIDATION });
      return;
    }

    // Get main account ID
    const mainAccountId = await StorageModule.getMainAccount(state.user?.uid);
    const mainAccount = activeAccounts.find(a => a.id === mainAccountId) || activeAccounts[0];
    
    showToast(`Executing on ${activeAccounts.length} accounts...`, 'info', { action: ACTIVITY_ACTION.TRADE_COPY_PREFLIGHT });
    
    // Force a global time sync before multi-account execution
    BinanceAPI.forceTimeSync();

    // Step 1: Pre-flight check - get balances and check for duplicates
    const accountsWithBalances = [];
    const apiKeyFingerprints = new Map(); // Track API key fingerprints to detect duplicates
    const accountUidsSeen = new Map(); // Track Binance account UIDs to detect same-account different-key duplicates
    const duplicateAccounts = [];
    const skippedDuplicateIds = new Set(); // Track accounts to skip (duplicates)

    for (const account of activeAccounts) {
      let freshAccount = account;
      let shouldSkip = false;
      
      try {
        const creds = await StorageModule.getAccountCredentials(account.id, state.user?.uid);
        if (creds && creds.apiKey && creds.secretKey) {
          freshAccount = { ...account, apiKey: creds.apiKey, secretKey: creds.secretKey, type: creds.type || account.type };
          
          // Check for duplicate APIs (same first 8 + last 4 chars of API key)
          const keyFingerprint = creds.apiKey.slice(0, 8) + creds.apiKey.slice(-4);
          if (apiKeyFingerprints.has(keyFingerprint)) {
            const existingAccount = apiKeyFingerprints.get(keyFingerprint);
            duplicateAccounts.push({ account: account.name, duplicateOf: existingAccount });
            skippedDuplicateIds.add(account.id);
            shouldSkip = true; // Skip duplicate API accounts to prevent duplicate orders
          } else {
            apiKeyFingerprints.set(keyFingerprint, account.name);
          }
        }
      } catch (e) {
        console.warn(`[BTEP] Could not refresh credentials for ${account.name}:`, e.message);
      }

      // Skip duplicate accounts - they would place orders on the same Binance account
      if (shouldSkip) {
        console.warn(`[BTEP] Skipping "${account.name}" - duplicate API keys detected`);
        continue;
      }

      // Create API instance and fetch balance
      const apiInstance = Object.create(BinanceAPI);
      apiInstance.configure({
        apiKey: freshAccount.apiKey,
        secretKey: freshAccount.secretKey,
        isTestnet: freshAccount.type === 'testnet'
      });

      let balance = 0;
      try {
        const balanceResult = await apiInstance.testConnection();
        if (balanceResult.success) {
          balance = parseFloat(balanceResult.availableBalance) || 0;

          // Check for same Binance account via UID (catches different API keys on same account)
          if (balanceResult.accountUid) {
            if (accountUidsSeen.has(balanceResult.accountUid)) {
              const existingName = accountUidsSeen.get(balanceResult.accountUid);
              duplicateAccounts.push({ account: freshAccount.name, duplicateOf: existingName, reason: 'accountUid' });
              skippedDuplicateIds.add(freshAccount.id);
              console.warn(`[BTEP] Skipping "${freshAccount.name}" - same Binance account UID as "${existingName}"`);
              continue;
            } else {
              accountUidsSeen.set(balanceResult.accountUid, freshAccount.name);
            }
          }
        }
      } catch (e) {
        console.warn(`[BTEP] Could not fetch balance for ${account.name}:`, e.message);
      }

      accountsWithBalances.push({
        ...freshAccount,
        balance,
        apiInstance,
        isMain: account.id === mainAccountId || account.id === mainAccount.id
      });
    }

    // Warn about duplicate accounts that were skipped
    if (duplicateAccounts.length > 0) {
      for (const dup of duplicateAccounts) {
        const isSameUid = dup.reason === 'accountUid';
        const msg = isSameUid
          ? `"${dup.account}" skipped. Same Binance account as "${dup.duplicateOf}" (prevents duplicate orders).`
          : `"${dup.account}" skipped. Same API as "${dup.duplicateOf}" (prevents duplicate orders).`;
        showToast(msg, 'warning', { action: ACTIVITY_ACTION.TRADE_WARNING });
        await addNotification({
          type: 'warning',
          title: 'Duplicate Account Skipped',
          message: isSameUid
            ? `${dup.account} was skipped because it connects to the same Binance account as ${dup.duplicateOf}. This prevents duplicate orders.`
            : `${dup.account} was skipped because it uses the same API keys as ${dup.duplicateOf}. This prevents duplicate orders on the same Binance account.`,
          accountName: dup.account
        });
      }
    }
    
    // Check if we have any accounts left to execute on after filtering duplicates
    if (accountsWithBalances.length === 0) {
      showLoading(false);
      showToast('No unique accounts to execute on (all duplicates)', 'error', { action: ACTIVITY_ACTION.TRADE_VALIDATION });
      return;
    }

    const confirmMsg = `Copy trade: place ${action} on ${accountsWithBalances.length} unique account(s) for ${config.symbol}? Duplicate connections were already skipped.`;
    if (!window.confirm(confirmMsg)) {
      showLoading(false);
      return;
    }

    // Step 2: Calculate notional for each account based on main account's balance ratio
    const mainAccountData = accountsWithBalances.find(a => a.isMain) || accountsWithBalances[0];
    const mainBalance = mainAccountData.balance;
    const requestedNotional = parseFloat(config.notional);
    const leverage = parseFloat(config.leverage) || 1;
    const requiredMargin = requestedNotional / leverage;

    // Check if main account has sufficient balance
    if (mainBalance > 0 && mainBalance < requiredMargin) {
      showToast(`Main account has insufficient balance: ${mainBalance.toFixed(2)} USDT < ${requiredMargin.toFixed(2)} margin required`, 'warning', { action: ACTIVITY_ACTION.TRADE_WARNING });
    }

    // Step 3: Execute trades with proportional notional (using user-configured % or balance-ratio fallback)
    const allocations = state.copyAllocations || {};
    const results = await Promise.allSettled(accountsWithBalances.map(async (accountData) => {
      // Use user-configured allocation % if available, otherwise fallback to balance ratio
      let accountNotional = requestedNotional;
      const userPct = allocations[accountData.id];
      
      if (userPct != null && userPct > 0) {
        // User set a custom allocation percentage for this account
        accountNotional = requestedNotional * (userPct / 100);
      } else if (mainBalance > 0 && accountData.balance > 0 && !accountData.isMain) {
        // Fallback: sub-accounts trade proportionally based on their balance relative to main account
        const balanceRatio = accountData.balance / mainBalance;
        accountNotional = requestedNotional * balanceRatio;
      }
      
      // Minimum notional check (Binance requires minimum ~5-10 USDT notional)
      if (accountNotional < 5) {
        throw new Error(`Calculated notional (${accountNotional.toFixed(2)}) too low for ${accountData.name}`);
      }

      // Check if account has sufficient margin for this trade
      const accountMarginRequired = accountNotional / leverage;
      if (accountData.balance > 0 && accountData.balance < accountMarginRequired) {
        // Notify about insufficient balance but still try (might have margin in position)
        await addNotification({
          type: 'warning',
          title: 'Low Balance Warning',
          message: `${accountData.name}: Available ${accountData.balance.toFixed(2)} USDT may be insufficient for ${accountMarginRequired.toFixed(2)} margin.`,
          accountName: accountData.name
        });
      }
      
      return {
        accountName: accountData.name,
        accountId: accountData.id,
        isMain: accountData.isMain,
        notionalUsed: accountNotional,
        balance: accountData.balance,
        result: await accountData.apiInstance.executeTrade({
          action,
          symbol: config.symbol,
          notional: accountNotional,
          leverage: config.leverage,
          marginType: config.marginMode,
          hedgeMode: config.hedgeMode,
          orderType: config.orderType,
          limitPrice: config.limitPrice,
          timeInForce: config.timeInForce,
          stopLoss: config.stopLoss,
          trailingStop: config.trailingStop,
          takeProfit: config.takeProfit,
          slippage: config.slippage
        })
      };
    }));
    
    showLoading(false);
    
    let successCount = 0;
    let failCount = 0;
    const successfulTrades = [];
    const failedTrades = [];
    
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.result.entry) {
        successCount++;
        const entry = r.value.result.entry;
        const priceStr = parseFloat(entry.price).toFixed(2);
        const notionalStr = r.value.notionalUsed.toFixed(2);
        const mainLabel = r.value.isMain ? ' (Main)' : '';
        
        showToast(`${r.value.accountName}${mainLabel}: ${action} ${notionalStr} @ ${priceStr}`, 'success', { action: ACTIVITY_ACTION.TRADE_COPY_LEG_OK });
        
        // Add success notification
        await addNotification({
          type: 'trade',
          title: `${action} Executed`,
          message: `${config.symbol} @ ${priceStr} • Notional: ${notionalStr} USDT`,
          accountName: r.value.accountName
        });
        
        successfulTrades.push(r.value);
      } else {
        failCount++;
        const errorMsg = r.status === 'rejected' 
          ? r.reason.message 
          : (r.value?.result?.errors?.[0]?.error || 'Trade failed');
        const accountName = r.status === 'fulfilled' ? r.value.accountName : 'Account';
        
        showToast(`${accountName}: ${errorMsg}`, 'error', { action: ACTIVITY_ACTION.TRADE_COPY_LEG_ERR });
        
        // Add failure notification
        await addNotification({
          type: 'error',
          title: 'Trade Failed',
          message: errorMsg,
          accountName
        });
        
        failedTrades.push({ accountName, error: errorMsg });
      }
    }
    
    // Summary notification
    if (failCount > 0 && successCount > 0) {
      await addNotification({
        type: 'warning',
        title: 'Partial Copy Trade',
        message: `${successCount} succeeded, ${failCount} failed. Check individual accounts.`
      });
    }
    
    showToast(`Copy Trade: ${successCount} success, ${failCount} failed`, successCount > 0 ? 'success' : 'error', { action: ACTIVITY_ACTION.TRADE_COPY_SUMMARY });
    updateNotificationBadge();

    // Save trade history for successful multi-account trades (fire-and-forget)
    if (successCount > 0) {
      const firstSuccess = successfulTrades[0];
      if (firstSuccess) {
        fetchAndSaveTradeHistory(config.symbol, action, config, firstSuccess.result);
      }
      void syncAllHistory().catch((err) => console.warn('[BTEP History] syncAllHistory after copy trade:', err.message));
    }
  }

  /**
   * Execute trade on the current single account
   */
  async function executeTradeOnAccount(action, config) {
    try {
      // Re-load credentials fresh from storage before every trade to avoid stale keys / config
      const activeAccountId = await StorageModule.getActiveAccount(state.user?.uid);
      if (activeAccountId) {
        const credentials = await StorageModule.getAccountCredentials(activeAccountId, state.user?.uid);
        if (credentials && credentials.apiKey && credentials.secretKey) {
          BinanceAPI.configure({
            apiKey: credentials.apiKey,
            secretKey: credentials.secretKey,
            isTestnet: credentials.type === 'testnet',
            marketType: elements.marketType?.value || state.tradeConfig?.marketType || 'USD_FUTURES'
          });
          // Force a fresh time sync to prevent timestamp / HMAC errors
          BinanceAPI.forceTimeSync();
        }
      }

      // Execute trade
      const startTime = performance.now();
      
      const result = await BinanceAPI.executeTrade({
        action,
        symbol: config.symbol,
        notional: config.notional,
        leverage: config.leverage,
        marginType: config.marginMode,
        hedgeMode: config.hedgeMode,
        orderType: config.orderType,
        limitPrice: config.limitPrice,
        timeInForce: config.timeInForce,
        stopLoss: config.stopLoss,
        trailingStop: config.trailingStop,
        takeProfit: config.takeProfit,
        slippage: config.slippage
      });
      
      const executionTime = performance.now() - startTime;
      
      showLoading(false);
      
      if (result.entry) {
        const entryPrice = parseFloat(result.entry.price);
        
        // Single toast for trade result
        if (config.orderType === 'LIMIT') {
          showToast(
            `LIMIT ${result.entry.symbol} @ ${entryPrice.toFixed(2)}`,
            'success',
            { action: ACTIVITY_ACTION.TRADE_SUCCESS }
          );

          if (result.pendingProtectiveOrders) {
            showToast('Limit order is not filled yet. Stop Loss / Take Profit / Trailing were not placed yet.', 'warning', { action: ACTIVITY_ACTION.TRADE_WARNING });
          }
        } else {
          showToast(
            `${action} ${result.entry.symbol} @ ${entryPrice.toFixed(2)} (${executionTime.toFixed(0)}ms)`,
            'success',
            { action: ACTIVITY_ACTION.TRADE_SUCCESS }
          );
        }

        if (result.spotAtomicOrder) {
          showToast('Spot order placed atomically. SL/TP will activate when LIMIT fills.', 'success', { action: ACTIVITY_ACTION.TRADE_SUCCESS });
        }

        if (result.spotProtectiveOrdersSkipped) {
          showToast('Spot entry placed. Stop Loss, Trailing Stop, and Take Profit algo orders are futures-only and were skipped.', 'info', { action: ACTIVITY_ACTION.TRADE_WARNING });
        }
        
        // Log calculation details for debugging
        if (result.calculations) {
          console.log('Entry Price:', entryPrice);
          console.log('Stop Loss Calculation:', result.calculations.initialStopLoss);
          console.log('Market Stop Levels:', result.marketStopLevels);
          console.log('Trailing Stop:', result.calculations.trailingStop);
          console.log('Breakeven Protection:', result.breakevenProtection);
          console.log('Fee Protection:', result.feeProtection);
          console.log('Take Profit:', result.calculations.takeProfit);
          console.log('Take Profit Orders:', result.takeProfitOrders);
        }
        
        // Show errors for all market types
        if (result.errors.length > 0) {
          result.errors.forEach(err => {
            showToast(`${err.type}: ${err.error}`, 'warning', { action: ACTIVITY_ACTION.TRADE_WARNING });
          });
        }
        
        // Fetch Binance history for this symbol and save to Firebase (fire-and-forget)
        fetchAndSaveTradeHistory(config.symbol, action, config, result);
        
        // Skip monitoring when protections were deferred or when trading Spot.
        if (config.marketType === 'SPOT' || (config.orderType === 'LIMIT' && result.pendingProtectiveOrders) || result.spotProtectiveOrdersSkipped || result.spotAtomicOrder) {
          console.log('⏸️ Position monitoring skipped - limit order is pending fill or Spot atomic order');
          return;
        }
        
        // Start position monitoring only when plan allows real-time monitoring
        // (Pro and Premium). Free users still get their static SL/TP placed on Binance,
        // but the dynamic monitor (breakeven/fee/trailing/level ladder) is skipped.
        const hasMonitorTriggers = (config.stopLoss?.levels?.length > 0) ||
            config.trailingStop?.breakevenProtection?.enabled ||
            config.trailingStop?.feeProtection?.enabled ||
            config.takeProfit?.enabled;
        if (hasMonitorTriggers && !planFeature('realtimeMonitor')) {
          showToast('Real-time position monitoring is a Pro feature. Static SL/TP were placed. Upgrade to enable dynamic monitoring.', 'warning', { action: ACTIVITY_ACTION.TRADE_WARNING });
        }
        if (hasMonitorTriggers && planFeature('realtimeMonitor')) {
          
          // Get stop loss order ID from result
          const stopLossOrderId = result.stopLossOrders?.[0]?.algoId || result.stopLossOrders?.[0]?.orderId;
          const stopLossPrice = result.calculations?.initialStopLoss?.stopPrice;
          
          // Calculate effective fee
          const effectiveFee = ValidationModule.calculateEffectiveFee(config.leverage);
          
          PositionMonitor.startMonitoring({
            symbol: config.symbol,
            entryPrice: entryPrice,
            quantity: parseFloat(result.entry.executedQty),
            side: action,
            leverage: config.leverage,
            hedgeMode: config.hedgeMode,
            positionSide: config.hedgeMode ? (action === 'LONG' ? 'LONG' : 'SHORT') : 'BOTH',
            marketType: elements.marketType?.value || 'USD_FUTURES',
            currentStopOrderId: stopLossOrderId,
            currentStopPrice: stopLossPrice,
            stopLoss: config.stopLoss,
            trailingStop: config.trailingStop,
            breakevenProtection: config.trailingStop?.breakevenProtection,
            feeProtection: {
              ...config.trailingStop?.feeProtection,
              effectiveFee: effectiveFee
            },
            takeProfit: config.takeProfit,
            takeProfitOrders: result.takeProfitOrders || [],
            effectiveFee: effectiveFee
          });
          
          // Set position monitor callbacks
          PositionMonitor.setCallbacks({
            onStopLevelActivated: (data) => {
              showToast(`Stop level ${data.level} activated! New stop at ${data.newStopPrice.toFixed(2)}`, 'info', { action: ACTIVITY_ACTION.POSITION_MONITOR });
            },
            onBreakevenActivated: (data) => {
              showToast(`Breakeven protection activated! Stop moved to ${data.entryPrice.toFixed(2)}`, 'success', { action: ACTIVITY_ACTION.POSITION_MONITOR });
            },
            onFeeProtectionActivated: (data) => {
              showToast(`Fee protection activated! Locked in ${data.protectedProfit.toFixed(2)}% profit`, 'success', { action: ACTIVITY_ACTION.POSITION_MONITOR });
            }
          });
        }
      }
      
    } catch (error) {
      showLoading(false);
      showToast(`Trade failed: ${error.message}`, 'error', { action: ACTIVITY_ACTION.TRADE_FAILED });
    }
  }

  /**
   * Close all positions, orders, and trailing stops
   */
  async function closeAllPositions() {
    if (!assertMinimizedQuickActionsLocked()) return;
    showLoading(true);
    
    try {
      const results = await BinanceAPI.closeAllPositions();
      
      showLoading(false);
      
      const { summary } = results;
      
      // Single consolidated message
      if (summary.positionsClosed > 0 || summary.ordersCanceled > 0) {
        const parts = [];
        if (summary.positionsClosed > 0) parts.push(`${summary.positionsClosed} position(s)`);
        if (summary.ordersCanceled > 0) parts.push(`${summary.ordersCanceled} order(s)`);
        showToast(`Closed ${parts.join(', ')}`, 'success', { action: ACTIVITY_ACTION.CLOSE_ALL });
        if (summary.errors > 0) {
          showToast(`${summary.errors} failed`, 'warning', { action: ACTIVITY_ACTION.CLOSE_ALL });
        }
      } else {
        showToast('Nothing to close', 'info', { action: ACTIVITY_ACTION.CLOSE_ALL });
      }
      
    } catch (error) {
      showLoading(false);
      showToast(`Failed to close all: ${error.message}`, 'error', { action: ACTIVITY_ACTION.CLOSE_ALL });
    }
  }

  /**
   * Close limit orders for a specific position side (LONG or SHORT)
   * @param {string} positionSide - 'LONG' or 'SHORT'
   */
  async function closeLimitOrders(positionSide) {
    if (!assertMinimizedQuickActionsLocked()) return;
    showLoading(true);
    
    try {
      const results = await BinanceAPI.cancelLimitOrdersByPositionSide(positionSide);
      
      showLoading(false);
      
      const { summary } = results;
      const totalCanceled = summary.regularCanceled + summary.algoCanceled;
      
      // Show summary of what was closed
      if (totalCanceled > 0) {
        let message = `Canceled ${totalCanceled} ${positionSide} order(s)`;
        if (summary.regularCanceled > 0 && summary.algoCanceled > 0) {
          message += ` (${summary.regularCanceled} limit, ${summary.algoCanceled} algo)`;
        }
        showToast(message, 'success');
      } else {
        showToast(`No ${positionSide} limit orders to cancel`, 'info');
      }
      
      if (summary.errors > 0) {
        showToast(`${summary.errors} operation(s) failed`, 'warning');
      }
      
    } catch (error) {
      showLoading(false);
      showToast(`Failed to cancel ${positionSide} limit orders: ${error.message}`, 'error');
    }
  }

  /**
   * Show the Accounts-tab live disclaimer only while switching to Live and disclaimer not yet stored.
   */
  async function refreshAccountsLiveDisclaimerSection() {
    const el = document.getElementById('liveDisclaimerSection');
    const redirect = document.getElementById('accountsDisclaimerRedirect');
    if (!el) return;
    const settings = await StorageModule.getSettings();
    const showFull = !settings?.disclaimerAccepted && state.pendingAccountsLiveDisclaimer;
    if (showFull) {
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
    if (redirect) {
      redirect.classList.toggle('hidden', !!showFull);
    }
    syncAccountsAccordionUx();
  }

  /**
   * Sync Setup API Connection toggle + live disclaimer (Setup tab only).
   * Disclaimer is shown only for Live; Paper always hides it.
   */
  async function syncSetupTabMode(type) {
    const testnetToggleEl = elements.testnetToggle || document.getElementById('testnetToggle');
    const liveToggleEl = elements.liveToggle || document.getElementById('liveToggle');
    const neutral = type === 'none' || type === 'neutral';
    if (testnetToggleEl) testnetToggleEl.classList.toggle('active', !neutral && type === 'testnet');
    if (liveToggleEl) liveToggleEl.classList.toggle('active', !neutral && type === 'live');

    if (neutral || type === 'testnet' || type === 'none') {
      await syncSetupLiveRiskAccordionsForType('testnet');
    } else {
      await syncSetupLiveRiskAccordionsForType('live');
    }

    updateTradingModeSwitcher();
  }

  /**
   * After the last profile is removed: disconnect API client, clear Setup toggles,
   * and refresh indicators so the app reads as "no account" (not stuck on Paper/Live).
   */
  async function pruneCopyAllocationsToExistingProfiles() {
    if (!state.user?.uid) return;
    const ids = new Set(state.profiles.map(p => p.id));
    let changed = false;
    const next = { ...state.copyAllocations };
    for (const k of Object.keys(next)) {
      if (!ids.has(k)) {
        delete next[k];
        changed = true;
      }
    }
    if (changed) {
      state.copyAllocations = next;
      try {
        await StorageModule.saveCopyAllocations(state.user.uid, next);
      } catch (_) {}
    }
  }

  function resetSetupAddProfileFormWarmState() {
    extensionConnectionTestPassed = false;
    extensionConnectionBinanceUid = null;
    ['setupProfileName', 'setupProfileApiKey', 'setupProfileSecretKey'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    document.getElementById('setupProfileError')?.classList.add('hidden');
    document.getElementById('setupProfileSuccess')?.classList.add('hidden');
    const setupBtn = document.getElementById('setupSaveProfileBtn');
    if (setupBtn?.dataset?.updateKeysId) delete setupBtn.dataset.updateKeysId;
    const heading = document.getElementById('setupProfileFormHeading');
    if (heading) heading.textContent = 'Add New Profile';
    updateSaveButtonState();
  }

  function clearTradingSessionWhenNoProfiles() {
    try {
      state.isConnected = false;
      state.pendingAccountsLiveDisclaimer = false;
      state.accountBalances = {};
      if (typeof WebSocketModule !== 'undefined' && WebSocketModule.disconnect) {
        WebSocketModule.disconnect();
      }
      if (typeof BinanceAPI !== 'undefined' && BinanceAPI.configure) {
        BinanceAPI.configure({ apiKey: '', secretKey: '', isTestnet: true });
      }
      document.getElementById('liveDisclaimerSection')?.classList.add('hidden');
      void syncSetupTabMode('none');
      resetSetupAddProfileFormWarmState();
      void setSetupProfileFormTypeOnly('testnet', { silentDisclaimerClear: true });
      updateConnectionStatus(false);
      updateAccountIndicator();
      updateTradingModeSwitcher();
      updateHeaderContextStrip();
      syncHeaderTradeEnvironmentDot();
      try { renderCopyTradeSection(); } catch (_) {}
      try { syncSetupAddProfileLiveSlotsUi(); } catch (_) {}
      syncAccountsAccordionUx();
    } catch (e) {
      console.warn('[BTEP] clearTradingSessionWhenNoProfiles:', e.message);
    }
  }

  /**
   * Setup tab: show or hide the two live-risk accordions (read vs accept) from trading kind.
   */
  async function syncSetupLiveRiskAccordionsForType(tradingKind) {
    const readAcc = document.getElementById('acc-live-risk-read');
    const acceptAcc = document.getElementById('acc-live-risk-accept');
    const liveDisclaimerEl = elements.liveDisclaimer || document.getElementById('liveDisclaimer');
    if (!readAcc && !acceptAcc) return;

    if (tradingKind !== 'live') {
      readAcc?.classList.add('hidden');
      acceptAcc?.classList.add('hidden');
      if (liveDisclaimerEl) liveDisclaimerEl.classList.add('hidden');
      return;
    }

    readAcc?.classList.remove('hidden');
    const settings = await StorageModule.getSettings();
    if (!settings?.disclaimerAccepted) {
      acceptAcc?.classList.remove('hidden');
      if (liveDisclaimerEl) liveDisclaimerEl.classList.remove('hidden');
    } else {
      acceptAcc?.classList.add('hidden');
      if (liveDisclaimerEl) liveDisclaimerEl.classList.add('hidden');
    }
  }

  /**
   * Add New Profile row only: account type + Setup live disclaimer.
   * Paper never shows the disclaimer; Live shows it until accepted (then hidden).
   * Does not change API Connection toggles or active trading profile.
   */
  async function setSetupProfileFormTypeOnly(type, opts = {}) {
    const t = type === 'live' ? 'live' : 'testnet';
    if (t === 'live' && !planFeature('liveTrading')) {
      goToProfilesAndSetup(true);
      setTimeout(() => {
        expandSubscriptionPlansAccordion();
        document.getElementById('subscriptionSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
      return;
    }

    const setupTestnet = document.getElementById('setupProfileTestnetBtn');
    const setupLive = document.getElementById('setupProfileLiveBtn');
    const setupType = document.getElementById('setupProfileType');

    if (setupTestnet) setupTestnet.classList.toggle('active', t === 'testnet');
    if (setupLive) setupLive.classList.toggle('active', t === 'live');
    if (setupType) setupType.value = t;

    if (t === 'testnet') {
      clearLiveSaveDisclaimerFlow({
        message: 'Switched to paper. Pending live save was cancelled. No live keys were stored.',
        silent: !!opts.silentDisclaimerClear
      });
      await syncSetupLiveRiskAccordionsForType('testnet');
      void syncSetupAddProfileLiveSlotsUi();
      return;
    }

    await syncSetupLiveRiskAccordionsForType('live');
    void syncSetupAddProfileLiveSlotsUi();
  }

  /**
   * Align Setup for trading: API Connection + Add New Profile account type + live disclaimer visibility.
   * Used when paid users change mode from Accounts header pills, Setup API Connection toggle, or quick-switch success.
   */
  async function syncSetupFormToTradingIntent(type) {
    const t = type === 'live' ? 'live' : 'testnet';
    await syncSetupTabMode(t);
    const setupTestnet = document.getElementById('setupProfileTestnetBtn');
    const setupLive = document.getElementById('setupProfileLiveBtn');
    const setupType = document.getElementById('setupProfileType');
    if (setupTestnet) setupTestnet.classList.toggle('active', t === 'testnet');
    if (setupLive) setupLive.classList.toggle('active', t === 'live');
    if (setupType) setupType.value = t;
    void syncSetupAddProfileLiveSlotsUi();
  }

  function scrollSetupToAddProfileForm() {
    setTimeout(() => {
      const addSection = document.querySelector('.profile-form-section');
      if (addSection) addSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }

  /**
   * Switch account type (testnet/live)
   */
  async function switchAccountType(type) {
    if (type === 'live') {
      const hasAccess = planFeature('liveTrading');

      if (!hasAccess) {
        goToProfilesAndSetup(true);
        setTimeout(() => {
          expandSubscriptionPlansAccordion();
          const sub = document.getElementById('subscriptionSection');
          if (sub) sub.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 100);
        return;
      }
    }

    await syncSetupFormToTradingIntent(type);
    
    state.accountType = type;
    
    // Update account indicator
    const badge = elements.accountIndicator?.querySelector('.account-badge');
    if (badge) {
      badge.className = `account-badge ${type === 'live' ? 'live' : 'testnet'}`;
      badge.textContent = type === 'live' ? 'LIVE' : 'TESTNET';
    }
    
    // Auto-switch to the first matching profile of the target type
    const targetType = type === 'live' ? 'live' : 'testnet';
    const candidates = state.profiles.filter(p => p.type === targetType && p.enabled !== false);
    if (candidates.length > 0) {
      const profile = candidates[0];
      await saveActiveProfileIds([profile.id]);
      await StorageModule.setActiveAccount(profile.id, state.user?.uid);
      await loadAccount(profile.id);
    } else if (state.profiles.length === 0) {
      await syncSetupTabMode('none');
      updateAccountIndicator();
    }
    
    // Sync trading mode pills on Accounts tab
    updateTradingModeSwitcher();
    renderActiveAccountSelection();
    renderCopyTradeSection();
    
    // Reconfigure API
    BinanceAPI.configure({ isTestnet: type === 'testnet' });
    
    // Reconnect WebSocket if connected
    if (state.isConnected) {
      WebSocketModule.disconnect();
      connectWebSocket();
    }
    syncHeaderTradeEnvironmentDot();
  }

  /**
   * Handle Accept Risk button click
   */
  async function handleAcceptRisk() {
    if (!elements.acceptDisclaimer.checked) {
      showToast('Please check the acknowledgment box first', 'warning');
      return;
    }
    try {
      const settings = await StorageModule.getSettings() || {};
      settings.disclaimerAccepted = true;
      settings.disclaimerAcceptedAt = Date.now();
      await StorageModule.saveSettings(settings);

      if (btepPendingUpdateKeysModalSave) {
        const p = btepPendingUpdateKeysModalSave;
        btepPendingUpdateKeysModalSave = null;
        resetAcceptRiskButtonLabel();
        try {
          await applyUpdateKeysSaveFromModalPayload(p);
          showToast('Live keys saved. Your acceptance is on file.', 'success', { action: ACTIVITY_ACTION.ACCOUNTS_KEYS_UPDATED });
        } catch (e) {
          showToast(e.message || 'Failed to save keys', 'error');
        }
        state.pendingAccountsLiveDisclaimer = false;
        document.getElementById('liveDisclaimerSection')?.classList.add('hidden');
        setDisclaimerCollapsed(true);
        syncHeaderTradeEnvironmentDot();
        updateAccountIndicator();
        updateTradingModeSwitcher();
        return;
      }

      const resumeSave = btepResumeSetupSaveAfterDisclaimer;
      if (resumeSave) {
        btepDisclaimerBypassForNextSave = true;
        try {
          await handleSetupSaveProfile();
        } finally {
          btepDisclaimerBypassForNextSave = false;
        }
        resetAcceptRiskButtonLabel();
        state.pendingAccountsLiveDisclaimer = false;
        document.getElementById('liveDisclaimerSection')?.classList.add('hidden');
        setDisclaimerCollapsed(true);
        syncHeaderTradeEnvironmentDot();
        updateAccountIndicator();
        updateTradingModeSwitcher();
        return;
      }

      showToast('Risk disclaimer accepted. Live trading enabled.', 'success');

      const wasPendingAccountsDisclaimer = state.pendingAccountsLiveDisclaimer;
      state.pendingAccountsLiveDisclaimer = false;
      document.getElementById('liveDisclaimerSection')?.classList.add('hidden');

      await syncSetupFormToTradingIntent('live');
      state.accountType = 'live';

      const badge = elements.accountIndicator?.querySelector('.account-badge');
      if (badge) {
        badge.className = 'account-badge live';
        badge.textContent = 'LIVE';
      }

      BinanceAPI.configure({ isTestnet: false });

      if (state.isConnected) {
        WebSocketModule.disconnect();
        connectWebSocket();
      }

      setDisclaimerCollapsed(true);
      syncHeaderTradeEnvironmentDot();

      if (wasPendingAccountsDisclaimer) {
        await quickSwitchTradingMode('live');
      }
    } finally {
      void refreshAccountsLiveDisclaimerSection();
    }
  }

  /**
   * Initialize disclaimer collapsible state based on acceptance status
   */
  async function initDisclaimerState() {
    const settings = await StorageModule.getSettings();
    const collapsedHeader = document.getElementById('disclaimerCollapsedHeader');
    const fullContent = document.getElementById('disclaimerFullContent');

    if (!collapsedHeader) {
      void refreshAccountsLiveDisclaimerSection();
      return;
    }

    if (settings?.disclaimerAccepted) {
      setDisclaimerCollapsed(true);
    } else {
      collapsedHeader.classList.add('hidden');
      document.getElementById('disclaimerFinalSection')?.style.removeProperty('display');
    }

    collapsedHeader.addEventListener('click', () => {
      if (fullContent) {
        const isCurrentlyCollapsed = fullContent.classList.contains('hidden');
        setDisclaimerCollapsed(!isCurrentlyCollapsed);
        return;
      }
      const readDetails = document.getElementById('acc-live-risk-read');
      if (readDetails) {
        readDetails.open = !readDetails.open;
        const arrow = document.getElementById('disclaimerArrow');
        if (arrow) arrow.style.transform = readDetails.open ? 'rotate(90deg)' : 'rotate(0deg)';
      }
    });
    void refreshAccountsLiveDisclaimerSection();
  }

  /**
   * Collapsed header + optional read expansion (accepted only).
   * Before acceptance: keep the green header hidden and always show the final checklist block.
   */
  function setDisclaimerCollapsed(collapsed) {
    const collapsedHeader = document.getElementById('disclaimerCollapsedHeader');
    const fullContent = document.getElementById('disclaimerFullContent');
    const readDetails = document.getElementById('acc-live-risk-read');
    const finalSection = document.getElementById('disclaimerFinalSection');
    const arrow = document.getElementById('disclaimerArrow');

    if (!collapsedHeader) return;

    void StorageModule.getSettings().then((settings) => {
      const accepted = !!settings?.disclaimerAccepted;

      if (!accepted) {
        collapsedHeader.classList.add('hidden');
        if (fullContent) fullContent.classList.remove('hidden');
        if (finalSection) finalSection.style.removeProperty('display');
        if (arrow) arrow.style.transform = 'rotate(0deg)';
        return;
      }

      if (collapsed) {
        collapsedHeader.classList.remove('hidden');
        if (fullContent) fullContent.classList.add('hidden');
        else if (readDetails) readDetails.open = false;
        if (arrow) arrow.style.transform = 'rotate(0deg)';
        if (finalSection) finalSection.style.display = 'none';
      } else {
        collapsedHeader.classList.remove('hidden');
        if (fullContent) fullContent.classList.remove('hidden');
        else if (readDetails) readDetails.open = true;
        if (arrow) arrow.style.transform = 'rotate(90deg)';
        if (finalSection) finalSection.style.display = 'none';
      }
    });
  }

  /**
   * Save API keys
   */
  async function saveApiKeys() {
    const apiKey = elements.apiKey.value.trim();
    const secretKey = elements.secretKey.value.trim();
    
    if (!apiKey || !secretKey) {
      showToast('Please enter both API Key and Secret Key', 'error');
      return;
    }
    
    // Validate key format
    if (apiKey.length < 20 || secretKey.length < 20) {
      showToast('Invalid API key format', 'error');
      return;
    }
    
    showLoading(true);
    
    try {
      // Test connection first
      BinanceAPI.configure({
        apiKey,
        secretKey,
        isTestnet: state.accountType === 'testnet',
        marketType: elements.marketType?.value || 'USD_FUTURES'
      });
      
      const testResult = await BinanceAPI.testConnection();
      
      if (!testResult.success) {
        throw new Error(testResult.error);
      }
      
      // Save account (per-user, keyed by UID)
      const accountId = await StorageModule.saveAccount({
        apiKey,
        secretKey,
        type: state.accountType,
        name: `${state.accountType === 'testnet' ? 'Paper' : 'Live'} Account`
      }, state.user?.uid);
      
      await StorageModule.setActiveAccount(accountId, state.user?.uid);
      
      showLoading(false);
      showToast('API keys saved and connected!', 'success');
      
      // Clear inputs
      elements.apiKey.value = '';
      elements.secretKey.value = '';
      
      // Update UI
      updateConnectionStatus(true);
      await loadSavedAccounts();
      
      // Connect WebSocket
      connectWebSocket();
      
    } catch (error) {
      showLoading(false);
      showToast(`Connection failed: ${error.message}`, 'error');
    }
  }

  /**
   * Test API connection
   */
  async function testApiConnection() {
    const apiKey = elements.apiKey.value.trim();
    const secretKey = elements.secretKey.value.trim();
    
    if (!apiKey || !secretKey) {
      showToast('Please enter both API Key and Secret Key', 'error');
      return;
    }
    
    showLoading(true);
    
    try {
      BinanceAPI.configure({
        apiKey,
        secretKey,
        isTestnet: state.accountType === 'testnet',
        marketType: elements.marketType?.value || 'USD_FUTURES'
      });
      
      const result = await BinanceAPI.testConnection();
      
      showLoading(false);
      
      if (result.success) {
        showToast(`Connected! Balance: ${parseFloat(result.balance).toFixed(2)} USDT`, 'success');
      } else {
        showToast(`Connection failed: ${result.error}`, 'error');
      }
      
    } catch (error) {
      showLoading(false);
      showToast(`Connection failed: ${error.message}`, 'error');
    }
  }

  /**
   * Load account from storage
   */
  async function loadAccount(accountId) {
    try {
      const credentials = await StorageModule.getAccountCredentials(accountId, state.user?.uid);
      
      // Only mark as connected if the profile actually has API keys
      if (!credentials || !credentials.apiKey || !credentials.secretKey) {
        console.warn('[BTEP] Profile has no API keys — not connected');
        state.isConnected = false;
        updateConnectionStatus(false);
        return;
      }
      
      BinanceAPI.configure({
        apiKey: credentials.apiKey,
        secretKey: credentials.secretKey,
        isTestnet: credentials.type === 'testnet',
        marketType: elements.marketType?.value || state.tradeConfig?.marketType || 'USD_FUTURES'
      });
      
      // Force fresh time sync whenever we load/switch accounts
      BinanceAPI.forceTimeSync();
      
      // Verify the connection actually works before showing "Connected"
      try {
        await BinanceAPI.testConnection();
        state.accountType = credentials.type;
        state.isConnected = true;
        updateConnectionStatus(true);
      } catch (connErr) {
        console.warn('[BTEP] API connection test failed:', connErr.message);
        state.isConnected = false;
        updateConnectionStatus(false);
      }
      
      // Update account type UI
      elements.testnetToggle.classList.toggle('active', credentials.type === 'testnet');
      elements.liveToggle.classList.toggle('active', credentials.type === 'live');

      await setSetupProfileFormTypeOnly(credentials.type === 'live' ? 'live' : 'testnet');
      
      const badge = elements.accountIndicator?.querySelector('.account-badge');
      if (badge) {
        badge.className = `account-badge ${credentials.type === 'live' ? 'live' : 'testnet'}`;
        badge.textContent = credentials.type === 'live' ? 'LIVE' : 'TESTNET';
      }
      
    } catch (error) {
      console.error('Failed to load account:', error);
    }
  }

  /**
   * Load saved accounts list
   */
  async function loadSavedAccounts() {
    if (!elements.accountsList) {
      console.warn('[BTEP] accountsList element not found, skipping loadSavedAccounts');
      return;
    }
    const accounts = await StorageModule.getAccounts(state.user?.uid);
    const activeAccount = await StorageModule.getActiveAccount(state.user?.uid);
    
    elements.accountsList.innerHTML = '';
    
    if (accounts.length === 0) {
      elements.accountsList.innerHTML = '<div class="text-muted">No saved accounts</div>';
      return;
    }
    
    accounts.forEach(account => {
      const isActive = account.id === activeAccount;
      const html = `
        <div class="account-item ${isActive ? 'active' : ''}" data-id="${account.id}">
          <div class="account-info">
            <span class="account-type-badge ${account.type}">${account.type}</span>
            <span>${account.name}</span>
          </div>
          <div class="account-actions">
            ${!isActive ? `<button class="use-btn" data-action="use" data-id="${account.id}">Use</button>` : ''}
            <button class="delete-btn" data-action="delete" data-id="${account.id}">Delete</button>
          </div>
        </div>
      `;
      elements.accountsList.insertAdjacentHTML('beforeend', html);
    });
    
    // Add event listeners
    elements.accountsList.querySelectorAll('[data-action="use"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await StorageModule.setActiveAccount(btn.dataset.id, state.user?.uid);
        await loadAccount(btn.dataset.id);
        await loadSavedAccounts();
        showToast('Account switched', 'success');
      });
    });
    
    elements.accountsList.querySelectorAll('[data-action="delete"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (confirm('Delete this account?')) {
          await StorageModule.deleteAccount(btn.dataset.id, state.user?.uid);
          await loadSavedAccounts();
          showToast('Account deleted', 'success');
        }
      });
    });
  }

  /**
   * Connect WebSocket
   */
  async function connectWebSocket() {
    try {
      const activeAccountId = await StorageModule.getActiveAccount(state.user?.uid);
      if (!activeAccountId) return;
      
      const credentials = await StorageModule.getAccountCredentials(activeAccountId, state.user?.uid);
      
      WebSocketModule.configure({
        isTestnet: credentials.type === 'testnet',
        apiKey: credentials.apiKey,
        secretKey: credentials.secretKey
      });
      
      WebSocketModule.setCallbacks({
        onConnect: () => {
          updateConnectionStatus(true);
        },
        onDisconnect: () => {
          updateConnectionStatus(false);
        },
        onOrderUpdate: (update) => {
          console.log('Order update:', update);
          // Only show toast for final fill, not intermediate statuses
          if (update.status === 'FILLED') {
            showToast(`${update.symbol} ${update.side} filled @ ${update.avgPrice}`, 'success');
          }
        },
        onAccountUpdate: (update) => {
          console.log('Account update:', update);
        },
        onError: (error) => {
          console.error('WebSocket error:', error);
          showToast('Connection error', 'error');
        }
      });
      
      await WebSocketModule.connectUserDataStream();
      
    } catch (error) {
      console.error('WebSocket connection failed:', error);
    }
  }

  /**
   * Update connection status UI
   */
  function updateConnectionStatus(connected) {
    state.isConnected = connected;

    // Header dot + mode: single source of truth in syncHeaderTradeEnvironmentDot()

    // Keep legacy connectionStatus element in sync if still present
    const statusEl = elements.connectionStatus;
    if (statusEl) {
      const legacyDot = statusEl.querySelector('.status-dot');
      const text = statusEl.querySelector('.status-text');
      if (legacyDot) {
        legacyDot.classList.toggle('online', connected);
        legacyDot.classList.toggle('offline', !connected);
      }
      if (text) text.textContent = connected ? 'Connected' : 'Disconnected';
    }
    syncHeaderTradeEnvironmentDot();
  }

  /**
   * Update subscription UI
   */
  /**
   * Update pricing displays with dynamic prices from API
   */
  async function updatePricingDisplays() {
    try {
      // Fetch pricing from API (or use cached)
      const pricing = PaymentModule ? await PaymentModule.fetchPricing() : null;
      if (!pricing) return;
      
      const proPrice = pricing.pro_monthly?.price || 29;
      const premiumPrice = pricing.premium_monthly?.price || 79;
      
      // Update Pro price displays
      const proPriceEl = document.getElementById('proPriceDisplay');
      if (proPriceEl) proPriceEl.textContent = `$${proPrice}`;
      
      // Update Premium price displays
      const premiumPriceEl = document.getElementById('premiumPriceDisplay');
      if (premiumPriceEl) premiumPriceEl.textContent = `$${premiumPrice}`;
      
      const premiumPriceMultiEl = document.getElementById('premiumPriceMulti');
      if (premiumPriceMultiEl) premiumPriceMultiEl.textContent = `$${premiumPrice}`;
      
    } catch (e) {
      console.warn('[BTEP] Failed to update pricing displays:', e.message);
    }
  }

  function updateSubscriptionUI() {
    // Keep state.planId / state.planRules / state.isPremium in sync with the
    // current subscription — everything else in the UI keys off these.
    refreshPlanState();

    const subscription = state.subscription || {};
    const statusEl = elements.subscriptionStatus;
    const badge = statusEl?.querySelector('.plan-badge');
    const text = statusEl?.querySelector('p');

    const isActive = ['active', 'trialing'].includes(subscription.status);
    const isPro = subscription.plan === 'pro' && isActive;
    const isPremium = subscription.plan === 'premium' && isActive;
    const hasActivePlan = isPro || isPremium;

    // "Manage / Change Plan" is always rendered and always clickable:
    //   • Subscribed → opens the Stripe Billing Portal (upgrade/downgrade/update/cancel).
    //   • Unsubscribed → the click handler (bound in setupEventListeners) scrolls to the
    //     plan cards and pulses the Pro card so the action is obvious.
    // We intentionally do NOT set `disabled` — a dead click was confusing users.
    const manageBtn = document.getElementById('manageSubBtn');
    const manageHint = document.getElementById('manageSubHint');
    if (manageBtn) {
      manageBtn.disabled = false;
      manageBtn.classList.toggle('needs-subscription', !hasActivePlan);
      manageBtn.title = hasActivePlan
        ? 'Opens the Stripe billing portal (upgrade, downgrade, update payment, cancel).'
        : 'Click to choose a plan and activate billing.';
    }
    if (manageHint) {
      const hadPaid = subscription.plan === 'pro' || subscription.plan === 'premium';
      if (hasActivePlan) {
        manageHint.textContent =
          'Upgrade, change card, cancel, or downgrade (e.g. Premium→Pro) in Stripe. Downgrades usually apply at the end of the current billing period — the portal shows the effective date.';
      } else if (hadPaid) {
        manageHint.textContent =
          'This plan is on file but not active (expired, unpaid, or past due). Use Manage / Change Plan to renew or open the billing portal. Until Stripe shows active again, the extension uses Free rules.';
      } else {
        manageHint.textContent =
          'No active subscription yet. Click the button to jump to the plans below.';
      }
    }

    // Re-apply feature gates whenever plan state changes.
    try { applyFeatureGates(); } catch (_) {}

    // "Current" ribbon on the active plan card so users instantly see their plan.
    document.querySelectorAll('[data-plan-card]').forEach(card => {
      const planKey = card.getAttribute('data-plan-card');
      const isCurrent = (planKey === 'pro' && isPro) || (planKey === 'premium' && isPremium);
      card.classList.toggle('is-current', isCurrent);
      const ribbon = card.querySelector('[data-current-ribbon]');
      if (ribbon) ribbon.classList.toggle('hidden', !isCurrent);
    });

    if (badge && text) {
      switch (subscription.plan) {
        case 'pro':
          badge.className = 'plan-badge pro';
          badge.textContent = isActive ? 'Pro · Active' : 'Pro';
          text.textContent = '1 live + up to 5 paper accounts. Real-time monitoring, trailing stops, breakeven, and multi-level TP all unlocked.';
          break;
        case 'premium':
          badge.className = 'plan-badge premium';
          badge.textContent = isActive ? 'Premium · Active' : 'Premium';
          text.textContent = '5 live + 1 paper account. Simultaneous multi-account trading, copy trading, and priority support.';
          break;
        default:
          badge.className = 'plan-badge free';
          badge.textContent = 'No Plan';
          text.textContent = 'You have no active subscription. Paper trading is available for evaluating the extension. Subscribe to unlock live trading, real-time monitoring, and advanced risk controls.';
      }
    }

    // Plan buttons: reflect Current / Upgrade / Downgrade / Subscribe states.
    // Downgrade from Premium -> Pro is handled via the Stripe Billing Portal
    // (matches Option B that was chosen previously).
    const proBtn = elements.subscribeMonthly;
    const premiumBtn = elements.subscribePremium;

    if (proBtn) {
      proBtn.dataset.action = '';
      if (isPro) {
        proBtn.disabled = true;
        proBtn.textContent = 'Current Plan';
        proBtn.title = 'You are already on the Pro plan';
      } else if (isPremium) {
        proBtn.disabled = false;
        proBtn.textContent = 'Downgrade to Pro';
        proBtn.title = 'Downgrade via Stripe billing portal';
        proBtn.dataset.action = 'portal';
      } else {
        proBtn.disabled = false;
        proBtn.textContent = 'Get Pro';
        proBtn.title = '';
      }
    }

    if (premiumBtn) {
      premiumBtn.dataset.action = '';
      if (isPremium) {
        premiumBtn.disabled = true;
        premiumBtn.textContent = 'Current Plan';
        premiumBtn.title = 'You are already on the Premium plan';
      } else if (isPro) {
        premiumBtn.disabled = false;
        premiumBtn.textContent = 'Upgrade to Premium';
        premiumBtn.title = 'Upgrade via Stripe billing portal';
        premiumBtn.dataset.action = 'portal';
      } else {
        premiumBtn.disabled = false;
        premiumBtn.textContent = 'Get Premium';
        premiumBtn.title = '';
      }
    }
    updateHeaderContextStrip();
    try { syncSetupAddProfileLiveSlotsUi(); } catch (_) {}
  }

  /**
   * Subscribe to a plan
   */
  async function subscribe(planId) {
    try {
      const result = await PaymentModule.subscribe(planId);
      
      if (result.success) {
        showToast(result.message, 'success');
        
        // If demo mode subscription was activated, refresh the UI
        if (result.demo) {
          state.subscription = await StorageModule.getSubscription();
          refreshPlanState();
          updateSubscriptionUI();
          try { applyFeatureGates(); } catch (_) {}
        }
      } else {
        showToast(`Subscription failed: ${result.error}`, 'error');
      }
    } catch (error) {
      showToast(`Subscription failed: ${error.message}`, 'error');
    }
  }

  /**
   * Open the Stripe Billing Portal (shared by the Manage button and the plan
   * cards when the user is already on an active subscription and wants to
   * upgrade/downgrade). `triggerBtn` is optional; if provided we show a
   * loading state on it.
   */
  async function openBillingPortal(triggerBtn) {
    let prevHtml = null;
    try {
      if (triggerBtn) {
        triggerBtn.disabled = true;
        prevHtml = triggerBtn.innerHTML;
        triggerBtn.innerHTML = '<span class="btn-icon">⏳</span> Opening portal…';
      }
      const result = await PaymentModule.manageSubscription();
      if (result && result.success === false) {
        showToast(`Could not open billing portal: ${result.error || 'Unknown error'}`, 'error');
      } else if (result && result.message) {
        showToast(result.message, 'success');
      }
    } catch (err) {
      showToast(`Billing portal error: ${err.message}`, 'error');
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        if (prevHtml !== null) triggerBtn.innerHTML = prevHtml;
      }
    }
  }

  /**
   * Switch instruction tab (legacy — only runs if the old inline markup is
   * present in the DOM; the redesigned Setup tab uses openSetupModal instead).
   */
  function switchInstructionTab(tab) {
    if (!elements.instructionTabs || elements.instructionTabs.length === 0) return;
    elements.instructionTabs.forEach(t => {
      t.classList.toggle('active', t.dataset.instruction === tab);
    });

    document.querySelectorAll('.instruction-content').forEach(content => {
      content.classList.remove('active');
    });

    const contentId = {
      'paper': 'paperInstructions',
      'live': 'liveInstructions',
      'params': 'paramsInstructions'
    }[tab];

    const el = contentId ? document.getElementById(contentId) : null;
    if (el) el.classList.add('active');
  }

  /**
   * Setup Instruction modals — open/close logic.
   *
   * Three modal IDs correspond to the three launcher buttons:
   *   paper  -> paperInstructionsModal
   *   live   -> liveInstructionsModal
   *   params -> paramsInstructionsModal
   *
   * We save the previously-focused element before opening so we can restore
   * focus when the modal closes (accessibility). We also freeze body scroll
   * while a modal is open so touch users don't accidentally scroll the page
   * behind the backdrop.
   */
  const SETUP_MODAL_IDS = {
    paper:  'paperInstructionsModal',
    live:   'liveInstructionsModal',
    params: 'paramsInstructionsModal'
  };
  let __setupModalLastFocus = null;

  function openSetupModal(key) {
    const id = SETUP_MODAL_IDS[key];
    if (!id) return;
    const modal = document.getElementById(id);
    if (!modal) return;

    __setupModalLastFocus = document.activeElement;
    modal.classList.remove('hidden');
    document.body.classList.add('setup-modal-open');

    // Scroll modal body to top each open so users always start from the intro.
    const body = modal.querySelector('.setup-modal-body');
    if (body) body.scrollTop = 0;

    // Move focus to the close button — the top-left position the user
    // specifically asked for — so keyboard users can dismiss immediately.
    const closeBtn = modal.querySelector('.setup-modal-close');
    if (closeBtn) {
      try { closeBtn.focus({ preventScroll: true }); } catch (_) { closeBtn.focus(); }
    }
  }

  function closeSetupModal(modal) {
    if (!modal) return;
    // Update-keys modal owns its own state cleanup (in-flight profile id,
    // test-passed flag). Route through closeUpdateKeysModal so we never leave
    // stale credentials half-edited in memory after backdrop / ESC / X.
    if (modal.id === 'updateKeysModal') {
      closeUpdateKeysModal();
      return;
    }
    modal.classList.add('hidden');

    // If no other setup modal is still visible, unfreeze body scroll.
    const anyOpen = document.querySelector('.setup-modal:not(.hidden)');
    if (!anyOpen) document.body.classList.remove('setup-modal-open');

    // Restore focus to the launcher that opened the modal (a11y).
    if (__setupModalLastFocus && typeof __setupModalLastFocus.focus === 'function') {
      try { __setupModalLastFocus.focus({ preventScroll: true }); } catch (_) {}
      __setupModalLastFocus = null;
    }
  }

  function setupModalEscHandler(e) {
    if (e.key !== 'Escape') return;
    const openModal = document.querySelector('.setup-modal:not(.hidden)');
    if (openModal) {
      e.stopPropagation();
      closeSetupModal(openModal);
    }
  }

  /**
   * Toggle input visibility
   */
  function toggleInputVisibility(inputId) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const nowVisible = input.type === 'password';
    input.type = nowVisible ? 'text' : 'password';
    // Swap the eye-open / eye-off SVGs on the matching toggle button(s).
    document.querySelectorAll(`.toggle-visibility[data-target="${inputId}"]`).forEach(btn => {
      const show = btn.querySelector('.eye-show');
      const hide = btn.querySelector('.eye-hide');
      if (show && hide) {
        show.classList.toggle('hidden', nowVisible);
        hide.classList.toggle('hidden', !nowVisible);
      }
    });
  }

  /**
   * Show loading overlay
   */
  function showLoading(show) {
    elements.loadingOverlay.classList.toggle('hidden', !show);
  }

  /**
   * Show toast notification (one at a time; same message+type deduped within TOAST_DEDUPE_MS)
   */
  const TOAST_DURATION = 3500; // 3.5 seconds for better readability

  // Production-grade SVG icons used as the leading visual on each toast. The
  // 4 semantic types keep their distinct colors (success=green, error=red,
  // warning=yellow, info=blue) — the icon reinforces the meaning so users who
  // are colour-blind or glancing quickly can still parse the status at a
  // glance. Icons are pulled from the Feather icon set (production-safe,
  // MIT-licensed shapes inlined here to avoid adding a dependency).
  const TOAST_ICONS = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    error:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
  };

  function normalizeToastMessage(message) {
    if (message == null) return 'Something went wrong.';
    const t = String(message).trim();
    return t || 'Something went wrong.';
  }

  function toastMessageDedupeKey(text, safeType) {
    const norm = String(text).trim().replace(/\s+/g, ' ').toLowerCase();
    return `${safeType}|${norm}`;
  }

  function pruneToastRecentKeys(now) {
    const cutoff = now - TOAST_DEDUPE_MS * 2;
    for (const [k, t] of toastRecentByKey) {
      if (t < cutoff) toastRecentByKey.delete(k);
    }
  }

  function clearToastStack() {
    const container = elements.toastContainer;
    if (!container) return;
    while (container.firstChild) {
      const old = container.firstChild;
      if (old._btepToastTimer) {
        clearTimeout(old._btepToastTimer);
        old._btepToastTimer = null;
      }
      old.remove();
    }
  }

  /**
   * If the lone visible toast already shows this message, extend its timer instead of stacking.
   * @returns {boolean} true if handled (caller should not append a new toast)
   */
  function tryRefreshActiveToastIfSameMessage(container, text, safeType, durationMs) {
    if (container.children.length !== 1) return false;
    const el = container.firstElementChild;
    const msgEl = el.querySelector('.toast-message');
    if (!msgEl || msgEl.textContent !== text) return false;

    el.className = `toast ${safeType}`;
    el.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
    el.setAttribute('aria-live', safeType === 'error' ? 'assertive' : 'polite');
    const typeLabel = safeType.charAt(0).toUpperCase() + safeType.slice(1);
    el.setAttribute('aria-label', `${typeLabel}: ${text}`);
    const icon = el.querySelector('.toast-icon');
    if (icon) icon.innerHTML = TOAST_ICONS[safeType];

    const removeToast = () => {
      if (!el.isConnected) return;
      if (el._btepToastTimer) {
        clearTimeout(el._btepToastTimer);
        el._btepToastTimer = null;
      }
      el.style.animation = 'fadeOut 0.2s ease';
      setTimeout(() => el.remove(), 200);
    };

    if (el._btepToastTimer) clearTimeout(el._btepToastTimer);
    el._btepToastTimer = setTimeout(removeToast, durationMs);
    return true;
  }

  /**
   * User-visible error string from a caught rejection or API shape.
   * @param {*} err
   * @param {string} [fallback]
   */
  function formatUserError(err, fallback = 'Something went wrong. Please try again.') {
    if (err == null) return fallback;
    if (typeof err === 'string') {
      const t = err.trim();
      return t || fallback;
    }
    if (typeof err === 'object') {
      const m = err.message;
      if (typeof m === 'string' && m.trim().length) return m.trim();
      const e = err.error;
      if (typeof e === 'string' && e.trim().length) return e.trim();
      if (e && typeof e === 'object' && typeof e.message === 'string' && e.message.trim()) {
        return e.message.trim();
      }
    }
    return fallback;
  }

  /** Stable codes stored on activity logs (filtering, dedupe, consistent UI). */
  const ACTIVITY_ACTION = {
    TOAST: 'toast.notification',
    TRADE_FAILED: 'trade.failed',
    TRADE_SUCCESS: 'trade.success',
    TRADE_WARNING: 'trade.warning',
    TRADE_COPY_LEG_OK: 'trade.copy.leg_success',
    TRADE_COPY_LEG_ERR: 'trade.copy.leg_failed',
    TRADE_COPY_SUMMARY: 'trade.copy.summary',
    TRADE_VALIDATION: 'trade.validation',
    TRADE_SPOT_EXIT: 'trade.spot.exit',
    POSITION_MONITOR: 'trade.position_monitor',
    CLOSE_ALL: 'trade.close_all',
    ACCOUNTS_SELECTION: 'accounts.selection',
    TRADE_COPY_PREFLIGHT: 'trade.copy.preflight',
    SUBSCRIPTION_CANCEL_SCHEDULED: 'subscription.cancel_scheduled',
    SUBSCRIPTION_RENEW_REACTIVATED: 'subscription.renew_reactivated',
    SUBSCRIPTION_ENDED: 'subscription.ended',
    SUBSCRIPTION_PLAN_CHANGED: 'subscription.plan_changed',
    ACCOUNTS_PROFILE_FORM: 'accounts.profile_form',
    ACCOUNTS_PROFILE_SAVED: 'accounts.profile_saved',
    ACCOUNTS_PROFILE_FIRST: 'accounts.profile_first_setup',
    ACCOUNTS_PROFILE_DELETED: 'accounts.profile_deleted',
    ACCOUNTS_MAIN_SET: 'accounts.main_set',
    ACCOUNTS_TOGGLE: 'accounts.toggle_enabled',
    ACCOUNTS_REFRESH: 'accounts.refresh_profiles',
    ACCOUNTS_CONNECTION_OK: 'accounts.connection_ok',
    ACCOUNTS_CONNECTION_FAIL: 'accounts.connection_fail',
    ACCOUNTS_KEYS_UPDATED: 'accounts.keys_updated',
    ACCOUNTS_KEYS_MODAL_FAIL: 'accounts.keys_modal_fail'
  };

  function resolveActivityAction(extras) {
    if (extras && typeof extras === 'object' && typeof extras.action === 'string' && extras.action.trim()) {
      return extras.action.trim().slice(0, 96);
    }
    return ACTIVITY_ACTION.TOAST;
  }

  function activityActionLabel(action) {
    if (!action || action === ACTIVITY_ACTION.TOAST) return '';
    const map = {
      [ACTIVITY_ACTION.TRADE_FAILED]: 'Trade',
      [ACTIVITY_ACTION.TRADE_SUCCESS]: 'Trade',
      [ACTIVITY_ACTION.TRADE_WARNING]: 'Trade',
      [ACTIVITY_ACTION.TRADE_COPY_LEG_OK]: 'Copy trade',
      [ACTIVITY_ACTION.TRADE_COPY_LEG_ERR]: 'Copy trade',
      [ACTIVITY_ACTION.TRADE_COPY_SUMMARY]: 'Copy trade',
      [ACTIVITY_ACTION.TRADE_VALIDATION]: 'Trade',
      [ACTIVITY_ACTION.TRADE_SPOT_EXIT]: 'Spot',
      [ACTIVITY_ACTION.POSITION_MONITOR]: 'Monitor',
      [ACTIVITY_ACTION.CLOSE_ALL]: 'Close all',
      [ACTIVITY_ACTION.ACCOUNTS_SELECTION]: 'Accounts',
      [ACTIVITY_ACTION.TRADE_COPY_PREFLIGHT]: 'Copy trade',
      [ACTIVITY_ACTION.SUBSCRIPTION_CANCEL_SCHEDULED]: 'Billing',
      [ACTIVITY_ACTION.SUBSCRIPTION_RENEW_REACTIVATED]: 'Billing',
      [ACTIVITY_ACTION.SUBSCRIPTION_ENDED]: 'Billing',
      [ACTIVITY_ACTION.SUBSCRIPTION_PLAN_CHANGED]: 'Billing',
      [ACTIVITY_ACTION.ACCOUNTS_PROFILE_FORM]: 'Setup',
      [ACTIVITY_ACTION.ACCOUNTS_PROFILE_SAVED]: 'Setup',
      [ACTIVITY_ACTION.ACCOUNTS_PROFILE_FIRST]: 'Setup',
      [ACTIVITY_ACTION.ACCOUNTS_PROFILE_DELETED]: 'Setup',
      [ACTIVITY_ACTION.ACCOUNTS_MAIN_SET]: 'Accounts',
      [ACTIVITY_ACTION.ACCOUNTS_TOGGLE]: 'Accounts',
      [ACTIVITY_ACTION.ACCOUNTS_REFRESH]: 'Accounts',
      [ACTIVITY_ACTION.ACCOUNTS_CONNECTION_OK]: 'Setup',
      [ACTIVITY_ACTION.ACCOUNTS_CONNECTION_FAIL]: 'Setup',
      [ACTIVITY_ACTION.ACCOUNTS_KEYS_UPDATED]: 'Setup',
      [ACTIVITY_ACTION.ACCOUNTS_KEYS_MODAL_FAIL]: 'Setup'
    };
    return map[action] || 'Event';
  }

  /**
   * @param {string} message
   * @param {'info'|'success'|'error'|'warning'} [type]
   * @param {{ action?: string, force?: boolean, durationMs?: number }|null} [logExtras] Activity log action; force bypasses dedupe; durationMs extends visibility (1500–12000)
   */
  function showToast(message, type = 'info', logExtras = null) {
    const container = elements.toastContainer;
    if (!container) return;

    const text = normalizeToastMessage(message);

    // Normalise unknown types down to info so we never render a colourless toast.
    const safeType = TOAST_ICONS[type] ? type : 'info';

    const durationMs = logExtras && typeof logExtras === 'object' && typeof logExtras.durationMs === 'number' && logExtras.durationMs >= 1500
      ? Math.min(logExtras.durationMs, 12000)
      : TOAST_DURATION;

    const force = !!(logExtras && typeof logExtras === 'object' && logExtras.force);
    const key = toastMessageDedupeKey(text, safeType);
    const now = Date.now();

    if (!force) {
      pruneToastRecentKeys(now);
      const last = toastRecentByKey.get(key);
      if (last != null && now - last < TOAST_DEDUPE_MS) {
        if (tryRefreshActiveToastIfSameMessage(container, text, safeType, durationMs)) {
          toastRecentByKey.set(key, now);
        }
        return;
      }
    }

    saveToLog(text, safeType, resolveActivityAction(logExtras));
    toastRecentByKey.set(key, now);

    clearToastStack();

    const toast = document.createElement('div');
    toast.className = `toast ${safeType}`;
    toast.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-live', safeType === 'error' ? 'assertive' : 'polite');
    toast.setAttribute('aria-atomic', 'true');
    const typeLabel = safeType.charAt(0).toUpperCase() + safeType.slice(1);
    toast.setAttribute('aria-label', `${typeLabel}: ${text}`);

    const toastIcon = document.createElement('span');
    toastIcon.className = 'toast-icon';
    toastIcon.setAttribute('aria-hidden', 'true');
    toastIcon.innerHTML = TOAST_ICONS[safeType];

    const toastMessage = document.createElement('span');
    toastMessage.className = 'toast-message';
    toastMessage.textContent = text;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close notification');
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

    toast.appendChild(toastIcon);
    toast.appendChild(toastMessage);
    toast.appendChild(closeBtn);
    container.appendChild(toast);

    const removeToast = () => {
      if (!toast.isConnected) return;
      if (toast._btepToastTimer) {
        clearTimeout(toast._btepToastTimer);
        toast._btepToastTimer = null;
      }
      toast.style.animation = 'fadeOut 0.2s ease';
      setTimeout(() => toast.remove(), 200);
    };

    toast._btepToastTimer = setTimeout(removeToast, durationMs);

    closeBtn.addEventListener('click', () => {
      if (toast._btepToastTimer) {
        clearTimeout(toast._btepToastTimer);
        toast._btepToastTimer = null;
      }
      removeToast();
    });
  }

  /**
   * Save a toast message to logs for later viewing
   */
  async function saveToLog(message, type, action) {
    if (!state.user?.uid) return;
    try {
      await StorageModule.addLog(state.user.uid, { message, type, action });
      updateLogsBadge();
    } catch (e) {
      console.warn('[BTEP] Failed to save log:', e.message);
    }
  }

  /**
   * Debounce function
   */
  function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
      const later = () => {
        clearTimeout(timeout);
        func(...args);
      };
      clearTimeout(timeout);
      timeout = setTimeout(later, wait);
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // FEEDBACK / SUPPORT
  // ═══════════════════════════════════════════════════════════════════════════
  function initFeedbackHandlers() {
    const feedbackBtn = document.getElementById('helpFeedbackBtn');
    const feedbackModal = document.getElementById('feedbackModal');
    const closeFeedbackBtn = document.getElementById('closeFeedbackModal');
    const submitBtn = document.getElementById('extFbSubmitBtn');
    const copyEmailBtn = document.getElementById('copyExtEmail');
    const viewTicketsLink = document.getElementById('viewTicketsLink');

    if (feedbackBtn) {
      feedbackBtn.addEventListener('click', () => {
        feedbackModal?.classList.remove('hidden');
      });
    }

    if (closeFeedbackBtn) {
      closeFeedbackBtn.addEventListener('click', () => {
        feedbackModal?.classList.add('hidden');
        clearFeedbackForm();
      });
    }

    // Close on backdrop click
    if (feedbackModal) {
      feedbackModal.addEventListener('click', (e) => {
        if (e.target === feedbackModal) {
          feedbackModal.classList.add('hidden');
          clearFeedbackForm();
        }
      });
    }

    if (submitBtn) {
      submitBtn.addEventListener('click', submitExtFeedback);
    }

    if (copyEmailBtn) {
      copyEmailBtn.addEventListener('click', () => {
        const email = document.getElementById('extSupportEmail')?.textContent || 'support@profie.ai';
        navigator.clipboard.writeText(email).then(() => {
          showToast('Email copied!', 'success');
        }).catch(() => {
          showToast('Failed to copy', 'error');
        });
      });
    }

    if (viewTicketsLink) {
      viewTicketsLink.addEventListener('click', (e) => {
        e.preventDefault();
        goToProfilesAndSetup(true);
        setTimeout(() => document.getElementById('helpFeedbackBtn')?.click(), 200);
      });
    }
  }

  function clearFeedbackForm() {
    const subject = document.getElementById('extFbSubject');
    const message = document.getElementById('extFbMessage');
    const alert = document.getElementById('extFbAlert');
    if (subject) subject.value = '';
    if (message) message.value = '';
    if (alert) {
      alert.classList.add('hidden');
      alert.className = 'feedback-alert hidden';
    }
  }

  async function submitExtFeedback() {
    const typeEl = document.getElementById('extFbType');
    const subjectEl = document.getElementById('extFbSubject');
    const messageEl = document.getElementById('extFbMessage');
    const alertEl = document.getElementById('extFbAlert');
    const submitBtn = document.getElementById('extFbSubmitBtn');

    const type = typeEl?.value || 'feedback';
    const subject = subjectEl?.value?.trim() || '';
    const message = messageEl?.value?.trim() || '';

    if (!message) {
      showFeedbackAlert('Please enter a message', 'error');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting...';

    try {
      const result = await ApiClient.request('/feedback', {
        method: 'POST',
        body: JSON.stringify({
          type,
          subject: subject || 'No Subject',
          message,
          source: 'extension'
        })
      });

      if (result.success) {
        showFeedbackAlert('Ticket submitted successfully!', 'success');
        clearFeedbackForm();
        showToast('Feedback sent!', 'success');
        setTimeout(() => {
          document.getElementById('feedbackModal')?.classList.add('hidden');
        }, 1500);
      } else {
        showFeedbackAlert(result.error || 'Failed to submit', 'error');
      }
    } catch (err) {
      showFeedbackAlert(err.message || 'Network error', 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Submit';
    }
  }

  function showFeedbackAlert(msg, type) {
    const alertEl = document.getElementById('extFbAlert');
    if (!alertEl) return;
    alertEl.textContent = msg;
    alertEl.className = `feedback-alert ${type === 'success' ? 'feedback-alert-success' : 'feedback-alert-error'}`;
    alertEl.classList.remove('hidden');
  }

  /**
   * Check for unread feedback replies from admin
   * Polls the server for tickets with admin replies the user hasn't seen
   */
  async function checkFeedbackReplies() {
    if (!state.user?.uid) return;
    try {
      const result = await ApiClient.request('/feedback?unreadOnly=true');
      if (result.tickets && result.tickets.length > 0) {
        // Get stored last checked IDs to avoid duplicate notifications
        const stored = await StorageModule.get('btep_last_feedback_check') || {};
        const lastCheckedIds = stored.ids || [];
        
        for (const ticket of result.tickets) {
          // Only create notification for tickets we haven't notified about yet
          if (!lastCheckedIds.includes(ticket.id)) {
            await addNotification({
              id: `feedback_${ticket.id}_${Date.now()}`,
              type: 'admin',
              title: 'Admin Reply',
              message: `You have a new reply on your ticket: "${ticket.subject}"`,
              timestamp: Date.now(),
              read: false,
              ticketId: ticket.id
            });
          }
        }
        
        // Update stored IDs with current unread ticket IDs
        await StorageModule.set('btep_last_feedback_check', {
          ids: result.tickets.map(t => t.id),
          lastCheck: Date.now()
        });
      } else {
        // No unread tickets - clear the stored IDs
        await StorageModule.set('btep_last_feedback_check', { ids: [], lastCheck: Date.now() });
      }
    } catch (err) {
      console.warn('[BTEP] Failed to check feedback replies:', err.message);
    }
  }

  /**
   * Start periodic feedback polling (every 2 minutes)
   */
  let feedbackPollInterval = null;
  function startFeedbackPolling() {
    if (feedbackPollInterval) clearInterval(feedbackPollInterval);
    // Check immediately
    checkFeedbackReplies();
    // Then every 2 minutes
    feedbackPollInterval = setInterval(checkFeedbackReplies, 120000);
  }

  function stopFeedbackPolling() {
    if (feedbackPollInterval) {
      clearInterval(feedbackPollInterval);
      feedbackPollInterval = null;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // NOTIFICATION SYSTEM
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update notification badge count
   */
  async function updateNotificationBadge() {
    if (!state.user?.uid) return;
    const count = await StorageModule.getUnreadNotificationCount(state.user.uid);
    const badge = elements.notificationBadge;
    if (badge) {
      badge.textContent = count > 99 ? '99+' : count;
      badge.classList.toggle('hidden', count === 0);
    }
  }

  /**
   * Add a notification and update badge
   */
  async function addNotification(notification) {
    if (!state.user?.uid) return;
    await StorageModule.addNotification(state.user.uid, notification);
    updateNotificationBadge();
  }

  /**
   * Open notification modal
   */
  async function openNotificationModal() {
    if (!elements.notificationModal) return;
    elements.notificationModal.classList.remove('hidden');
    await renderNotificationList();
  }

  /**
   * Close notification modal
   */
  function closeNotificationModal() {
    if (elements.notificationModal) {
      elements.notificationModal.classList.add('hidden');
    }
  }

  /**
   * Render the notification list
   */
  async function renderNotificationList() {
    if (!elements.notificationList || !state.user?.uid) return;
    
    const notifications = await StorageModule.getNotifications(state.user.uid);
    
    if (notifications.length === 0) {
      elements.notificationList.innerHTML = `
        <div class="notification-empty">
          <span class="empty-state-icon" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg></span>
          <p>No notifications yet</p>
          <p class="empty-state-sub">Trade activity and alerts will appear here.</p>
        </div>
      `;
      return;
    }

    elements.notificationList.innerHTML = notifications.map(n => `
      <div class="notification-item ${n.read ? '' : 'unread'}" data-id="${n.id}" data-ticket-id="${n.ticketId || ''}">
        <div class="notification-icon ${n.type}">${getNotificationIcon(n.type)}</div>
        <div class="notification-content">
          <div class="notification-title">${escapeHtml(n.title)}</div>
          <div class="notification-message">${escapeHtml(n.message)}</div>
          <div class="notification-meta">
            ${n.accountName ? `<span class="notification-account">${escapeHtml(n.accountName)}</span>` : ''}
            <span>${timeAgo(n.timestamp)}</span>
          </div>
        </div>
        <div class="notification-actions">
          <button class="notification-delete-btn" onclick="window.deleteNotification('${n.id}')" title="Delete" aria-label="Delete"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
      </div>
    `).join('');

    // Add click handler to mark as read and handle feedback notifications
    elements.notificationList.querySelectorAll('.notification-item').forEach(item => {
      item.addEventListener('click', async (e) => {
        if (e.target.closest('.notification-delete-btn')) return;
        const id = item.dataset.id;
        const ticketId = item.dataset.ticketId;
        await StorageModule.markNotificationRead(state.user.uid, id);
        item.classList.remove('unread');
        updateNotificationBadge();
        
        // If it's a feedback notification, open dashboard to view ticket
        if (ticketId) {
          closeNotificationModal();
          goToProfilesAndSetup(true);
          setTimeout(() => document.getElementById('helpFeedbackBtn')?.click(), 200);
        }
      });
    });
  }

  /**
   * Get notification icon based on type
   */
  /**
   * Notification icon SVG map. Colour is controlled by the parent
   * .notification-icon.{trade|error|warning|admin|info} CSS rule, so we only
   * ship geometry here (currentColor on stroke). Matches the production icon
   * language used elsewhere (Feather-style, single stroke weight).
   */
  function getNotificationIcon(type) {
    const icons = {
      trade:   '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>',
      error:   '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
      warning: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
      admin:   '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l18-8-8 18-2-8-8-2z"/></svg>',
      info:    '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
    };
    return icons[type] || icons.info;
  }

  /**
   * Mark all notifications as read
   */
  async function markAllNotificationsRead() {
    if (!state.user?.uid) return;
    await StorageModule.markAllNotificationsRead(state.user.uid);
    await renderNotificationList();
    updateNotificationBadge();
    showToast('All notifications marked as read', 'success');
  }

  /**
   * Clear all notifications
   */
  async function clearAllNotifications() {
    if (!state.user?.uid) return;
    if (!confirm('Clear all notifications?')) return;
    await StorageModule.clearNotifications(state.user.uid);
    await renderNotificationList();
    updateNotificationBadge();
  }

  /**
   * Delete a single notification (exposed globally for onclick)
   */
  window.deleteNotification = async function(notificationId) {
    if (!state.user?.uid) return;
    await StorageModule.deleteNotification(state.user.uid, notificationId);
    await renderNotificationList();
    updateNotificationBadge();
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // LOGS SYSTEM (Activity History)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update logs badge count
   */
  async function updateLogsBadge() {
    if (!state.user?.uid) return;
    const count = await StorageModule.getLogCount(state.user.uid);
    const badge = elements.logsBadge;
    if (badge) {
      badge.textContent = count > 99 ? '99+' : count;
      badge.classList.toggle('hidden', count === 0);
    }
  }

  /**
   * Open logs modal
   */
  async function openLogsModal() {
    if (!elements.logsModal) return;
    elements.logsModal.classList.remove('hidden');
    await renderLogsList();
  }

  /**
   * Close logs modal
   */
  function closeLogsModal() {
    if (elements.logsModal) {
      elements.logsModal.classList.add('hidden');
    }
  }

  /**
   * Render the logs list
   */
  async function renderLogsList() {
    if (!elements.logsList || !state.user?.uid) return;
    
    const logs = await StorageModule.getLogs(state.user.uid);
    
    if (logs.length === 0) {
      elements.logsList.innerHTML = `
        <div class="logs-empty">
          <span class="empty-state-icon" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg></span>
          <p>No activity logs yet</p>
          <p class="empty-state-sub">Alerts and trade activity will be saved here.</p>
        </div>
      `;
      return;
    }

    elements.logsList.innerHTML = logs.map((log) => {
      const rawType = log.type && TOAST_ICONS[log.type] ? log.type : 'info';
      const actionCode = log.action || ACTIVITY_ACTION.TOAST;
      const actionLabel = activityActionLabel(actionCode);
      const actionRow = actionLabel
        ? `<div class="log-action" data-action="${escapeHtml(actionCode)}">${escapeHtml(actionLabel)}</div>`
        : '';
      return `
      <div class="log-item" data-id="${escapeHtml(log.id)}" data-log-action="${escapeHtml(actionCode)}">
        <div class="log-icon ${rawType}">${getLogIcon(rawType)}</div>
        <div class="log-content">
          ${actionRow}
          <div class="log-message">${escapeHtml(log.message)}</div>
          <div class="log-time">${formatLogTime(log.timestamp)}</div>
        </div>
        <button type="button" class="log-delete-btn" data-log-id="${escapeHtml(log.id)}" title="Delete" aria-label="Delete"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
    `;
    }).join('');
  }

  /**
   * Get log icon based on type.
   *
   * Returns an inline SVG string so the logs modal uses the same icon set as
   * toasts / setup modals. Colour is handled by the parent log row's
   * .log-icon.{success|error|warning|info} class so this returns geometry
   * only and never colour.
   */
  function getLogIcon(type) {
    const icons = {
      success: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
      error:   '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
      warning: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
      info:    '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
    };
    return icons[type] || icons.info;
  }

  /**
   * Format log timestamp
   */
  function formatLogTime(timestamp) {
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now - date;
    
    // Less than 1 minute
    if (diff < 60000) return 'Just now';
    // Less than 1 hour
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    // Less than 24 hours
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    // Same year
    if (date.getFullYear() === now.getFullYear()) {
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    // Different year
    return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  /**
   * Clear all logs
   */
  async function clearAllLogs() {
    if (!state.user?.uid) return;
    if (!confirm('Clear all activity logs?')) return;
    await StorageModule.clearLogs(state.user.uid);
    await renderLogsList();
    updateLogsBadge();
    showToast('Activity logs cleared', 'success');
  }

  function capitalizePlanName(plan) {
    if (!plan || plan === 'free') return 'Free';
    return plan.charAt(0).toUpperCase() + plan.slice(1).toLowerCase();
  }

  function subscriptionPaying(s) {
    if (!s || s.active === false) return false;
    const st = String(s.status || '').toLowerCase();
    if (!['active', 'trialing'].includes(st)) return false;
    return !!(s.plan && s.plan !== 'free');
  }

  function subscriptionSignature(s) {
    if (!s) return '';
    const exp = typeof s.expiresAt === 'number'
      ? s.expiresAt
      : (s.expiresAt ? new Date(s.expiresAt).getTime() : 0);
    return [
      s.plan || 'free',
      String(s.status || 'none').toLowerCase(),
      s.cancelAtPeriodEnd ? '1' : '0',
      s.active === false ? '0' : '1',
      exp
    ].join('|');
  }

  /**
   * One contextual toast for upgrade / downgrade / cancel-at-period-end / end of paid access.
   * @returns {{ text: string, type?: string, action?: string }|null}
   */
  function buildSubscriptionChangeToast(prev, next) {
    if (!next) return null;
    const nextPaid = subscriptionPaying(next);
    const prevPaid = prev && subscriptionPaying(prev);

    if (nextPaid && next.cancelAtPeriodEnd && !(prev && prev.cancelAtPeriodEnd)) {
      const end = next.expiresAt
        ? new Date(typeof next.expiresAt === 'number' ? next.expiresAt : next.expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        : 'the end of this billing period';
      const label = capitalizePlanName(next.plan);
      return {
        type: 'info',
        text: `You've canceled ${label}. Paid access continues until ${end}, then you'll move to Free.`,
        action: ACTIVITY_ACTION.SUBSCRIPTION_CANCEL_SCHEDULED
      };
    }

    if (nextPaid && prev && prev.cancelAtPeriodEnd && !next.cancelAtPeriodEnd) {
      return {
        type: 'success',
        text: `${capitalizePlanName(next.plan)}: scheduled cancellation was removed. Paid access continues for this billing period.`,
        action: ACTIVITY_ACTION.SUBSCRIPTION_RENEW_REACTIVATED
      };
    }

    if (prevPaid && !nextPaid) {
      const was = capitalizePlanName(prev.plan);
      return {
        type: 'warning',
        text: `Your ${was} plan has ended — you're on Free now. Paper trading stays on.`,
        action: ACTIVITY_ACTION.SUBSCRIPTION_ENDED
      };
    }

    if (nextPaid && prevPaid && (prev.plan || '') !== (next.plan || '') && next.plan !== 'free') {
      return {
        type: 'success',
        text: `You're now on ${capitalizePlanName(next.plan)}.`,
        action: ACTIVITY_ACTION.SUBSCRIPTION_PLAN_CHANGED
      };
    }

    if (nextPaid && !prevPaid) {
      return {
        type: 'success',
        text: `You're now on ${capitalizePlanName(next.plan)}.`,
        action: ACTIVITY_ACTION.SUBSCRIPTION_PLAN_CHANGED
      };
    }

    return null;
  }

  /**
   * Live-sync: background writes storage then broadcasts; storage listener also fires.
   * At most one toast per real change (6s dedupe covers runtime + storage double fire).
   */
  async function applyRemoteSubscriptionUpdate(source) {
    try {
      const prev = btepLastSubSnapshotForToast;
      const sub = await StorageModule.getSubscription();
      const newSig = subscriptionSignature(sub);

      state.subscription = sub;
      refreshPlanState();
      try { updateSubscriptionUI(); } catch (_) {}
      try { applyFeatureGates(); } catch (_) {}
      try { await reconcileTradingChainWithProfiles(); } catch (_) {}
      try { renderProfiles(); } catch (_) {}
      try { renderSetupProfiles(); } catch (_) {}
      try { updateTradingModeSwitcher(); } catch (_) {}

      if (source === 'visibility-fallback') {
        btepLastSubSnapshotForToast = { ...sub };
        console.log(`[BTEP] Subscription refresh via ${source}:`, sub?.plan);
        return;
      }

      if (!prev) {
        btepLastSubSnapshotForToast = { ...sub };
        console.log(`[BTEP] Subscription baseline (no toast) via ${source}`);
        return;
      }

      if (subscriptionSignature(prev) === newSig) {
        btepLastSubSnapshotForToast = { ...sub };
        console.log('[BTEP] Subscription unchanged — no toast');
        return;
      }

      const toast = buildSubscriptionChangeToast(prev, sub);
      if (!toast || !toast.text) {
        btepLastSubSnapshotForToast = { ...sub };
        console.log(`[BTEP] Subscription live-synced via ${source}:`, sub?.plan);
        return;
      }

      const now = Date.now();
      if (toast.text === btepLastSubscriptionToastText && now - btepLastSubscriptionToastAt < 6000) {
        btepLastSubSnapshotForToast = { ...sub };
        console.log('[BTEP] Duplicate subscription toast suppressed');
        return;
      }
      btepLastSubscriptionToastText = toast.text;
      btepLastSubscriptionToastAt = now;
      try {
        showToast(
          toast.text,
          toast.type || 'success',
          toast.action ? { action: toast.action } : null
        );
      } catch (_) {}
      try {
        if (typeof renderLogsList === 'function') await renderLogsList();
      } catch (_) {}
      console.log(`[BTEP] Subscription live-synced via ${source}:`, sub?.plan);
      btepLastSubSnapshotForToast = { ...sub };
    } catch (e) {
      console.warn('[BTEP] applyRemoteSubscriptionUpdate failed:', e.message);
    }
  }

  async function applyRemoteProfilesUpdate(source) {
    try {
      await loadSavedAccounts();
      try { renderProfiles(); } catch (_) {}
      try { renderSetupProfiles(); } catch (_) {}
      console.log(`[BTEP] Profiles live-synced via ${source}`);
    } catch (e) {
      console.warn('[BTEP] applyRemoteProfilesUpdate failed:', e.message);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.action === 'subscriptionRefreshed') {
        applyRemoteSubscriptionUpdate('runtime-message');
      } else if (msg.action === 'profilesRefreshed') {
        applyRemoteProfilesUpdate('runtime-message');
      }
    });
  }

  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      const subKeys = Object.keys(changes).filter(
        (k) => k === 'btep_subscription' || k.startsWith('btep_subscription_')
      );
      if (subKeys.length) {
        applyRemoteSubscriptionUpdate('storage-change');
      }
      if (changes.btep_profiles_stale) {
        applyRemoteProfilesUpdate('storage-change');
      }
    });
  }

  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    if (!state.user?.uid) return;
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage({ action: 'revalidateSubscription' }, () => {
          if (chrome.runtime.lastError) {
            applyRemoteSubscriptionUpdate('visibility-fallback');
          }
        });
      }
    } catch (e) {
      console.warn('[BTEP] visibility revalidate failed:', e.message);
    }
  });

  // Initialize when DOM is ready (extension popups: if script runs late, DOMContentLoaded may have already fired).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    void initialize();
  }
})();
