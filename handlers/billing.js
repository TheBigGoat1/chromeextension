/**
 * /api/billing
 * GET  - Get user's billing information (subscription status, invoices, plans)
 * POST - Handle billing actions (upgrade, downgrade, cancel)
 * 
 * User-facing billing management endpoint
 */
const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { db, logSubscriptionEvent } = require('../lib/firebase');
const stripe = require('../lib/stripe');

/** Chrome Web Store / extension runtime IDs (32 chars, a–p). */
function sanitizeExtensionId(raw) {
  if (raw == null || typeof raw !== 'string') return '';
  let s = raw.trim();
  try {
    s = decodeURIComponent(s);
  } catch (_) {
    return '';
  }
  return /^[a-p]{32}$/.test(s) ? s : '';
}

async function handler(req, res) {
  switch (req.method) {
    case 'GET':
      return handleGet(req, res);
    case 'POST':
      return handlePost(req, res);
    default:
      return res.status(405).json({ error: 'Method not allowed' });
  }
}

// GET - Get billing information
async function handleGet(req, res) {
  try {
    const userId = req.user.uid;
    
    // Get user data
    const userDoc = await db.collection('users').doc(userId).get();
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    const userData = userDoc.data();
    const subscription = userData.subscription || {};
    
    // Get available plans
    const plansDoc = await db.collection('system_config').doc('pricing_plans').get();
    const defaultPlans = {
      pro: {
        id: 'pro',
        name: 'Pro',
        description: 'Perfect for individual traders',
        price: 29,
        currency: 'USD',
        interval: 'month',
        features: ['1 Live Trading Account', 'Real-time Position Monitoring', 'Basic Analytics', 'Email Support'],
        maxLiveAccounts: 1
      },
      premium: {
        id: 'premium',
        name: 'Premium',
        description: 'For professional traders',
        price: 79,
        currency: 'USD',
        interval: 'month',
        features: ['5 Live Trading Accounts', 'Real-time Position Monitoring', 'Advanced Analytics & Reports', 'Priority Support', 'API Access'],
        maxLiveAccounts: 5
      }
    };
    
    const availablePlans = plansDoc.exists 
      ? Object.values(plansDoc.data().plans || defaultPlans).filter(p => p.isActive !== false)
      : Object.values(defaultPlans);

    // Get billing history (subscription events)
    const historySnapshot = await db.collection('subscription_logs')
      .where('userId', '==', userId)
      .orderBy('timestamp', 'desc')
      .limit(20)
      .get();
    
    const billingHistory = historySnapshot.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        event: data.event,
        data: data.data || {},
        timestamp: data.timestamp?.toDate?.()?.toISOString() || null
      };
    });

    // Get Stripe invoices if customer exists
    let invoices = [];
    if (subscription.stripeCustomerId) {
      try {
        invoices = await stripe.getInvoices(subscription.stripeCustomerId);
      } catch (e) {
        console.error('Error fetching invoices:', e.message);
      }
    }

    // Calculate days until renewal/expiration
    let daysUntilRenewal = null;
    let renewalDate = null;
    if (subscription.currentPeriodEnd) {
      const endDate = subscription.currentPeriodEnd.toDate 
        ? subscription.currentPeriodEnd.toDate() 
        : new Date(subscription.currentPeriodEnd);
      renewalDate = endDate.toISOString();
      daysUntilRenewal = Math.ceil((endDate - new Date()) / (1000 * 60 * 60 * 24));
    }

    // Determine subscription status message
    let statusMessage = '';
    let statusType = 'info'; // info, warning, danger, success
    
    switch (subscription.status) {
      case 'active':
        if (subscription.cancelAtPeriodEnd) {
          statusMessage = `Your subscription will be cancelled on ${new Date(renewalDate).toLocaleDateString()}`;
          statusType = 'warning';
        } else {
          statusMessage = `Next billing date: ${new Date(renewalDate).toLocaleDateString()}`;
          statusType = 'success';
        }
        break;
      case 'trialing':
        statusMessage = `Trial ends on ${new Date(renewalDate).toLocaleDateString()}`;
        statusType = 'info';
        break;
      case 'past_due':
        statusMessage = 'Payment failed. Please update your payment method.';
        statusType = 'danger';
        break;
      case 'cancelled':
        statusMessage = 'Your subscription has been cancelled.';
        statusType = 'danger';
        break;
      case 'paused':
        statusMessage = 'Your subscription is paused.';
        statusType = 'warning';
        break;
      default:
        statusMessage = 'No active subscription';
        statusType = 'info';
    }

    return res.status(200).json({
      subscription: {
        status: subscription.status || 'none',
        plan: subscription.plan,
        currentPeriodEnd: renewalDate,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd || false,
        daysUntilRenewal,
        stripeCustomerId: subscription.stripeCustomerId,
        stripeSubscriptionId: subscription.stripeSubscriptionId
      },
      statusMessage,
      statusType,
      availablePlans,
      billingHistory,
      invoices,
      settings: {
        maxLiveAccounts: userData.settings?.maxLiveAccounts || 0,
        demoMode: userData.settings?.demoMode ?? true
      }
    });
  } catch (err) {
    console.error('Get billing error:', err);
    res.status(500).json({ error: err.message });
  }
}

// POST - Handle billing actions
async function handlePost(req, res) {
  const { action, planId, reason, extensionId } = req.body || {};
  const userId = req.user.uid;
  const extId = sanitizeExtensionId(extensionId);
  const successExtSuffix = extId ? `&ext=${encodeURIComponent(extId)}` : '';
  /** Site origin only (path on APP_URL is ignored — avoids admin-login.html/... success URLs). */
  const appBase = stripe.hostedOrigin();
  const portalReturn = extId
    ? `${appBase}/portal-return.html?ext=${encodeURIComponent(extId)}`
    : `${appBase}/portal-return.html`;

  try {
    // Get user data
    const userDoc = await db.collection('users').doc(userId).get();
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    const userData = userDoc.data();
    const subscription = userData.subscription || {};

    switch (action) {
      case 'create-checkout': {
        // Create a checkout session for new subscription
        if (!planId) {
          return res.status(400).json({ error: 'Plan ID is required' });
        }

        const customer = await stripe.getOrCreateCustomer(userData.email, userId);
        const planKey = String(planId).toLowerCase().replace(/_monthly$/i, '');
        const plan = planKey === 'premium' ? 'premium' : 'pro';
        const session = await stripe.createCheckoutSession(customer.id, plan, userId, {
          successUrl: `${appBase}/api/checkout-success-page?session_id={CHECKOUT_SESSION_ID}${successExtSuffix}`,
          cancelUrl: extId
            ? `${appBase}/checkout-cancelled.html?ext=${encodeURIComponent(extId)}`
            : `${appBase}/checkout-cancelled.html`
        });

        await logSubscriptionEvent(userId, {
          type: 'checkout_initiated',
          data: { planId, sessionId: session.id }
        });

        return res.status(200).json({
          success: true,
          checkoutUrl: session.url,
          sessionId: session.id
        });
      }

      case 'create-portal': {
        // Create a Stripe customer portal session
        if (!subscription.stripeCustomerId) {
          return res.status(400).json({ error: 'No billing account found. Please subscribe first.' });
        }

        const portalSession = await stripe.createPortalSession(
          subscription.stripeCustomerId,
          portalReturn
        );

        return res.status(200).json({
          success: true,
          portalUrl: portalSession.url
        });
      }

      case 'cancel': {
        // Cancel subscription at period end
        if (!subscription.stripeSubscriptionId) {
          return res.status(400).json({ error: 'No active subscription found' });
        }

        await stripe.cancelSubscription(subscription.stripeSubscriptionId);
        
        // Update user record
        await db.collection('users').doc(userId).update({
          'subscription.cancelAtPeriodEnd': true
        });

        await logSubscriptionEvent(userId, {
          type: 'subscription_cancel_requested',
          data: { reason, effectiveDate: subscription.currentPeriodEnd }
        });

        return res.status(200).json({
          success: true,
          message: 'Your subscription will be cancelled at the end of the current billing period.'
        });
      }

      case 'reactivate': {
        // Reactivate a cancelled subscription
        if (!subscription.stripeSubscriptionId) {
          return res.status(400).json({ error: 'No subscription found to reactivate' });
        }

        await stripe.resumeSubscription(subscription.stripeSubscriptionId);
        
        // Update user record
        await db.collection('users').doc(userId).update({
          'subscription.cancelAtPeriodEnd': false
        });

        await logSubscriptionEvent(userId, {
          type: 'subscription_reactivated',
          data: {}
        });

        return res.status(200).json({
          success: true,
          message: 'Your subscription has been reactivated.'
        });
      }

      case 'upgrade':
      case 'downgrade': {
        // Upgrade or downgrade plan - redirect to portal
        if (!subscription.stripeCustomerId) {
          return res.status(400).json({ error: 'No billing account found' });
        }

        const portalSession = await stripe.createPortalSession(
          subscription.stripeCustomerId,
          portalReturn
        );

        await logSubscriptionEvent(userId, {
          type: `${action}_initiated`,
          data: { targetPlan: planId }
        });

        return res.status(200).json({
          success: true,
          portalUrl: portalSession.url
        });
      }

      default:
        return res.status(400).json({ 
          error: 'Invalid action. Use: create-checkout, create-portal, cancel, reactivate, upgrade, or downgrade' 
        });
    }
  } catch (err) {
    console.error('Billing action error:', err);
    res.status(500).json({ error: err.message });
  }
}

// Export with middleware
module.exports = (req, res) => {
  corsMiddleware(req, res, () => {
    authMiddleware(req, res, () => {
      handler(req, res);
    });
  });
};
