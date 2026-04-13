/**
 * PUT /api/admin/update-user
 * Admin updates a user's details
 * Body: { uid, email?, displayName?, disabled?, plan?, status? }
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const admin = require('firebase-admin');

async function handler(req, res) {
  if (req.method !== 'PUT' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { uid, email, displayName, disabled, plan, status, password } = req.body || {};

  if (!uid) {
    return res.status(400).json({ error: 'User ID (uid) is required' });
  }

  try {
    // Update Firebase Auth properties
    const authUpdate = {};
    if (email !== undefined) authUpdate.email = email.trim();
    if (displayName !== undefined) authUpdate.displayName = displayName.trim();
    if (disabled !== undefined) authUpdate.disabled = Boolean(disabled);
    if (password !== undefined && password.length >= 6) authUpdate.password = password;

    if (Object.keys(authUpdate).length > 0) {
      await admin.auth().updateUser(uid, authUpdate);
    }

    // Update Firestore document
    const firestoreUpdate = {};
    if (email !== undefined) firestoreUpdate.email = email.trim();
    if (displayName !== undefined) firestoreUpdate.displayName = displayName.trim();

    // Update subscription if provided
    if (plan !== undefined) {
      const subPlan = plan === 'free' ? null : plan;
      const subStatus = status || (subPlan ? 'active' : 'none');
      const maxLive = plan === 'premium' ? 5 : plan === 'pro' ? 1 : 0;

      firestoreUpdate['subscription.plan'] = subPlan;
      firestoreUpdate['subscription.status'] = subStatus;
      firestoreUpdate['settings.maxLiveAccounts'] = maxLive;
      firestoreUpdate['settings.demoMode'] = !['active', 'trialing'].includes(subStatus);
    } else if (status !== undefined) {
      firestoreUpdate['subscription.status'] = status;
      firestoreUpdate['settings.demoMode'] = !['active', 'trialing'].includes(status);
    }

    if (Object.keys(firestoreUpdate).length > 0) {
      firestoreUpdate.updatedAt = admin.firestore.FieldValue.serverTimestamp();
      await db.collection('users').doc(uid).update(firestoreUpdate);
    }

    // Log action
    await db.collection('admin_logs').add({
      action: 'update_user',
      targetUid: uid,
      changes: { ...authUpdate, ...firestoreUpdate },
      performedBy: req.user.uid,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({
      success: true,
      message: 'User updated successfully'
    });
  } catch (err) {
    console.error('Update user error:', err);
    if (err.code === 'auth/user-not-found') {
      return res.status(404).json({ error: 'User not found' });
    }
    if (err.code === 'auth/email-already-exists') {
      return res.status(400).json({ error: 'Email already in use by another account' });
    }
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
