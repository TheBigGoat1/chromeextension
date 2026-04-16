/**
 * /api/admin/settings
 * GET  - Get admin settings (Stripe keys, Binance keys, mode, etc.)
 * POST - Update admin settings / Test connections
 *
 * Settings are stored in Firestore under the 'system_config' collection.
 * All secret keys are AES-256-GCM encrypted before storage.
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const { encrypt, decrypt, maskApiKey } = require('../../lib/encryption');
const admin = require('firebase-admin');
const crypto = require('crypto');
const https  = require('https');

// ── tiny helpers ──────────────────────────────────────────────────────────────

function httpsJson(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'GET', timeout: 10000, ...opts }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, data: body }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

/** Create HMAC-SHA256 signature for Binance */
function binanceSign(queryString, secretKey) {
  return crypto.createHmac('sha256', secretKey).update(queryString).digest('hex');
}

// ── handler router ────────────────────────────────────────────────────────────

async function handler(req, res) {
  switch (req.method) {
    case 'GET':
      return handleGet(req, res);
    case 'POST': {
      const action = req.body?.action;
      if (action === 'test-stripe')  return handleTestStripe(req, res);
      if (action === 'test-binance') return handleTestBinance(req, res);
      if (action === 'test-smtp')    return handleTestSmtp(req, res);
      return handlePost(req, res);     // default = save
    }
    default:
      return res.status(405).json({ error: 'Method not allowed' });
  }
}

// ── GET ───────────────────────────────────────────────────────────────────────

async function handleGet(req, res) {
  try {
    // Stripe doc
    const stripeDoc = await db.collection('system_config').doc('stripe').get();
    const stripe    = stripeDoc.exists ? stripeDoc.data() : {};

    // Binance doc
    const binanceDoc = await db.collection('system_config').doc('binance').get();
    const binance    = binanceDoc.exists ? binanceDoc.data() : {};

    // Branding doc
    const brandingDoc = await db.collection('system_config').doc('branding').get();
    const branding    = brandingDoc.exists ? brandingDoc.data() : {};

    // SMTP doc
    const smtpDoc = await db.collection('system_config').doc('smtp').get();
    const smtp    = smtpDoc.exists ? smtpDoc.data() : {};

    // Env-level Stripe mode
    const envKey  = process.env.STRIPE_SECRET_KEY || '';
    const envMode = envKey.startsWith('sk_test') ? 'test'
                  : envKey.startsWith('sk_live') ? 'live' : 'not_set';

    // Decrypt Stripe keys for masking
    const testSecretKey      = decrypt(stripe.testSecretKeyEncrypted)      || '';
    const testPublishableKey = decrypt(stripe.testPublishableKeyEncrypted) || '';
    const liveSecretKey      = decrypt(stripe.liveSecretKeyEncrypted)      || '';
    const livePublishableKey = decrypt(stripe.livePublishableKeyEncrypted) || '';

    // Decrypt Binance keys for masking
    const binanceTestApiKey    = decrypt(binance.testApiKeyEncrypted)    || '';
    const binanceTestSecretKey = decrypt(binance.testSecretKeyEncrypted) || '';
    const binanceLiveApiKey    = decrypt(binance.liveApiKeyEncrypted)    || '';
    const binanceLiveSecretKey = decrypt(binance.liveSecretKeyEncrypted) || '';

    // Decrypt SMTP credentials for masking
    const smtpUser = decrypt(smtp.userEncrypted) || smtp.user || '';
    const smtpPass = decrypt(smtp.passEncrypted) || '';

    res.status(200).json({
      // Stripe
      currentMode: stripe.activeMode || envMode,
      envMode,
      test: {
        hasSecretKey:       !!testSecretKey,
        hasPublishableKey:  !!testPublishableKey,
        secretKeyMasked:    maskApiKey(testSecretKey),
        publishableKeyMasked: maskApiKey(testPublishableKey),
        webhookSecret:      stripe.testWebhookSecret ? '••••••••' : '',
        proPriceId:         stripe.testProPriceId    || '',
        premiumPriceId:     stripe.testPremiumPriceId || ''
      },
      live: {
        hasSecretKey:       !!liveSecretKey,
        hasPublishableKey:  !!livePublishableKey,
        secretKeyMasked:    maskApiKey(liveSecretKey),
        publishableKeyMasked: maskApiKey(livePublishableKey),
        webhookSecret:      stripe.liveWebhookSecret ? '••••••••' : '',
        proPriceId:         stripe.liveProPriceId    || '',
        premiumPriceId:     stripe.livePremiumPriceId || ''
      },
      // Binance
      binance: {
        testApiKeyMasked:    maskApiKey(binanceTestApiKey),
        testSecretKeyMasked: maskApiKey(binanceTestSecretKey),
        liveApiKeyMasked:    maskApiKey(binanceLiveApiKey),
        liveSecretKeyMasked: maskApiKey(binanceLiveSecretKey),
        hasTestKeys: !!(binanceTestApiKey && binanceTestSecretKey),
        hasLiveKeys: !!(binanceLiveApiKey && binanceLiveSecretKey),
        marketType:  binance.marketType || 'USD_FUTURES'
      },
      // SMTP Email
      smtp: {
        enabled: smtp.enabled === true,
        host: smtp.host || '',
        port: smtp.port || 587,
        secure: smtp.secure === true,
        user: smtpUser,
        userMasked: maskApiKey(smtpUser),
        hasPassword: !!smtpPass,
        fromEmail: smtp.fromEmail || '',
        fromName: smtp.fromName || 'Support',
        adminEmail: smtp.adminEmail || ''
      },
      updatedAt: stripe.updatedAt?.toDate ? stripe.updatedAt.toDate().toISOString() : null,
      updatedBy: stripe.updatedBy || null,
      // Branding
      branding: {
        appName: branding.appName || '',
        supportEmail: branding.supportEmail || '',
        paymentProcessor: branding.paymentProcessor || 'stripe'
      }
    });
  } catch (err) {
    console.error('Get settings error:', err);
    res.status(500).json({ error: err.message });
  }
}

// ── TEST STRIPE ───────────────────────────────────────────────────────────────

async function handleTestStripe(req, res) {
  const { secretKey } = req.body || {};
  if (!secretKey) return res.status(400).json({ error: 'Secret key is required' });

  try {
    // Use Stripe's /v1/balance endpoint as a health-check
    const auth = Buffer.from(`${secretKey}:`).toString('base64');
    const result = await httpsJson('https://api.stripe.com/v1/balance', {
      headers: { Authorization: `Basic ${auth}` }
    });

    if (result.status === 200 && result.data?.object === 'balance') {
      const isTest = secretKey.startsWith('sk_test');
      return res.status(200).json({
        success: true,
        mode: isTest ? 'test' : 'live',
        message: `Stripe ${isTest ? 'test' : 'live'} key is valid. Balance accessible.`
      });
    }

    return res.status(400).json({
      success: false,
      message: result.data?.error?.message || 'Invalid Stripe key — could not access balance.'
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Connection failed: ' + err.message });
  }
}

// ── TEST BINANCE ──────────────────────────────────────────────────────────────

async function handleTestBinance(req, res) {
  const { apiKey, secretKey, isTestnet = true, marketType = 'USD_FUTURES' } = req.body || {};
  if (!apiKey || !secretKey) return res.status(400).json({ error: 'API Key and Secret Key are required' });

  try {
    // Pick the right base URL
    const baseUrls = {
      USD_FUTURES:  { test: 'https://testnet.binancefuture.com',  live: 'https://fapi.binance.com' },
      COIN_FUTURES: { test: 'https://testnet.binancefuture.com',  live: 'https://dapi.binance.com' },
      SPOT:         { test: 'https://testnet.binance.vision',     live: 'https://api.binance.com'  }
    };
    const urls = baseUrls[marketType] || baseUrls.USD_FUTURES;
    const baseUrl = isTestnet ? urls.test : urls.live;

    // 1) Ping — basic reachability
    const ping = await httpsJson(`${baseUrl}/fapi/v1/ping`).catch(() =>
      httpsJson(`${baseUrl}/api/v3/ping`)
    );

    // 2) Signed request — prove API key + secret work
    const timestamp = Date.now();
    const queryString = `timestamp=${timestamp}&recvWindow=10000`;
    const signature = binanceSign(queryString, secretKey);
    const accountPath = marketType === 'SPOT' ? '/api/v3/account' : '/fapi/v2/account';
    const accountUrl = `${baseUrl}${accountPath}?${queryString}&signature=${signature}`;

    const account = await httpsJson(accountUrl, {
      headers: { 'X-MBX-APIKEY': apiKey }
    });

    if (account.status === 200) {
      return res.status(200).json({
        success: true,
        message: `Binance ${isTestnet ? 'testnet' : 'live'} connection successful!`,
        details: {
          canTrade:    account.data.canTrade ?? true,
          totalAssets: account.data.totalWalletBalance || account.data.balances?.length || 0
        }
      });
    }

    // Binance returns error codes
    const errMsg = account.data?.msg || 'Invalid API credentials';
    const errCode = account.data?.code || account.status;
    return res.status(400).json({
      success: false,
      message: `Binance error (${errCode}): ${errMsg}`
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Connection failed: ' + err.message });
  }
}

// ── TEST SMTP ─────────────────────────────────────────────────────────────────

async function handleTestSmtp(req, res) {
  const { host, port, secure, user, pass, fromEmail } = req.body || {};
  
  if (!host || !user || !pass) {
    return res.status(400).json({ error: 'Host, user, and password are required' });
  }

  try {
    const nodemailer = require('nodemailer');
    
    const transporter = nodemailer.createTransport({
      host,
      port: parseInt(port) || 587,
      secure: secure === true,
      auth: { user, pass },
      tls: { rejectUnauthorized: false }
    });

    // Verify connection
    await transporter.verify();

    // Optionally send test email
    if (fromEmail) {
      await transporter.sendMail({
        from: `"SMTP Test" <${fromEmail}>`,
        to: user,
        subject: 'SMTP Test - Connection Successful',
        text: 'If you received this email, your SMTP configuration is working correctly!',
        html: '<h2>✅ SMTP Test Successful</h2><p>Your email configuration is working correctly.</p>'
      });
      return res.status(200).json({
        success: true,
        message: 'SMTP connection verified and test email sent!'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'SMTP connection verified successfully!'
    });
  } catch (err) {
    return res.status(400).json({
      success: false,
      message: 'SMTP connection failed: ' + err.message
    });
  }
}

// ── SAVE (POST) ───────────────────────────────────────────────────────────────

async function handlePost(req, res) {
  const body = req.body || {};

  try {
    // ── Stripe settings ─────────────────────────────────────────────────────
    const {
      activeMode,
      testSecretKey, testPublishableKey, testWebhookSecret, testProPriceId, testPremiumPriceId,
      liveSecretKey, livePublishableKey, liveWebhookSecret, liveProPriceId, livePremiumPriceId
    } = body;

    const stripeRef = db.collection('system_config').doc('stripe');
    const stripeUpdate = {
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: req.user.uid
    };

    if (activeMode) stripeUpdate.activeMode = activeMode;

    // Test keys
    if (testSecretKey)      stripeUpdate.testSecretKeyEncrypted      = encrypt(testSecretKey);
    if (testPublishableKey) stripeUpdate.testPublishableKeyEncrypted = encrypt(testPublishableKey);
    if (testWebhookSecret !== undefined) stripeUpdate.testWebhookSecret   = testWebhookSecret;
    if (testProPriceId !== undefined)    stripeUpdate.testProPriceId      = testProPriceId;
    if (testPremiumPriceId !== undefined) stripeUpdate.testPremiumPriceId = testPremiumPriceId;

    // Live keys
    if (liveSecretKey)      stripeUpdate.liveSecretKeyEncrypted      = encrypt(liveSecretKey);
    if (livePublishableKey) stripeUpdate.livePublishableKeyEncrypted = encrypt(livePublishableKey);
    if (liveWebhookSecret !== undefined) stripeUpdate.liveWebhookSecret   = liveWebhookSecret;
    if (liveProPriceId !== undefined)    stripeUpdate.liveProPriceId      = liveProPriceId;
    if (livePremiumPriceId !== undefined) stripeUpdate.livePremiumPriceId = livePremiumPriceId;

    await stripeRef.set(stripeUpdate, { merge: true });

    // ── Binance settings ────────────────────────────────────────────────────
    const {
      binanceTestApiKey, binanceTestSecretKey,
      binanceLiveApiKey, binanceLiveSecretKey,
      binanceMarketType
    } = body;

    const binanceRef = db.collection('system_config').doc('binance');
    const binanceUpdate = {
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: req.user.uid
    };

    if (binanceMarketType) binanceUpdate.marketType = binanceMarketType;
    if (binanceTestApiKey)    binanceUpdate.testApiKeyEncrypted    = encrypt(binanceTestApiKey);
    if (binanceTestSecretKey) binanceUpdate.testSecretKeyEncrypted = encrypt(binanceTestSecretKey);
    if (binanceLiveApiKey)    binanceUpdate.liveApiKeyEncrypted    = encrypt(binanceLiveApiKey);
    if (binanceLiveSecretKey) binanceUpdate.liveSecretKeyEncrypted = encrypt(binanceLiveSecretKey);

    // Only write binance doc if there's something to save
    const hasBinanceChanges = Object.keys(binanceUpdate).length > 2; // more than just timestamps
    if (hasBinanceChanges) {
      await binanceRef.set(binanceUpdate, { merge: true });
    }

    // ── Branding / misc settings ────────────────────────────────────────────
    const { appName, supportEmail, paymentProcessor } = body;
    if (appName || supportEmail || paymentProcessor) {
      const brandRef = db.collection('system_config').doc('branding');
      const brandUpdate = {
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid
      };
      if (appName) brandUpdate.appName = appName;
      if (supportEmail) brandUpdate.supportEmail = supportEmail;
      if (paymentProcessor) brandUpdate.paymentProcessor = paymentProcessor;
      await brandRef.set(brandUpdate, { merge: true });
    }

    // ── SMTP / Email settings ───────────────────────────────────────────────
    const {
      smtpEnabled, smtpHost, smtpPort, smtpSecure,
      smtpUser, smtpPass, smtpFromEmail, smtpFromName, smtpAdminEmail
    } = body;

    let hasSmtpChanges = false;
    if (smtpHost !== undefined || smtpUser !== undefined || smtpEnabled !== undefined) {
      const smtpRef = db.collection('system_config').doc('smtp');
      const smtpUpdate = {
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid
      };

      if (smtpEnabled !== undefined) smtpUpdate.enabled = smtpEnabled === true || smtpEnabled === 'true';
      if (smtpHost !== undefined) smtpUpdate.host = smtpHost;
      if (smtpPort !== undefined) smtpUpdate.port = parseInt(smtpPort) || 587;
      if (smtpSecure !== undefined) smtpUpdate.secure = smtpSecure === true || smtpSecure === 'true';
      if (smtpUser) smtpUpdate.userEncrypted = encrypt(smtpUser);
      if (smtpPass) smtpUpdate.passEncrypted = encrypt(smtpPass);
      if (smtpFromEmail !== undefined) smtpUpdate.fromEmail = smtpFromEmail;
      if (smtpFromName !== undefined) smtpUpdate.fromName = smtpFromName;
      if (smtpAdminEmail !== undefined) smtpUpdate.adminEmail = smtpAdminEmail;

      hasSmtpChanges = Object.keys(smtpUpdate).length > 2;
      if (hasSmtpChanges) {
        await smtpRef.set(smtpUpdate, { merge: true });
        // Clear email module cache so it picks up new settings
        try {
          const emailModule = require('../../lib/email');
          if (emailModule.clearCache) emailModule.clearCache();
        } catch (e) { /* ignore if module not loaded */ }
      }
    }

    // ── Audit log ───────────────────────────────────────────────────────────
    await db.collection('admin_logs').add({
      action: 'update_settings',
      sections: [
        Object.keys(stripeUpdate).length > 2 ? 'stripe' : null,
        hasBinanceChanges ? 'binance' : null,
        hasSmtpChanges ? 'smtp' : null
      ].filter(Boolean),
      performedBy: req.user.uid,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({
      success: true,
      message: 'Settings saved (encrypted). Environment variable changes require a server restart.'
    });
  } catch (err) {
    console.error('Save settings error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
