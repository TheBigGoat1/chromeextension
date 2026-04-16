/**
 * /api/save-trade
 * POST - Save trade execution data and Binance history to Firebase
 */
const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { db } = require('../lib/firebase');
const admin = require('firebase-admin');

async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uid } = req.user;
  const {
    symbol, side, marketType, entryOrderId, entryPrice, quantity,
    leverage, marginMode, hedgeMode, stopLoss, trailingStop, takeProfit,
    binanceTrades, binanceOrders, binancePositions, executedAt,
    profileId, profileName
  } = req.body || {};

  if (!symbol || !side) {
    return res.status(400).json({ error: 'Symbol and side are required' });
  }

  try {
    const tradeDoc = {
      symbol: String(symbol).toUpperCase(),
      side: String(side),
      profileId: profileId || null,
      profileName: profileName || null,
      marketType: marketType || 'USD_FUTURES',
      entryOrderId: entryOrderId || null,
      entryPrice: entryPrice != null ? Number(entryPrice) : null,
      quantity: quantity != null ? Number(quantity) : null,
      leverage: leverage != null ? Number(leverage) : 1,
      marginMode: marginMode || 'ISOLATED',
      hedgeMode: !!hedgeMode,
      stopLoss: stopLoss || null,
      trailingStop: trailingStop || null,
      takeProfit: takeProfit || null,
      binanceTrades: Array.isArray(binanceTrades) ? binanceTrades.slice(0, 100) : [],
      binanceOrders: Array.isArray(binanceOrders) ? binanceOrders.slice(0, 100) : [],
      binancePositions: Array.isArray(binancePositions) ? binancePositions.slice(0, 50) : [],
      executedAt: executedAt || new Date().toISOString(),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    };

    const docRef = await db.collection('users').doc(uid)
      .collection('trades').add(tradeDoc);

    res.status(200).json({ success: true, tradeId: docRef.id });
  } catch (err) {
    console.error('Save trade error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(handler))(req, res);
