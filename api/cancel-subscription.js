const corsMiddleware = require('../lib/cors');
const { cancelSubscription: stripeCancelSubscription } = require('../lib/stripe');
const { getUser, cancelSubscription, logSubscriptionEvent } = require('../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { userId, immediately = false } = req.body;

    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    // Get user from Firebase
    const user = await getUser(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!user.subscription?.stripeSubscriptionId) {
      return res.status(400).json({ error: 'No active subscription found' });
    }

    // Cancel in Stripe
    const subscription = await stripeCancelSubscription(
      user.subscription.stripeSubscriptionId,
      immediately
    );

    // Update Firebase
    if (immediately) {
      await cancelSubscription(userId);
    } else {
      // Will cancel at period end
      await logSubscriptionEvent(userId, {
        type: 'subscription_cancel_scheduled',
        data: {
          cancelAt: new Date(subscription.cancel_at * 1000).toISOString()
        }
      });
    }

    res.status(200).json({
      success: true,
      message: immediately 
        ? 'Subscription cancelled immediately' 
        : 'Subscription will cancel at end of billing period',
      cancelAt: subscription.cancel_at 
        ? new Date(subscription.cancel_at * 1000).toISOString() 
        : null
    });

  } catch (error) {
    console.error('Cancel subscription error:', error);
    res.status(500).json({ error: error.message });
  }
}

module.exports = corsMiddleware(handler);
