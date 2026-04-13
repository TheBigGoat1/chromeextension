const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { db } = require('../lib/firebase');
const { decrypt } = require('../lib/encryption');
const crypto = require('crypto');

// Binance API endpoints per market type
const ENDPOINTS = {
  spot: {
    testnet: { base: 'https://testnet.binance.vision', trades: '/api/v3/myTrades', orders: '/api/v3/openOrders', allOrders: '/api/v3/allOrders', exchangeInfo: '/api/v3/exchangeInfo' },
    live: { base: 'https://api.binance.com', trades: '/api/v3/myTrades', orders: '/api/v3/openOrders', allOrders: '/api/v3/allOrders', exchangeInfo: '/api/v3/exchangeInfo' }
  },
  usdm: {
    testnet: { base: 'https://testnet.binancefuture.com', trades: '/fapi/v1/userTrades', orders: '/fapi/v1/openOrders', allOrders: '/fapi/v1/allOrders', positions: '/fapi/v2/positionRisk', exchangeInfo: '/fapi/v1/exchangeInfo' },
    live: { base: 'https://fapi.binance.com', trades: '/fapi/v1/userTrades', orders: '/fapi/v1/openOrders', allOrders: '/fapi/v1/allOrders', positions: '/fapi/v2/positionRisk', exchangeInfo: '/fapi/v1/exchangeInfo' }
  },
  coinm: {
    testnet: { base: 'https://testnet.binancefuture.com', trades: '/dapi/v1/userTrades', orders: '/dapi/v1/openOrders', allOrders: '/dapi/v1/allOrders', positions: '/dapi/v1/positionRisk', exchangeInfo: '/dapi/v1/exchangeInfo' },
    live: { base: 'https://dapi.binance.com', trades: '/dapi/v1/userTrades', orders: '/dapi/v1/openOrders', allOrders: '/dapi/v1/allOrders', positions: '/dapi/v1/positionRisk', exchangeInfo: '/dapi/v1/exchangeInfo' }
  }
};

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function signQuery(queryString, secretKey) {
  return crypto.createHmac('sha256', secretKey.trim()).update(queryString).digest('hex');
}

async function binanceRequest(baseUrl, path, apiKey, secretKey, params = {}) {
  // Get server time first
  const timeRes = await fetchWithTimeout(`${baseUrl}${path.includes('/fapi/') ? '/fapi/v1/time' : path.includes('/dapi/') ? '/dapi/v1/time' : '/api/v3/time'}`);
  if (!timeRes.ok) throw new Error('Cannot reach Binance server');
  const { serverTime } = await timeRes.json();

  // Build signed request
  const queryParams = { ...params, timestamp: serverTime, recvWindow: 10000 };
  const queryString = Object.entries(queryParams).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const signature = signQuery(queryString, secretKey);
  const url = `${baseUrl}${path}?${queryString}&signature=${signature}`;

  const res = await fetchWithTimeout(url, { headers: { 'X-MBX-APIKEY': apiKey.trim() } });
  const data = await res.json();

  if (!res.ok) {
    const code = data.code || 0;
    const msg = data.msg || 'Unknown error';
    
    // IP whitelist error
    if (code === -2015 || msg.includes('IP') || msg.includes('whitelist')) {
      throw new Error(`IP_WHITELIST_ERROR: Your server IP is not whitelisted. Please add the following IP to your Binance API whitelist: Check your Vercel deployment logs or use a service like checkip.amazonaws.com`);
    }
    if (code === -1021) throw new Error('Timestamp sync error. Please try again.');
    if (code === -2014 || code === -2008) throw new Error('Invalid API key or signature');
    throw new Error(`Binance error: ${msg} (${code})`);
  }

  return data;
}

/**
 * POST /api/binance-history
 * Body: { profileId, market: 'spot'|'usdm'|'coinm', action: 'trades'|'orders'|'positions'|'allOrders'|'symbols', symbol?: string, limit?: number }
 */
async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uid } = req.user;
  const { profileId, market, action, symbol, limit = 50 } = req.body || {};

  if (!profileId) return res.status(400).json({ error: 'Profile ID is required' });
  if (!['spot', 'usdm', 'coinm'].includes(market)) return res.status(400).json({ error: 'Invalid market type' });
  if (!['trades', 'orders', 'positions', 'allOrders', 'symbols'].includes(action)) return res.status(400).json({ error: 'Invalid action' });

  try {
    // Get profile to determine environment
    const profileDoc = await db.collection('users').doc(uid).collection('profiles').doc(profileId).get();
    if (!profileDoc.exists) return res.status(404).json({ error: 'Profile not found' });

    const profile = profileDoc.data();
    const env = profile.type === 'live' ? 'live' : 'testnet';
    const ep = ENDPOINTS[market]?.[env];
    if (!ep) return res.status(400).json({ error: 'Invalid market/environment combination' });

    // Symbols action - public endpoint, no auth needed
    if (action === 'symbols') {
      const url = `${ep.base}${ep.exchangeInfo}`;
      const res2 = await fetchWithTimeout(url);
      if (!res2.ok) {
        const errData = await res2.json().catch(() => ({}));
        throw new Error(errData.msg || 'Failed to fetch exchange info');
      }
      const info = await res2.json();
      // Return only TRADING symbols with relevant info
      const symbols = info.symbols
        .filter(s => s.status === 'TRADING')
        .map(s => ({ 
          symbol: s.symbol, 
          baseAsset: s.baseAsset, 
          quoteAsset: s.quoteAsset,
          contractType: s.contractType || null
        }));
      return res.status(200).json({ success: true, data: symbols, market, action, profileType: profile.type });
    }

    // For other actions, we need API keys
    const apiKey = decrypt(profile.apiKeyEncrypted);
    const secretKey = decrypt(profile.secretKeyEncrypted);

    if (!apiKey || !secretKey) {
      return res.status(400).json({ error: 'Profile has no API keys configured' });
    }

    let data;
    const params = { limit };

    if (action === 'trades') {
      if (!symbol && market !== 'spot') {
        // For futures, we need symbol - get all positions first then fetch trades for active ones
        return res.status(400).json({ error: 'Symbol is required for futures trade history. Select a symbol first.' });
      }
      if (symbol) params.symbol = symbol.toUpperCase();
      data = await binanceRequest(ep.base, ep.trades, apiKey, secretKey, params);
    } 
    else if (action === 'orders') {
      if (symbol) params.symbol = symbol.toUpperCase();
      data = await binanceRequest(ep.base, ep.orders, apiKey, secretKey, symbol ? params : { timestamp: Date.now(), recvWindow: 10000 });
    }
    else if (action === 'allOrders') {
      if (!symbol) return res.status(400).json({ error: 'Symbol is required for order history' });
      params.symbol = symbol.toUpperCase();
      data = await binanceRequest(ep.base, ep.allOrders, apiKey, secretKey, params);
    }
    else if (action === 'positions') {
      if (market === 'spot') return res.status(400).json({ error: 'Positions not available for spot market' });
      data = await binanceRequest(ep.base, ep.positions, apiKey, secretKey, {});
      // Filter to only show positions with non-zero amount
      data = data.filter(p => parseFloat(p.positionAmt || p.positionAmt) !== 0);
    }

    return res.status(200).json({ success: true, data, market, action, profileType: profile.type });

  } catch (error) {
    console.error('Binance history error:', error.message);
    
    // Check for IP whitelist error
    if (error.message.includes('IP_WHITELIST_ERROR')) {
      return res.status(200).json({ 
        success: false, 
        error: error.message,
        ipWhitelistRequired: true,
        instructions: 'To fix this, go to your Binance API settings and add the server IP to your API key whitelist. For Vercel deployments, you may need to whitelist multiple IPs or remove IP restriction temporarily for testing.'
      });
    }

    return res.status(200).json({ success: false, error: error.message });
  }
}

module.exports = corsMiddleware(authMiddleware(handler));
