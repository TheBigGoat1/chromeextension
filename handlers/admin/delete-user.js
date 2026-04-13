/**
 * DELETE /api/admin/delete-user
 * Admin permanently deletes a user
 * Body: { uid }
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const admin = require('firebase-admin');

async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uid } = req.body || {};

  if (!uid) {
    return res.status(400).json({ error: 'User ID (uid) is required' });
  }

  // Prevent self-deletion
  if (uid === req.user.uid) {
    return res.status(400).json({ error: 'You cannot delete your own account' });
  }

  try {
    // Delete user's profiles sub-collection
    const profilesSnap = await db.collection('users').doc(uid).collection('profiles').get();
    const batch = db.batch();
    profilesSnap.docs.forEach(doc => batch.delete(doc.ref));

    // Delete user's trades sub-collection
    const tradesSnap = await db.collection('users').doc(uid).collection('trades').get();
    tradesSnap.docs.forEach(doc => batch.delete(doc.ref));

    // Delete Firestore user document
    batch.delete(db.collection('users').doc(uid));
    await batch.commit();

    // Delete Firebase Auth user
    await admin.auth().deleteUser(uid);

    // Log action
    await db.collection('admin_logs').add({
      action: 'delete_user',
      targetUid: uid,
      performedBy: req.user.uid,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({
      success: true,
      message: 'User deleted permanently'
    });
  } catch (err) {
    console.error('Delete user error:', err);
    if (err.code === 'auth/user-not-found') {
      // Still try to clean up Firestore
      try {
        await db.collection('users').doc(uid).delete();
      } catch (_) {}
      return res.status(200).json({ success: true, message: 'User cleaned up (auth record was already missing)' });
    }
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
