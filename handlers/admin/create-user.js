/**
 * POST /api/admin/create-user
 * Admin creates a new user
 * Body: { email, password, displayName, plan?, status? }
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const admin = require('firebase-admin');

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { email, password, displayName, plan, status } = req.body || {};

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  try {
    // Create Firebase Auth user
    const userRecord = await admin.auth().createUser({
      email: email.trim(),
      password,
      displayName: (displayName || '').trim() || email.split('@')[0],
      emailVerified: false
    });

    // Determine subscription details
    const subPlan = plan || 'free';
    const subStatus = status || (subPlan === 'free' ? 'none' : 'active');
    const maxLive = subPlan === 'premium' ? 5 : subPlan === 'pro' ? 1 : 0;

    // Create Firestore user document
    await db.collection('users').doc(userRecord.uid).set({
      email: email.trim(),
      displayName: (displayName || '').trim() || email.split('@')[0],
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      subscription: {
        status: subStatus,
        plan: subPlan === 'free' ? null : subPlan,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false
      },
      settings: {
        maxLiveAccounts: maxLive,
        demoMode: subPlan === 'free'
      }
    });

    // Log action
    await db.collection('admin_logs').add({
      action: 'create_user',
      targetUid: userRecord.uid,
      email: email.trim(),
      performedBy: req.user.uid,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(201).json({
      success: true,
      message: 'User created successfully',
      user: {
        uid: userRecord.uid,
        email: email.trim(),
        displayName: (displayName || '').trim() || email.split('@')[0]
      }
    });
  } catch (err) {
    console.error('Create user error:', err);
    if (err.code === 'auth/email-already-exists') {
      return res.status(400).json({ error: 'Email already exists' });
    }
    if (err.code === 'auth/invalid-email') {
      return res.status(400).json({ error: 'Invalid email address' });
    }
    res.status(500).json({ error: err.message });
  }
}

module.exports = (req, res) => corsMiddleware(authMiddleware(adminMiddleware(handler)))(req, res);
