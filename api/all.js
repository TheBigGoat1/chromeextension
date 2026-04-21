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
const checkoutSuccessPage = require('../handlers/checkout-success-page');
const profiles = require('../handlers/profiles');
const register = require('../handlers/register');
const syncLogin = require('../handlers/sync-login');
const extensionWebSession = require('../handlers/extension-web-session');
const testConnection = require('../handlers/test-connection');
const stripeWebhook = require('../handlers/webhooks/stripe');
const feedback = require('../handlers/feedback');
const myTrades = require('../handlers/my-trades');
const binanceHistory = require('../handlers/binance-history');
const billing = require('../handlers/billing');
const publicPricing = require('../handlers/pricing');
const saveTrade = require('../handlers/save-trade');
const syncHistory = require('../handlers/sync-history');
const saveSettings = require('../handlers/save-settings');

// Admin handlers
const clearExpired = require('../handlers/admin/clear-expired');
const createUser = require('../handlers/admin/create-user');
const deleteProfile = require('../handlers/admin/delete-profile');
const deleteUser = require('../handlers/admin/delete-user');
const disableUser = require('../handlers/admin/disable-user');
const overrideSubscription = require('../handlers/admin/override-subscription');
const seed = require('../handlers/admin/seed');
const setAdmin = require('../handlers/admin/set-admin');
const settings = require('../handlers/admin/settings');
const stats = require('../handlers/admin/stats');
const system = require('../handlers/admin/system');
const updateUser = require('../handlers/admin/update-user');
const userDetails = require('../handlers/admin/user-details');
const userTrades = require('../handlers/admin/user-trades');
const users = require('../handlers/admin/users');
const adminBinanceHistory = require('../handlers/admin/binance-history');
const pricing = require('../handlers/admin/pricing');
const subscriptionHistory = require('../handlers/admin/subscription-history');
const userHistory = require('../handlers/admin/user-history');
const leaderboard = require('../handlers/admin/leaderboard');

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
      case 'checkout-success-page':
        return checkoutSuccessPage(req, res);
      case 'profiles':
        return profiles(req, res);
      case 'register':
        return register(req, res);
      case 'sync-login':
        return syncLogin(req, res);
      case 'extension-web-session':
        return extensionWebSession(req, res);
      case 'test-connection':
        return testConnection(req, res);
      case 'webhooks/stripe':
        return stripeWebhook(req, res);
      case 'feedback':
        return feedback(req, res);
      case 'my-trades':
        return myTrades(req, res);
      case 'binance-history':
        return binanceHistory(req, res);
      case 'save-trade':
        return saveTrade(req, res);
      case 'sync-history':
        return syncHistory(req, res);
      case 'save-settings':
        return saveSettings(req, res);
      case 'billing':
        return billing(req, res);
      case 'pricing':
        return publicPricing(req, res);
      // Admin routes
      case 'admin/clear-expired':
        return clearExpired(req, res);
      case 'admin/create-user':
        return createUser(req, res);
      case 'admin/delete-user':
        return deleteUser(req, res);
      case 'admin/delete-profile':
        return deleteProfile(req, res);
      case 'admin/disable-user':
        return disableUser(req, res);
      case 'admin/override-subscription':
        return overrideSubscription(req, res);
      case 'admin/seed':
        return seed(req, res);
      case 'admin/set-admin':
        return setAdmin(req, res);
      case 'admin/settings':
        return settings(req, res);
      case 'admin/stats':
        return stats(req, res);
      case 'admin/system':
        return system(req, res);
      case 'admin/update-user':
        return updateUser(req, res);
      case 'admin/user-details':
        return userDetails(req, res);
      case 'admin/user-trades':
        return userTrades(req, res);
      case 'admin/binance-history':
        return adminBinanceHistory(req, res);
      case 'admin/pricing':
        return pricing(req, res);
      case 'admin/subscription-history':
        return subscriptionHistory(req, res);
      case 'admin/user-history':
        return userHistory(req, res);
      case 'admin/leaderboard':
        return leaderboard(req, res);
      case 'admin/users':
        return users(req, res);
      default:
        // API info endpoint
        return res.status(200).json({
          name: 'BTEP API',
          version: '2.0.0',
          status: 'running',
          endpoints: [
            'POST /api/create-checkout-session',
            'POST /api/create-portal-session',
            'POST /api/verify-subscription',
            'POST /api/cancel-subscription',
            'GET  /api/payment-success',
            'GET  /api/checkout-success-page',
            'POST /api/webhooks/stripe',
            'GET  /api/profiles',
            'POST /api/register',
            'POST /api/sync-login',
            'GET  /api/test-connection',
            'GET  /api/config',
            'GET  /api/my-trades',
            'GET|POST /api/feedback'
          ]
        });
    }
  } catch (error) {
    console.error('API Error:', error);
    return res.status(500).json({ error: error.message });
  }
}

module.exports = corsMiddleware(handler);
