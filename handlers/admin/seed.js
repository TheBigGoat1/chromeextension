/**
 * POST /api/admin/seed
 * Seeds the default admin account (admin@gmail.com)
 * This is a one-time setup endpoint - no auth required
 */
const corsMiddleware = require('../../lib/cors');
const { db } = require('../../lib/firebase');
const admin = require('firebase-admin');

const ADMIN_EMAIL = 'admin@gmail.com';
const ADMIN_PASSWORD = '#*#*B265959a#*#*';

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    let userRecord;

    // Check if admin already exists
    try {
      userRecord = await admin.auth().getUserByEmail(ADMIN_EMAIL);
      // User exists - update password and ensure admin claim is set
      await admin.auth().updateUser(userRecord.uid, {
        password: ADMIN_PASSWORD,
        displayName: 'System Admin',
        emailVerified: true
      });
    } catch (err) {
      if (err.code === 'auth/user-not-found') {
        // Create the admin user
        userRecord = await admin.auth().createUser({
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
          displayName: 'System Admin',
          emailVerified: true
        });
      } else {
        throw err;
      }
    }

    // Set admin custom claim
    await admin.auth().setCustomUserClaims(userRecord.uid, { admin: true });

    // Create/update Firestore user document
    const userRef = db.collection('users').doc(userRecord.uid);
    const doc = await userRef.get();

    if (!doc.exists) {
      await userRef.set({
        email: ADMIN_EMAIL,
        displayName: 'System Admin',
        role: 'admin',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        subscription: {
          status: 'active',
          plan: 'premium',
          stripeCustomerId: null,
          stripeSubscriptionId: null,
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false
        },
        settings: {
          maxLiveAccounts: 5,
          demoMode: false
        }
      });
    } else {
      await userRef.update({
        role: 'admin',
        displayName: 'System Admin'
      });
    }

    // Log the action
    await db.collection('admin_logs').add({
      action: 'admin_seed',
      targetUid: userRecord.uid,
      email: ADMIN_EMAIL,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({
      success: true,
      message: 'Admin account seeded successfully',
      email: ADMIN_EMAIL,
      uid: userRecord.uid
    });
  } catch (err) {
    console.error('Admin seed error:', err);
    res.status(500).json({ error: err.message });
  }
}

module.exports = corsMiddleware(handler);
