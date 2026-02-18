const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { getUser } = require('../lib/firebase');
const admin = require('firebase-admin');

const db = admin.firestore();
const MAX_PROFILES = 5;

/**
 * /api/profiles
 * GET  - List user's profiles (metadata only, no secrets)
 * POST - Create/update a profile
 * DELETE - Delete a profile (via query param ?id=xxx)
 */
async function handler(req, res) {
  const { uid } = req.user;

  switch (req.method) {
    case 'GET':
      return handleGet(req, res, uid);
    case 'POST':
      return handlePost(req, res, uid);
    case 'DELETE':
      return handleDelete(req, res, uid);
    default:
      return res.status(405).json({ error: 'Method not allowed' });
  }
}

/**
 * GET /api/profiles - List profiles
 */
async function handleGet(req, res, uid) {
  try {
    const snapshot = await db.collection('users').doc(uid)
      .collection('profiles').orderBy('createdAt', 'desc').get();
    
    const profiles = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      // Never return secrets
      apiKey: undefined,
      secretKey: undefined
    }));

    return res.status(200).json({ profiles });
  } catch (error) {
    console.error('Get profiles error:', error);
    return res.status(500).json({ error: 'Failed to fetch profiles' });
  }
}

/**
 * POST /api/profiles - Create or update profile metadata
 * Body: { id?, name, type }
 * Note: API keys are stored locally in the extension, not on the server
 */
async function handlePost(req, res, uid) {
  try {
    const { id, name, type } = req.body || {};

    if (!name || name.trim().length < 1) {
      return res.status(400).json({ error: 'Profile name is required' });
    }

    if (!['testnet', 'live'].includes(type)) {
      return res.status(400).json({ error: 'Invalid profile type' });
    }

    // Check live account permission
    if (type === 'live') {
      const user = await getUser(uid);
      const plan = user?.subscription?.plan;
      const status = user?.subscription?.status;
      
      if (!['active', 'trialing'].includes(status)) {
        return res.status(403).json({ error: 'Live trading requires an active subscription' });
      }
    }

    const profilesRef = db.collection('users').doc(uid).collection('profiles');

    if (id) {
      // Update existing
      const docRef = profilesRef.doc(id);
      const doc = await docRef.get();
      
      if (!doc.exists) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      await docRef.update({
        name: name.trim(),
        type,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return res.status(200).json({ 
        message: 'Profile updated', 
        profile: { id, name: name.trim(), type } 
      });
    } else {
      // Create new - check limit
      const countSnapshot = await profilesRef.get();
      if (countSnapshot.size >= MAX_PROFILES) {
        return res.status(400).json({ error: `Maximum ${MAX_PROFILES} profiles allowed` });
      }

      const newRef = await profilesRef.add({
        name: name.trim(),
        type,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return res.status(201).json({ 
        message: 'Profile created', 
        profile: { id: newRef.id, name: name.trim(), type } 
      });
    }
  } catch (error) {
    console.error('Save profile error:', error);
    return res.status(500).json({ error: 'Failed to save profile' });
  }
}

/**
 * DELETE /api/profiles?id=xxx - Delete a profile
 */
async function handleDelete(req, res, uid) {
  try {
    const profileId = req.query?.id;
    
    if (!profileId) {
      return res.status(400).json({ error: 'Profile ID is required' });
    }

    const docRef = db.collection('users').doc(uid).collection('profiles').doc(profileId);
    const doc = await docRef.get();
    
    if (!doc.exists) {
      return res.status(404).json({ error: 'Profile not found' });
    }

    await docRef.delete();

    return res.status(200).json({ message: 'Profile deleted' });
  } catch (error) {
    console.error('Delete profile error:', error);
    return res.status(500).json({ error: 'Failed to delete profile' });
  }
}

module.exports = corsMiddleware(authMiddleware(handler));
