/**
 * Consolidated API router for Vercel (single serverless function)
 * This routes all /api/* requests to the appropriate handlers
 */

const corsMiddleware = require('../lib/cors');

// Import all handlers (now in ../handlers/)
const config = require('../handlers/config');
const createCheckoutSession = require('../handlers/create-checkout-session');
const createPortalSession = require('../handlers/create-portal-session');
const verifySubscription = require('../handlers/verify-subscription');
const cancelSubscription = require('../handlers/cancel-subscription');
const paymentSuccess = require('../handlers/payment-success');
const profiles = require('../handlers/profiles');
const register = require('../handlers/register');
const syncLogin = require('../handlers/sync-login');
const testConnection = require('../handlers/test-connection');
const stripeWebhook = require('../handlers/webhooks/stripe');

// Admin handlers
const clearExpired = require('../handlers/admin/clear-expired');
const disableUser = require('../handlers/admin/disable-user');
const overrideSubscription = require('../handlers/admin/override-subscription');
const setAdmin = require('../handlers/admin/set-admin');
const stats = require('../handlers/admin/stats');
const system = require('../handlers/admin/system');
const users = require('../handlers/admin/users');

async function handler(req, res) {
  // Extract the original path from the URL
  // Vercel rewrites may pass the original URL or /api/all
  let url = req.url || '';
  // If Vercel passed the original path as a query param, use x-vercel-forwarded-for
  // Otherwise parse from the URL directly
  let path = url.replace(/^\/api\//, '').split('?')[0];

  // If the path is 'all' (rewrite destination), check for the original path
  // Vercel passes the original URL in the request
  if (path === 'all' || path === 'all/') {
    // Default to the info endpoint
    path = '';
  }

  // Route to appropriate handler
  try {
    switch (path) {
      case 'config':
        return config(req, res);
      case 'create-checkout-session':
        return createCheckoutSession(req, res);
      case 'create-portal-session':
        return createPortalSession(req, res);
      case 'verify-subscription':
        return verifySubscription(req, res);
      case 'cancel-subscription':
        return cancelSubscription(req, res);
      case 'payment-success':
        return paymentSuccess(req, res);
      case 'profiles':
        return profiles(req, res);
      case 'register':
        return register(req, res);
      case 'sync-login':
        return syncLogin(req, res);
      case 'test-connection':
        return testConnection(req, res);
      case 'webhooks/stripe':
        return stripeWebhook(req, res);
      // Admin routes
      case 'admin/clear-expired':
        return clearExpired(req, res);
      case 'admin/disable-user':
        return disableUser(req, res);
      case 'admin/override-subscription':
        return overrideSubscription(req, res);
      case 'admin/set-admin':
        return setAdmin(req, res);
      case 'admin/stats':
        return stats(req, res);
      case 'admin/system':
        return system(req, res);
      case 'admin/users':
        return users(req, res);
      default:
        // API info endpoint
        return res.status(200).json({
          name: 'BTEP API',
          version: '1.0.0',
          status: 'running',
          endpoints: [
            'POST /api/create-checkout-session',
            'POST /api/create-portal-session',
            'POST /api/verify-subscription',
            'POST /api/cancel-subscription',
            'GET  /api/payment-success',
            'POST /api/webhooks/stripe',
            'GET  /api/profiles',
            'POST /api/register',
            'POST /api/sync-login',
            'GET  /api/test-connection',
            'GET  /api/config'
          ]
        });
    }
  } catch (error) {
    console.error('API Error:', error);
    return res.status(500).json({ error: error.message });
  }
}

module.exports = corsMiddleware(handler);
