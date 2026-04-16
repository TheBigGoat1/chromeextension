/**
 * /api/sync-history
 * POST - Sync trade history from Binance to Firebase.
 * Accepts full history dumps (income, trades, orders, positions)
 * and stores them as structured documents.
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
    type, profileId, profileName, symbol, side, marketType,
    entryOrderId, entryPrice, quantity, leverage, marginMode,
    hedgeMode, stopLoss, trailingStop, takeProfit,
    binanceIncome, binanceTrades, binanceOrders, binancePositions,
    tradedSymbols, executedAt, syncedAt
  } = req.body || {};

  try {
    const batch = db.batch();
    const userRef = db.collection('users').doc(uid);
    const now = admin.firestore.FieldValue.serverTimestamp();

    if (type === 'trade') {
      // Single trade execution record + full history dump
      const tradeDoc = {
        type: 'trade',
        profileId: profileId || null,
        profileName: profileName || null,
        symbol: symbol ? String(symbol).toUpperCase() : null,
        side: side || null,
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
        tradedSymbols: Array.isArray(tradedSymbols) ? tradedSymbols : [],
        executedAt: executedAt || new Date().toISOString(),
        createdAt: now
      };

      const tradeRef = userRef.collection('trades').doc();
      batch.set(tradeRef, tradeDoc);

      // Store raw Binance data as sub-collections for the trade
      if (Array.isArray(binanceIncome) && binanceIncome.length > 0) {
        const incomeRef = userRef.collection('history').doc(`income_${tradeRef.id}`);
        batch.set(incomeRef, { tradeId: tradeRef.id, type: 'income', records: binanceIncome.slice(0, 500), createdAt: now });
      }
      if (Array.isArray(binanceTrades) && binanceTrades.length > 0) {
        const tradesRef = userRef.collection('history').doc(`trades_${tradeRef.id}`);
        batch.set(tradesRef, { tradeId: tradeRef.id, type: 'binance_trades', records: binanceTrades.slice(0, 500), createdAt: now });
      }
      if (Array.isArray(binanceOrders) && binanceOrders.length > 0) {
        const ordersRef = userRef.collection('history').doc(`orders_${tradeRef.id}`);
        batch.set(ordersRef, { tradeId: tradeRef.id, type: 'binance_orders', records: binanceOrders.slice(0, 500), createdAt: now });
      }
      if (Array.isArray(binancePositions) && binancePositions.length > 0) {
        const posRef = userRef.collection('history').doc(`positions_${tradeRef.id}`);
        batch.set(posRef, { tradeId: tradeRef.id, type: 'binance_positions', records: binancePositions.slice(0, 100), createdAt: now });
      }

      await batch.commit();
      return res.status(200).json({ success: true, tradeId: tradeRef.id });

    } else if (type === 'sync') {
      // Full account sync — store latest snapshot
      const syncId = `${profileId || 'default'}_${marketType || 'USD_FUTURES'}`;

      const syncDoc = {
        type: 'sync',
        profileId: profileId || null,
        profileName: profileName || null,
        marketType: marketType || 'USD_FUTURES',
        tradedSymbols: Array.isArray(tradedSymbols) ? tradedSymbols : [],
        incomeCount: Array.isArray(binanceIncome) ? binanceIncome.length : 0,
        tradesCount: Array.isArray(binanceTrades) ? binanceTrades.length : 0,
        ordersCount: Array.isArray(binanceOrders) ? binanceOrders.length : 0,
        positionsCount: Array.isArray(binancePositions) ? binancePositions.length : 0,
        syncedAt: syncedAt || new Date().toISOString(),
        createdAt: now
      };

      const syncRef = userRef.collection('syncs').doc(syncId);

      // Read previous sync to detect changes
      const prevSync = await syncRef.get();
      const prevData = prevSync.exists ? prevSync.data() : null;
      const prevIncomeCount = prevData?.incomeCount || 0;
      const prevTradesCount = prevData?.tradesCount || 0;
      const prevOrdersCount = prevData?.ordersCount || 0;

      const newIncomeCount = Array.isArray(binanceIncome) ? binanceIncome.length : 0;
      const newTradesCount = Array.isArray(binanceTrades) ? binanceTrades.length : 0;
      const newOrdersCount = Array.isArray(binanceOrders) ? binanceOrders.length : 0;
      const newPositionsCount = Array.isArray(binancePositions) ? binancePositions.length : 0;

      const hasChanges = newIncomeCount !== prevIncomeCount ||
                         newTradesCount !== prevTradesCount ||
                         newOrdersCount !== prevOrdersCount;

      batch.set(syncRef, syncDoc, { merge: true });

      // Overwrite latest raw data
      if (Array.isArray(binanceIncome) && binanceIncome.length > 0) {
        const incRef = userRef.collection('history').doc(`income_${syncId}`);
        batch.set(incRef, { type: 'income', profileId, marketType, records: binanceIncome.slice(0, 500), updatedAt: now });
      }
      if (Array.isArray(binanceTrades) && binanceTrades.length > 0) {
        const trRef = userRef.collection('history').doc(`trades_${syncId}`);
        batch.set(trRef, { type: 'binance_trades', profileId, marketType, records: binanceTrades.slice(0, 500), updatedAt: now });
      }
      if (Array.isArray(binanceOrders) && binanceOrders.length > 0) {
        const orRef = userRef.collection('history').doc(`orders_${syncId}`);
        batch.set(orRef, { type: 'binance_orders', profileId, marketType, records: binanceOrders.slice(0, 500), updatedAt: now });
      }
      if (Array.isArray(binancePositions) && binancePositions.length > 0) {
        const posRef = userRef.collection('history').doc(`positions_${syncId}`);
        batch.set(posRef, { type: 'binance_positions', profileId, marketType, records: binancePositions.slice(0, 100), updatedAt: now });
      }

      await batch.commit();
      return res.status(200).json({
        success: true,
        syncId,
        hasChanges,
        counts: {
          income: { previous: prevIncomeCount, current: newIncomeCount },
          trades: { previous: prevTradesCount, current: newTradesCount },
          orders: { previous: prevOrdersCount, current: newOrdersCount },
          positions: newPositionsCount
        }
      });

    } else {
      return res.status(400).json({ error: 'Invalid type. Use "trade" or "sync".' });
    }
  } catch (err) {
    console.error('Sync history error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(handler))(req, res);
