/**
 * /api/pricing
 * GET - Public endpoint to fetch current pricing plans
 * 
 * No authentication required — pricing is public information.
 * Reads admin-configured plans from Firestore (system_config/pricing_plans),
 * falls back to defaults if not yet configured.
 */
const corsMiddleware = require('../lib/cors');
const { db } = require('../lib/firebase');

const DEFAULT_PLANS = {
  pro: {
    id: 'pro',
    name: 'Pro',
    price: 29,
    currency: 'USD',
    interval: 'month',
    description: 'Everything in Free, plus live trading and advanced risk controls.',
    features: [
      '1 Live Trading Account',
      'Up to 5 Paper Accounts',
      'Real-time Position Monitoring',
      'Multi-level Stop Loss (3 levels)',
      'Breakeven & Fee Protection',
      'Trailing Stop Loss',
      'Multi-level Take Profit (3 levels)',
      'Import / Export Config',
      'Email Support'
    ],
    maxLiveAccounts: 1,
    maxPaperAccounts: 5,
    isActive: true
  },
  premium: {
    id: 'premium',
    name: 'Premium',
    price: 79,
    currency: 'USD',
    interval: 'month',
    description: 'Everything in Pro, plus multi-account, copy trading, and priority support.',
    features: [
      '5 Live Trading Accounts',
      '1 Paper Account',
      'Multi-account Simultaneous Trading',
      'Copy Trading',
      'Real-time Position Monitoring',
      'Advanced Analytics & Reports',
      'Priority Support',
      'API Access'
    ],
    maxLiveAccounts: 5,
    maxPaperAccounts: 1,
    isActive: true
  }
};

async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const plansDoc = await db.collection('system_config').doc('pricing_plans').get();

    let plans;
    if (plansDoc.exists && plansDoc.data().plans) {
      plans = plansDoc.data().plans;
    } else {
      plans = DEFAULT_PLANS;
    }

    // Only return active plans
    const activePlans = {};
    for (const [key, plan] of Object.entries(plans)) {
      if (plan.isActive !== false) {
        activePlans[key] = {
          id: plan.id || key,
          name: plan.name,
          description: plan.description || '',
          price: plan.price,
          currency: plan.currency || 'USD',
          interval: plan.interval || 'month',
          features: plan.features || [],
          maxLiveAccounts: plan.maxLiveAccounts || 1
        };
      }
    }

    return res.status(200).json({ plans: activePlans });
  } catch (err) {
    console.error('Public pricing error:', err);
    return res.status(500).json({ error: 'Failed to load pricing' });
  }
}

module.exports = corsMiddleware(handler);
