/**
 * Central App Configuration
 * Single source of truth for all branding, pricing, features, and settings
 * NOTHING should be hardcoded elsewhere - use this config
 */

const APP_CONFIG = {
  // ═══════════════════════════════════════════════════════════════════════════
  // BRANDING
  // ═══════════════════════════════════════════════════════════════════════════
  brand: {
    name: 'Profie',
    tagline: 'Professional Trade Execution',
    description: 'Advanced stop-loss and take-profit features for professional traders',
    version: '1.0.0',
    copyright: `© ${new Date().getFullYear()} Profie. All rights reserved.`,
    
    // Contact & Support
    supportEmail: 'chanse.deals@gmail.com',
    feedbackEmail: 'feedback@profie.io',
    websiteUrl: 'https://profie.io',
    docsUrl: 'https://docs.profie.io',
    
    // Logo SVG (inline for portability)
    logoSvg: `<svg width="28" height="28" viewBox="0 0 36 36" fill="none">
      <rect width="36" height="36" rx="9" fill="#131E2E"/>
      <path d="M18 4L30 10v8.5c0 6.2-5 12-12 13.5C11 30.5 6 24.7 6 18.5V10L18 4z" fill="#1F3048" stroke="#CCCFD4" stroke-width="0.8"/>
      <rect x="10.5" y="21" width="2.5" height="5.5" rx="0.7" fill="#5C86A3"/>
      <rect x="14.5" y="17.5" width="2.5" height="9" rx="0.7" fill="#5C86A3"/>
      <rect x="18.5" y="13.5" width="2.5" height="13" rx="0.7" fill="#5C86A3"/>
      <rect x="22.5" y="19" width="2.5" height="7.5" rx="0.7" fill="#5C86A3" opacity="0.7"/>
    </svg>`,
    
    // Large logo for auth screens
    logoSvgLarge: `<svg width="52" height="52" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="36" height="36" rx="8" fill="#131E2E"/>
      <path d="M18 4L30 10v8.5c0 6.2-5 12-12 13.5C11 30.5 6 24.7 6 18.5V10L18 4z" fill="#1F3048" stroke="#CCCFD4" stroke-width="0.8"/>
      <rect x="10.5" y="21" width="2.5" height="5.5" rx="0.7" fill="#5C86A3"/>
      <rect x="14.5" y="17.5" width="2.5" height="9" rx="0.7" fill="#5C86A3"/>
      <rect x="18.5" y="13.5" width="2.5" height="13" rx="0.7" fill="#5C86A3"/>
      <rect x="22.5" y="19" width="2.5" height="7.5" rx="0.7" fill="#5C86A3" opacity="0.7"/>
    </svg>`,
    
    // Favicon path
    faviconPath: '/icons/icon48.png'
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // COLORS (Matching extension theme)
  // ═══════════════════════════════════════════════════════════════════════════
  colors: {
    // Primary palette
    primary: '#5C86A3',
    primaryHover: '#4a7090',
    primaryGlow: 'rgba(92, 134, 163, 0.15)',
    
    // Background colors
    bgPrimary: '#131E2E',
    bgSecondary: '#1F3048',
    bgTertiary: '#243858',
    bgHover: '#2d4a63',
    bgSidebar: '#0e1825',
    
    // Text colors
    textPrimary: '#E2E2E6',
    textSecondary: '#CCCFD4',
    textMuted: '#7a8fa6',
    
    // Accent colors
    accentGreen: '#0ecb81',
    accentRed: '#f6465d',
    accentYellow: '#f59e0b',
    accentBlue: '#5C86A3',
    
    // Status colors
    success: '#10b981',
    warning: '#f59e0b',
    danger: '#ef4444',
    info: '#5C86A3',
    
    // Border
    border: '#243858',
    borderLight: '#2d4a63'
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // PRICING & SUBSCRIPTION PLANS
  // ═══════════════════════════════════════════════════════════════════════════
  plans: {
    free: {
      id: 'free',
      name: 'Free',
      price: 0,
      priceDisplay: '$0',
      interval: 'month',
      description: 'Get started with basic trading features',
      maxApiKeys: 1,
      maxCopyAccounts: 0,
      features: [
        '1 API Key',
        'Paper Trading Only',
        'Basic Position Monitoring',
        'Community Support',
        'Standard Execution'
      ],
      limitations: [
        'No Live Trading',
        'No Trade Copying',
        'No Priority Support'
      ],
      badge: null,
      color: 'var(--text-muted)'
    },
    
    pro: {
      id: 'pro',
      name: 'Pro',
      price: 30,
      priceDisplay: '$30',
      interval: 'month',
      stripePriceId: null, // Set via environment or auto-created
      description: 'Perfect for individual traders',
      maxApiKeys: 1,
      maxCopyAccounts: 0,
      features: [
        '1 Live Trading Account',
        'Real-time Position Monitoring',
        'Basic Analytics',
        'Email Support'
      ],
      limitations: [
        'Single Live Account'
      ],
      badge: 'Popular',
      color: 'var(--success)'
    },
    
    premium: {
      id: 'premium',
      name: 'Premium',
      price: 79,
      priceDisplay: '$79',
      interval: 'month',
      stripePriceId: null, // Set via environment or auto-created
      description: 'For professional traders',
      maxApiKeys: 5,
      maxCopyAccounts: 5,
      features: [
        '5 Live Trading Accounts',
        'Real-time Position Monitoring',
        'Advanced Analytics & Reports',
        'Priority Support',
        'API Access'
      ],
      limitations: [],
      badge: 'Best Value',
      color: 'var(--primary)'
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // TRADING MODES
  // ═══════════════════════════════════════════════════════════════════════════
  tradingModes: {
    live: {
      id: 'live',
      name: 'Live Trading',
      description: 'Real trades with real funds',
      color: 'var(--accent-green)',
      icon: '🔴',
      warningText: 'Caution: Real funds at risk'
    },
    paper: {
      id: 'paper',
      name: 'Paper Trading',
      description: 'Practice with simulated trades',
      color: 'var(--accent-blue)',
      icon: '📝',
      warningText: 'No real funds - simulation only'
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // API CONFIGURATION
  // ═══════════════════════════════════════════════════════════════════════════
  api: {
    // API Key Instructions
    binanceInstructions: {
      title: 'How to Get Your Binance API Keys',
      steps: [
        {
          step: 1,
          title: 'Log into Binance',
          description: 'Go to binance.com and log into your account'
        },
        {
          step: 2,
          title: 'Navigate to API Management',
          description: 'Click on your profile icon → API Management, or go to binance.com/en/my/settings/api-management'
        },
        {
          step: 3,
          title: 'Create New API Key',
          description: 'Click "Create API" and choose "System generated" for automatic key creation'
        },
        {
          step: 4,
          title: 'Enable Permissions',
          description: 'Enable "Enable Spot & Margin Trading" for trading. Do NOT enable withdrawals for security.'
        },
        {
          step: 5,
          title: 'IP Restriction (Recommended)',
          description: 'For added security, restrict the API to your IP address'
        },
        {
          step: 6,
          title: 'Copy Your Keys',
          description: 'Copy both the API Key and Secret Key. The Secret is only shown once!'
        }
      ],
      securityTips: [
        'Never share your API Secret with anyone',
        'Never enable withdrawal permissions',
        'Use IP restrictions when possible',
        'Regularly rotate your API keys',
        'Monitor API usage in Binance dashboard'
      ],
      testnetUrl: 'https://testnet.binancefuture.com/',
      testnetNote: 'Paper / testnet keys must be created on Binance official testnets (e.g. testnet.binancefuture.com for USD-M futures, or testnet.binance.vision for spot). Keys from demo.binance.com or from your live binance.com account will not validate while Paper is selected.'
    },
    
    // Max API keys per plan (references plans above)
    endpoints: {
      spot: 'https://api.binance.com',
      futures: 'https://fapi.binance.com',
      testnet: 'https://testnet.binancefuture.com'
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // FEATURE FLAGS (Toggle features on/off)
  // ═══════════════════════════════════════════════════════════════════════════
  features: {
    tradeCopying: true,
    paperTrading: true,
    liveTrading: true,
    multipleApiKeys: true,
    tradeHistory: true,
    analytics: true,
    exportData: true,
    emailNotifications: true,
    feedbackForm: true,
    darkModeOnly: true // Currently dark mode only, can add light mode later
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // PAYMENT PROCESSORS
  // ═══════════════════════════════════════════════════════════════════════════
  payment: {
    // Active processor
    activeProcessor: 'stripe',
    
    // Available processors (for future switching)
    processors: {
      stripe: {
        id: 'stripe',
        name: 'Stripe',
        enabled: true,
        supportedMethods: ['card'],
        webhookEvents: [
          'checkout.session.completed',
          'customer.subscription.updated',
          'customer.subscription.deleted',
          'invoice.payment_failed',
          'invoice.payment_succeeded'
        ]
      },
      // Future processors can be added here
      paypal: {
        id: 'paypal',
        name: 'PayPal',
        enabled: false,
        supportedMethods: ['paypal', 'card']
      },
      crypto: {
        id: 'crypto',
        name: 'Cryptocurrency',
        enabled: false,
        supportedMethods: ['btc', 'eth', 'usdt']
      }
    },
    
    // Grace period before downgrade (days)
    paymentFailureGraceDays: 3,
    
    // Email notifications
    sendPaymentFailureEmail: true,
    sendDowngradeEmail: true
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // EMAIL TEMPLATES (subjects and basic content)
  // ═══════════════════════════════════════════════════════════════════════════
  emails: {
    welcome: {
      subject: 'Welcome to {brand.name}!',
      preview: 'Your trading journey begins now'
    },
    paymentFailed: {
      subject: 'Payment Failed - Action Required',
      preview: 'Please update your payment method'
    },
    subscriptionDowngraded: {
      subject: 'Your {brand.name} Subscription Has Changed',
      preview: 'Your plan has been downgraded'
    },
    subscriptionCancelled: {
      subject: 'Subscription Cancelled',
      preview: 'We\'re sorry to see you go'
    },
    feedbackReceived: {
      subject: 'We received your feedback!',
      preview: 'Thank you for helping us improve'
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // ADMIN PANEL SETTINGS
  // ═══════════════════════════════════════════════════════════════════════════
  admin: {
    // Dashboard stats to show
    showStats: ['totalUsers', 'activeSubs', 'proSubs', 'premiumSubs', 'freeUsers', 'mrr'],
    
    // User table columns
    userColumns: ['user', 'email', 'plan', 'status', 'joined', 'lastActive', 'actions'],
    
    // Export formats
    exportFormats: ['csv', 'json'],
    
    // Danger zone confirmations
    requireConfirmation: {
      disableUser: true,
      revokeAdmin: true,
      overrideSubscription: true,
      clearExpired: true,
      factoryReset: true
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // ONBOARDING CONTENT
  // ═══════════════════════════════════════════════════════════════════════════
  onboarding: {
    // New user onboarding steps
    steps: [
      {
        id: 'create-account',
        title: 'Create Your Account',
        description: 'Sign up with your email and create a secure password',
        icon: '👤'
      },
      {
        id: 'choose-plan',
        title: 'Choose Your Plan',
        description: 'Select Free to start, or upgrade for more features',
        icon: '💳'
      },
      {
        id: 'add-api',
        title: 'Add Your API Keys',
        description: 'Connect your Binance account with API keys',
        icon: '🔑'
      },
      {
        id: 'start-trading',
        title: 'Start Trading',
        description: 'Begin with Paper Trading to practice safely',
        icon: '📈'
      }
    ],
    
    // Admin instructions for managing users
    adminInstructions: {
      addUser: {
        title: 'Adding New Users',
        steps: [
          'Users self-register at the login page',
          'New accounts start on Free plan by default',
          'Admin can override plan in Users section',
          'Send welcome email with onboarding link'
        ]
      },
      removeUser: {
        title: 'Removing/Disabling Users',
        steps: [
          'Go to Users section in admin panel',
          'Find user by email or name search',
          'Click View → Disable User',
          'User will not be able to log in',
          'Their data is preserved but access revoked'
        ]
      },
      editUser: {
        title: 'Editing User Accounts',
        steps: [
          'Go to Users section in admin panel',
          'Find user by email or name',
          'Click Override to change plan/status',
          'Changes take effect immediately',
          'User receives no automatic notification'
        ]
      },
      grantAdmin: {
        title: 'Granting Admin Access',
        steps: [
          'Go to Admin Roles section',
          'Enter user email or UID',
          'Click Grant Admin',
          'User now has full admin access',
          'They can access admin.html'
        ]
      }
    }
  },

  // ═══════════════════════════════════════════════════════════════════════════
  // HELP & SUPPORT
  // ═══════════════════════════════════════════════════════════════════════════
  support: {
    // Feedback categories
    feedbackCategories: [
      { id: 'bug', label: 'Bug Report', icon: '🐛' },
      { id: 'feature', label: 'Feature Request', icon: '💡' },
      { id: 'question', label: 'Question', icon: '❓' },
      { id: 'billing', label: 'Billing Issue', icon: '💳' },
      { id: 'other', label: 'Other', icon: '📝' }
    ],
    
    // FAQ items
    faq: [
      {
        q: 'How do I get Binance API keys?',
        a: 'Go to Binance → Profile → API Management → Create API. Enable trading permissions but NOT withdrawals.'
      },
      {
        q: 'What\'s the difference between Live and Paper trading?',
        a: 'Paper trading uses a simulator with no real money. Live trading executes real trades with your funds.'
      },
      {
        q: 'How does trade copying work?',
        a: 'Select a master account and follower accounts. When the master trades, followers automatically copy.'
      },
      {
        q: 'Can I change my plan later?',
        a: 'Yes! Upgrade anytime. Downgrades take effect at the end of your billing period.'
      },
      {
        q: 'Is my API key safe?',
        a: 'Yes. Keys are encrypted and stored securely. We never enable withdrawal permissions.'
      }
    ],
    
    // Response time expectations
    responseTime: {
      free: '3-5 business days',
      pro: '1-2 business days',
      premium: '24 hours priority'
    }
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// PLAN RULES — single source of truth for per-plan capabilities
// Features cascade: Free ⊂ Pro ⊂ Premium (Pro inherits Free, Premium inherits Pro)
// ═══════════════════════════════════════════════════════════════════════════
const PLAN_RULES = {
  free: {
    id: 'free',
    name: 'Free',
    maxLiveAccounts: 0,
    maxPaperAccounts: 5,
    features: {
      liveTrading:           false,
      multiAccountTrading:   false, // can only trade 1 account at a time
      copyTrading:           false,
      realtimeMonitor:       false, // dynamic SL/TP monitoring (PositionMonitor)
      multiLevelStopLoss:    false, // Market Stop Levels (up to 3)
      breakevenProtection:   false,
      feeProtection:         false,
      trailingStop:          false,
      multiLevelTakeProfit:  false, // TP levels beyond Level 1
      basicStopLoss:         true,  // single static SL
      basicTakeProfit:       true,  // single static TP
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
      multiAccountTrading:   false, // pro has 1 live — no simultaneous multi-acct
      copyTrading:           false, // premium-only
      realtimeMonitor:       true,
      multiLevelStopLoss:    true,
      breakevenProtection:   true,
      feeProtection:         true,
      trailingStop:          true,
      multiLevelTakeProfit:  true,
      basicStopLoss:         true,
      basicTakeProfit:       true,
      importExportConfig:    true,
      advancedAnalytics:     false, // basic only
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
 * Normalize a subscription object to its effective plan id.
 * Returns 'free' when no active paid plan is present.
 */
function resolvePlanId(subscription) {
  if (!subscription) return 'free';
  const plan = (subscription.plan || '').toLowerCase();
  const status = (subscription.status || '').toLowerCase();
  if (!plan || plan === 'free') return 'free';
  if (!ACTIVE_SUB_STATES.includes(status)) return 'free';
  // Accept aliases like pro_monthly / premium_monthly
  if (plan.startsWith('premium')) return 'premium';
  if (plan.startsWith('pro')) return 'pro';
  return 'free';
}

/**
 * Get the rule-set for a subscription (or free by default).
 */
function getPlanRules(subscription) {
  const id = resolvePlanId(subscription);
  return PLAN_RULES[id] || PLAN_RULES.free;
}

/**
 * Check whether a given feature key is enabled for the subscription.
 * Unknown feature keys default to false to fail-safe.
 */
function planAllows(subscription, featureKey) {
  const rules = getPlanRules(subscription);
  return !!rules.features[featureKey];
}

/**
 * Per-plan account caps.
 */
function getMaxLiveAccounts(subscription) {
  return getPlanRules(subscription).maxLiveAccounts;
}
function getMaxPaperAccounts(subscription) {
  return getPlanRules(subscription).maxPaperAccounts;
}
function getMaxTotalAccounts(subscription) {
  const r = getPlanRules(subscription);
  return r.maxLiveAccounts + r.maxPaperAccounts;
}

// ═══════════════════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Get plan details by ID
 */
function getPlan(planId) {
  return APP_CONFIG.plans[planId] || APP_CONFIG.plans.free;
}

/**
 * Get price for plan
 */
function getPlanPrice(planId) {
  return getPlan(planId).price;
}

/**
 * Calculate MRR from user counts
 */
function calculateMRR(proCount, premiumCount) {
  return (proCount * APP_CONFIG.plans.pro.price) + (premiumCount * APP_CONFIG.plans.premium.price);
}

/**
 * Get max API keys for plan
 */
function getMaxApiKeys(planId) {
  return getPlan(planId).maxApiKeys;
}

/**
 * Get max copy accounts for plan
 */
function getMaxCopyAccounts(planId) {
  return getPlan(planId).maxCopyAccounts;
}

/**
 * Check if feature is enabled
 */
function isFeatureEnabled(featureId) {
  return APP_CONFIG.features[featureId] === true;
}

/**
 * Get active payment processor config
 */
function getActivePaymentProcessor() {
  const processorId = APP_CONFIG.payment.activeProcessor;
  return APP_CONFIG.payment.processors[processorId];
}

/**
 * Apply brand colors to CSS variables
 */
function applyBrandColors() {
  const root = document.documentElement;
  const colors = APP_CONFIG.colors;
  
  root.style.setProperty('--primary', colors.primary);
  root.style.setProperty('--primary-hover', colors.primaryHover);
  root.style.setProperty('--primary-glow', colors.primaryGlow);
  root.style.setProperty('--bg-base', colors.bgPrimary);
  root.style.setProperty('--bg-card', colors.bgSecondary);
  root.style.setProperty('--bg-sidebar', colors.bgSidebar);
  root.style.setProperty('--text-primary', colors.textPrimary);
  root.style.setProperty('--text-secondary', colors.textSecondary);
  root.style.setProperty('--text-muted', colors.textMuted);
  root.style.setProperty('--success', colors.success);
  root.style.setProperty('--warning', colors.warning);
  root.style.setProperty('--danger', colors.danger);
  root.style.setProperty('--border', colors.border);
}

/**
 * Update page branding (title, logo, etc.)
 */
function applyBranding(suffix = '') {
  // Page title
  document.title = suffix ? `${suffix} — ${APP_CONFIG.brand.name}` : APP_CONFIG.brand.name;
  
  // Favicon
  let favicon = document.querySelector('link[rel="icon"]');
  if (!favicon) {
    favicon = document.createElement('link');
    favicon.rel = 'icon';
    document.head.appendChild(favicon);
  }
  favicon.href = APP_CONFIG.brand.faviconPath;
  
  // Update all logo placeholders
  document.querySelectorAll('[data-brand-logo]').forEach(el => {
    el.innerHTML = APP_CONFIG.brand.logoSvg;
  });
  
  document.querySelectorAll('[data-brand-logo-large]').forEach(el => {
    el.innerHTML = APP_CONFIG.brand.logoSvgLarge;
  });
  
  document.querySelectorAll('[data-brand-name]').forEach(el => {
    el.textContent = APP_CONFIG.brand.name;
  });
  
  document.querySelectorAll('[data-brand-tagline]').forEach(el => {
    el.textContent = APP_CONFIG.brand.tagline;
  });

  const supportEl = document.getElementById('extSupportEmail');
  if (supportEl && APP_CONFIG.brand.supportEmail) {
    supportEl.textContent = APP_CONFIG.brand.supportEmail;
  }
}

/**
 * Format currency
 */
function formatCurrency(amount, currency = 'USD') {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency
  }).format(amount);
}

/**
 * Get plan badge HTML
 */
function getPlanBadgeHtml(planId, status) {
  const plan = getPlan(planId);
  let statusClass = 'badge-muted';
  
  if (status === 'active' || status === 'trialing') {
    if (planId === 'premium') statusClass = 'badge-primary';
    else if (planId === 'pro') statusClass = 'badge-success';
  } else if (status === 'cancelled' || status === 'past_due') {
    statusClass = 'badge-danger';
  }
  
  return `<span class="badge ${statusClass}">${plan.name}</span>`;
}

// Expose plan helpers on window for non-module consumers
if (typeof window !== 'undefined') {
  window.PLAN_RULES = PLAN_RULES;
  window.resolvePlanId = resolvePlanId;
  window.getPlanRules = getPlanRules;
  window.planAllows = planAllows;
  window.getMaxLiveAccounts = getMaxLiveAccounts;
  window.getMaxPaperAccounts = getMaxPaperAccounts;
  window.getMaxTotalAccounts = getMaxTotalAccounts;
}

// Export for Node.js environments
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    APP_CONFIG,
    getPlan,
    calculateMRR,
    getMaxApiKeys,
    getMaxCopyAccounts,
    PLAN_RULES,
    resolvePlanId,
    getPlanRules,
    planAllows,
    getMaxLiveAccounts,
    getMaxPaperAccounts,
    getMaxTotalAccounts
  };
}
