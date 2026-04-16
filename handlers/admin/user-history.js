/**
 * GET /api/admin/user-history?uid=xxx
 * Get a user's synced trade history (syncs + history subcollections)
 * Query params:
 *   ?uid=xxx          (required)
 *   ?profileId=xxx    (optional filter)
 *   ?type=syncs|history|all (default: all)
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.query?.uid;
  if (!uid) return res.status(400).json({ error: 'uid query parameter is required' });

  const profileId = req.query?.profileId || null;
  const queryType = req.query?.type || 'all';

  try {
    const userRef = db.collection('users').doc(uid);

    // Verify user exists
    const userDoc = await userRef.get();
    if (!userDoc.exists) return res.status(404).json({ error: 'User not found' });
    const userData = userDoc.data();

    const result = {
      uid,
      email: userData.email || '',
      displayName: userData.displayName || null,
      trades: [],
      syncs: [],
      history: [],
      profiles: []
    };

    // Get profiles for context
    const profilesSnap = await userRef.collection('profiles').get();
    result.profiles = profilesSnap.docs.map(doc => {
      const d = doc.data();
      return { id: doc.id, name: d.name, type: d.type, enabled: d.enabled !== false };
    });

    // Get executions from user trades collection
    if (queryType === 'all') {
      let tradesQuery = userRef.collection('trades');
      if (profileId) tradesQuery = tradesQuery.where('profileId', '==', profileId);
      const tradesSnap = await tradesQuery.limit(300).get();
      result.trades = tradesSnap.docs.map(doc => {
        const d = doc.data();
        return {
          id: doc.id,
          ...d,
          createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : d.createdAt,
          updatedAt: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : d.updatedAt
        };
      });
    }

    // Get syncs
    if (queryType === 'syncs' || queryType === 'all') {
      let syncsQuery = userRef.collection('syncs');
      if (profileId) syncsQuery = syncsQuery.where('profileId', '==', profileId);
      const syncsSnap = await syncsQuery.limit(100).get();
      result.syncs = syncsSnap.docs.map(doc => {
        const d = doc.data();
        return {
          id: doc.id,
          ...d,
          createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : d.createdAt,
          syncedAt: d.syncedAt?.toDate ? d.syncedAt.toDate().toISOString() : d.syncedAt
        };
      });
    }

    // Get history records (income, trades, orders, positions)
    if (queryType === 'history' || queryType === 'all') {
      let histQuery = userRef.collection('history');
      if (profileId) histQuery = histQuery.where('profileId', '==', profileId);
      const histSnap = await histQuery.limit(200).get();
      result.history = histSnap.docs.map(doc => {
        const d = doc.data();
        return {
          id: doc.id,
          ...d,
          createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : d.createdAt,
          updatedAt: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : d.updatedAt
        };
      });
    }

    res.status(200).json(result);
  } catch (err) {
    console.error('Admin user-history error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
