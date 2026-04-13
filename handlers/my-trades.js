/**
 * /api/my-trades
 * GET - List the authenticated user's own trades
 */
const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { db } = require('../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uid } = req.user;

  try {
    const snap = await db.collection('users').doc(uid)
      .collection('trades').orderBy('createdAt', 'desc').limit(200).get();

    const trades = snap.docs.map(doc => {
      const d = doc.data();
      return {
        id: doc.id,
        symbol: d.symbol || '',
        side: d.side || '',
        type: d.type || 'market',
        quantity: d.quantity || 0,
        price: d.price || 0,
        market: d.market || 'spot',
        status: d.status || 'open',
        pnl: d.pnl ?? null,
        notes: d.notes || '',
        createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : d.createdAt
      };
    });

    res.status(200).json({ trades });
  } catch (err) {
    console.error('My trades error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(handler))(req, res);
