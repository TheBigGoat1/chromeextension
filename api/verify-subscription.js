const corsMiddleware = require('../lib/cors');
const { getSubscription } = require('../lib/stripe');
const { getUser, getUserByEmail } = require('../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { userId, email } = req.body;

    if (!userId && !email) {
      return res.status(400).json({ error: 'User ID or email is required' });
    }

    // Get user from Firebase
    let user;
    if (userId) {
      user = await getUser(userId);
    } else {
      user = await getUserByEmail(email);
    }

    if (!user) {
      return res.status(200).json({
        active: false,
        status: 'none',
        plan: null,
        message: 'User not found'
      });
    }

    const subscription = user.subscription;

    // If no Stripe subscription, return Firebase status
    if (!subscription?.stripeSubscriptionId) {
      return res.status(200).json({
        active: false,
        status: subscription?.status || 'none',
        plan: subscription?.plan || null,
        currentPeriodEnd: subscription?.currentPeriodEnd || null
      });
    }

    // Verify with Stripe for accurate status
    try {
      const stripeSubscription = await getSubscription(subscription.stripeSubscriptionId);
      
      const isActive = ['active', 'trialing'].includes(stripeSubscription.status);
      
      res.status(200).json({
        active: isActive,
        status: stripeSubscription.status,
        plan: subscription.plan,
        currentPeriodEnd: new Date(stripeSubscription.current_period_end * 1000).toISOString(),
        cancelAtPeriodEnd: stripeSubscription.cancel_at_period_end,
        maxLiveAccounts: subscription.plan === 'premium' ? 5 : 1
      });
    } catch (stripeError) {
      // If Stripe fails, use cached Firebase data
      console.error('Stripe verification failed:', stripeError);
      res.status(200).json({
        active: ['active', 'trialing'].includes(subscription.status),
        status: subscription.status,
        plan: subscription.plan,
        currentPeriodEnd: subscription.currentPeriodEnd,
        cached: true
      });
    }

  } catch (error) {
    console.error('Verify subscription error:', error);
    res.status(500).json({ error: error.message });
  }
}

module.exports = corsMiddleware(handler);
