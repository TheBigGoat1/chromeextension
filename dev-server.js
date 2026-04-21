require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const express = require('express');
const path    = require('path');
const rawBodyMiddleware = require('raw-body');

const app = express();
const port = process.env.PORT || 3000;

// Handlers
const index = require('./handlers/index');
const checkout = require('./handlers/create-checkout-session');
const portal = require('./handlers/create-portal-session');
const verify = require('./handlers/verify-subscription');
const paymentSuccess = require('./handlers/payment-success');
const checkoutSuccessPage = require('./handlers/checkout-success-page');
const cancelSub = require('./handlers/cancel-subscription');
const webhook = require('./handlers/webhooks/stripe');
const register = require('./handlers/register');
const syncLogin = require('./handlers/sync-login');
const profiles = require('./handlers/profiles');
const testConnection = require('./handlers/test-connection');
const config = require('./handlers/config');
// Admin
const adminStats      = require('./handlers/admin/stats');
const adminUsers      = require('./handlers/admin/users');
const adminSetAdmin   = require('./handlers/admin/set-admin');
const adminOverride   = require('./handlers/admin/override-subscription');
const adminDisable    = require('./handlers/admin/disable-user');
const adminSystem     = require('./handlers/admin/system');
const adminClearExp   = require('./handlers/admin/clear-expired');
const adminSeed       = require('./handlers/admin/seed');
const adminCreateUser = require('./handlers/admin/create-user');
const adminDeleteUser = require('./handlers/admin/delete-user');
const adminUpdateUser = require('./handlers/admin/update-user');
const adminUserDetail = require('./handlers/admin/user-details');
const adminUserTrades = require('./handlers/admin/user-trades');
const adminSettings   = require('./handlers/admin/settings');
const adminDeleteProfile = require('./handlers/admin/delete-profile');
const adminPricing = require('./handlers/admin/pricing');
const adminSubHistory = require('./handlers/admin/subscription-history');
const adminUserHistory = require('./handlers/admin/user-history');
const adminLeaderboard = require('./handlers/admin/leaderboard');
const binanceHistory = require('./handlers/binance-history');
const adminBinanceHistory = require('./handlers/admin/binance-history');
const feedback = require('./handlers/feedback');
const billing = require('./handlers/billing');
const myTrades = require('./handlers/my-trades');
const syncHistory = require('./handlers/sync-history');
const saveTrade = require('./handlers/save-trade');

// Serve built web UI from public/
app.use(express.static(path.join(__dirname, 'public')));

// Webhook first (raw stream needed for Stripe signature verification)
app.post('/api/webhooks/stripe', express.raw({type: 'application/json'}), webhook);

// JSON parser for other routes
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));

// Routes
app.get('/api', index);
app.get('/api/config', config);
app.post('/api/create-checkout-session', checkout);
app.post('/api/create-portal-session', portal);
app.post('/api/verify-subscription', verify);
app.get('/api/payment-success', paymentSuccess);
app.get('/api/checkout-success-page', checkoutSuccessPage);
app.post('/api/cancel-subscription', cancelSub);
app.post('/api/register', register);
app.post('/api/sync-login', syncLogin);
app.get('/api/profiles', profiles);
app.post('/api/profiles', profiles);
app.patch('/api/profiles', profiles);
app.delete('/api/profiles', profiles);
app.post('/api/test-connection', testConnection);

// Admin routes
app.get('/api/admin/stats', adminStats);
app.get('/api/admin/users', adminUsers);
app.post('/api/admin/set-admin', adminSetAdmin);
app.post('/api/admin/override-subscription', adminOverride);
app.post('/api/admin/disable-user', adminDisable);
app.get('/api/admin/system', adminSystem);
app.post('/api/admin/clear-expired', adminClearExp);
app.post('/api/admin/seed', adminSeed);
app.post('/api/admin/create-user', adminCreateUser);
app.post('/api/admin/delete-user', adminDeleteUser);
app.post('/api/admin/update-user', adminUpdateUser);
app.get('/api/admin/user-details', adminUserDetail);
app.get('/api/admin/user-trades', adminUserTrades);
app.post('/api/admin/user-trades', adminUserTrades);
app.get('/api/admin/settings', adminSettings);
app.post('/api/admin/settings', adminSettings);
app.delete('/api/admin/delete-profile', adminDeleteProfile);
app.get('/api/admin/pricing', adminPricing);
app.post('/api/admin/pricing', adminPricing);
app.get('/api/admin/subscription-history', adminSubHistory);
app.get('/api/admin/user-history', adminUserHistory);
app.get('/api/admin/leaderboard', adminLeaderboard);

// Billing
app.get('/api/billing', billing);
app.post('/api/billing', billing);

// Trade History
app.get('/api/my-trades', myTrades);
app.post('/api/sync-history', syncHistory);
app.post('/api/save-trade', saveTrade);

// Binance History
app.post('/api/binance-history', binanceHistory);
app.post('/api/admin/binance-history', adminBinanceHistory);

// Feedback / Support
app.get('/api/feedback', feedback);
app.post('/api/feedback', feedback);

// Redirect root → login
app.get('/', (req, res) => res.redirect('/login.html'));

// 404 handler
app.use((req, res) => {
  // For HTML page requests fall back to index; for API return JSON
  if (req.accepts('html') && !req.path.startsWith('/api')) {
    return res.redirect('/login.html');
  }
  res.status(404).json({ error: 'Not found' });
});

// Error handler
app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

app.listen(port, () => {
  console.log(`✓ Local API running on http://localhost:${port}`);
  console.log(`✓ Test health: curl http://localhost:${port}/api`);
  console.log(`✓ No Vercel account required`);
});
