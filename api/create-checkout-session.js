const corsMiddleware = require('../lib/cors');
const { getOrCreateCustomer, createCheckoutSession } = require('../lib/stripe');
const { createUser, getUser, getUserByEmail } = require('../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { email, plan, userId } = req.body;

    if (!email || !plan) {
      return res.status(400).json({ error: 'Email and plan are required' });
    }

    if (!['pro', 'premium'].includes(plan)) {
      return res.status(400).json({ error: 'Invalid plan. Must be "pro" or "premium"' });
    }

    // Generate userId if not provided
    const finalUserId = userId || `user_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // Get or create user in Firebase
    let user = await getUserByEmail(email);
    if (!user) {
      await createUser(finalUserId, email);
      user = { id: finalUserId, email };
    }

    // Get or create Stripe customer
    const customer = await getOrCreateCustomer(email, user.id);

    // Create checkout session
    const session = await createCheckoutSession(customer.id, plan, user.id);

    res.status(200).json({
      sessionId: session.id,
      url: session.url,
      userId: user.id
    });

  } catch (error) {
    console.error('Create checkout session error:', error);
    res.status(500).json({ error: error.message });
  }
}

module.exports = corsMiddleware(handler);
