const Stripe = require('stripe');

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const CANONICAL_PRODUCTION_HOST = 'binanceconnect.vercel.app';

/** Strip path/query from APP_URL / VERCEL_URL so checkout links are never under /admin-login etc. */
function normalizeHttpsOrigin(raw) {
  if (raw == null) return '';
  let s = String(raw).trim();
  if (!s) return '';
  try {
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    const u = new URL(s);
    if (u.protocol !== 'https:') return '';
    return u.origin;
  } catch {
    return '';
  }
}

/** Hostnames allowed for client-supplied Stripe return URLs (extension uses production URL even on preview). */
function getAllowedCheckoutHosts() {
  const hosts = new Set([CANONICAL_PRODUCTION_HOST]);
  try {
    hosts.add(new URL(hostedOrigin()).hostname);
  } catch (_) { /* hostedOrigin fallback is valid string */ }
  (process.env.CHECKOUT_RETURN_ALLOWED_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .forEach((h) => {
      const first = h.replace(/^https?:\/\//i, '').split('/')[0];
      if (first) hosts.add(first);
    });
  return hosts;
}

/**
 * Public site origin for Stripe return URLs only (no path).
 * Mis-set APP_URL like https://site/admin-login.html would otherwise produce broken success URLs.
 */
function hostedOrigin() {
  const fromEnv = normalizeHttpsOrigin(process.env.APP_URL);
  if (fromEnv) return fromEnv;
  const vercelRaw = (process.env.VERCEL_URL || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (vercelRaw) {
    const hostOnly = vercelRaw.split('/')[0];
    return `https://${hostOnly}`;
  }
  return `https://${CANONICAL_PRODUCTION_HOST}`;
}

function validateCheckoutSuccessUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (!url.includes('{CHECKOUT_SESSION_ID}')) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (!getAllowedCheckoutHosts().has(u.hostname)) return false;
    const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
    if (path !== '/payment-success.html' && path !== '/api/checkout-success-page') return false;
    if (/admin-login|\/admin\.html|\/login\.html/i.test(u.pathname + u.search)) return false;
    return true;
  } catch {
    return false;
  }
}

function validateCheckoutCancelUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (!getAllowedCheckoutHosts().has(u.hostname)) return false;
    const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
    if (path !== '/checkout-cancelled.html') return false;
    if (/admin-login|\/admin\.html/i.test(u.pathname + u.search)) return false;
    return true;
  } catch {
    return false;
  }
}

function validatePortalReturnUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (!getAllowedCheckoutHosts().has(u.hostname)) return false;
    const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
    return path === '/portal-return.html';
  } catch {
    return false;
  }
}

function defaultCheckoutSuccessUrl() {
  return `${hostedOrigin()}/api/checkout-success-page?session_id={CHECKOUT_SESSION_ID}`;
}

function defaultCheckoutCancelUrl() {
  return `${hostedOrigin()}/checkout-cancelled.html`;
}

function defaultPortalReturnUrl() {
  return `${hostedOrigin()}/portal-return.html`;
}

// Price IDs from environment – will be auto-created when empty
const PRICE_IDS = {
  pro: process.env.STRIPE_PRO_PRICE_ID || null,
  premium: process.env.STRIPE_PREMIUM_PRICE_ID || null
};

// Plan definitions used when auto-creating products in Stripe
const PLAN_DEFS = {
  pro:     { name: 'BTEP Pro',     amount: 2900, description: 'Pro – 1 live account' },
  premium: { name: 'BTEP Premium', amount: 7900, description: 'Premium – 5 live accounts' }
};

/**
 * Lazily ensure a Stripe Price ID exists for the given plan.
 * If STRIPE_<PLAN>_PRICE_ID is set in env, use it.
 * Otherwise create a Product + recurring Price and cache the ID.
 */
async function ensurePriceId(plan) {
  if (PRICE_IDS[plan]) return PRICE_IDS[plan];

  const def = PLAN_DEFS[plan];
  if (!def) throw new Error(`Unknown plan: ${plan}`);

  // Check if we already have a product with this name
  const products = await stripe.products.list({ limit: 100 });
  let product = products.data.find(p => p.name === def.name && p.active);
  if (!product) {
    product = await stripe.products.create({
      name: def.name,
      description: def.description
    });
    console.log(`Created Stripe product: ${product.id} (${def.name})`);
  }

  // Look for an existing active price matching amount + interval
  const prices = await stripe.prices.list({ product: product.id, active: true, limit: 10 });
  let price = prices.data.find(p => p.unit_amount === def.amount && p.recurring?.interval === 'month');
  if (!price) {
    price = await stripe.prices.create({
      product: product.id,
      unit_amount: def.amount,
      currency: 'usd',
      recurring: { interval: 'month' }
    });
    console.log(`Created Stripe price: ${price.id} ($${def.amount / 100}/mo)`);
  }

  PRICE_IDS[plan] = price.id;
  return price.id;
}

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
async function createCheckoutSession(customerId, plan, userId, overrides = {}) {
  const priceId = await ensurePriceId(plan);

  const sessionParams = {
    customer: customerId,
    payment_method_types: ['card'],
    line_items: [
      {
        price: priceId,
        quantity: 1
      }
    ],
    mode: 'subscription',
    // Only allow hosted payment-success / checkout-cancelled pages (never admin-login, etc.).
    success_url: (() => {
      const u = overrides.successUrl;
      if (u && validateCheckoutSuccessUrl(u)) return u;
      if (u) console.warn('[stripe] Ignoring invalid checkout success_url; using default');
      return defaultCheckoutSuccessUrl();
    })(),
    cancel_url: (() => {
      const u = overrides.cancelUrl;
      if (u && validateCheckoutCancelUrl(u)) return u;
      if (u) console.warn('[stripe] Ignoring invalid checkout cancel_url; using default');
      return defaultCheckoutCancelUrl();
    })(),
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
  };

  const session = await stripe.checkout.sessions.create(sessionParams);
  return session;
}

// Create customer portal session
async function createPortalSession(customerId, returnUrl) {
  const safeReturn = validatePortalReturnUrl(returnUrl) ? returnUrl : defaultPortalReturnUrl();
  if (returnUrl && safeReturn !== returnUrl) {
    console.warn('[stripe] Ignoring invalid portal return_url; using default');
  }
  return await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: safeReturn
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

// Get detailed subscription with expanded data
async function getSubscriptionDetails(subscriptionId) {
  return await stripe.subscriptions.retrieve(subscriptionId, {
    expand: ['default_payment_method', 'latest_invoice']
  });
}

// Get customer payment methods
async function getPaymentMethod(paymentMethodId) {
  if (!paymentMethodId) return null;
  return await stripe.paymentMethods.retrieve(paymentMethodId);
}

// Get customer invoices
async function getInvoices(customerId, limit = 10) {
  const invoices = await stripe.invoices.list({
    customer: customerId,
    limit: limit
  });
  return invoices.data;
}

module.exports = {
  stripe,
  PRICE_IDS,
  ensurePriceId,
  getOrCreateCustomer,
  hostedOrigin,
  defaultPortalReturnUrl,
  createCheckoutSession,
  createPortalSession,
  getSubscription,
  getSubscriptionDetails,
  getPaymentMethod,
  getInvoices,
  cancelSubscription,
  pauseSubscription,
  resumeSubscription,
  verifyWebhookSignature,
  getCheckoutSession
};
