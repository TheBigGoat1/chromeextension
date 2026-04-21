/**
 * Binance API Module
 * Handles all REST API interactions with Binance
 * Follows Binance best practices for order execution
 */

const BinanceAPI = (function() {
  'use strict';

  // API Endpoints
  const ENDPOINTS = {
    // USD-M Futures
    TESTNET: {
      REST: 'https://testnet.binancefuture.com',
      WS: 'wss://stream.binancefuture.com'
    },
    LIVE: {
      REST: 'https://fapi.binance.com',
      WS: 'wss://fstream.binance.com'
    },
    // Spot
    SPOT_TESTNET: {
      REST: 'https://testnet.binance.vision',
      WS: 'wss://testnet.binance.vision'
    },
    SPOT_LIVE: {
      REST: 'https://api.binance.com',
      WS: 'wss://stream.binance.com:9443'
    },
    // COIN-M Futures
    COIN_TESTNET: {
      REST: 'https://testnet.binancefuture.com',
      WS: 'wss://dstream.binancefuture.com'
    },
    COIN_LIVE: {
      REST: 'https://dapi.binance.com',
      WS: 'wss://dstream.binance.com'
    }
  };

  // State
  let currentConfig = {
    apiKey: null,
    secretKey: null,
    isTestnet: true,
    marketType: 'USD_FUTURES'
  };

  let exchangeInfo = null;
  let symbolsCache = {};
  const pendingLimitProtectionJobs = new Map();
  
  // Time synchronization
  let timeOffset = 0;
  let lastTimeSync = 0;
  const TIME_SYNC_INTERVAL = 30000; // Sync every 30 seconds (was 60s - more frequent to avoid drift)

  // Error codes that indicate stale connection / timestamp issues
  const RETRIABLE_CODES = [
    -1021, // Timestamp for this request is outside of the recvWindow
    -1022, // Signature for this request is not valid
    -2015, // Invalid API-key, IP, or permissions for action
  ];

  /**
   * Force a fresh time sync (clears cached offset)
   */
  function forceTimeSync() {
    lastTimeSync = 0;
    timeOffset = 0;
  }

  /**
   * Configure the API client
   */
  function configure(config) {
    const prevIsTestnet = currentConfig.isTestnet;
    const prevMarketType = currentConfig.marketType;

    currentConfig = { 
      ...currentConfig, 
      ...config,
      // Trim API keys; allow explicit clear (empty string) when removing last profile
      apiKey: Object.prototype.hasOwnProperty.call(config, 'apiKey')
        ? (config.apiKey ? String(config.apiKey).trim() : null)
        : currentConfig.apiKey,
      secretKey: Object.prototype.hasOwnProperty.call(config, 'secretKey')
        ? (config.secretKey ? String(config.secretKey).trim() : null)
        : currentConfig.secretKey
    };

    // Reset time sync when endpoint changes (different server = different clock)
    if (currentConfig.isTestnet !== prevIsTestnet || currentConfig.marketType !== prevMarketType) {
      timeOffset = 0;
      lastTimeSync = 0;
      exchangeInfo = null;
      symbolsCache = {};
    }
  }

  /**
   * Get a copy of the current config (for save/restore)
   */
  function getConfig() {
    return { ...currentConfig };
  }

  /**
   * Get the appropriate base URL
   */
  function getBaseUrl() {
    const mt = currentConfig.marketType;
    const isTest = currentConfig.isTestnet;
    if (mt === 'SPOT') {
      return isTest ? ENDPOINTS.SPOT_TESTNET.REST : ENDPOINTS.SPOT_LIVE.REST;
    }
    if (mt === 'COIN_FUTURES') {
      return isTest ? ENDPOINTS.COIN_TESTNET.REST : ENDPOINTS.COIN_LIVE.REST;
    }
    // Default: USD-M Futures
    return isTest ? ENDPOINTS.TESTNET.REST : ENDPOINTS.LIVE.REST;
  }

  /**
   * Get WebSocket URL
   */
  function getWsUrl() {
    const mt = currentConfig.marketType;
    const isTest = currentConfig.isTestnet;
    if (mt === 'SPOT') {
      return isTest ? ENDPOINTS.SPOT_TESTNET.WS : ENDPOINTS.SPOT_LIVE.WS;
    }
    if (mt === 'COIN_FUTURES') {
      return isTest ? ENDPOINTS.COIN_TESTNET.WS : ENDPOINTS.COIN_LIVE.WS;
    }
    return isTest ? ENDPOINTS.TESTNET.WS : ENDPOINTS.LIVE.WS;
  }

  /**
   * Generate HMAC SHA256 signature
   */
  async function generateSignature(queryString) {
    const encoder = new TextEncoder();
    // Trim the secret key to remove any accidental whitespace
    const secretKey = (currentConfig.secretKey || '').trim();
    
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secretKey),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    
    const signature = await crypto.subtle.sign(
      'HMAC',
      key,
      encoder.encode(queryString)
    );
    
    return Array.from(new Uint8Array(signature))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  /**
   * Make a signed API request
   * Automatically retries once on timestamp/signature errors with fresh time sync
   */
  async function signedRequest(method, endpoint, params = {}, _isRetry = false) {
    const timestamp = await getSyncedTimestamp();
    
    // Build query string manually to ensure consistent ordering
    // Convert all values to strings explicitly
    const allParams = {
      ...params,
      timestamp: timestamp.toString(),
      recvWindow: '60000'
    };
    
    // Create query string for signature (without signature parameter)
    const queryString = Object.keys(allParams)
      .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(allParams[key])}`)
      .join('&');

    const signature = await generateSignature(queryString);
    const finalQueryString = `${queryString}&signature=${signature}`;

    const url = `${getBaseUrl()}${endpoint}?${finalQueryString}`;
    
    const options = {
      method,
      headers: {
        'X-MBX-APIKEY': currentConfig.apiKey,
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    };

    try {
      const response = await fetch(url, options);
      const data = await response.json();
      
      if (!response.ok) {
        const error = new BinanceError(data.code, data.msg);
        
        // Auto-retry on timestamp/signature errors (once)
        if (!_isRetry && RETRIABLE_CODES.includes(data.code)) {
          console.warn(`[BinanceAPI] Retriable error (${data.code}: ${data.msg}), forcing time re-sync and retrying...`);
          forceTimeSync();
          await syncServerTime();
          return signedRequest(method, endpoint, params, true);
        }
        
        throw error;
      }
      
      return data;
    } catch (error) {
      if (error instanceof BinanceError) {
        throw error;
      }
      throw new Error(`Network error: ${error.message}`);
    }
  }

  /**
   * Make a public API request (no signature)
   */
  async function publicRequest(endpoint, params = {}) {
    const queryParams = new URLSearchParams(params);
    const url = `${getBaseUrl()}${endpoint}?${queryParams.toString()}`;
    
    try {
      const response = await fetch(url);
      const data = await response.json();
      
      if (!response.ok) {
        throw new BinanceError(data.code, data.msg);
      }
      
      return data;
    } catch (error) {
      if (error instanceof BinanceError) {
        throw error;
      }
      throw new Error(`Network error: ${error.message}`);
    }
  }

  /**
   * Sync time with Binance server
   */
  async function syncServerTime() {
    try {
      const localTime = Date.now();
      const mt = currentConfig.marketType;
      let endpoint;
      if (mt === 'SPOT') {
        endpoint = '/api/v3/time';
      } else if (mt === 'COIN_FUTURES') {
        endpoint = '/dapi/v1/time';
      } else {
        endpoint = '/fapi/v1/time';
      }
      const response = await publicRequest(endpoint);
      const serverTime = response.serverTime;
      
      timeOffset = serverTime - localTime;
      lastTimeSync = localTime;
      
      console.log(`Time synced with Binance server. Offset: ${timeOffset}ms`);
      return timeOffset;
    } catch (error) {
      console.error('Failed to sync server time:', error);
      return 0;
    }
  }

  /**
   * Get synchronized timestamp
   */
  async function getSyncedTimestamp() {
    // Sync if never synced or sync interval passed
    if (lastTimeSync === 0 || Date.now() - lastTimeSync > TIME_SYNC_INTERVAL) {
      await syncServerTime();
    }
    
    return Date.now() + timeOffset;
  }

  /**
   * Custom Binance Error class
   */
  class BinanceError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
      this.name = 'BinanceError';
    }
  }

  /**
   * Test API connection
   * Adapts endpoints based on marketType: SPOT, COIN_FUTURES, or USD-M Futures (default)
   */
  async function testConnection() {
    const mt = currentConfig.marketType;
    const isSpot = mt === 'SPOT';
    const isCoin = mt === 'COIN_FUTURES';

    // Choose the correct endpoints for the active market type
    let pingEndpoint, timeEndpoint, accountEndpoint;
    if (isSpot) {
      pingEndpoint = '/api/v3/ping';
      timeEndpoint = '/api/v3/time';
      accountEndpoint = '/api/v3/account';
    } else if (isCoin) {
      pingEndpoint = '/dapi/v1/ping';
      timeEndpoint = '/dapi/v1/time';
      accountEndpoint = '/dapi/v1/account';
    } else {
      // USD-M Futures (default)
      pingEndpoint = '/fapi/v1/ping';
      timeEndpoint = '/fapi/v1/time';
      accountEndpoint = '/fapi/v2/account';
    }

    try {
      // Step 1: Ping to verify connectivity
      await publicRequest(pingEndpoint);

      // Step 2: Server time (also triggers time sync)
      await publicRequest(timeEndpoint);

      // Step 3: Account access (signed)
      const account = await signedRequest('GET', accountEndpoint);

      // Step 4: Get Binance account UID (only available from Spot /api/v3/account)
      // NOTE: Skip for testnet — Futures testnet keys don't work on Spot testnet endpoint
      let accountUid = null;
      if (currentConfig.isTestnet) {
        // Testnet keys are incompatible across Spot/Futures — skip UID fetch
        console.log('[BinanceAPI] Skipping UID fetch on testnet (not supported)');
      } else if (isSpot) {
        // Spot endpoint returns uid directly
        accountUid = account.uid != null ? String(account.uid) : null;
      } else {
        // For Futures, fetch uid from Spot endpoint separately
        try {
          const savedMt = currentConfig.marketType;
          currentConfig.marketType = 'SPOT';
          const spotAccount = await signedRequest('GET', '/api/v3/account');
          accountUid = spotAccount.uid != null ? String(spotAccount.uid) : null;
          currentConfig.marketType = savedMt;
        } catch (uidErr) {
          console.warn('[BinanceAPI] Could not fetch UID from Spot endpoint:', uidErr.message);
        }
      }

      if (isSpot) {
        const usdtBalance = account.balances?.find(b => b.asset === 'USDT');
        return {
          success: true,
          balance: usdtBalance?.free || '0',
          availableBalance: usdtBalance?.free || '0',
          accountUid
        };
      }

      return {
        success: true,
        balance: account.totalWalletBalance,
        availableBalance: account.availableBalance,
        accountUid
      };
    } catch (error) {
      return {
        success: false,
        error: error.message
      };
    }
  }

  /**
   * Get the Binance account UID for the currently configured API keys.
   * UID is only returned by the Spot endpoint GET /api/v3/account.
   */
  /**
   * Read account UID from the Spot REST API for the current isTestnet flag.
   * Used for duplicate detection: paper (Futures testnet) keys often share one
   * Spot testnet identity when Spot permission is enabled on the key.
   */
  async function fetchSpotAccountUid() {
    const savedMt = currentConfig.marketType;
    try {
      currentConfig.marketType = 'SPOT';
      const account = await signedRequest('GET', '/api/v3/account');
      return account.uid != null ? String(account.uid) : null;
    } catch (e) {
      console.warn('[BinanceAPI] fetchSpotAccountUid failed:', e.message);
      return null;
    } finally {
      currentConfig.marketType = savedMt;
    }
  }

  async function getAccountUid() {
    // Legacy path: live keys only (Futures + Spot live). Paper uses fetchSpotAccountUid.
    if (currentConfig.isTestnet) {
      console.log('[BinanceAPI] Skipping getAccountUid on testnet (use fetchSpotAccountUid for Spot testnet UID)');
      return null;
    }
    const savedMarketType = currentConfig.marketType;
    try {
      currentConfig.marketType = 'SPOT';
      const account = await signedRequest('GET', '/api/v3/account');
      return account.uid != null ? String(account.uid) : null;
    } catch (e) {
      console.warn('[BinanceAPI] getAccountUid failed:', e.message);
      return null;
    } finally {
      currentConfig.marketType = savedMarketType;
    }
  }

  /**
   * Get exchange information
   */
  async function getExchangeInfo() {
    if (exchangeInfo) {
      return exchangeInfo;
    }
    
    const mt = currentConfig.marketType;
    let endpoint;
    if (mt === 'SPOT') {
      endpoint = '/api/v3/exchangeInfo';
    } else if (mt === 'COIN_FUTURES') {
      endpoint = '/dapi/v1/exchangeInfo';
    } else {
      endpoint = '/fapi/v1/exchangeInfo';
    }
    
    exchangeInfo = await publicRequest(endpoint);
    
    // Cache symbol info
    exchangeInfo.symbols.forEach(symbol => {
      symbolsCache[symbol.symbol] = symbol;
    });
    
    return exchangeInfo;
  }

  /**
   * Search trading symbols by prefix/substring query.
   * Returns up to 10 TRADING symbols matching the query for the active market type.
   */
  async function searchSymbols(query) {
    if (!query || query.length < 1) return [];
    await getExchangeInfo();

    const q = query.toUpperCase();
    const prefixMatches = [];
    const containsMatches = [];

    for (const [sym, info] of Object.entries(symbolsCache)) {
      const status = info.contractStatus || info.status;
      if (status !== 'TRADING') continue;
      if (sym.startsWith(q)) {
        prefixMatches.push({ symbol: sym, baseAsset: info.baseAsset || '', quoteAsset: info.quoteAsset || '' });
      } else if (sym.includes(q)) {
        containsMatches.push({ symbol: sym, baseAsset: info.baseAsset || '', quoteAsset: info.quoteAsset || '' });
      }
    }

    // Prefix matches first, then contains, capped at 10
    return [...prefixMatches, ...containsMatches].slice(0, 10);
  }

  /**
   * Validate trading symbol
   */
  async function validateSymbol(symbol) {
    await getExchangeInfo();
    
    const symbolInfo = symbolsCache[symbol.toUpperCase()];
    
    if (!symbolInfo) {
      return { valid: false, error: 'Symbol not found' };
    }
    
    // COIN-M futures use 'contractStatus'; USD-M and Spot use 'status'
    const tradingStatus = symbolInfo.contractStatus || symbolInfo.status;
    if (tradingStatus !== 'TRADING') {
      return { valid: false, error: 'Symbol not currently trading' };
    }
    
    return {
      valid: true,
      info: symbolInfo,
      filters: parseFilters(symbolInfo.filters),
      maxLeverage: symbolInfo.maxLeverage || 125,
      pricePrecision: symbolInfo.pricePrecision || 8,
      quantityPrecision: symbolInfo.quantityPrecision || 8
    };
  }

  /**
   * Parse symbol filters
   */
  function parseFilters(filters) {
    const parsed = {};
    
    filters.forEach(filter => {
      switch (filter.filterType) {
        case 'PRICE_FILTER':
          parsed.price = {
            min: parseFloat(filter.minPrice),
            max: parseFloat(filter.maxPrice),
            tickSize: parseFloat(filter.tickSize)
          };
          break;
        case 'LOT_SIZE':
          parsed.lot = {
            min: parseFloat(filter.minQty),
            max: parseFloat(filter.maxQty),
            stepSize: parseFloat(filter.stepSize)
          };
          break;
        case 'MIN_NOTIONAL':
          parsed.minNotional = parseFloat(filter.notional || filter.minNotional);
          break;
        case 'NOTIONAL':
          parsed.minNotional = parseFloat(filter.minNotional);
          break;
        case 'MARKET_LOT_SIZE':
          parsed.marketLot = {
            min: parseFloat(filter.minQty),
            max: parseFloat(filter.maxQty),
            stepSize: parseFloat(filter.stepSize)
          };
          break;
        case 'PERCENT_PRICE':
          parsed.percentPrice = {
            multiplierUp: parseFloat(filter.multiplierUp),
            multiplierDown: parseFloat(filter.multiplierDown)
          };
          break;
      }
    });
    
    return parsed;
  }

  /**
   * Get current price for a symbol
   */
  async function getPrice(symbol) {
    const mt = currentConfig.marketType;
    let endpoint;
    if (mt === 'SPOT') {
      endpoint = '/api/v3/ticker/price';
    } else if (mt === 'COIN_FUTURES') {
      endpoint = '/dapi/v1/ticker/price';
    } else {
      endpoint = '/fapi/v1/ticker/price';
    }
    
    const data = await publicRequest(endpoint, { symbol: symbol.toUpperCase() });
    return { price: parseFloat(Array.isArray(data) ? data[0].price : data.price) };
  }

  /**
   * Get mark price for a futures symbol (better for position monitoring)
   */
  async function getMarkPrice(symbol) {
    const mt = currentConfig.marketType;
    let endpoint;
    
    if (mt === 'SPOT') {
      // Spot doesn't have mark price, fall back to ticker price
      const data = await publicRequest('/api/v3/ticker/price', { symbol: symbol.toUpperCase() });
      const price = parseFloat(Array.isArray(data) ? data[0].price : data.price);
      return { markPrice: price, price: price };
    } else if (mt === 'COIN_FUTURES') {
      endpoint = '/dapi/v1/premiumIndex';
    } else {
      endpoint = '/fapi/v1/premiumIndex';
    }
    
    const data = await publicRequest(endpoint, { symbol: symbol.toUpperCase() });
    // COIN-M /dapi/v1/premiumIndex returns an array even with symbol param
    const item = Array.isArray(data) ? data[0] : data;
    return {
      markPrice: parseFloat(item.markPrice),
      price: parseFloat(item.markPrice)
    };
  }

  /**
   * Set leverage for a symbol
   */
  async function setLeverage(symbol, leverage) {
    const mt = currentConfig.marketType;
    // Spot doesn't support leverage
    if (mt === 'SPOT') return { msg: 'Spot mode – leverage not applicable' };
    const endpoint = mt === 'COIN_FUTURES' ? '/dapi/v1/leverage' : '/fapi/v1/leverage';
    return signedRequest('POST', endpoint, {
      symbol: symbol.toUpperCase(),
      leverage: parseInt(leverage)
    });
  }

  /**
   * Set margin type (ISOLATED or CROSSED)
   * For ISOLATED: always disables Multi-Assets Mode first, then sets ISOLATED.
   * If error -4048 still fires, retries the disable + set once more.
   */
  async function setMarginType(symbol, marginType) {
    const mt = currentConfig.marketType;
    // Spot doesn't support margin type switching
    if (mt === 'SPOT') return { msg: 'Spot mode – margin type not applicable' };
    const endpoint = mt === 'COIN_FUTURES' ? '/dapi/v1/marginType' : '/fapi/v1/marginType';

    // Helper: disable Multi-Assets Mode (USD-M only)
    async function disableMultiAssets() {
      if (mt === 'COIN_FUTURES') return;
      try {
        await signedRequest('POST', '/fapi/v1/multiAssetsMargin', { multiAssetsMargin: false });
        console.log('[BinanceAPI] Multi-Assets Mode disabled');
      } catch (err) {
        // Already disabled / already in single-asset mode — safe to ignore
        // -4047: "No need to change asset mode"
        // -4171: "Adjusted asset mode is currently set and does not need to be adjusted repeatedly"
        // Also catch by message in case the code varies across Binance API versions
        const code = err.code || 0;
        const msg = (err.message || '').toLowerCase();
        if (code === -4047 || code === -4171 ||
            msg.includes('does not need to be adjusted') ||
            msg.includes('no need to change') ||
            msg.includes('currently set')) {
          console.log('[BinanceAPI] Multi-Assets Mode already disabled — continuing');
          return;
        }
        throw err;
      }
    }

    // If switching to ISOLATED, disable Multi-Assets Mode first
    if (marginType === 'ISOLATED') {
      await disableMultiAssets();
    }

    try {
      return await signedRequest('POST', endpoint, {
        symbol: symbol.toUpperCase(),
        marginType: marginType
      });
    } catch (error) {
      // -4046: margin type is already set to the requested value
      if (error.code === -4046) {
        return { msg: 'Margin type already set' };
      }
      // -4048: Multi-Assets mode still active – retry once: disable → set ISOLATED
      if (error.code === -4048 && marginType === 'ISOLATED') {
        console.warn('[BinanceAPI] Multi-Assets still active after first disable attempt – retrying...');
        await disableMultiAssets();
        try {
          return await signedRequest('POST', endpoint, {
            symbol: symbol.toUpperCase(),
            marginType: 'ISOLATED'
          });
        } catch (retryErr) {
          if (retryErr.code === -4046) {
            return { msg: 'Margin type already set' };
          }
          throw retryErr;
        }
      }
      throw error;
    }
  }

  /**
   * Set position mode (Hedge or One-Way)
   */
  async function setPositionMode(hedgeMode) {
    const mt = currentConfig.marketType;
    // Spot doesn't support position modes
    if (mt === 'SPOT') return { msg: 'Spot mode – position mode not applicable', success: true };
    const endpoint = mt === 'COIN_FUTURES' ? '/dapi/v1/positionSide/dual' : '/fapi/v1/positionSide/dual';
    try {
      const result = await signedRequest('POST', endpoint, {
        dualSidePosition: hedgeMode ? 'true' : 'false'
      });
      return { msg: 'Position mode updated successfully', success: true, result };
    } catch (error) {
      // Error -4059: Position mode is already set to desired value (OK)
      if (error.code === -4059) {
        return { msg: 'Position mode already set', success: true, skipped: true };
      }
      
      // Error -4067: Cannot change position mode with open orders (OK - continue with current mode)
      if (error.code === -4067) {
        console.warn('⚠️ Cannot change position mode: You have open orders. Using current position mode.');
        return { 
          msg: 'Cannot change position mode while you have open orders. Trade will use current mode.', 
          success: true, 
          skipped: true,
          warning: 'Cancel all open orders if you need to switch between One-Way and Hedge mode'
        };
      }
      
      // Other errors should still be thrown
      throw error;
    }
  }

  /**
   * Get current position mode
   * Returns true if Hedge Mode (dualSidePosition), false if One-Way Mode
   */
  async function getCurrentPositionMode() {
    const mt = currentConfig.marketType;
    // Spot doesn't support position modes
    if (mt === 'SPOT') return { hedgeMode: false, msg: 'Spot mode – position mode not applicable' };
    
    const endpoint = mt === 'COIN_FUTURES' ? '/dapi/v1/positionSide/dual' : '/fapi/v1/positionSide/dual';
    try {
      const result = await signedRequest('GET', endpoint, {});
      // Result format: { dualSidePosition: true/false }
      const hedgeMode = result.dualSidePosition === true || result.dualSidePosition === 'true';
      return { 
        hedgeMode, 
        msg: hedgeMode ? 'Hedge Mode enabled' : 'One-Way Mode enabled',
        raw: result
      };
    } catch (error) {
      console.error('❌ Error getting position mode:', error);
      // If we can't get current mode, assume One-Way mode (safer default)
      return { hedgeMode: false, msg: 'Could not determine position mode, assuming One-Way', error };
    }
  }

  /**
   * Ensure position mode is set correctly (check first, then change if needed)
   * This avoids error -4067 by only changing mode when necessary
   */
  async function ensurePositionMode(desiredHedgeMode) {
    const mt = currentConfig.marketType;
    // Spot doesn't support position modes
    if (mt === 'SPOT') return { msg: 'Spot mode – position mode not applicable', success: true };
    
    // Check current mode first
    const currentMode = await getCurrentPositionMode();
    
    // If already in desired mode, skip the change
    if (currentMode.hedgeMode === desiredHedgeMode) {
      console.log(`✅ Position mode already correct: ${desiredHedgeMode ? 'Hedge' : 'One-Way'} Mode`);
      return { msg: `Position mode already set to ${desiredHedgeMode ? 'Hedge' : 'One-Way'} Mode`, success: true, skipped: true };
    }
    
    // Need to change mode
    console.log(`🔄 Changing position mode from ${currentMode.hedgeMode ? 'Hedge' : 'One-Way'} to ${desiredHedgeMode ? 'Hedge' : 'One-Way'}`);
    return await setPositionMode(desiredHedgeMode);
  }

  /**
   * Get the correct order endpoint based on market type
   */
  function getOrderEndpoint() {
    const mt = currentConfig.marketType;
    if (mt === 'COIN_FUTURES') return '/dapi/v1/order';
    if (mt === 'SPOT') return '/api/v3/order';
    return '/fapi/v1/order'; // USD_FUTURES default
  }

  function getOpenOrdersEndpoint() {
    const mt = currentConfig.marketType;
    if (mt === 'COIN_FUTURES') return '/dapi/v1/openOrders';
    if (mt === 'SPOT') return '/api/v3/openOrders';
    return '/fapi/v1/openOrders';
  }

  function getBulkCancelOrdersEndpoint() {
    const mt = currentConfig.marketType;
    if (mt === 'COIN_FUTURES') return '/dapi/v1/allOpenOrders';
    if (mt === 'SPOT') return '/api/v3/openOrders';
    return '/fapi/v1/allOpenOrders';
  }

  /**
   * Calculate quantity from notional value
   * Uses Math.ceil to ensure the resulting notional meets Binance's minimum
   */
  function calculateQuantity(notional, price, filters, symbolInfo = null) {
    // ✅ VALIDATE INPUTS
    const notionalNum = parseFloat(notional);
    const priceNum = parseFloat(price);
    
    console.log('📊 calculateQuantity inputs:', {
      notional,
      notionalType: typeof notional,
      notionalNum,
      price,
      priceType: typeof price,
      priceNum,
      isValid: !isNaN(notionalNum) && !isNaN(priceNum) && notionalNum > 0 && priceNum > 0
    });
    
    if (!notionalNum || isNaN(notionalNum) || notionalNum <= 0) {
      throw new Error(`Invalid notional value: ${notional} (parsed as ${notionalNum})`);
    }
    
    if (!priceNum || isNaN(priceNum) || priceNum <= 0) {
      throw new Error(`Invalid price value: ${price} (parsed as ${priceNum})`);
    }
    
    const isCoinFutures = currentConfig.marketType === 'COIN_FUTURES';
    const contractSize = symbolInfo && symbolInfo.contractSize ? parseFloat(symbolInfo.contractSize) : 0;

    let quantity;
    if (isCoinFutures && contractSize > 0) {
      // COIN-M quantity is contracts, where each contract has a fixed USD notional (e.g., 10 USD).
      quantity = notionalNum / contractSize;
      console.log(`📊 Initial COIN-M quantity: ${notionalNum} / contractSize(${contractSize}) = ${quantity}`);
    } else {
      quantity = notionalNum / priceNum;
      console.log(`📊 Initial quantity: ${notionalNum} / ${priceNum} = ${quantity}`);
    }
    
    // Round UP to step size so final notional stays >= requested notional
    if (filters && filters.lot) {
      const stepSize = filters.lot.stepSize;
      quantity = Math.ceil(quantity / stepSize) * stepSize;
      // Fix floating point: round to step-size precision
      const precision = Math.max(0, Math.ceil(-Math.log10(stepSize)));
      quantity = parseFloat(quantity.toFixed(precision));
      console.log(`📊 Rounded quantity (stepSize ${stepSize}): ${quantity}`);
    }
    
    if (isNaN(quantity) || quantity <= 0) {
      throw new Error(`Calculated quantity is invalid: ${quantity}`);
    }
    
    return quantity;
  }

  /**
   * Get precision from tick size
   */
  function getPrecisionFromTickSize(tickSize) {
    return Math.max(0, Math.ceil(-Math.log10(tickSize)));
  }

  /**
   * Helper function to extract numeric value from input data
   * Input can be: number, { type: 'percentage', value: number }, or { type: 'price', value: number }
   */
  function extractValue(input) {
    if (typeof input === 'number') {
      return input;
    }
    if (input && typeof input === 'object' && input.value !== undefined) {
      return parseFloat(input.value) || 0;
    }
    return parseFloat(input) || 0;
  }

  /**
   * Round quantity to step size (rounds UP to ensure minimum notional is met)
   * Uses epsilon tolerance to avoid IEEE 754 issues (e.g. 0.28/0.01 = 28.000000000000004)
   */
  function roundToStepSize(quantity, filters) {
    if (filters && filters.lot) {
      const stepSize = filters.lot.stepSize;
      const precision = Math.max(0, Math.ceil(-Math.log10(stepSize)));
      return parseFloat((Math.ceil(quantity / stepSize - 1e-9) * stepSize).toFixed(precision));
    }
    return quantity;
  }

  /**
   * Round quantity DOWN to step size (for protective orders: SL, TP, trailing stop)
   * Never exceeds the input quantity — prevents closing more than position size
   */
  function roundFloorToStepSize(quantity, filters) {
    if (filters && filters.lot) {
      const stepSize = filters.lot.stepSize;
      const precision = Math.max(0, Math.ceil(-Math.log10(stepSize)));
      return parseFloat((Math.floor(quantity / stepSize + 1e-9) * stepSize).toFixed(precision));
    }
    return quantity;
  }

  /**
   * Round price to tick size
   */
  function roundToTickSize(price, filters) {
    if (filters && filters.price) {
      const tickSize = filters.price.tickSize;
      const precision = getPrecisionFromTickSize(tickSize);
      return Math.round(price / tickSize) * tickSize;
    }
    return price;
  }

  /**
   * Place a market order
   */
  async function placeMarketOrder(params) {
    const {
      symbol,
      side,
      notional,
      leverage,
      marginType,
      hedgeMode,
      reduceOnly = false
    } = params;

    // Validate symbol
    const validation = await validateSymbol(symbol);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    // Get current price
    const priceData = await getPrice(symbol);
    const price = priceData.price;
    
    console.log('📊 placeMarketOrder - Price fetch:', {
      symbol,
      priceData,
      price,
      notional,
      side
    });

    // Position mode should be set via UI toggle, not during trades
    // This avoids error -4067 when limit orders are open

    // Set leverage
    await setLeverage(symbol, leverage);

    // Set margin type
    await setMarginType(symbol, marginType);

    // Calculate quantity
    const quantity = calculateQuantity(notional, price, validation.filters, validation.info);

    // Build order params
    const orderParams = {
      symbol: symbol.toUpperCase(),
      side: side,
      type: 'MARKET',
      quantity: quantity.toFixed(validation.quantityPrecision || 8)
    };

    const isSpot = currentConfig.marketType === 'SPOT';

    // Spot orders do not accept futures-only params like positionSide/reduceOnly.
    if (!isSpot && hedgeMode) {
      orderParams.positionSide = side === 'BUY' ? 'LONG' : 'SHORT';
    }

    if (!isSpot && reduceOnly) {
      orderParams.reduceOnly = 'true';
    }

    // Place order
    const order = await signedRequest('POST', getOrderEndpoint(), orderParams);
    
    console.log('📋 MARKET order response:', {
      orderId: order.orderId,
      status: order.status,
      avgPrice: order.avgPrice,
      executedQty: order.executedQty,
      cumQuote: order.cumQuote,
      cummulativeQuoteQty: order.cummulativeQuoteQty,
      fillsCount: order.fills?.length
    });
    
    // If order status is NEW, wait and query for fill details
    let finalOrder = order;
    if (order.status === 'NEW' || order.avgPrice === '0.00' || parseFloat(order.avgPrice) === 0) {
      console.log('⏳ Order status NEW or avgPrice 0, querying for fill details...');
      
      // Wait a moment for fill
      await new Promise(resolve => setTimeout(resolve, 500));
      
      // Query order to get actual fill price
      try {
        finalOrder = await signedRequest('GET', getOrderEndpoint(), {
          symbol: symbol.toUpperCase(),
          orderId: order.orderId
        });
        
        console.log('📋 Order query result:', {
          orderId: finalOrder.orderId,
          status: finalOrder.status,
          avgPrice: finalOrder.avgPrice,
          executedQty: finalOrder.executedQty,
          cumQuote: finalOrder.cumQuote
        });
      } catch (error) {
        console.error('⚠️ Failed to query order:', error.message);
        finalOrder = order; // Fall back to original
      }
    }
    
    // For MARKET orders, avgPrice may be 0 in initial response
    // Use cumQuote / executedQty for actual avg price, or fall back to current price
    let avgPrice = parseFloat(finalOrder.avgPrice);
    let executedQty = parseFloat(finalOrder.executedQty);
    
    // Calculate average price from cumulative quote if avgPrice is 0
    if ((!avgPrice || avgPrice === 0) && executedQty > 0) {
      if (finalOrder.cumQuote) {
        // USD-M: avgPrice = cumQuote / executedQty
        avgPrice = parseFloat(finalOrder.cumQuote) / executedQty;
        console.log('✅ Calculated avgPrice from cumQuote:', avgPrice);
      } else if (finalOrder.cummulativeQuoteQty) {
        // SPOT: uses cummulativeQuoteQty (double 'm'), not cumQuote
        avgPrice = parseFloat(finalOrder.cummulativeQuoteQty) / executedQty;
        console.log('✅ Calculated avgPrice from cummulativeQuoteQty (SPOT):', avgPrice);
      } else if (finalOrder.cumBase && currentConfig.marketType === 'COIN_FUTURES') {
        // COIN-M: avgPrice = (contractSize * executedQty) / cumBase
        const contractSize = validation.info && validation.info.contractSize ? parseFloat(validation.info.contractSize) : 100;
        avgPrice = (contractSize * executedQty) / parseFloat(finalOrder.cumBase);
        console.log('✅ Calculated avgPrice from cumBase (COIN-M):', avgPrice);
      } else if (finalOrder.fills && finalOrder.fills.length > 0) {
        // SPOT fallback: calculate from fills array
        let totalQty = 0, totalValue = 0;
        for (const fill of finalOrder.fills) {
          const fillQty = parseFloat(fill.qty);
          const fillPrice = parseFloat(fill.price);
          totalQty += fillQty;
          totalValue += fillQty * fillPrice;
        }
        if (totalQty > 0) {
          avgPrice = totalValue / totalQty;
          console.log('✅ Calculated avgPrice from fills array:', avgPrice);
        }
      }
    }
    
    // If still no valid price, use the current market price we fetched earlier
    if (!avgPrice || avgPrice === 0) {
      avgPrice = price;
      console.log('⚠️ Using market price as fallback:', avgPrice);
    }
    
    // If executedQty is 0, use origQty (for immediate fills this should match)
    if (!executedQty || executedQty === 0) {
      executedQty = parseFloat(finalOrder.origQty) || quantity;
    }
    
    console.log('💰 Final entry price for calculations:', avgPrice);
    
    return {
      orderId: finalOrder.orderId,
      symbol: finalOrder.symbol,
      side: finalOrder.side,
      type: finalOrder.type,
      quantity: finalOrder.origQty,
      price: avgPrice,
      status: finalOrder.status,
      executedQty: executedQty,
      cumQuote: finalOrder.cumQuote,
      origQty: finalOrder.origQty
    };
  }

  /**
   * Place a limit order
   */
  async function placeLimitOrder(params) {
    const {
      symbol,
      side,
      notional,
      limitPrice,
      leverage,
      marginType,
      hedgeMode,
      timeInForce = 'GTC',
      reduceOnly = false
    } = params;

    // Validate symbol
    const validation = await validateSymbol(symbol);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    // Validate limit price
    if (!limitPrice || limitPrice <= 0) {
      throw new Error('Limit price is required and must be greater than 0');
    }

    // Position mode should be set via UI toggle, not during trades
    // This avoids error -4067 when limit orders are open

    // Set leverage
    await setLeverage(symbol, leverage);

    // Set margin type
    await setMarginType(symbol, marginType);

    // Round limit price to tick size
    const roundedPrice = roundToTickSize(limitPrice, validation.filters);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);

    // Calculate quantity from notional and limit price
    const quantity = calculateQuantity(notional, limitPrice, validation.filters, validation.info);
    const roundedQuantity = roundToStepSize(quantity, validation.filters);

    // Build order params
    const orderParams = {
      symbol: symbol.toUpperCase(),
      side: side,
      type: 'LIMIT',
      timeInForce: timeInForce,
      quantity: roundedQuantity.toString(),
      price: roundedPrice.toFixed(pricePrecision)
    };

    const isSpot = currentConfig.marketType === 'SPOT';

    // Spot orders do not accept futures-only params like positionSide/reduceOnly.
    if (!isSpot && hedgeMode) {
      orderParams.positionSide = side === 'BUY' ? 'LONG' : 'SHORT';
    }

    if (!isSpot && reduceOnly) {
      orderParams.reduceOnly = 'true';
    }

    console.log('📝 Placing LIMIT order:', {
      symbol: orderParams.symbol,
      side: orderParams.side,
      price: orderParams.price,
      quantity: orderParams.quantity,
      timeInForce: orderParams.timeInForce,
      positionSide: orderParams.positionSide
    });

    // Place order
    const order = await signedRequest('POST', getOrderEndpoint(), orderParams);
    
    console.log('✅ LIMIT order placed:', {
      orderId: order.orderId,
      status: order.status,
      price: order.price
    });

    return {
      orderId: order.orderId,
      symbol: order.symbol,
      side: order.side,
      type: order.type,
      status: order.status,
      price: roundedPrice,
      origQty: order.origQty,
      executedQty: order.executedQty || '0',
      timeInForce: order.timeInForce
    };
  }

  /**
   * Wait for a LIMIT order to fill so protective orders can be placed from actual fill data.
   */
  async function waitForLimitOrderFill(symbol, orderId, fallbackPrice, timeoutMs = 2500, pollMs = 250) {
    const deadline = Date.now() + timeoutMs;
    let lastOrder = null;

    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, pollMs));

      try {
        const order = await signedRequest('GET', getOrderEndpoint(), {
          symbol: symbol.toUpperCase(),
          orderId
        });

        lastOrder = order;

        if (order.status === 'FILLED') {
          const executedQty = parseFloat(order.executedQty) || 0;
          let entryPrice = parseFloat(order.avgPrice);

          if ((!entryPrice || entryPrice === 0) && order.cumQuote && executedQty > 0) {
            entryPrice = parseFloat(order.cumQuote) / executedQty;
          }

          if (!entryPrice || entryPrice === 0) {
            entryPrice = parseFloat(order.price) || fallbackPrice;
          }

          return {
            filled: true,
            order,
            entryPrice,
            executedQty: executedQty || parseFloat(order.origQty) || 0
          };
        }

        if (order.status === 'CANCELED' || order.status === 'EXPIRED' || order.status === 'REJECTED') {
          break;
        }
      } catch (error) {
        console.warn('⚠️ Failed to poll LIMIT order status:', error.message);
      }
    }

    return {
      filled: false,
      order: lastOrder
    };
  }

  /**
   * Place a stop loss order using Algo Order API
   */
  async function placeStopLoss(params) {
    const {
      symbol,
      side,
      quantity,
      stopPrice,
      workingType = 'CONTRACT_PRICE',
      hedgeMode,
      positionSide
    } = params;

    const validation = await validateSymbol(symbol);
    const roundedStopPrice = roundToTickSize(stopPrice, validation.filters);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    let roundedQuantity = roundFloorToStepSize(quantity, validation.filters);

    const isCoinFutures = currentConfig.marketType === 'COIN_FUTURES';

    // COIN-M uses integer contract counts — ensure at least 1 contract
    if (isCoinFutures && roundedQuantity < 1) {
      roundedQuantity = 1;
    }

    const orderParams = isCoinFutures
      ? {
          symbol: symbol.toUpperCase(),
          side,
          type: 'STOP_MARKET',
          stopPrice: roundedStopPrice.toFixed(pricePrecision),
          workingType,
          quantity: roundedQuantity.toString()
        }
      : {
          algoType: 'CONDITIONAL',
          symbol: symbol.toUpperCase(),
          side,
          type: 'STOP_MARKET',
          triggerPrice: roundedStopPrice.toFixed(pricePrecision),
          workingType,
          timeInForce: 'GTC',
          quantity: roundedQuantity.toString()
        };

    // For hedge mode, specify positionSide, otherwise use BOTH for one-way mode
    if (hedgeMode && positionSide) {
      orderParams.positionSide = positionSide;
    } else {
      orderParams.positionSide = 'BOTH';
      orderParams.reduceOnly = 'true';  // Prevent opening opposite position in one-way mode
    }

    if (isCoinFutures) {
      const order = await signedRequest('POST', getOrderEndpoint(), orderParams);
      return { ...order, algoId: order.orderId };
    }

    return signedRequest('POST', '/fapi/v1/algoOrder', orderParams);
  }

  async function getReferencePrice(symbol) {
    try {
      if (typeof getMarkPrice === 'function') {
        const mark = await getMarkPrice(symbol);
        const value = parseFloat(mark?.markPrice);
        if (value > 0) return value;
      }
    } catch (e) {
      console.warn('[SL Retry] getMarkPrice failed:', e.message);
    }

    const ticker = await getPrice(symbol);
    const fallback = parseFloat(ticker?.price);
    if (!fallback || fallback <= 0) {
      throw new Error('Unable to fetch a valid reference price for stop loss fallback');
    }
    return fallback;
  }

  function adjustStopPriceForMarket(side, stopPrice, referencePrice, minGapPct = 0.2) {
    const gapMultiplier = minGapPct / 100;

    // SELL stop loss (closing long) should trigger below current reference price.
    if (side === 'SELL' && stopPrice >= referencePrice) {
      return referencePrice * (1 - gapMultiplier);
    }

    // BUY stop loss (closing short) should trigger above current reference price.
    if (side === 'BUY' && stopPrice <= referencePrice) {
      return referencePrice * (1 + gapMultiplier);
    }

    return stopPrice;
  }

  async function placeStopLossWithRetry(params) {
    const plans = [
      { workingType: 'CONTRACT_PRICE', adjustPrice: false },
      { workingType: 'MARK_PRICE', adjustPrice: false },
      { workingType: 'MARK_PRICE', adjustPrice: true }
    ];

    let lastError = null;

    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      try {
        let candidateStopPrice = params.stopPrice;

        if (plan.adjustPrice) {
          const referencePrice = await getReferencePrice(params.symbol);
          candidateStopPrice = adjustStopPriceForMarket(params.side, candidateStopPrice, referencePrice);
          console.log(`[SL Retry] Adjusted stop price for ${params.symbol}: ${params.stopPrice} -> ${candidateStopPrice} (ref ${referencePrice})`);
        }

        const order = await placeStopLoss({
          ...params,
          stopPrice: candidateStopPrice,
          workingType: plan.workingType
        });

        return {
          order,
          attempts: i + 1,
          workingType: plan.workingType,
          stopPriceUsed: candidateStopPrice
        };
      } catch (error) {
        lastError = error;
        console.warn(`[SL Retry] Attempt ${i + 1}/${plans.length} failed:`, error.message);
        if (i < plans.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
    }

    throw new Error(`Initial stop loss failed after ${plans.length} attempts: ${lastError?.message || 'unknown error'}`);
  }

  /**
   * Place a trailing stop order using Algo Order API (USD-M) or standard API (COIN-M)
   */
  async function placeTrailingStop(params) {
    const {
      symbol,
      side,
      quantity,
      callbackRate,
      activationPrice,
      hedgeMode,
      positionSide
    } = params;

    // Validate callback rate (must be 0.1% increments).
    // Use tolerant integer math to avoid floating-point modulo issues (e.g. 0.3 % 0.1).
    const callbackTimes10 = Math.round(callbackRate * 10);
    const isValidCallbackIncrement = Math.abs(callbackRate * 10 - callbackTimes10) < 0.0001;
    if (!isValidCallbackIncrement || callbackRate < 0.1 || callbackRate > 5) {
      throw new Error('Callback rate must be between 0.1% and 5% in 0.1% increments');
    }

    const validation = await validateSymbol(symbol);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    let roundedQuantity = roundFloorToStepSize(quantity, validation.filters);

    const isCoinFutures = currentConfig.marketType === 'COIN_FUTURES';

    // COIN-M uses integer contract counts — ensure at least 1 contract
    if (isCoinFutures && roundedQuantity < 1) {
      roundedQuantity = 1;
    }

    console.log(`[Trailing Stop Order] quantity=${quantity} → rounded=${roundedQuantity}, callbackRate=${callbackRate}, activationPrice=${activationPrice}`);

    const orderParams = isCoinFutures
      ? {
          symbol: symbol.toUpperCase(),
          side,
          type: 'TRAILING_STOP_MARKET',
          callbackRate: callbackRate.toFixed(1),
          workingType: 'CONTRACT_PRICE',
          quantity: roundedQuantity.toString()
        }
      : {
          algoType: 'CONDITIONAL',
          symbol: symbol.toUpperCase(),
          side,
          type: 'TRAILING_STOP_MARKET',
          callbackRate: callbackRate.toFixed(1),
          workingType: 'CONTRACT_PRICE',
          quantity: roundedQuantity.toString()
        };

    // For hedge mode, specify positionSide, otherwise use BOTH for one-way mode
    if (hedgeMode && positionSide) {
      orderParams.positionSide = positionSide;
    } else {
      orderParams.positionSide = 'BOTH';
      orderParams.reduceOnly = 'true';  // Prevent opening opposite position in one-way mode
    }

    if (Number.isFinite(activationPrice) && activationPrice > 0) {
      const roundedActivationPrice = roundToTickSize(activationPrice, validation.filters);
      if (isCoinFutures) {
        orderParams.activationPrice = roundedActivationPrice.toFixed(pricePrecision);
      } else {
        orderParams.activatePrice = roundedActivationPrice.toFixed(pricePrecision);
      }
    }

    if (isCoinFutures) {
      const order = await signedRequest('POST', getOrderEndpoint(), orderParams);
      return { ...order, algoId: order.orderId };
    }

    return signedRequest('POST', '/fapi/v1/algoOrder', orderParams);
  }

  /**
   * Place a take profit order using Algo Order API (USD-M) or standard API (COIN-M)
   */
  async function placeTakeProfit(params) {
    const {
      symbol,
      side,
      quantity,
      price,
      hedgeMode,
      positionSide
    } = params;

    const validation = await validateSymbol(symbol);
    const roundedPrice = roundToTickSize(price, validation.filters);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    let roundedQuantity = roundFloorToStepSize(quantity, validation.filters);

    const isCoinFutures = currentConfig.marketType === 'COIN_FUTURES';

    // COIN-M uses integer contract counts — ensure at least 1 contract
    if (isCoinFutures && roundedQuantity < 1) {
      roundedQuantity = 1;
    }

    const orderParams = isCoinFutures
      ? {
          symbol: symbol.toUpperCase(),
          side,
          type: 'TAKE_PROFIT_MARKET',
          stopPrice: roundedPrice.toFixed(pricePrecision),
          workingType: 'CONTRACT_PRICE',
          quantity: roundedQuantity.toString()
        }
      : {
          algoType: 'CONDITIONAL',
          symbol: symbol.toUpperCase(),
          side,
          type: 'TAKE_PROFIT_MARKET',
          triggerPrice: roundedPrice.toFixed(pricePrecision),
          workingType: 'CONTRACT_PRICE',
          timeInForce: 'GTC',
          quantity: roundedQuantity.toString()
        };

    // For hedge mode, specify positionSide, otherwise use BOTH for one-way mode
    if (hedgeMode && positionSide) {
      orderParams.positionSide = positionSide;
      // Note: In hedge mode, positionSide already indicates reduce-only behavior
    } else {
      orderParams.positionSide = 'BOTH';
      orderParams.reduceOnly = 'true';  // Only use reduceOnly in one-way mode
    }

    if (isCoinFutures) {
      const order = await signedRequest('POST', getOrderEndpoint(), orderParams);
      return { ...order, algoId: order.orderId };
    }

    return signedRequest('POST', '/fapi/v1/algoOrder', orderParams);
  }

  // ========================================================================
  // SPOT PROTECTIVE ORDERS
  // Spot uses /api/v3/order with STOP_LOSS / TAKE_PROFIT types
  // and /api/v3/orderList/* for atomic multi-order placement (OCO, OTO, OTOCO)
  // ========================================================================

  /**
   * Place a Spot stop-loss order via POST /api/v3/order
   * type: STOP_LOSS (market execution) or STOP_LOSS_LIMIT
   */
  async function placeSpotStopLoss(params) {
    const {
      symbol,
      side,
      quantity,
      stopPrice
    } = params;

    const validation = await validateSymbol(symbol);
    const roundedStopPrice = roundToTickSize(stopPrice, validation.filters);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    const roundedQuantity = roundFloorToStepSize(quantity, validation.filters);

    // Validate minimum notional before sending to Binance
    const minNotional = validation.filters.minNotional;
    if (minNotional) {
      const orderNotional = roundedQuantity * roundedStopPrice;
      if (orderNotional < minNotional) {
        throw new Error(`Order value ${orderNotional.toFixed(2)} USDT is below the minimum ${minNotional} USDT for ${symbol}. Increase position size or reduce TP levels.`);
      }
    }

    // Binance Spot: Always use STOP_LOSS_LIMIT (market-execution STOP_LOSS not reliably supported).
    // Set limit price = stop price for immediate execution on trigger.
    const orderParams = {
      symbol: symbol.toUpperCase(),
      side: side,
      type: 'STOP_LOSS_LIMIT',
      quantity: roundedQuantity.toString(),
      stopPrice: roundedStopPrice.toFixed(pricePrecision),
      price: roundedStopPrice.toFixed(pricePrecision),
      timeInForce: 'GTC'
    };

    console.log('📝 Placing Spot STOP_LOSS_LIMIT order:', orderParams);
    return signedRequest('POST', getOrderEndpoint(), orderParams);
  }

  /**
   * Place a Spot take-profit order via POST /api/v3/order
   * type: TAKE_PROFIT (market execution) or TAKE_PROFIT_LIMIT
   */
  async function placeSpotTakeProfit(params) {
    const {
      symbol,
      side,
      quantity,
      stopPrice
    } = params;

    const validation = await validateSymbol(symbol);
    const roundedStopPrice = roundToTickSize(stopPrice, validation.filters);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    const roundedQuantity = roundFloorToStepSize(quantity, validation.filters);

    // Validate minimum notional before sending to Binance
    const minNotional = validation.filters.minNotional;
    if (minNotional) {
      const orderNotional = roundedQuantity * roundedStopPrice;
      if (orderNotional < minNotional) {
        throw new Error(`Order value ${orderNotional.toFixed(2)} USDT is below the minimum ${minNotional} USDT for ${symbol}. Increase position size or reduce TP levels.`);
      }
    }

    // Binance Spot: Always use TAKE_PROFIT_LIMIT (market-execution TAKE_PROFIT not reliably supported).
    // Set limit price = stop price for immediate execution on trigger.
    const orderParams = {
      symbol: symbol.toUpperCase(),
      side: side,
      type: 'TAKE_PROFIT_LIMIT',
      quantity: roundedQuantity.toString(),
      stopPrice: roundedStopPrice.toFixed(pricePrecision),
      price: roundedStopPrice.toFixed(pricePrecision),
      timeInForce: 'GTC'
    };

    console.log('📝 Placing Spot TAKE_PROFIT_LIMIT order:', orderParams);
    return signedRequest('POST', getOrderEndpoint(), orderParams);
  }

  /**
   * Place a Spot OCO (SL + TP as a linked pair — one cancels the other)
   * Used after a MARKET entry is filled when BOTH SL and TP are needed.
   * POST /api/v3/orderList/oco
   *
   * Price rules:
   *   SELL-side OCO: abovePrice (TP) > last price > belowStopPrice (SL)
   *   BUY-side OCO:  belowPrice (TP) < last price < aboveStopPrice (SL)
   */
  async function placeSpotOCO(params) {
    const {
      symbol,
      side,         // closeSide (SELL for longs — Spot only has longs)
      quantity,
      stopLossPrice,
      takeProfitPrice,
      isLong
    } = params;

    const validation = await validateSymbol(symbol);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    const roundedQuantity = roundFloorToStepSize(quantity, validation.filters);
    const roundedSL = roundToTickSize(stopLossPrice, validation.filters);
    const roundedTP = roundToTickSize(takeProfitPrice, validation.filters);

    // Binance Spot OCO requires LIMIT types (not market execution types).
    // STOP_LOSS_LIMIT / TAKE_PROFIT_LIMIT need: stopPrice (trigger) + price (limit) + timeInForce.
    // We set the limit price equal to the stop price for immediate execution on trigger.
    //
    // For SELL-side OCO (closing a long / the only Spot case):
    //   above = TAKE_PROFIT_LIMIT (trigger + sell above current price)
    //   below = STOP_LOSS_LIMIT (trigger + sell below current price)
    const orderParams = {
      symbol: symbol.toUpperCase(),
      side: side,
      quantity: roundedQuantity.toString(),
      // Above leg = Take Profit
      aboveType: 'TAKE_PROFIT_LIMIT',
      aboveStopPrice: roundedTP.toFixed(pricePrecision),
      abovePrice: roundedTP.toFixed(pricePrecision),
      aboveTimeInForce: 'GTC',
      // Below leg = Stop Loss
      belowType: 'STOP_LOSS_LIMIT',
      belowStopPrice: roundedSL.toFixed(pricePrecision),
      belowPrice: roundedSL.toFixed(pricePrecision),
      belowTimeInForce: 'GTC'
    };

    console.log('📝 Placing Spot OCO (SL+TP):', orderParams);
    return signedRequest('POST', '/api/v3/orderList/oco', orderParams);
  }

  /**
   * Place a Spot OTOCO — atomic LIMIT entry + SL + TP in one API call.
   * POST /api/v3/orderList/otoco
   *
   * Working order = LIMIT entry (goes on book immediately).
   * When it fills, Binance auto-places the pending OCO pair (SL + TP).
   * No polling required — strictly better than the futures approach.
   */
  async function placeSpotOTOCO(params) {
    const {
      symbol,
      entrySide,        // BUY or SELL
      entryPrice,
      entryQuantity,
      timeInForce = 'GTC',
      closeSide,        // opposite of entrySide
      stopLossPrice,
      takeProfitPrice,
      isLong
    } = params;

    const validation = await validateSymbol(symbol);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    const roundedEntryPrice = roundToTickSize(entryPrice, validation.filters);
    const roundedSL = roundToTickSize(stopLossPrice, validation.filters);
    const roundedTP = roundToTickSize(takeProfitPrice, validation.filters);
    // Entry quantity rounds UP (to meet min notional); protective qty rounds DOWN
    const entryQtyStr = roundToStepSize(entryQuantity, validation.filters).toString();
    const closeQtyStr = roundFloorToStepSize(entryQuantity, validation.filters).toString();

    const orderParams = {
      symbol: symbol.toUpperCase(),
      workingType: 'LIMIT',
      workingSide: entrySide,
      workingPrice: roundedEntryPrice.toFixed(pricePrecision),
      workingQuantity: entryQtyStr,
      workingTimeInForce: timeInForce,
      pendingSide: closeSide,
      pendingQuantity: closeQtyStr
    };

    if (isLong) {
      // Entry is BUY.  Protective close is SELL.
      // above = TAKE_PROFIT_LIMIT (trigger above entry)
      // below = STOP_LOSS_LIMIT  (trigger below entry)
      orderParams.pendingAboveType = 'TAKE_PROFIT_LIMIT';
      orderParams.pendingAboveStopPrice = roundedTP.toFixed(pricePrecision);
      orderParams.pendingAbovePrice = roundedTP.toFixed(pricePrecision);
      orderParams.pendingAboveTimeInForce = 'GTC';
      orderParams.pendingBelowType = 'STOP_LOSS_LIMIT';
      orderParams.pendingBelowStopPrice = roundedSL.toFixed(pricePrecision);
      orderParams.pendingBelowPrice = roundedSL.toFixed(pricePrecision);
      orderParams.pendingBelowTimeInForce = 'GTC';
    } else {
      // Entry is SELL.  Protective close is BUY.
      // above = STOP_LOSS_LIMIT  (trigger above entry)
      // below = TAKE_PROFIT_LIMIT (trigger below entry)
      orderParams.pendingAboveType = 'STOP_LOSS_LIMIT';
      orderParams.pendingAboveStopPrice = roundedSL.toFixed(pricePrecision);
      orderParams.pendingAbovePrice = roundedSL.toFixed(pricePrecision);
      orderParams.pendingAboveTimeInForce = 'GTC';
      orderParams.pendingBelowType = 'TAKE_PROFIT_LIMIT';
      orderParams.pendingBelowStopPrice = roundedTP.toFixed(pricePrecision);
      orderParams.pendingBelowPrice = roundedTP.toFixed(pricePrecision);
      orderParams.pendingBelowTimeInForce = 'GTC';
    }

    console.log('📝 Placing Spot OTOCO (LIMIT + SL + TP):', orderParams);
    return signedRequest('POST', '/api/v3/orderList/otoco', orderParams);
  }

  /**
   * Place a Spot OTO — atomic LIMIT entry + one pending protective order.
   * POST /api/v3/orderList/oto
   *
   * Used when only SL *or* only TP is configured (but not both).
   */
  async function placeSpotOTO(params) {
    const {
      symbol,
      entrySide,
      entryPrice,
      entryQuantity,
      timeInForce = 'GTC',
      pendingSide,
      pendingType,       // 'STOP_LOSS' or 'TAKE_PROFIT'
      pendingStopPrice
    } = params;

    const validation = await validateSymbol(symbol);
    const pricePrecision = getPrecisionFromTickSize(validation.filters.price.tickSize);
    const roundedEntryPrice = roundToTickSize(entryPrice, validation.filters);
    const roundedPendingPrice = roundToTickSize(pendingStopPrice, validation.filters);
    const entryQtyStr = roundToStepSize(entryQuantity, validation.filters).toString();
    const closeQtyStr = roundFloorToStepSize(entryQuantity, validation.filters).toString();

    // Binance Spot OTO requires LIMIT types for pending orders
    const pendingLimitType = pendingType === 'STOP_LOSS' ? 'STOP_LOSS_LIMIT' : 'TAKE_PROFIT_LIMIT';

    const orderParams = {
      symbol: symbol.toUpperCase(),
      workingType: 'LIMIT',
      workingSide: entrySide,
      workingPrice: roundedEntryPrice.toFixed(pricePrecision),
      workingQuantity: entryQtyStr,
      workingTimeInForce: timeInForce,
      pendingSide: pendingSide,
      pendingType: pendingLimitType,
      pendingStopPrice: roundedPendingPrice.toFixed(pricePrecision),
      pendingPrice: roundedPendingPrice.toFixed(pricePrecision),
      pendingTimeInForce: 'GTC',
      pendingQuantity: closeQtyStr
    };

    console.log('📝 Placing Spot OTO (LIMIT + protective):', orderParams);
    return signedRequest('POST', '/api/v3/orderList/oto', orderParams);
  }

  // cancelAllOrders is defined below (comprehensive version with Spot support)

  /**
   * Get user's trade history
   */
  async function getUserTrades(symbol = null, limit = 50) {
    const mt = currentConfig.marketType;
    let endpoint;
    if (mt === 'SPOT') {
      endpoint = '/api/v3/myTrades';
    } else if (mt === 'COIN_FUTURES') {
      endpoint = '/dapi/v1/userTrades';
    } else {
      endpoint = '/fapi/v1/userTrades';
    }
    const params = { limit };
    if (symbol) params.symbol = symbol;
    return signedRequest('GET', endpoint, params);
  }

  /**
   * Get all orders (filled, cancelled, etc.) for a symbol
   */
  async function getAllOrders(symbol, limit = 50) {
    const mt = currentConfig.marketType;
    let endpoint;
    if (mt === 'SPOT') {
      endpoint = '/api/v3/allOrders';
    } else if (mt === 'COIN_FUTURES') {
      endpoint = '/dapi/v1/allOrders';
    } else {
      endpoint = '/fapi/v1/allOrders';
    }
    const params = { symbol, limit };
    return signedRequest('GET', endpoint, params);
  }

  /**
   * Get all open positions
   * Spot has no positions concept — returns empty array
   */
  async function getPositions() {
    if (currentConfig.marketType === 'SPOT') {
      return [];
    }
    const accountEndpoint = currentConfig.marketType === 'COIN_FUTURES' ? '/dapi/v1/account' : '/fapi/v2/account';
    const account = await signedRequest('GET', accountEndpoint);
    return account.positions.filter(p => parseFloat(p.positionAmt) !== 0);
  }

  /**
   * Get income history (realized PnL, commissions, funding fees, etc.)
   * Does NOT require a symbol — returns all income records.
   * @param {object} params - Optional: { symbol, incomeType, startTime, endTime, limit }
   * incomeType: TRANSFER, WELCOME_BONUS, REALIZED_PNL, FUNDING_FEE, COMMISSION, INSURANCE_CLEAR, etc.
   */
  async function getIncomeHistory(params = {}) {
    const mt = currentConfig.marketType;
    if (mt === 'SPOT') return []; // Spot has no income endpoint
    const endpoint = mt === 'COIN_FUTURES' ? '/dapi/v1/income' : '/fapi/v1/income';
    const queryParams = { limit: params.limit || 1000 };
    if (params.symbol) queryParams.symbol = params.symbol;
    if (params.incomeType) queryParams.incomeType = params.incomeType;
    if (params.startTime) queryParams.startTime = params.startTime;
    if (params.endTime) queryParams.endTime = params.endTime;
    return signedRequest('GET', endpoint, queryParams);
  }

  /**
   * Get all unique symbols the user has traded by checking income history and positions.
   * No symbol parameter needed.
   */
  async function getTradedSymbols() {
    const symbols = new Set();
    try {
      const income = await getIncomeHistory({ limit: 1000 });
      for (const record of income) {
        if (record.symbol) symbols.add(record.symbol);
      }
    } catch (e) {
      console.warn('[BinanceAPI] Failed to get income for symbol discovery:', e.message);
    }
    try {
      const positions = await getPositions();
      for (const pos of positions) {
        if (pos.symbol) symbols.add(pos.symbol);
      }
    } catch (e) {
      // ignore
    }
    return [...symbols];
  }

  /**
   * Exit Spot holdings for a symbol by selling available base asset.
   * Example: BTCUSDT -> sell available BTC to receive USDT.
   */
  async function exitSpotPosition(symbol) {
    if (currentConfig.marketType !== 'SPOT') {
      throw new Error('Spot exit is only available in Spot market mode');
    }

    const normalizedSymbol = symbol.toUpperCase();
    const validation = await validateSymbol(normalizedSymbol);
    if (!validation.valid) {
      throw new Error(validation.error || 'Invalid symbol for Spot exit');
    }

    const baseAsset = validation.info.baseAsset;
    const quoteAsset = validation.info.quoteAsset;

    const account = await signedRequest('GET', '/api/v3/account');
    const balance = account.balances?.find(b => b.asset === baseAsset);
    const freeQty = parseFloat(balance?.free || '0');

    if (!freeQty || freeQty <= 0) {
      throw new Error(`No available ${baseAsset} balance to sell`);
    }

    const sellQty = roundFloorToStepSize(freeQty, validation.filters);
    if (!sellQty || sellQty <= 0) {
      throw new Error(`Available ${baseAsset} is below minimum tradable step size`);
    }

    const order = await signedRequest('POST', '/api/v3/order', {
      symbol: normalizedSymbol,
      side: 'SELL',
      type: 'MARKET',
      quantity: sellQty.toString()
    });

    return {
      order,
      baseAsset,
      quoteAsset,
      soldQuantity: sellQty
    };
  }

  /**
   * Get all open orders
   */
  async function getOpenOrders(symbol = null) {
    const params = symbol ? { symbol } : {};
    return await signedRequest('GET', getOpenOrdersEndpoint(), params);
  }

  /**
   * Get open Algo/conditional orders (Stop Market, Take Profit Market, Trailing Stop)
   * USD-M uses /fapi/v1/openAlgoOrders; COIN-M uses standard open orders filtered by type
   */
  async function getOpenAlgoOrders(symbol = null) {
    if (currentConfig.marketType === 'SPOT') {
      return [];
    }

    if (currentConfig.marketType === 'COIN_FUTURES') {
      const openOrders = await getOpenOrders(symbol);
      return openOrders
        .filter(o => ['STOP_MARKET', 'TAKE_PROFIT_MARKET', 'TRAILING_STOP_MARKET'].includes(o.type))
        .map(o => ({
          ...o,
          algoId: o.orderId,
          algoType: o.type
        }));
    }

    // USD-M: use the Algo Order query endpoint
    try {
      const params = symbol ? { symbol: symbol.toUpperCase() } : {};
      const response = await signedRequest('GET', '/fapi/v1/openAlgoOrders', params);
      return response.orders || response || [];
    } catch (error) {
      console.log('Error fetching algo orders:', error.message);
      return [];
    }
  }

  /**
   * Cancel a single Algo/conditional order
   * COIN-M uses standard DELETE /dapi/v1/order; USD-M uses DELETE /fapi/v1/algoOrder
   */
  async function cancelAlgoOrder(symbol, algoId) {
    if (currentConfig.marketType === 'COIN_FUTURES') {
      return signedRequest('DELETE', getOrderEndpoint(), {
        symbol: symbol.toUpperCase(),
        orderId: algoId.toString()
      });
    }

    // USD-M: use the Algo Order cancel endpoint
    return signedRequest('DELETE', '/fapi/v1/algoOrder', {
      symbol: symbol.toUpperCase(),
      algoId: algoId.toString()
    });
  }

  /**
   * Cancel all algo orders for a specific symbol and position side
   * Used for mutual order cancellation (when TP fills, cancel SL, and vice versa)
   */
  async function cancelAlgoOrdersBySymbolAndPosition(symbol, positionSide) {
    try {
      const algoOrders = await getOpenAlgoOrders(symbol);
      const results = [];
      
      // Filter orders matching this position side
      const ordersToCancel = algoOrders.filter(order => 
        order.symbol === symbol && order.positionSide === positionSide
      );
      
      console.log(`📛 Cancelling ${ordersToCancel.length} algo orders for ${symbol} ${positionSide}`);
      
      for (const order of ordersToCancel) {
        try {
          const result = await cancelAlgoOrder(order.symbol, order.algoId);
          results.push({ 
            success: true, 
            algoId: order.algoId, 
            algoType: order.algoType 
          });
          console.log(`✅ Cancelled ${order.algoType} order ${order.algoId}`);
        } catch (error) {
          results.push({ 
            success: false, 
            algoId: order.algoId, 
            error: error.message 
          });
          console.log(`❌ Failed to cancel order ${order.algoId}: ${error.message}`);
        }
      }
      
      return results;
    } catch (error) {
      console.error('Error in cancelAlgoOrdersBySymbolAndPosition:', error);
      return [];
    }
  }

  /**
   * Cancel all open orders for a symbol or all symbols
   * Includes both basic orders AND conditional/algo orders (Stop, TP, Trailing)
   */
  async function cancelAllOrders(symbol = null) {
    const results = [];
    const isSpot = currentConfig.marketType === 'SPOT';
    
    // Step 1: Get all open regular orders first
    const openOrders = await getOpenOrders(symbol);
    console.log('Regular orders found:', openOrders.length, openOrders);
    
    // Step 2: Get all open algo orders (Futures only — Spot doesn't have algo orders)
    const algoOrders = isSpot ? [] : await getOpenAlgoOrders(symbol);
    if (!isSpot) console.log('Algo orders found:', algoOrders.length, algoOrders);
    
    // Get unique symbols from orders
    let symbols = symbol ? [symbol] : [...new Set([
      ...openOrders.map(o => o.symbol),
      ...algoOrders.map(o => o.symbol)
    ])];
    
    // Also include symbols from positions (for orders we might have missed)
    // Spot has no positions — getPositions() returns [] for Spot
    if (!symbol) {
      try {
        const positions = await getPositions();
        for (const pos of positions) {
          if (!symbols.includes(pos.symbol)) {
            symbols.push(pos.symbol);
          }
        }
      } catch (e) {
        console.log('Could not fetch positions for symbols');
      }
    }
    
    // Step 3: Cancel all ALGO orders first (Futures only)
    if (!isSpot) {
      for (const algoOrder of algoOrders) {
        try {
          const result = await cancelAlgoOrder(algoOrder.symbol, algoOrder.algoId);
          results.push({ 
            symbol: algoOrder.symbol, 
            type: 'algo', 
            algoId: algoOrder.algoId,
            algoType: algoOrder.algoType,
            success: true, 
            result 
          });
          console.log('Cancelled algo order:', algoOrder.algoId, algoOrder.algoType);
        } catch (error) {
          results.push({ 
            symbol: algoOrder.symbol, 
            type: 'algo',
            algoId: algoOrder.algoId,
            success: false, 
            error: error.message 
          });
          console.log('Failed to cancel algo order:', algoOrder.algoId, error.message);
        }
      }
    }
    
    // Step 4: Try bulk cancel for regular orders for each symbol
    const bulkCancelEndpoint = getBulkCancelOrdersEndpoint();
    for (const sym of symbols) {
      try {
        const result = await signedRequest('DELETE', bulkCancelEndpoint, { symbol: sym });
        results.push({ symbol: sym, type: 'bulk-regular', success: true, result });
      } catch (error) {
        // -2011 means no orders - that's OK
        if (!error.message?.includes('-2011')) {
          results.push({ symbol: sym, type: 'bulk-regular', success: false, error: error.message });
        }
      }
    }
    
    // Step 5: Check if any regular orders remain and cancel individually
    const remainingOrders = await getOpenOrders(symbol);
    
    for (const order of remainingOrders) {
      try {
        const result = await signedRequest('DELETE', getOrderEndpoint(), { 
          symbol: order.symbol, 
          orderId: order.orderId 
        });
        results.push({ 
          symbol: order.symbol, 
          type: 'individual', 
          orderId: order.orderId,
          success: true, 
          result 
        });
      } catch (error) {
        results.push({ 
          symbol: order.symbol, 
          type: 'individual',
          orderId: order.orderId,
          success: false, 
          error: error.message 
        });
      }
    }
    
    return results;
  }

  /**
   * Cancel all limit orders (LIMIT, STOP, TAKE_PROFIT) for a specific position side
   * @param {string} positionSide - 'LONG' or 'SHORT'
   * @returns Cancellation results
   */
  async function cancelLimitOrdersByPositionSide(positionSide) {
    const results = {
      regularOrders: [],
      algoOrders: [],
      summary: { regularCanceled: 0, algoCanceled: 0, errors: 0 }
    };

    try {
      // STEP 1: Get all open regular orders (LIMIT orders)
      const allOrders = await getOpenOrders();
      
      // Filter by position side and limit order types
      const filteredOrders = allOrders.filter(order => {
        const matchesPositionSide = order.positionSide === positionSide ||
          (order.positionSide === 'BOTH' && (
            (positionSide === 'LONG' && order.side === 'BUY') ||
            (positionSide === 'SHORT' && order.side === 'SELL')
          ));
        const isLimitType = ['LIMIT', 'STOP', 'TAKE_PROFIT', 'STOP_MARKET', 'TAKE_PROFIT_MARKET'].includes(order.type);
        return matchesPositionSide && isLimitType;
      });

      console.log(`Found ${filteredOrders.length} limit orders for ${positionSide} positions`);

      // Cancel each filtered order
      for (const order of filteredOrders) {
        try {
          const result = await signedRequest('DELETE', getOrderEndpoint(), {
            symbol: order.symbol,
            orderId: order.orderId
          });
          results.regularOrders.push({
            symbol: order.symbol,
            orderId: order.orderId,
            type: order.type,
            success: true,
            result
          });
          results.summary.regularCanceled++;
        } catch (error) {
          results.regularOrders.push({
            symbol: order.symbol,
            orderId: order.orderId,
            type: order.type,
            success: false,
            error: error.message
          });
          results.summary.errors++;
        }
      }

      // STEP 2: Get all algo orders (Trailing Stops, Algo SL/TP) — Futures only
      if (currentConfig.marketType !== 'SPOT') {
        const allAlgoOrders = await getOpenAlgoOrders();
        
        // Filter algo orders by position side
        const filteredAlgoOrders = allAlgoOrders.filter(order => {
          return order.positionSide === positionSide ||
                 (order.positionSide === 'BOTH' && (
                   (positionSide === 'LONG' && order.side === 'BUY') ||
                   (positionSide === 'SHORT' && order.side === 'SELL')
                 ));
        });

        console.log(`Found ${filteredAlgoOrders.length} algo orders for ${positionSide} positions`);

        // Cancel each filtered algo order
        for (const algoOrder of filteredAlgoOrders) {
          try {
            const result = await cancelAlgoOrder(algoOrder.symbol, algoOrder.algoId);
            results.algoOrders.push({
              symbol: algoOrder.symbol,
              algoId: algoOrder.algoId,
              algoType: algoOrder.algoType,
              success: true,
              result
            });
            results.summary.algoCanceled++;
          } catch (error) {
            results.algoOrders.push({
              symbol: algoOrder.symbol,
              algoId: algoOrder.algoId,
              algoType: algoOrder.algoType,
              success: false,
              error: error.message
            });
            results.summary.errors++;
          }
        }
      }

    } catch (error) {
      console.error(`Error canceling ${positionSide} limit orders:`, error);
      results.summary.errors++;
    }

    return results;
  }

  /**
   * Close all positions, orders, and trailing stops
   * This is a complete cleanup function
   * In HEDGE mode: closes LONGs first, then SHORTs
   * Properly includes positionSide parameter required for hedge mode
   * Cancels BOTH regular orders AND algo orders (conditional orders)
   * CRITICAL: Closes positions FIRST for fastest execution, then cancels remaining orders
   */
  async function closeAllPositions() {
    const results = {
      positions: [],
      orders: [],
      algoOrders: [],
      summary: { positionsClosed: 0, ordersCanceled: 0, algoOrdersCanceled: 0, errors: 0 }
    };

    // STEP 1: Get all open positions and close them IMMEDIATELY (PRIORITY)
    const positions = await getPositions();
    
    // Separate LONG and SHORT positions
    const longPositions = positions.filter(p => parseFloat(p.positionAmt) > 0);
    const shortPositions = positions.filter(p => parseFloat(p.positionAmt) < 0);
    
    // Close LONG positions first (sell to close)
    for (const position of longPositions) {
      const quantity = Math.abs(parseFloat(position.positionAmt));
      
      try {
        const orderParams = {
          symbol: position.symbol,
          side: 'SELL',
          type: 'MARKET',
          quantity: quantity.toString()
        };
        
        // In Hedge mode: use positionSide (reduceOnly not allowed with positionSide)
        // In One-way mode: use reduceOnly
        if (position.positionSide && position.positionSide !== 'BOTH') {
          orderParams.positionSide = position.positionSide; // 'LONG'
        } else {
          orderParams.reduceOnly = 'true';
        }
        
        const result = await signedRequest('POST', getOrderEndpoint(), orderParams);
        results.positions.push({ 
          symbol: position.symbol, 
          side: 'LONG',
          success: true, 
          order: result 
        });
        results.summary.positionsClosed++;
      } catch (error) {
        results.positions.push({ 
          symbol: position.symbol, 
          side: 'LONG',
          success: false, 
          error: error.message 
        });
        results.summary.errors++;
      }
    }
    
    // Close SHORT positions (buy to close)
    for (const position of shortPositions) {
      const quantity = Math.abs(parseFloat(position.positionAmt));
      
      try {
        const orderParams = {
          symbol: position.symbol,
          side: 'BUY',
          type: 'MARKET',
          quantity: quantity.toString()
        };
        
        // In Hedge mode: use positionSide (reduceOnly not allowed with positionSide)
        // In One-way mode: use reduceOnly
        if (position.positionSide && position.positionSide !== 'BOTH') {
          orderParams.positionSide = position.positionSide; // 'SHORT'
        } else {
          orderParams.reduceOnly = 'true';
        }
        
        const result = await signedRequest('POST', getOrderEndpoint(), orderParams);
        results.positions.push({ 
          symbol: position.symbol, 
          side: 'SHORT',
          success: true, 
          order: result 
        });
        results.summary.positionsClosed++;
      } catch (error) {
        results.positions.push({ 
          symbol: position.symbol, 
          side: 'SHORT',
          success: false, 
          error: error.message 
        });
        results.summary.errors++;
      }
    }

    // STEP 2: Now cancel remaining open orders (stop losses, take profits, etc.)
    try {
      // Get count of regular orders before canceling
      const regularOrdersBefore = await getOpenOrders();
      console.log('Regular orders before cancel:', regularOrdersBefore.length, regularOrdersBefore);
      
      // Get count of algo orders before canceling
      const algoOrdersBefore = await getOpenAlgoOrders();
      console.log('Algo orders before cancel:', algoOrdersBefore.length, algoOrdersBefore);
      
      // Cancel all orders (both regular and algo)
      const orderResults = await cancelAllOrders();
      results.orders = orderResults;
      
      // Count successful cancellations by type
      const algoResults = orderResults.filter(r => r.type === 'algo');
      const regularResults = orderResults.filter(r => r.type !== 'algo');
      
      results.summary.algoOrdersCanceled = algoResults.filter(r => r.success).length;
      results.summary.ordersCanceled = regularResults.filter(r => r.success).length;
      results.summary.errors += orderResults.filter(r => !r.success).length;
      
      console.log('Order cancellation results:', {
        algoOrdersCanceled: results.summary.algoOrdersCanceled,
        regularOrdersCanceled: results.summary.ordersCanceled,
        errors: results.summary.errors
      });
    } catch (error) {
      console.error('Error canceling orders:', error);
    }

    return results;
  }

  /**
   * Calculate base trading fee with leverage impact
   * Base fee: 0.1% per trade, multiplied by leverage for effective fee on account
   * Example: 10x leverage = 0.1% * 10 = 1% effective fee on account
   */
  function calculateEffectiveFee(leverage, baseFee = 0.1) {
    return baseFee * leverage;
  }

  /**
   * Calculate leverage-adjusted stop loss percentage
   * The initial stop loss percentage must be divided by leverage for price movement
   * Example: With 10x leverage, 4% stop loss = 4% ÷ 10 = 0.4% price movement
   * Note: Uses Math.abs() to handle both positive and negative user inputs
   */
  function calculateLeverageAdjustedStopLoss(stopLossPct, leverage) {
    return Math.abs(stopLossPct) / leverage;
  }

  /**
   * Calculate stop price based on entry, percentage, and direction
   * For LONG: stop below entry, For SHORT: stop above entry
   * Note: Uses Math.abs() to handle both positive and negative user inputs
   */
  function calculateStopPrice(entryPrice, percentage, isLong) {
    const absPercentage = Math.abs(percentage);
    if (isLong) {
      // Long position: stop loss placed below entry
      return entryPrice * (1 - absPercentage / 100);
    } else {
      // Short position: stop loss placed above entry
      return entryPrice * (1 + absPercentage / 100);
    }
  }

  /**
   * Calculate take profit price based on entry, percentage, leverage, and direction
   * For LONG: TP above entry, For SHORT: TP below entry
   * Percentage is divided by leverage for actual price movement
   * Example: 2% TP with 10x leverage = 0.2% price movement
   * Note: Uses Math.abs() to handle both positive and negative user inputs
   */
  function calculateTakeProfitPrice(entryPrice, percentage, leverage, isLong) {
    const absPercentage = Math.abs(percentage);
    // Divide by leverage to get actual price movement percentage
    const leverageAdjustedPct = absPercentage / leverage;
    
    if (isLong) {
      // Long position: take profit placed above entry
      return entryPrice * (1 + leverageAdjustedPct / 100);
    } else {
      // Short position: take profit placed below entry
      return entryPrice * (1 - leverageAdjustedPct / 100);
    }
  }

  async function placeProtectiveOrdersForFilledEntry(params) {
    const {
      symbol,
      action,
      leverage,
      hedgeMode,
      stopLoss,
      trailingStop,
      takeProfit,
      entryPrice,
      quantity
    } = params;

    const isLong = action === 'LONG';
    const closeSide = isLong ? 'SELL' : 'BUY';
    const positionSide = isLong ? 'LONG' : 'SHORT';
    const isSpot = currentConfig.marketType === 'SPOT';

    // 1) Initial SL
    if (stopLoss && stopLoss.enabled && stopLoss.initialStopLossEnabled && stopLoss.initialStopLoss) {
      try {
        const isPrice = stopLoss.initialStopLoss.type === 'price';
        const inputValue = extractValue(stopLoss.initialStopLoss);
        const stopPrice = isPrice
          ? inputValue
          : calculateStopPrice(entryPrice, calculateLeverageAdjustedStopLoss(inputValue, leverage), isLong);

        if (isSpot) {
          await placeSpotStopLoss({
            symbol,
            side: closeSide,
            quantity,
            stopPrice
          });
        } else {
          await placeStopLossWithRetry({
            symbol,
            side: closeSide,
            quantity,
            stopPrice,
            hedgeMode,
            positionSide
          });
        }
      } catch (error) {
        console.error('[Limit Fill Monitor] Failed to place initial stop loss:', error.message);
      }
    }

    // 2) Trailing stop levels (Futures only — Spot does not support trailing stops)
    if (!isSpot && trailingStop && trailingStop.enabled && trailingStop.levels && trailingStop.levels.length > 0) {
      for (const level of trailingStop.levels) {
        try {
          const activationData = level.activation || level.profitPct;
          const callbackData = level.callback || level.callbackRate;
          const isActivationPrice = activationData && activationData.type === 'price';
          const activationValue = extractValue(activationData);
          const callbackRate = Math.abs(extractValue(callbackData));

          const profitPct = Math.max(Math.abs(activationValue) || 0.1, 0.1);
          const activationPrice = isActivationPrice
            ? activationValue
            : calculateTakeProfitPrice(entryPrice, profitPct, leverage, isLong);

          await placeTrailingStop({
            symbol,
            side: closeSide,
            quantity,
            callbackRate,
            activationPrice,
            hedgeMode,
            positionSide
          });
        } catch (error) {
          console.error('[Limit Fill Monitor] Failed to place trailing stop level:', error.message);
        }
      }
    }

    // 3) TP levels
    if (takeProfit && takeProfit.enabled && takeProfit.levels && takeProfit.levels.length > 0) {
      for (const level of takeProfit.levels) {
        try {
          const targetData = level.target || level.targetPct;
          const isTargetPrice = targetData && targetData.type === 'price';
          const targetValue = extractValue(targetData);
          const closePctValue = level.closePct || 0;

          const tpPrice = isTargetPrice
            ? targetValue
            : calculateTakeProfitPrice(entryPrice, targetValue, leverage, isLong);

          const tpQuantity = quantity * (Math.abs(closePctValue) / 100);
          if (!tpQuantity || tpQuantity <= 0) continue;

          if (isSpot) {
            await placeSpotTakeProfit({
              symbol,
              side: closeSide,
              quantity: tpQuantity,
              stopPrice: tpPrice
            });
          } else {
            await placeTakeProfit({
              symbol,
              side: closeSide,
              quantity: tpQuantity,
              price: tpPrice,
              hedgeMode,
              positionSide
            });
          }
        } catch (error) {
          console.error('[Limit Fill Monitor] Failed to place take profit level:', error.message);
        }
      }
    }
  }

  function scheduleProtectiveOrdersForPendingLimitOrder(params) {
    const {
      symbol,
      orderId
    } = params;

    const jobKey = `${symbol.toUpperCase()}_${orderId}`;
    if (pendingLimitProtectionJobs.has(jobKey)) {
      return;
    }

    pendingLimitProtectionJobs.set(jobKey, true);

    (async () => {
      try {
        const fillInfo = await waitForLimitOrderFill(symbol, orderId, params.limitPrice || 0, 30 * 60 * 1000, 1000);
        if (!fillInfo.filled) {
          console.log(`[Limit Fill Monitor] Order ${orderId} was not filled before monitor timeout.`);
          return;
        }

        const executedQty = fillInfo.executedQty || parseFloat(fillInfo.order?.executedQty) || 0;
        if (!executedQty || executedQty <= 0) {
          console.warn(`[Limit Fill Monitor] Filled order ${orderId} has invalid quantity: ${executedQty}`);
          return;
        }

        await placeProtectiveOrdersForFilledEntry({
          ...params,
          entryPrice: fillInfo.entryPrice,
          quantity: executedQty
        });

        console.log(`[Limit Fill Monitor] Protective orders placed for filled limit order ${orderId}`);
      } catch (error) {
        console.error(`[Limit Fill Monitor] Failed for order ${orderId}:`, error.message);
      } finally {
        pendingLimitProtectionJobs.delete(jobKey);
      }
    })();
  }

  /**
   * Execute a complete trade with stop loss and take profit
   * 
   * Logic Implementation:
   * 1. Initial Stop Loss (4% default) - DIVIDED BY LEVERAGE for actual price stop
   *    - Entry $75,000 with 10x: effective 0.4% price move = stop at $74,700 for LONG
   * 
   * 2. Market Stop Levels (Dynamic Stop Loss Adjustment)
   *    - When profit reaches trigger %, move stop loss to new % from entry
   *    - Example: At 2% profit, move stop loss from 4% to 3%
   * 
   * 3. Trailing Stop Loss
   *    - Activation: When profit reaches activation % (e.g., 3%)
   *    - Callback Rate: Trails peak price by callback % (NOT affected by leverage)
   *    - If price reverses by callback %, position closes
   * 
   * 4. Breakeven Protection
   *    - When any Take Profit is hit, stop loss moves to entry price
   *    - Guarantees no loss on remaining position
   * 
   * 5. Fee Protection
   *    - Base fee 0.1%, with leverage: fee * leverage = effective % on account
   *    - 10x leverage = 1% effective fee impact
   * 
   * 6. Take Profit
   *    - Multiple levels with target % and close % of position
   */
  async function executeTrade(params) {
    const {
      action, // 'LONG' or 'SHORT'
      symbol,
      notional,
      leverage,
      marginType,
      hedgeMode,
      orderType = 'MARKET',
      limitPrice,
      timeInForce = 'GTC',
      stopLoss,
      trailingStop,
      takeProfit,
      slippage = 0.1
    } = params;

    const isLong = action === 'LONG';
    const isSpotMarket = currentConfig.marketType === 'SPOT';
    const side = isLong ? 'BUY' : 'SELL';
    const closeSide = isLong ? 'SELL' : 'BUY';
    const positionSide = isLong ? 'LONG' : 'SHORT';

    const results = {
      entry: null,
      stopLossOrders: [],
      trailingStopOrders: [],
      takeProfitOrders: [],
      marketStopLevels: [],
      breakevenProtection: null,
      feeProtection: null,
      calculations: {},
      errors: []
    };

    try {
      let entryPrice;
      let quantity;

      // Place entry order (MARKET or LIMIT based on orderType)
      if (orderType === 'LIMIT') {
        if (!limitPrice) {
          throw new Error('Limit price is required for LIMIT orders');
        }

        // --- Spot LIMIT: use OTOCO/OTO for atomic entry+protective orders ---
        if (isSpotMarket) {
          const validation = await validateSymbol(symbol);

          // Pre-calculate SL price (if configured)
          let spotSLPrice = null;
          if (stopLoss?.enabled && stopLoss.initialStopLossEnabled && stopLoss.initialStopLoss) {
            const isPrice = stopLoss.initialStopLoss.type === 'price';
            const inputVal = extractValue(stopLoss.initialStopLoss);
            if (isPrice) {
              spotSLPrice = inputVal;
            } else {
              // Spot has no leverage adjustment.
              spotSLPrice = calculateStopPrice(limitPrice, Math.abs(inputVal), isLong);
            }
          }

          // Pre-calculate first TP price (if configured — OTOCO supports only 1 TP level)
          let spotTPPrice = null;
          let spotTPQuantityRatio = 1; // fraction of position for this TP level
          const tpLevels = takeProfit?.enabled && takeProfit.levels?.length > 0 ? takeProfit.levels : [];
          if (tpLevels.length > 0) {
            const firstLevel = tpLevels[0];
            const targetData = firstLevel.target || firstLevel.targetPct;
            const isTargetPrice = targetData && targetData.type === 'price';
            const targetVal = extractValue(targetData);
            if (isTargetPrice) {
              spotTPPrice = targetVal;
            } else {
              // Spot has no leverage adjustment.
              spotTPPrice = calculateTakeProfitPrice(limitPrice, targetVal, 1, isLong);
            }
            spotTPQuantityRatio = (firstLevel.closePct || 100) / 100;
          }

          const entryQuantity = calculateQuantity(notional, limitPrice, validation.filters, validation.info);

          if (spotSLPrice && spotTPPrice && tpLevels.length === 1 && Math.abs(spotTPQuantityRatio - 1) < 0.001) {
            // OTOCO: LIMIT entry + SL + TP atomically (one API call, no polling)
            console.log('📝 Spot LIMIT: Using OTOCO (entry + SL + TP atomically)');
            const otocoResult = await placeSpotOTOCO({
              symbol,
              entrySide: side,
              entryPrice: limitPrice,
              entryQuantity,
              timeInForce,
              closeSide,
              stopLossPrice: spotSLPrice,
              takeProfitPrice: spotTPPrice,
              isLong
            });

            // Parse OTOCO response
            const workingOrder = otocoResult.orderReports?.[0] || {};
            results.entry = {
              orderId: workingOrder.orderId,
              symbol: workingOrder.symbol,
              side: workingOrder.side,
              type: workingOrder.type,
              status: workingOrder.status,
              price: parseFloat(workingOrder.price) || limitPrice,
              origQty: workingOrder.origQty,
              executedQty: workingOrder.executedQty || '0',
              timeInForce: workingOrder.timeInForce,
              orderListId: otocoResult.orderListId
            };
            results.calculations = {
              entryPrice: limitPrice,
              quantity: entryQuantity,
              leverage,
              effectiveFee: calculateEffectiveFee(leverage),
              isLong
            };

            // The SL and TP are pending — they activate when the LIMIT fills
            if (otocoResult.orderReports?.[1]) {
              results.stopLossOrders.push({
                ...otocoResult.orderReports[1],
                type: 'initial',
                stopPrice: spotSLPrice,
                source: 'otoco_pending'
              });
            }
            if (otocoResult.orderReports?.[2]) {
              results.takeProfitOrders.push({
                ...otocoResult.orderReports[2],
                targetPrice: spotTPPrice,
                source: 'otoco_pending'
              });
            }

            results.spotAtomicOrder = true;
            return results;

          } else if (spotSLPrice && !spotTPPrice) {
            // OTO: LIMIT entry + SL only
            console.log('📝 Spot LIMIT: Using OTO (entry + SL)');
            const otoResult = await placeSpotOTO({
              symbol,
              entrySide: side,
              entryPrice: limitPrice,
              entryQuantity,
              timeInForce,
              pendingSide: closeSide,
              pendingType: 'STOP_LOSS',
              pendingStopPrice: spotSLPrice
            });

            const workingOrder = otoResult.orderReports?.[0] || {};
            results.entry = {
              orderId: workingOrder.orderId,
              symbol: workingOrder.symbol,
              side: workingOrder.side,
              type: workingOrder.type,
              status: workingOrder.status,
              price: parseFloat(workingOrder.price) || limitPrice,
              origQty: workingOrder.origQty,
              executedQty: workingOrder.executedQty || '0',
              timeInForce: workingOrder.timeInForce,
              orderListId: otoResult.orderListId
            };
            results.calculations = {
              entryPrice: limitPrice,
              quantity: entryQuantity,
              leverage,
              effectiveFee: calculateEffectiveFee(leverage),
              isLong
            };

            if (otoResult.orderReports?.[1]) {
              results.stopLossOrders.push({
                ...otoResult.orderReports[1],
                type: 'initial',
                stopPrice: spotSLPrice,
                source: 'oto_pending'
              });
            }

            results.spotAtomicOrder = true;
            return results;

          } else if (!spotSLPrice && spotTPPrice && tpLevels.length === 1 && Math.abs(spotTPQuantityRatio - 1) < 0.001) {
            // OTO: LIMIT entry + TP only
            console.log('📝 Spot LIMIT: Using OTO (entry + TP)');
            const otoResult = await placeSpotOTO({
              symbol,
              entrySide: side,
              entryPrice: limitPrice,
              entryQuantity,
              timeInForce,
              pendingSide: closeSide,
              pendingType: 'TAKE_PROFIT',
              pendingStopPrice: spotTPPrice
            });

            const workingOrder = otoResult.orderReports?.[0] || {};
            results.entry = {
              orderId: workingOrder.orderId,
              symbol: workingOrder.symbol,
              side: workingOrder.side,
              type: workingOrder.type,
              status: workingOrder.status,
              price: parseFloat(workingOrder.price) || limitPrice,
              origQty: workingOrder.origQty,
              executedQty: workingOrder.executedQty || '0',
              timeInForce: workingOrder.timeInForce,
              orderListId: otoResult.orderListId
            };
            results.calculations = {
              entryPrice: limitPrice,
              quantity: entryQuantity,
              leverage,
              effectiveFee: calculateEffectiveFee(leverage),
              isLong
            };

            if (otoResult.orderReports?.[1]) {
              results.takeProfitOrders.push({
                ...otoResult.orderReports[1],
                targetPrice: spotTPPrice,
                source: 'oto_pending'
              });
            }

            results.spotAtomicOrder = true;
            return results;
          }
          // else: Fall through to the standard LIMIT + poll + individual orders path
          // This handles: no protective orders, multiple TP levels, or partial close TP
          console.log('📝 Spot LIMIT: Using standard flow (LIMIT + wait + individual protective orders)');
        }

        results.entry = await placeLimitOrder({
          symbol,
          side,
          notional,
          limitPrice,
          leverage,
          marginType,
          hedgeMode,
          timeInForce
        });

        // Wait briefly for near-instant fills, but return quickly for normal pending limits.
        const fillInfo = await waitForLimitOrderFill(symbol, results.entry.orderId, limitPrice, 2500, 250);

        if (!fillInfo.filled) {
          console.log('⏳ LIMIT order still pending fill; protective orders will be skipped for now.');

          scheduleProtectiveOrdersForPendingLimitOrder({
            symbol,
            orderId: results.entry.orderId,
            action,
            leverage,
            hedgeMode,
            stopLoss,
            trailingStop,
            takeProfit,
            limitPrice
          });

          results.pendingProtectiveOrders = true;
          results.backgroundProtectionMonitor = true;
          results.calculations = {
            entryPrice: limitPrice,
            quantity: parseFloat(results.entry.origQty),
            leverage,
            effectiveFee: calculateEffectiveFee(leverage),
            isLong
          };

          if (fillInfo.order?.status) {
            results.entry.status = fillInfo.order.status;
          }

          return results;
        }

        results.entry = {
          ...results.entry,
          status: fillInfo.order?.status || 'FILLED',
          price: fillInfo.entryPrice,
          executedQty: String(fillInfo.executedQty)
        };

        entryPrice = fillInfo.entryPrice;
        quantity = fillInfo.executedQty;

        console.log('✅ LIMIT order filled; placing protective orders now.', {
          entryPrice,
          quantity
        });
      } else {
        // Default: MARKET order
        results.entry = await placeMarketOrder({
          symbol,
          side,
          notional,
          leverage,
          marginType,
          hedgeMode
        });

        entryPrice = parseFloat(results.entry.price);
        quantity = parseFloat(results.entry.executedQty);
      }
      
      // Continue with SL/TP placement (for MARKET or FILLED LIMIT)
      
      console.log('🎯 Entry filled - Using price for SL/TP calculations:', entryPrice);
      console.log('📊 Quantity:', quantity, '| Leverage:', leverage, '| Side:', side);
      
      // Validate we have valid entry price and quantity before placing conditional orders
      if (!entryPrice || entryPrice <= 0) {
        throw new Error(`Invalid entry price: ${entryPrice}. Cannot place stop loss/take profit orders.`);
      }
      
      if (!quantity || quantity <= 0) {
        // Try to get quantity from origQty as fallback
        quantity = parseFloat(results.entry.origQty) || parseFloat(results.entry.quantity);
        if (!quantity || quantity <= 0) {
          throw new Error(`Invalid quantity: ${quantity}. Cannot place stop loss/take profit orders.`);
        }
      }

      // Store calculation details for debugging/display
      const leverageForCalc = isSpotMarket ? 1 : leverage;
      results.calculations = {
        entryPrice,
        quantity,
        leverage: leverageForCalc,
        effectiveFee: calculateEffectiveFee(leverageForCalc),
        isLong
      };

      if (isSpotMarket) {
        console.log('📊 Spot market — using Spot order API for protective orders');
      }

      // ===== SPOT MARKET: Pre-calculate SL/TP prices and use OCO if both needed =====
      // Binance Spot doesn't allow two separate exit orders on the same balance.
      // If both SL and TP are enabled, we MUST use a single OCO order (one-cancels-other).
      // If only one is enabled, place it as a standalone order.
      if (isSpotMarket) {
        let spotSLPrice = null;
        let spotSLCalcDetails = null;
        let spotTPPrice = null;
        let spotTPCalcDetails = null;
        let spotTPQuantityRatio = 1;

        // Pre-calculate SL price
        if (stopLoss && stopLoss.enabled && stopLoss.initialStopLossEnabled && stopLoss.initialStopLoss) {
          const isPrice = stopLoss.initialStopLoss.type === 'price';
          const inputValue = extractValue(stopLoss.initialStopLoss);
          if (isPrice) {
            spotSLPrice = inputValue;
            spotSLCalcDetails = {
              inputType: 'price',
              inputPrice: inputValue,
              stopPrice: spotSLPrice,
              source: 'user_price_input'
            };
          } else {
            const initialStopLossPct = inputValue;
            const leverageAdjustedSL = Math.abs(initialStopLossPct);
            spotSLPrice = calculateStopPrice(entryPrice, leverageAdjustedSL, isLong);
            spotSLCalcDetails = {
              inputType: 'percentage',
              inputPercentage: initialStopLossPct,
              leverageAdjustedPercentage: leverageAdjustedSL,
              stopPrice: spotSLPrice,
              source: 'user_percentage_input'
            };
          }
          results.calculations.initialStopLoss = spotSLCalcDetails;
          console.log('🎯 Spot SL price calculated:', spotSLPrice);
        }

        // Pre-calculate TP price (first level only for OCO)
        const tpLevels = takeProfit?.enabled && takeProfit.levels?.length > 0 ? takeProfit.levels : [];
        if (tpLevels.length > 0) {
          const firstLevel = tpLevels[0];
          const targetData = firstLevel.target || firstLevel.targetPct;
          const isTargetPrice = targetData && targetData.type === 'price';
          const targetValue = extractValue(targetData);
          const closePctValue = firstLevel.closePct || 100;

          if (isTargetPrice) {
            spotTPPrice = targetValue;
          } else {
            spotTPPrice = calculateTakeProfitPrice(entryPrice, targetValue, 1, isLong);
          }
          spotTPQuantityRatio = Math.abs(closePctValue) / 100;

          spotTPCalcDetails = {
            targetPct: isTargetPrice ? null : Math.abs(targetValue),
            targetPrice: spotTPPrice,
            closePct: Math.abs(closePctValue),
            closeQuantity: quantity * spotTPQuantityRatio
          };
          results.calculations.takeProfit = [spotTPCalcDetails];
          console.log('🎯 Spot TP price calculated:', spotTPPrice);
        }

        // Place OCO if both SL and TP, single TP level, 100% close
        if (spotSLPrice && spotTPPrice && tpLevels.length === 1 && Math.abs(spotTPQuantityRatio - 1) < 0.001) {
          try {
            console.log('📝 Spot MARKET: Using OCO (SL + TP linked, one-cancels-other)');
            const ocoResult = await placeSpotOCO({
              symbol,
              side: closeSide,
              quantity,
              stopLossPrice: spotSLPrice,
              takeProfitPrice: spotTPPrice,
              isLong
            });

            // Parse OCO response - orderReports contains the two orders
            const orders = ocoResult.orderReports || ocoResult.orders || [];
            if (orders.length >= 1) {
              results.stopLossOrders.push({
                ...orders.find(o => o.type === 'STOP_LOSS' || o.type === 'STOP_LOSS_LIMIT') || orders[0],
                type: 'initial',
                stopPrice: spotSLPrice,
                ...spotSLCalcDetails,
                source: 'spot_oco'
              });
            }
            if (orders.length >= 2) {
              results.takeProfitOrders.push({
                ...orders.find(o => o.type === 'TAKE_PROFIT' || o.type === 'TAKE_PROFIT_LIMIT') || orders[1],
                level: 1,
                targetPrice: spotTPPrice,
                ...spotTPCalcDetails,
                source: 'spot_oco'
              });
            }
            console.log('✅ Spot OCO placed successfully (SL + TP linked)');
          } catch (error) {
            console.error('❌ Spot OCO failed:', error.message);
            results.errors.push({ type: 'spotOCO', error: error.message });
            // Fallback: try placing SL alone
            try {
              console.log('🔄 Falling back to SL-only order');
              const slOrder = await placeSpotStopLoss({ symbol, side: closeSide, quantity, stopPrice: spotSLPrice });
              results.stopLossOrders.push({ ...slOrder, type: 'initial', stopPrice: spotSLPrice, ...spotSLCalcDetails, source: 'spot_fallback' });
            } catch (slErr) {
              results.errors.push({ type: 'initialStopLoss', error: slErr.message });
            }
          }
        } else {
          // Place TP orders FIRST (each locks a portion of the balance), then SL for remaining.
          // On Binance Spot, each pending SELL order locks the base asset quantity.
          // If SL (100%) is placed first, no balance remains for TP orders.
          let tpAllocatedQuantity = 0;

          if (tpLevels.length > 0) {
            for (const level of tpLevels) {
              try {
                const targetData = level.target || level.targetPct;
                const isTargetPrice = targetData && targetData.type === 'price';
                const targetValue = extractValue(targetData);
                const closePctValue = level.closePct || 100;

                let tpPrice;
                if (isTargetPrice) {
                  tpPrice = targetValue;
                } else {
                  tpPrice = calculateTakeProfitPrice(entryPrice, targetValue, 1, isLong);
                }

                const tpQuantity = quantity * (Math.abs(closePctValue) / 100);
                const tpOrder = await placeSpotTakeProfit({ symbol, side: closeSide, quantity: tpQuantity, stopPrice: tpPrice });
                results.takeProfitOrders.push({
                  ...tpOrder,
                  level: tpLevels.indexOf(level) + 1,
                  targetPrice: tpPrice,
                  closePct: Math.abs(closePctValue),
                  quantity: tpQuantity,
                  source: 'spot_individual'
                });
                tpAllocatedQuantity += tpQuantity;
              } catch (error) {
                const levelNum = tpLevels.indexOf(level) + 1;
                results.errors.push({ type: 'takeProfit', level: levelNum, error: error.message });
              }
            }
          }

          // Place SL for the remaining quantity not locked by TP orders
          if (spotSLPrice) {
            const slQuantity = quantity - tpAllocatedQuantity;
            if (slQuantity > 0) {
              try {
                const slOrder = await placeSpotStopLoss({ symbol, side: closeSide, quantity: slQuantity, stopPrice: spotSLPrice });
                results.stopLossOrders.push({ ...slOrder, type: 'initial', stopPrice: spotSLPrice, ...spotSLCalcDetails, source: 'user_input' });
                if (tpAllocatedQuantity > 0) {
                  console.warn(`⚠️ Spot: SL placed for partial quantity (${slQuantity}) — TP orders locked ${tpAllocatedQuantity}`);
                }
              } catch (error) {
                results.errors.push({ type: 'initialStopLoss', error: error.message });
              }
            } else {
              console.warn('⚠️ Spot: Stop loss skipped — all quantity is locked by take profit orders');
              results.errors.push({ type: 'initialStopLoss', error: 'Stop loss could not be placed — all balance is allocated to take profit orders. Use 1 TP level for OCO (linked SL+TP) protection.' });
            }
          }
        }

        // Market stop levels are monitoring-only (no Binance orders placed)
        if (stopLoss && stopLoss.levelsEnabled && stopLoss.levels && stopLoss.levels.length > 0) {
          results.marketStopLevels = stopLoss.levels.map(level => {
            const triggerData = level.trigger || level.triggerPct;
            const newStopData = level.newStop || level.newStopPct;
            const isTriggerPrice = triggerData && triggerData.type === 'price';
            const isNewStopPrice = newStopData && newStopData.type === 'price';
            const triggerValue = extractValue(triggerData);
            const newStopValue = extractValue(newStopData);

            let triggerPrice = isTriggerPrice ? triggerValue : calculateTakeProfitPrice(entryPrice, triggerValue, 1, isLong);
            let newStopPrice = isNewStopPrice ? newStopValue : calculateStopPrice(entryPrice, Math.abs(newStopValue), isLong);

            return {
              triggerPct: isTriggerPrice ? null : Math.abs(triggerValue),
              triggerPrice,
              newStopPct: isNewStopPrice ? null : Math.abs(newStopValue),
              newStopPrice,
              status: 'pending'
            };
          });
        }

        // Trailing stop not supported on Spot
        if (trailingStop && trailingStop.enabled && trailingStop.levels && trailingStop.levels.length > 0) {
          console.warn('⚠️ Trailing stop is not supported on Spot. Skipping.');
          results.errors.push({ type: 'trailingStop', error: 'Trailing stop is not supported on Spot market. Use Futures for trailing stop functionality.' });
        }

        // Breakeven protection (monitoring only)
        if (trailingStop && trailingStop.breakevenProtection && trailingStop.breakevenProtection.enabled) {
          const triggerData = trailingStop.breakevenProtection.trigger || trailingStop.breakevenProtection.triggerPct;
          const triggerValue = extractValue(triggerData);
          const isTriggerPrice = triggerData && triggerData.type === 'price';
          let breakevenTriggerPrice = isTriggerPrice ? triggerValue : (triggerValue > 0 ? calculateTakeProfitPrice(entryPrice, triggerValue, 1, isLong) : null);
          results.breakevenProtection = {
            enabled: true,
            triggerPct: isTriggerPrice ? null : (triggerValue || 'on_any_tp'),
            triggerPrice: breakevenTriggerPrice,
            breakevenPrice: entryPrice,
            status: 'pending'
          };
        }

        // Fee protection (monitoring only)
        if (trailingStop && trailingStop.feeProtection && trailingStop.feeProtection.enabled) {
          const triggerData = trailingStop.feeProtection.trigger || trailingStop.feeProtection.triggerPct;
          const triggerValue = extractValue(triggerData);
          const isTriggerPrice = triggerData && triggerData.type === 'price';
          let feeProtectionTriggerPrice = isTriggerPrice ? triggerValue : (triggerValue > 0 ? calculateTakeProfitPrice(entryPrice, triggerValue, 1, isLong) : null);
          results.feeProtection = {
            enabled: true,
            triggerPct: isTriggerPrice ? null : triggerValue,
            triggerPrice: feeProtectionTriggerPrice,
            protectedPct: 0.15,
            note: 'When trigger profit is reached, stop loss moves to 0.15% above entry (profit side)',
            status: 'monitoring'
          };
        }

        return results;
      }

      // ===== FUTURES PATH (below) =====
      // ===== 1. INITIAL STOP LOSS =====
      // Initial stop loss percentage is divided by leverage for actual price stop
      // Example: 4% stop loss with 10x leverage = 0.4% price movement
      // OR if price type is selected, use exact price for stop loss
      if (stopLoss && stopLoss.enabled && stopLoss.initialStopLossEnabled && stopLoss.initialStopLoss) {
        try {
          let stopPrice;
          let calculationDetails;
          // Check if user specified exact price or percentage
          const isPrice = stopLoss.initialStopLoss.type === 'price';
          const inputValue = extractValue(stopLoss.initialStopLoss);
          
          if (isPrice) {
            // User specified exact price - use it directly for the stop loss order
            stopPrice = inputValue;
            calculationDetails = {
              inputType: 'price',
              inputPrice: inputValue,
              stopPrice: stopPrice,
              source: 'user_price_input'
            };
            console.log('🎯 Initial Stop Loss: Using user-specified price:', stopPrice);
          } else {
            // User specified percentage
            const initialStopLossPct = inputValue;

            const leverageAdjustedSL = calculateLeverageAdjustedStopLoss(initialStopLossPct, leverage);

            stopPrice = calculateStopPrice(entryPrice, leverageAdjustedSL, isLong);
            calculationDetails = {
              inputType: 'percentage',
              inputPercentage: initialStopLossPct,
              leverageAdjustedPercentage: leverageAdjustedSL,
              stopPrice: stopPrice,
              source: 'user_percentage_input'
            };
            console.log('🎯 Initial Stop Loss: Calculated from percentage:', initialStopLossPct + '%', '→', stopPrice);
          }

          results.calculations.initialStopLoss = calculationDetails;

          {
            let slOrder;
            let stopPriceUsed = stopPrice;
            let stopWorkingType = 'CONTRACT_PRICE';
            let stopPlacementAttempts = 1;

            const stopPlacement = await placeStopLossWithRetry({
              symbol,
              side: closeSide,
              quantity,
              stopPrice,
              hedgeMode,
              positionSide
            });
            slOrder = stopPlacement.order;
            stopPriceUsed = stopPlacement.stopPriceUsed;
            stopWorkingType = stopPlacement.workingType;
            stopPlacementAttempts = stopPlacement.attempts;

            results.stopLossOrders.push({
              ...slOrder,
              type: 'initial',
              stopPrice: stopPriceUsed,
              workingType: stopWorkingType,
              placementAttempts: stopPlacementAttempts,
              ...calculationDetails,
              source: 'user_input'
            });
          }
        } catch (error) {
          results.errors.push({ type: 'initialStopLoss', error: error.message });
        }
      }

      // ===== 2. MARKET STOP LEVELS (Dynamic Stop Loss Adjustment) =====
      // These are triggers for adjusting stop loss as profit increases
      // When profit reaches triggerPct, the stop loss moves to newStopPct (locking in profit)
      // For LONG: new stop is ABOVE entry to lock profit
      // For SHORT: new stop is BELOW entry to lock profit
      // Note: Uses Math.abs() to handle both positive and negative user inputs
      if (stopLoss && stopLoss.levelsEnabled && stopLoss.levels && stopLoss.levels.length > 0) {
        results.marketStopLevels = stopLoss.levels.map(level => {
          // Determine if trigger and newStop are price or percentage based
          const triggerData = level.trigger || level.triggerPct;
          const newStopData = level.newStop || level.newStopPct;
          
          const isTriggerPrice = triggerData && triggerData.type === 'price';
          const isNewStopPrice = newStopData && newStopData.type === 'price';
          
          const triggerValue = extractValue(triggerData);
          const newStopValue = extractValue(newStopData);
          
          // Calculate trigger price
          let triggerPrice;
          if (isTriggerPrice) {
            triggerPrice = triggerValue;
          } else {
            triggerPrice = calculateTakeProfitPrice(entryPrice, triggerValue, leverage, isLong);
          }
          
          // Calculate new stop price
          let newStopPrice;
          if (isNewStopPrice) {
            newStopPrice = newStopValue;
          } else {
            const leverageAdjustedNewStop = calculateLeverageAdjustedStopLoss(newStopValue, leverage);
            newStopPrice = calculateTakeProfitPrice(entryPrice, leverageAdjustedNewStop, leverage, isLong);
          }

          return {
            triggerPct: isTriggerPrice ? null : Math.abs(triggerValue),
            triggerPrice,
            newStopPct: isNewStopPrice ? null : Math.abs(newStopValue),
            newStopPrice,
            status: 'pending' // Will be updated by position monitor
          };
        });
      }

      // ===== 3. TRAILING STOP LOSS =====
      // Activation: When profit reaches activationPct % or specific price
      // Callback Rate: Trails peak price by callbackRate % (NOT affected by leverage)
      // This is a PRICE percentage, not account percentage
      // Note: Uses Math.abs() to handle both positive and negative user inputs
      // Special Case: If profitPct is 0 or blank, trailing stop activates IMMEDIATELY
      if (trailingStop && trailingStop.enabled && trailingStop.levels && trailingStop.levels.length > 0) {
        for (const level of trailingStop.levels) {
          try {
            // Extract values - handle both old format and new format from popup
            const activationData = level.activation || level.profitPct;
            const callbackData = level.callback || level.callbackRate;
            
            const isActivationPrice = activationData && activationData.type === 'price';
            const isCallbackPrice = callbackData && callbackData.type === 'price';
            
            const activationValue = extractValue(activationData);
            const callbackValue = extractValue(callbackData);
            
            // Callback rate is the trailing distance - NOT adjusted by leverage
            // For price type, this would be an absolute price difference (less common)
            // For percentage type, this is the retracement % from peak
            const callbackRate = Math.abs(callbackValue);
            
            // Activation: Binance requires activation price (does not support 0% / immediate)
            // Minimum 0.1% activation profit enforced
            let activationPrice = null;
            const profitPct = Math.max(Math.abs(activationValue) || 0.1, 0.1);
            
            if (isActivationPrice) {
              // User specified exact activation price
              activationPrice = activationValue;
              console.log(`[Trailing Stop] Activation at exact price: ${activationPrice}`);
            } else {
              // Activation price is where trailing stop becomes active
              // This profit % IS divided by leverage for actual price movement
              // Example: 1% PNL with 10x leverage = 0.1% price movement
              activationPrice = calculateTakeProfitPrice(
                entryPrice,
                profitPct,
                leverage,
                isLong
              );
              
              const expectedPriceMovePct = profitPct / leverage;
              console.log(`[Trailing Stop] Activation at ${profitPct}% PNL (${expectedPriceMovePct.toFixed(2)}% price): ${entryPrice} → ${activationPrice.toFixed(8)}`);
            }

            results.calculations.trailingStop = results.calculations.trailingStop || [];
            results.calculations.trailingStop.push({
              activationProfitPct: profitPct,
              activationPrice: activationPrice,
              callbackRate: callbackRate,
              expectedPriceMovePct: `${(profitPct / leverage).toFixed(2)}%`,
              note: 'Activation profit % is PNL (ROI), divided by leverage for price movement. Callback rate is price-based, NOT leverage-adjusted'
            });

            const tsOrder = await placeTrailingStop({
              symbol,
              side: closeSide,
              quantity,
              callbackRate: callbackRate,
              activationPrice,
              hedgeMode,
              positionSide
            });
            results.trailingStopOrders.push({
              ...tsOrder,
              activationProfitPct: profitPct,
              callbackRate: callbackRate
            });
          } catch (error) {
            console.error(`❌ Trailing Stop Level failed:`, error.message, error.code || '');
            results.errors.push({ type: 'trailingStop', error: error.message });
          }
        }
      }

      // ===== 4. BREAKEVEN PROTECTION =====
      // When any Take Profit level is hit, stop loss moves to entry price
      // This is tracked in the position monitor, here we just record the config
      if (trailingStop && trailingStop.breakevenProtection && trailingStop.breakevenProtection.enabled) {
        const triggerData = trailingStop.breakevenProtection.trigger || trailingStop.breakevenProtection.triggerPct;
        const isTriggerPrice = triggerData && triggerData.type === 'price';
        const triggerValue = extractValue(triggerData);
        
        let breakevenTriggerPrice = null;
        if (isTriggerPrice) {
          breakevenTriggerPrice = triggerValue;
        } else if (triggerValue > 0) {
          breakevenTriggerPrice = calculateTakeProfitPrice(entryPrice, triggerValue, leverageForCalc, isLong);
        }
        
        results.breakevenProtection = {
          enabled: true,
          triggerPct: isTriggerPrice ? null : (triggerValue || 'on_any_tp'),
          triggerPrice: breakevenTriggerPrice,
          breakevenPrice: entryPrice,
          status: 'pending'
        };
      }

      // ===== 5. FEE PROTECTION =====
      // Dynamic feature: When profit trigger is reached, stop loss moves to 0.15% ABOVE entry
      // This locks in minimum profit to cover fees (~0.1%) + buffer (0.05%)
      // Activation is handled by position-monitor.js, not at trade placement
      if (trailingStop && trailingStop.feeProtection && trailingStop.feeProtection.enabled) {
        const triggerData = trailingStop.feeProtection.trigger || trailingStop.feeProtection.triggerPct;
        const isTriggerPrice = triggerData && triggerData.type === 'price';
        const triggerValue = extractValue(triggerData);
        
        let feeProtectionTriggerPrice = null;
        if (isTriggerPrice) {
          feeProtectionTriggerPrice = triggerValue;
        } else if (triggerValue > 0) {
          feeProtectionTriggerPrice = calculateTakeProfitPrice(entryPrice, triggerValue, leverageForCalc, isLong);
        }
        
        results.feeProtection = {
          enabled: true,
          triggerPct: isTriggerPrice ? null : triggerValue,
          triggerPrice: feeProtectionTriggerPrice,
          protectedPct: 0.15,
          note: 'When trigger profit is reached, stop loss moves to 0.15% above entry (profit side)',
          status: 'monitoring'
        };
      }

      // ===== 6. TAKE PROFIT =====
      // Multiple levels with target % or price and close % of position
      // These are price-based percentages from entry or exact prices
      // Note: Uses Math.abs() to handle both positive and negative user inputs
      if (takeProfit && takeProfit.enabled && takeProfit.levels && takeProfit.levels.length > 0) {
        let remainingQuantity = quantity;
        
        for (const level of takeProfit.levels) {
          try {
            // Extract values - handle both old format and new format from popup
            const targetData = level.target || level.targetPct;
            const isTargetPrice = targetData && targetData.type === 'price';
            const targetValue = extractValue(targetData);
            const closePctValue = level.closePct || 0;
            
            // Calculate TP price
            let tpPrice;
            if (isTargetPrice) {
              tpPrice = targetValue;
            } else {
              // Spot uses raw price movement (equivalent to leverage=1).
              tpPrice = calculateTakeProfitPrice(entryPrice, targetValue, leverageForCalc, isLong);
            }
            
            // Calculate quantity to close at this level (use Math.abs for closePct)
            const tpQuantity = quantity * (Math.abs(closePctValue) / 100);

            results.calculations.takeProfit = results.calculations.takeProfit || [];
            results.calculations.takeProfit.push({
              targetPct: isTargetPrice ? null : Math.abs(targetValue),
              targetPrice: tpPrice,
              closePct: Math.abs(closePctValue),
              closeQuantity: tpQuantity
            });

            const tpOrder = await placeTakeProfit({
              symbol,
              side: closeSide,
              quantity: tpQuantity,
              price: tpPrice,
              hedgeMode,
              positionSide
            });
            results.takeProfitOrders.push({
              ...tpOrder,
              level: takeProfit.levels.indexOf(level) + 1,
              targetPct: isTargetPrice ? null : Math.abs(targetValue),
              targetPrice: tpPrice,
              closePct: Math.abs(closePctValue),
              quantity: tpQuantity // Store actual quantity for position updates
            });
            
            console.log(`✅ TP Level ${takeProfit.levels.indexOf(level) + 1} placed: ${isTargetPrice ? 'Price ' + tpPrice.toFixed(8) : Math.abs(targetValue) + '% @ ' + tpPrice.toFixed(8)}`);
            
            remainingQuantity -= tpQuantity;
          } catch (error) {
            const levelNum = takeProfit.levels.indexOf(level) + 1;
            console.error(`❌ TP Level ${levelNum} FAILED:`, error.message);
            results.errors.push({ 
              type: 'takeProfit', 
              level: levelNum,
              error: error.message 
            });
          }
        }
      }

      return results;
    } catch (error) {
      results.errors.push({ type: 'entry', error: error.message });
      throw error;
    }
  }

  /**
   * Update stop loss to a new price (used for market stop levels and breakeven)
   */
  async function updateStopLoss(params) {
    const {
      symbol,
      orderId,
      newStopPrice,
      quantity,
      side,
      hedgeMode,
      positionSide
    } = params;

    const isSpot = currentConfig.marketType === 'SPOT';

    // Cancel ALL existing conditional stop orders for this symbol to prevent duplicates.
    // This is more robust than cancelling by single orderId, which can silently fail.
    try {
      if (isSpot) {
        // Spot uses regular order cancel via DELETE /api/v3/order
        if (orderId) {
          await signedRequest('DELETE', getOrderEndpoint(), {
            symbol: symbol.toUpperCase(),
            orderId: orderId
          });
        }
      } else {
        // Futures: cancel the specific order first
        if (orderId) {
          try {
            await cancelAlgoOrder(symbol, orderId);
            console.log(`✅ Cancelled specific stop order ${orderId}`);
          } catch (e) {
            console.warn(`⚠️ Could not cancel specific order ${orderId}:`, e.message);
          }
        }

        // Then also cancel ALL remaining STOP_MARKET orders for this symbol as a safety net
        try {
          const openOrders = await getOpenAlgoOrders(symbol);
          const stopOrders = openOrders.filter(o =>
            (o.type === 'STOP_MARKET' || o.algoType === 'CONDITIONAL') &&
            o.symbol === symbol.toUpperCase() &&
            (!positionSide || o.positionSide === positionSide || o.positionSide === 'BOTH')
          );
          for (const order of stopOrders) {
            const oid = order.algoId || order.orderId;
            if (oid && oid.toString() !== orderId?.toString()) {
              try {
                await cancelAlgoOrder(symbol, oid);
                console.log(`🧹 Cleaned up stale stop order ${oid}`);
              } catch (e) {
                console.warn(`⚠️ Could not cancel stale order ${oid}:`, e.message);
              }
            }
          }
        } catch (e) {
          console.warn('⚠️ Could not query open orders for cleanup:', e.message);
        }
      }
    } catch (error) {
      console.warn('Could not cancel existing stop loss:', error.message);
    }

    // Place new stop loss at the updated price
    if (isSpot) {
      return placeSpotStopLoss({
        symbol,
        side,
        quantity,
        stopPrice: newStopPrice
      });
    }
    return placeStopLoss({
      symbol,
      side,
      quantity,
      stopPrice: newStopPrice,
      hedgeMode,
      positionSide
    });
  }

  /**
   * Move stop loss to breakeven (entry price)
   */
  async function moveToBreakeven(params) {
    const {
      symbol,
      orderId,
      entryPrice,
      quantity,
      side,
      hedgeMode,
      positionSide
    } = params;

    return updateStopLoss({
      symbol,
      orderId,
      newStopPrice: entryPrice,
      quantity,
      side,
      hedgeMode,
      positionSide
    });
  }

  /**
   * Move stop loss to fee protection level (0.15% above entry for profit)
   * Locks in minimum profit to cover trading fees + small buffer
   */
  async function moveToFeeProtection(params) {
    const {
      symbol,
      orderId,
      entryPrice,
      leverage,
      quantity,
      side,
      isLong,
      hedgeMode,
      positionSide
    } = params;

    // Calculate 0.15% ABOVE entry (profit side) - FIXED PRICE PERCENTAGE, NOT LEVERAGE-ADJUSTED
    // This is a direct 0.15% price movement to cover fees, regardless of leverage
    const FEE_PROTECTION_PCT = 0.15; // 0.15% price movement above entry
    const newStopPrice = isLong 
      ? entryPrice * (1 + FEE_PROTECTION_PCT / 100)  // LONG: 0.15% above entry
      : entryPrice * (1 - FEE_PROTECTION_PCT / 100); // SHORT: 0.15% below entry
    
    console.log(`[Fee Protection] Moving stop to ${FEE_PROTECTION_PCT}% above entry: ${entryPrice} → ${newStopPrice.toFixed(8)}`);

    return updateStopLoss({
      symbol,
      orderId,
      newStopPrice,
      quantity,
      side,
      hedgeMode,
      positionSide
    });
  }

  // Public API
  return {
    configure,
    forceTimeSync,
    testConnection,
    getExchangeInfo,
    validateSymbol,
    searchSymbols,
    getPrice,
    getMarkPrice,
    setLeverage,
    setMarginType,
    setPositionMode,
    getCurrentPositionMode,
    ensurePositionMode,
    placeMarketOrder,
    placeLimitOrder,
    placeStopLoss,
    placeTrailingStop,
    placeTakeProfit,
    placeSpotStopLoss,
    placeSpotTakeProfit,
    placeSpotOCO,
    placeSpotOTOCO,
    placeSpotOTO,
    getOpenOrders,
    getOpenAlgoOrders,
    cancelAlgoOrder,
    cancelAlgoOrdersBySymbolAndPosition,
    cancelAllOrders,
    cancelLimitOrdersByPositionSide,
    getPositions,
    getUserTrades,
    getAllOrders,
    getAccountUid,
    fetchSpotAccountUid,
    getIncomeHistory,
    getTradedSymbols,
    exitSpotPosition,
    closeAllPositions,
    executeTrade,
    updateStopLoss,
    moveToBreakeven,
    moveToFeeProtection,
    calculateEffectiveFee,
    calculateLeverageAdjustedStopLoss,
    calculateStopPrice,
    calculateTakeProfitPrice,
    getBaseUrl,
    getConfig,
    getWsUrl,
    BinanceError
  };
})();

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = BinanceAPI;
}

// Make BinanceAPI available globally for websocket.js
if (typeof window !== 'undefined') {
  window.BinanceAPI = BinanceAPI;
}
