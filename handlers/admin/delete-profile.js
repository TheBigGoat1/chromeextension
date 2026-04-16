/**
 * POST /api/admin/delete-profile
 * Admin deletes an individual profile from a user's account
 * Also cleans up related trades, syncs, and history
 * Body: { uid, profileId }
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const admin = require('firebase-admin');

async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uid, profileId } = req.body || {};

  if (!uid) {
    return res.status(400).json({ error: 'User ID (uid) is required' });
  }
  if (!profileId) {
    return res.status(400).json({ error: 'Profile ID (profileId) is required' });
  }

  try {
    // Verify the user exists
    const userDoc = await db.collection('users').doc(uid).get();
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Verify the profile exists
    const userRef = db.collection('users').doc(uid);
    const profileRef = userRef.collection('profiles').doc(profileId);
    const profileDoc = await profileRef.get();
    if (!profileDoc.exists) {
      return res.status(404).json({ error: 'Profile not found' });
    }

    const profileData = profileDoc.data();
    const profileName = profileData.name || 'Unnamed';

    const batch = db.batch();
    
    // Delete the profile
    batch.delete(profileRef);
    
    // Delete related syncs
    const syncsSnap = await userRef.collection('syncs')
      .where('profileId', '==', profileId).get();
    syncsSnap.docs.forEach(syncDoc => {
      batch.delete(syncDoc.ref);
    });
    
    // Delete related trades
    const tradesSnap = await userRef.collection('trades')
      .where('profileId', '==', profileId).get();
    tradesSnap.docs.forEach(tradeDoc => {
      batch.delete(tradeDoc.ref);
    });
    
    // Delete related history entries
    const historySnap = await userRef.collection('history').get();
    historySnap.docs.forEach(histDoc => {
      const data = histDoc.data();
      if (data.profileId === profileId || 
          histDoc.id.includes(`_${profileId}_`) || 
          histDoc.id.endsWith(`_${profileId}`)) {
        batch.delete(histDoc.ref);
      }
    });
    
    await batch.commit();

    // Log the admin action
    await db.collection('admin_logs').add({
      action: 'delete_profile',
      targetUid: uid,
      profileId: profileId,
      profileName: profileName,
      deletedSyncs: syncsSnap.size,
      deletedTrades: tradesSnap.size,
      performedBy: req.user.uid,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({
      success: true,
      message: `Profile "${profileName}" and related data deleted successfully`,
      deletedSyncs: syncsSnap.size,
      deletedTrades: tradesSnap.size
    });
  } catch (err) {
    console.error('Delete profile error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
