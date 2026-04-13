/**
 * GET /api/admin/user-details?uid=xxx
 * Get full user details including profiles and trades
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const { decrypt, maskApiKey } = require('../../lib/encryption');
const admin = require('firebase-admin');

async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.query?.uid;
  if (!uid) return res.status(400).json({ error: 'uid query parameter is required' });

  try {
    // Get Firestore user data
    const userDoc = await db.collection('users').doc(uid).get();
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' });
    }
    const userData = userDoc.data();

    // Get Firebase Auth data
    let authData = {};
    try {
      const authUser = await admin.auth().getUser(uid);
      authData = {
        disabled: authUser.disabled,
        emailVerified: authUser.emailVerified,
        lastLoginAt: authUser.metadata?.lastSignInTime || null,
        creationTime: authUser.metadata?.creationTime || null,
        isAdmin: authUser.customClaims?.admin === true,
        providers: authUser.providerData?.map(p => p.providerId) || []
      };
    } catch (authErr) {
      console.warn('Could not get auth user:', authErr.message);
    }

    // Get user profiles
    const profilesSnap = await db.collection('users').doc(uid)
      .collection('profiles').orderBy('createdAt', 'desc').get();
    
    const profiles = profilesSnap.docs.map(doc => {
      const data = doc.data();
      const decryptedApiKey = decrypt(data.apiKeyEncrypted);
      return {
        id: doc.id,
        name: data.name,
        type: data.type,
        enabled: data.enabled !== false,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
        updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : data.updatedAt,
        hasApiKey: !!data.apiKeyEncrypted,
        hasSecretKey: !!data.secretKeyEncrypted,
        apiKeyMasked: maskApiKey(decryptedApiKey)
      };
    });

    // Get user trades
    const tradesSnap = await db.collection('users').doc(uid)
      .collection('trades').orderBy('createdAt', 'desc').limit(50).get();
    
    const trades = tradesSnap.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        symbol: data.symbol || '—',
        side: data.side || '—',
        type: data.type || '—',
        market: data.market || 'spot',
        quantity: data.quantity || 0,
        price: data.price || 0,
        status: data.status || '—',
        pnl: data.pnl || null,
        profileId: data.profileId || null,
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt,
        closedAt: data.closedAt?.toDate ? data.closedAt.toDate().toISOString() : data.closedAt
      };
    });

    // Get subscription logs for this user
    const logsSnap = await db.collection('subscription_logs')
      .where('userId', '==', uid)
      .orderBy('timestamp', 'desc')
      .limit(20)
      .get();

    const subscriptionLogs = logsSnap.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        event: data.event,
        data: data.data,
        timestamp: data.timestamp?.toDate ? data.timestamp.toDate().toISOString() : data.timestamp
      };
    });

    const createdAt = userData.createdAt?.toDate ? userData.createdAt.toDate().toISOString() : userData.createdAt;

    res.status(200).json({
      uid,
      email: userData.email || '',
      displayName: userData.displayName || null,
      role: userData.role || 'user',
      createdAt,
      subscription: userData.subscription || { status: 'none', plan: null },
      settings: userData.settings || {},
      auth: authData,
      profiles,
      trades,
      subscriptionLogs,
      profileCount: profiles.length,
      tradeCount: trades.length
    });
  } catch (err) {
    console.error('User details error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
