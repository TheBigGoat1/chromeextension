/**
 * POST /api/admin/delete-profile
 * Admin deletes an individual profile from a user's account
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
    const profileRef = db.collection('users').doc(uid).collection('profiles').doc(profileId);
    const profileDoc = await profileRef.get();
    if (!profileDoc.exists) {
      return res.status(404).json({ error: 'Profile not found' });
    }

    const profileData = profileDoc.data();
    const profileName = profileData.name || 'Unnamed';

    // Delete the profile
    await profileRef.delete();

    // Log the admin action
    await db.collection('admin_logs').add({
      action: 'delete_profile',
      targetUid: uid,
      profileId: profileId,
      profileName: profileName,
      performedBy: req.user.uid,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({
      success: true,
      message: `Profile "${profileName}" deleted successfully`
    });
  } catch (err) {
    console.error('Delete profile error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
