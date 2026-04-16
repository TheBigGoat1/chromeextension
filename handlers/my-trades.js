/**
 * /api/my-trades
 * GET - List the authenticated user's trades, syncs, and raw history
 * Query params:
 *   ?type=trades|syncs|history  (default: trades)
 *   ?limit=N                    (default: 200)
 */
const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { db } = require('../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uid } = req.user;
  const queryType = req.query?.type || 'trades';
  const limit = Math.min(parseInt(req.query?.limit) || 200, 500);
  const profileId = req.query?.profileId || null;

  try {
    let collection;
    if (queryType === 'syncs') {
      collection = 'syncs';
    } else if (queryType === 'history') {
      collection = 'history';
    } else {
      collection = 'trades';
    }

    // history docs use updatedAt, syncs/trades use createdAt
    const orderField = (collection === 'history') ? 'updatedAt' : 'createdAt';

    const baseRef = db.collection('users').doc(uid).collection(collection);
    let snap;

    if (profileId) {
      // Filter by profileId — avoid composite index requirement by fetching
      // with just the where clause (no orderBy), then sort in code
      snap = await baseRef.where('profileId', '==', profileId).limit(limit).get();
    } else {
      // Try ordered query, fall back to unordered if index missing
      try {
        snap = await baseRef.orderBy(orderField, 'desc').limit(limit).get();
      } catch (indexErr) {
        console.warn(`my-trades: orderBy(${orderField}) failed, fetching unordered:`, indexErr.message);
        snap = await baseRef.limit(limit).get();
      }
    }

    const records = snap.docs.map(doc => {
      const d = doc.data();
      // Convert Firestore timestamps to ISO strings
      const result = { id: doc.id, ...d };
      if (result.createdAt?.toDate) result.createdAt = result.createdAt.toDate().toISOString();
      if (result.updatedAt?.toDate) result.updatedAt = result.updatedAt.toDate().toISOString();
      if (result.syncedAt?.toDate) result.syncedAt = result.syncedAt.toDate().toISOString();
      return result;
    });

    // Sort in code (handles both timestamp fields)
    records.sort((a, b) => {
      const ta = a[orderField] || a.createdAt || a.updatedAt || '';
      const tb = b[orderField] || b.createdAt || b.updatedAt || '';
      return tb > ta ? 1 : ta > tb ? -1 : 0;
    });

    res.status(200).json({ [collection]: records });
  } catch (err) {
    console.error('My trades error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(handler))(req, res);
