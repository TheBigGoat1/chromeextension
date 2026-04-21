/**
 * Server-side plan rules — single source of truth for per-plan capabilities.
 * Mirrors js/app-config.js PLAN_RULES so extension + backend agree on gating.
 *
 * Features cascade: Free ⊂ Pro ⊂ Premium
 */

const PLAN_RULES = {
  free: {
    id: 'free',
    name: 'Free',
    maxLiveAccounts: 0,
    maxPaperAccounts: 5,
    features: {
      liveTrading:           false,
      multiAccountTrading:   false,
      copyTrading:           false,
      realtimeMonitor:       false,
      multiLevelStopLoss:    false,
      breakevenProtection:   false,
      feeProtection:         false,
      trailingStop:          false,
      multiLevelTakeProfit:  false,
      basicStopLoss:         true,
      basicTakeProfit:       true,
      importExportConfig:    false,
      advancedAnalytics:     false,
      emailSupport:          false,
      prioritySupport:       false
    }
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    maxLiveAccounts: 1,
    maxPaperAccounts: 5,
    features: {
      liveTrading:           true,
      multiAccountTrading:   false,
      copyTrading:           false,
      realtimeMonitor:       true,
      multiLevelStopLoss:    true,
      breakevenProtection:   true,
      feeProtection:         true,
      trailingStop:          true,
      multiLevelTakeProfit:  true,
      basicStopLoss:         true,
      basicTakeProfit:       true,
      importExportConfig:    true,
      advancedAnalytics:     false,
      emailSupport:          true,
      prioritySupport:       false
    }
  },
  premium: {
    id: 'premium',
    name: 'Premium',
    maxLiveAccounts: 5,
    maxPaperAccounts: 1,
    features: {
      liveTrading:           true,
      multiAccountTrading:   true,
      copyTrading:           true,
      realtimeMonitor:       true,
      multiLevelStopLoss:    true,
      breakevenProtection:   true,
      feeProtection:         true,
      trailingStop:          true,
      multiLevelTakeProfit:  true,
      basicStopLoss:         true,
      basicTakeProfit:       true,
      importExportConfig:    true,
      advancedAnalytics:     true,
      emailSupport:          true,
      prioritySupport:       true
    }
  }
};

const ACTIVE_SUB_STATES = ['active', 'trialing', 'pending_cancellation'];

/**
 * Given a Firebase user document, return the effective plan id.
 * Falls back to 'free' for missing / inactive / cancelled subscriptions.
 */
function resolvePlanIdFromUser(user) {
  const sub = user && user.subscription;
  if (!sub) return 'free';
  const plan = (sub.plan || '').toLowerCase();
  const status = (sub.status || '').toLowerCase();
  if (!plan || plan === 'free') return 'free';
  if (!ACTIVE_SUB_STATES.includes(status)) return 'free';
  if (plan.startsWith('premium')) return 'premium';
  if (plan.startsWith('pro')) return 'pro';
  return 'free';
}

function getPlanRulesForUser(user) {
  return PLAN_RULES[resolvePlanIdFromUser(user)];
}

function planAllowsForUser(user, featureKey) {
  const rules = getPlanRulesForUser(user);
  return !!(rules && rules.features[featureKey]);
}

function getMaxLiveAccountsForUser(user) {
  return getPlanRulesForUser(user).maxLiveAccounts;
}

function getMaxPaperAccountsForUser(user) {
  return getPlanRulesForUser(user).maxPaperAccounts;
}

function getMaxTotalAccountsForUser(user) {
  const r = getPlanRulesForUser(user);
  return r.maxLiveAccounts + r.maxPaperAccounts;
}

module.exports = {
  PLAN_RULES,
  ACTIVE_SUB_STATES,
  resolvePlanIdFromUser,
  getPlanRulesForUser,
  planAllowsForUser,
  getMaxLiveAccountsForUser,
  getMaxPaperAccountsForUser,
  getMaxTotalAccountsForUser
};
