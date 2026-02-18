const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// Price IDs from environment
const PRICE_IDS = {
  pro: process.env.STRIPE_PRO_PRICE_ID,
  premium: process.env.STRIPE_PREMIUM_PRICE_ID
};

// Create or get Stripe customer
async function getOrCreateCustomer(email, userId) {
  // Search for existing customer
  const customers = await stripe.customers.list({
    email: email,
    limit: 1
  });

  if (customers.data.length > 0) {
    return customers.data[0];
  }

  // Create new customer
  return await stripe.customers.create({
    email: email,
    metadata: {
      userId: userId
    }
  });
}

// Create checkout session
async function createCheckoutSession(customerId, plan, userId) {
  const priceId = PRICE_IDS[plan];
  
  if (!priceId) {
    throw new Error(`Invalid plan: ${plan}`);
  }

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    payment_method_types: ['card'],
    line_items: [
      {
        price: priceId,
        quantity: 1
      }
    ],
    mode: 'subscription',
    success_url: `${process.env.SUCCESS_URL}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: process.env.CANCEL_URL,
    metadata: {
      userId: userId,
      plan: plan
    },
    subscription_data: {
      metadata: {
        userId: userId,
        plan: plan
      }
    },
    allow_promotion_codes: true
  });

  return session;
}

// Create customer portal session
async function createPortalSession(customerId, returnUrl) {
  return await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: returnUrl
  });
}

// Get subscription details
async function getSubscription(subscriptionId) {
  return await stripe.subscriptions.retrieve(subscriptionId);
}

// Cancel subscription
async function cancelSubscription(subscriptionId, immediately = false) {
  if (immediately) {
    return await stripe.subscriptions.cancel(subscriptionId);
  }
  
  return await stripe.subscriptions.update(subscriptionId, {
    cancel_at_period_end: true
  });
}

// Pause subscription (using pause_collection)
async function pauseSubscription(subscriptionId) {
  return await stripe.subscriptions.update(subscriptionId, {
    pause_collection: {
      behavior: 'mark_uncollectible'
    }
  });
}

// Resume subscription
async function resumeSubscription(subscriptionId) {
  return await stripe.subscriptions.update(subscriptionId, {
    pause_collection: null,
    cancel_at_period_end: false
  });
}

// Verify webhook signature
function verifyWebhookSignature(payload, signature) {
  return stripe.webhooks.constructEvent(
    payload,
    signature,
    process.env.STRIPE_WEBHOOK_SECRET
  );
}

// Get checkout session
async function getCheckoutSession(sessionId) {
  return await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['subscription', 'customer']
  });
}

module.exports = {
  stripe,
  PRICE_IDS,
  getOrCreateCustomer,
  createCheckoutSession,
  createPortalSession,
  getSubscription,
  cancelSubscription,
  pauseSubscription,
  resumeSubscription,
  verifyWebhookSignature,
  getCheckoutSession
};
