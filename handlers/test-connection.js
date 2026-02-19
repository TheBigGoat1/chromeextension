const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const crypto = require('crypto');

const ENDPOINTS = {
  testnet: 'https://testnet.binancefuture.com',
  live: 'https://fapi.binance.com'
};

/**
 * POST /api/test-connection
 * Body: { apiKey, secretKey, type: 'testnet'|'live' }
 * Tests the API key pair against Binance Futures account endpoint
 */
async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { apiKey, secretKey, type } = req.body || {};

  if (!apiKey || !secretKey) {
    return res.status(400).json({ error: 'API Key and Secret Key are required' });
  }

  if (!['testnet', 'live'].includes(type)) {
    return res.status(400).json({ error: 'Type must be "testnet" or "live"' });
  }

  const baseUrl = ENDPOINTS[type];

  try {
    // Step 1: Get server time for synchronization
    const timeRes = await fetch(`${baseUrl}/fapi/v1/time`);
    if (!timeRes.ok) {
      return res.status(502).json({ success: false, error: 'Cannot reach Binance API' });
    }
    const { serverTime } = await timeRes.json();

    // Step 2: Build signed request to /fapi/v2/account
    const timestamp = serverTime;
    const queryString = `timestamp=${timestamp}&recvWindow=10000`;
    const signature = crypto
      .createHmac('sha256', secretKey.trim())
      .update(queryString)
      .digest('hex');

    const accountRes = await fetch(`${baseUrl}/fapi/v2/account?${queryString}&signature=${signature}`, {
      headers: {
        'X-MBX-APIKEY': apiKey.trim()
      }
    });

    const data = await accountRes.json();

    if (!accountRes.ok) {
      // Binance error codes
      const code = data.code || 0;
      const msg = data.msg || 'Unknown error';
      
      if (code === -2015 || code === -2014) {
        return res.status(200).json({ success: false, error: 'Invalid API key or secret key' });
      }
      if (code === -1021) {
        return res.status(200).json({ success: false, error: 'Timestamp sync issue. Try again.' });
      }
      if (code === -2008) {
        return res.status(200).json({ success: false, error: 'Invalid API key. Check your key is correct.' });
      }
      
      return res.status(200).json({ success: false, error: `Binance error: ${msg} (${code})` });
    }

    // Success - extract balance info
    return res.status(200).json({
      success: true,
      balance: data.totalWalletBalance || '0',
      availableBalance: data.availableBalance || '0',
      totalUnrealizedProfit: data.totalUnrealizedProfit || '0'
    });

  } catch (error) {
    console.error('Test connection error:', error);
    return res.status(200).json({ success: false, error: 'Connection failed: ' + error.message });
  }
}

module.exports = corsMiddleware(authMiddleware(handler));
