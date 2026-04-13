/**
 * /api/admin/user-trades?uid=xxx
 * GET  - List trades for a user
 * POST - Create a trade for a user
 * PUT  - Update a trade
 * DELETE - Delete a trade (body: { uid, tradeId })
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const admin = require('firebase-admin');

async function handler(req, res) {
  switch (req.method) {
    case 'GET':
      return handleGet(req, res);
    case 'POST':
      return handlePost(req, res);
    case 'PUT':
      return handlePut(req, res);
    case 'DELETE':
      return handleDelete(req, res);
    default:
      return res.status(405).json({ error: 'Method not allowed' });
  }
}

async function handleGet(req, res) {
  const uid = req.query?.uid;
  if (!uid) return res.status(400).json({ error: 'uid query parameter is required' });

  try {
    const tradesSnap = await db.collection('users').doc(uid)
      .collection('trades').orderBy('createdAt', 'desc').limit(100).get();

    const trades = tradesSnap.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        symbol: data.symbol || '',
        side: data.side || '',
        type: data.type || 'market',
        quantity: data.quantity || 0,
        price: data.price || 0,
        stopLoss: data.stopLoss || null,
        takeProfit: data.takeProfit || null,
        market: data.market || 'spot',
        status: data.status || 'open',
        pnl: data.pnl || null,
        notes: data.notes || '',
        profileId: data.profileId || null,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
        updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : data.updatedAt,
        closedAt: data.closedAt?.toDate ? data.closedAt.toDate().toISOString() : data.closedAt
      };
    });

    res.status(200).json({ trades, total: trades.length });
  } catch (err) {
    console.error('Get trades error:', err);
    res.status(500).json({ error: err.message });
  }
}

async function handlePost(req, res) {
  const { uid, symbol, side, type, market, quantity, price, stopLoss, takeProfit, status, notes, profileId } = req.body || {};

  if (!uid) return res.status(400).json({ error: 'uid is required' });
  if (!symbol) return res.status(400).json({ error: 'symbol is required' });
  if (!side || !['buy', 'sell'].includes(side.toLowerCase())) {
    return res.status(400).json({ error: 'side must be buy or sell' });
  }

  try {
    const tradeData = {
      symbol: symbol.toUpperCase(),
      side: side.toLowerCase(),
      type: type || 'market',
      market: market || 'spot',
      quantity: Number(quantity) || 0,
      price: Number(price) || 0,
      stopLoss: stopLoss ? Number(stopLoss) : null,
      takeProfit: takeProfit ? Number(takeProfit) : null,
      status: status || 'open',
      pnl: null,
      notes: notes || '',
      profileId: profileId || null,
      createdBy: 'admin',
      adminUid: req.user.uid,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    const ref = await db.collection('users').doc(uid).collection('trades').add(tradeData);

    res.status(201).json({
      success: true,
      message: 'Trade created',
      trade: { id: ref.id, ...tradeData }
    });
  } catch (err) {
    console.error('Create trade error:', err);
    res.status(500).json({ error: err.message });
  }
}

async function handlePut(req, res) {
  const { uid, tradeId, symbol, side, type, market, quantity, price, stopLoss, takeProfit, status, pnl, notes } = req.body || {};

  if (!uid || !tradeId) {
    return res.status(400).json({ error: 'uid and tradeId are required' });
  }

  try {
    const docRef = db.collection('users').doc(uid).collection('trades').doc(tradeId);
    const doc = await docRef.get();
    if (!doc.exists) return res.status(404).json({ error: 'Trade not found' });

    const update = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    if (symbol !== undefined) update.symbol = symbol.toUpperCase();
    if (side !== undefined) update.side = side.toLowerCase();
    if (type !== undefined) update.type = type;
    if (market !== undefined) update.market = market;
    if (quantity !== undefined) update.quantity = Number(quantity);
    if (price !== undefined) update.price = Number(price);
    if (stopLoss !== undefined) update.stopLoss = stopLoss ? Number(stopLoss) : null;
    if (takeProfit !== undefined) update.takeProfit = takeProfit ? Number(takeProfit) : null;
    if (status !== undefined) {
      update.status = status;
      if (status === 'closed') {
        update.closedAt = admin.firestore.FieldValue.serverTimestamp();
      }
    }
    if (pnl !== undefined) update.pnl = Number(pnl);
    if (notes !== undefined) update.notes = notes;

    await docRef.update(update);

    res.status(200).json({ success: true, message: 'Trade updated' });
  } catch (err) {
    console.error('Update trade error:', err);
    res.status(500).json({ error: err.message });
  }
}

async function handleDelete(req, res) {
  const { uid, tradeId } = req.body || {};
  if (!uid || !tradeId) {
    return res.status(400).json({ error: 'uid and tradeId are required' });
  }

  try {
    const docRef = db.collection('users').doc(uid).collection('trades').doc(tradeId);
    const doc = await docRef.get();
    if (!doc.exists) return res.status(404).json({ error: 'Trade not found' });

    await docRef.delete();

    res.status(200).json({ success: true, message: 'Trade deleted' });
  } catch (err) {
    console.error('Delete trade error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
