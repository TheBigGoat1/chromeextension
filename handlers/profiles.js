const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { getUser, db } = require('../lib/firebase');
const { encrypt, decrypt, maskApiKey } = require('../lib/encryption');
const admin = require('firebase-admin');

const MAX_PROFILES = 5;

/**
 * /api/profiles
 * GET    - List user's profiles (with masked API keys)
 * POST   - Create/update a profile (with API keys)
 * PATCH  - Toggle profile enabled/disabled
 * DELETE - Delete a profile (via query param ?id=xxx)
 */
async function handler(req, res) {
  const { uid } = req.user;

  switch (req.method) {
    case 'GET':
      return handleGet(req, res, uid);
    case 'POST':
      return handlePost(req, res, uid);
    case 'PATCH':
      return handlePatch(req, res, uid);
    case 'DELETE':
      return handleDelete(req, res, uid);
    default:
      return res.status(405).json({ error: 'Method not allowed' });
  }
}

/**
 * GET /api/profiles - List profiles with masked API keys
 * Query param: ?includeKeys=true to get decrypted keys (for extension sync)
 */
async function handleGet(req, res, uid) {
  try {
    const includeKeys = req.query?.includeKeys === 'true';
    const snapshot = await db.collection('users').doc(uid)
      .collection('profiles').orderBy('createdAt', 'desc').get();
    
    const profiles = snapshot.docs.map(doc => {
      const data = doc.data();
      const profile = {
        id: doc.id,
        name: data.name,
        type: data.type,
        enabled: data.enabled !== false, // default true for backward compat
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
        hasApiKey: !!data.apiKeyEncrypted,
        hasSecretKey: !!data.secretKeyEncrypted,
        binanceUid: data.binanceUid || null
      };
      
      if (includeKeys) {
        // Decrypt and return full keys (for extension sync only)
        profile.apiKey = decrypt(data.apiKeyEncrypted) || '';
        profile.secretKey = decrypt(data.secretKeyEncrypted) || '';
      } else {
        // Return masked keys for display
        const decryptedApiKey = decrypt(data.apiKeyEncrypted);
        profile.apiKeyMasked = maskApiKey(decryptedApiKey);
      }
      
      return profile;
    });

    return res.status(200).json({ profiles });
  } catch (error) {
    console.error('Get profiles error:', error);
    return res.status(500).json({ error: 'Failed to fetch profiles' });
  }
}

/**
 * POST /api/profiles - Create or update profile with API keys
 * Body: { id?, name, type, apiKey?, secretKey?, binanceUid? }
 * API keys are encrypted before storage
 */
async function handlePost(req, res, uid) {
  try {
    const { id, name, type, apiKey, secretKey, binanceUid } = req.body || {};

    if (!name || name.trim().length < 1) {
      return res.status(400).json({ error: 'Profile name is required' });
    }

    if (!['testnet', 'live'].includes(type)) {
      return res.status(400).json({ error: 'Invalid profile type' });
    }

    // Check live account permission
    if (type === 'live') {
      const user = await getUser(uid);
      const status = user?.subscription?.status;
      if (!user || !['active', 'trialing'].includes(status)) {
        return res.status(403).json({ error: 'Live trading requires an active subscription' });
      }
    }

    const profilesRef = db.collection('users').doc(uid).collection('profiles');

    // Check for duplicate Binance account (same UID = same Binance account)
    if (binanceUid) {
      const existingSnap = await profilesRef.where('binanceUid', '==', binanceUid).get();
      const duplicates = existingSnap.docs.filter(doc => doc.id !== id);
      if (duplicates.length > 0) {
        const dupName = duplicates[0].data().name;
        return res.status(409).json({
          error: `This Binance account is already connected as "${dupName}". Each profile must use a different Binance account or sub-account.`,
          duplicateProfileId: duplicates[0].id,
          duplicateProfileName: dupName
        });
      }
    }

    // Prepare profile data
    const profileData = {
      name: name.trim(),
      type,
      enabled: true,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    // Store Binance UID for duplicate detection
    if (binanceUid) {
      profileData.binanceUid = binanceUid;
    }

    // Encrypt API keys if provided
    if (apiKey) {
      profileData.apiKeyEncrypted = encrypt(apiKey);
    }
    if (secretKey) {
      profileData.secretKeyEncrypted = encrypt(secretKey);
    }

    if (id) {
      // Update existing
      const docRef = profilesRef.doc(id);
      const doc = await docRef.get();
      
      if (!doc.exists) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      await docRef.update(profileData);

      return res.status(200).json({ 
        message: 'Profile updated', 
        profile: { id, name: name.trim(), type, hasApiKey: !!apiKey, hasSecretKey: !!secretKey, binanceUid: binanceUid || null },
        profileId: id
      });
    } else {
      // Create new - check limit
      const countSnapshot = await profilesRef.get();
      if (countSnapshot.size >= MAX_PROFILES) {
        return res.status(400).json({ error: `Maximum ${MAX_PROFILES} profiles allowed` });
      }

      // Add creation timestamp
      profileData.createdAt = admin.firestore.FieldValue.serverTimestamp();
      
      const newRef = await profilesRef.add(profileData);

      return res.status(201).json({ 
        message: 'Profile created', 
        profile: { id: newRef.id, name: name.trim(), type, enabled: true, hasApiKey: !!apiKey, hasSecretKey: !!secretKey, binanceUid: binanceUid || null },
        profileId: newRef.id
      });
    }
  } catch (error) {
    console.error('Save profile error:', error.message, error.code || '');
    return res.status(500).json({ error: 'Failed to save profile', detail: error.message });
  }
}

/**
 * PATCH /api/profiles - Toggle profile enabled/disabled
 * Body: { id, enabled: true|false }
 */
async function handlePatch(req, res, uid) {
  try {
    const { id, enabled } = req.body || {};
    
    if (!id) {
      return res.status(400).json({ error: 'Profile ID is required' });
    }
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be a boolean' });
    }
    
    const docRef = db.collection('users').doc(uid).collection('profiles').doc(id);
    const doc = await docRef.get();
    
    if (!doc.exists) {
      return res.status(404).json({ error: 'Profile not found' });
    }
    
    await docRef.update({
      enabled,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    
    return res.status(200).json({ message: `Profile ${enabled ? 'enabled' : 'disabled'}`, id, enabled });
  } catch (error) {
    console.error('Toggle profile error:', error);
    return res.status(500).json({ error: 'Failed to toggle profile' });
  }
}

/**
 * DELETE /api/profiles?id=xxx - Delete a profile and all related data
 */
async function handleDelete(req, res, uid) {
  try {
    const profileId = req.query?.id;
    
    if (!profileId) {
      return res.status(400).json({ error: 'Profile ID is required' });
    }

    const userRef = db.collection('users').doc(uid);
    const docRef = userRef.collection('profiles').doc(profileId);
    const doc = await docRef.get();
    
    if (!doc.exists) {
      return res.status(404).json({ error: 'Profile not found' });
    }

    const batch = db.batch();
    
    // Delete the profile
    batch.delete(docRef);
    
    // Delete related syncs (docs with this profileId)
    const syncsSnap = await userRef.collection('syncs')
      .where('profileId', '==', profileId).get();
    syncsSnap.docs.forEach(syncDoc => {
      batch.delete(syncDoc.ref);
    });
    
    // Delete related trades (docs with this profileId)
    const tradesSnap = await userRef.collection('trades')
      .where('profileId', '==', profileId).get();
    tradesSnap.docs.forEach(tradeDoc => {
      batch.delete(tradeDoc.ref);
    });
    
    // Delete related history entries (income_profileId, trades_profileId, etc.)
    const historySnap = await userRef.collection('history').get();
    historySnap.docs.forEach(histDoc => {
      const data = histDoc.data();
      // Check if this history doc belongs to this profile
      if (data.profileId === profileId || 
          histDoc.id.includes(`_${profileId}_`) || 
          histDoc.id.endsWith(`_${profileId}`)) {
        batch.delete(histDoc.ref);
      }
    });
    
    await batch.commit();

    return res.status(200).json({ 
      message: 'Profile and related data deleted',
      deletedSyncs: syncsSnap.size,
      deletedTrades: tradesSnap.size
    });
  } catch (error) {
    console.error('Delete profile error:', error);
    return res.status(500).json({ error: 'Failed to delete profile' });
  }
}

module.exports = corsMiddleware(authMiddleware(handler));
