/**
 * Consolidated API router for Vercel (single serverless function)
 * This routes all /api/* requests to the appropriate handlers
 */

const corsMiddleware = require('../lib/cors');

// Import all handlers
const config = require('./config');
const createCheckoutSession = require('./create-checkout-session');
const createPortalSession = require('./create-portal-session');
const verifySubscription = require('./verify-subscription');
const cancelSubscription = require('./cancel-subscription');
const paymentSuccess = require('./payment-success');
const profiles = require('./profiles');
const register = require('./register');
const syncLogin = require('./sync-login');
const testConnection = require('./test-connection');
const stripeWebhook = require('./webhooks/stripe');

// Admin handlers
const clearExpired = require('./admin/clear-expired');
const disableUser = require('./admin/disable-user');
const overrideSubscription = require('./admin/override-subscription');
const setAdmin = require('./admin/set-admin');
const stats = require('./admin/stats');
const system = require('./admin/system');
const users = require('./admin/users');

async function handler(req, res) {
  // Extract path from URL
  const path = req.url.replace('/api/', '').split('?')[0];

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
