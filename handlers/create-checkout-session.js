const corsMiddleware = require('../lib/cors');
const { getOrCreateCustomer, createCheckoutSession, hostedOrigin } = require('../lib/stripe');
const { createUser, getUserByEmail } = require('../lib/firebase');
const { verifyToken } = require('../lib/auth');

/** Chrome extension runtime ID (32 chars, a–p) for ?ext= on return pages. */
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

// Normalise plan aliases coming from different clients
function normalisePlan(raw) {
  if (!raw) return null;
  const p = raw.toLowerCase().replace(/_monthly$/, '');
  if (p === 'pro') return 'pro';
  if (p === 'premium' || p === 'super_pro') return 'premium';
  return null;
}

async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    // Try to get userId from auth token first, then from body
    let authUserId = null;
    let authEmail = null;
    try {
      const decoded = await verifyToken(req);
      if (decoded) {
        authUserId = decoded.uid;
        authEmail = decoded.email;
      }
    } catch (_) { /* optional auth */ }

    const { email: bodyEmail, plan: rawPlan, userId: bodyUserId } = req.body;
    const email = bodyEmail || authEmail;
    const plan = normalisePlan(rawPlan);
    const requestedUserId = bodyUserId || authUserId;

    if (!email || !plan) {
      return res.status(400).json({ error: 'Email and plan are required' });
    }

    if (!['pro', 'premium'].includes(plan)) {
      return res.status(400).json({ error: 'Invalid plan. Must be "pro" or "premium"' });
    }

    // Generate userId if not provided
    const finalUserId = requestedUserId || `user_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // Get or create user in Firebase
    let user = await getUserByEmail(email);
    if (!user) {
      await createUser(finalUserId, email);
      user = { id: finalUserId, email };
    }

    // Get or create Stripe customer
    const customer = await getOrCreateCustomer(email, user.id);

    // Return URLs are ALWAYS built here (never trust client body). That way Stripe
    // cannot be pointed at admin-login or arbitrary pages by a stale extension or proxy.
    const extId = sanitizeExtensionId(req.body.extensionId || req.body.ext);
    const origin = hostedOrigin();
    const successUrl = `${origin}/api/checkout-success-page?session_id={CHECKOUT_SESSION_ID}${extId ? `&ext=${encodeURIComponent(extId)}` : ''}`;
    const cancelUrl = `${origin}/checkout-cancelled.html${extId ? `?ext=${encodeURIComponent(extId)}` : ''}`;

    const session = await createCheckoutSession(customer.id, plan, user.id, {
      successUrl,
      cancelUrl
    });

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
