const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const admin = require('firebase-admin');

/**
 * POST /api/save-settings
 * Save user settings (including disclaimer acceptance) to database
 */
async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { uid } = req.user;
    const { settings } = req.body;

    if (!settings || typeof settings !== 'object') {
      return res.status(400).json({ error: 'Settings object is required' });
    }

    const db = admin.firestore();
    
    // Only allow specific settings to be saved
    const allowedSettings = {};
    
    if (typeof settings.disclaimerAccepted === 'boolean') {
      allowedSettings.disclaimerAccepted = settings.disclaimerAccepted;
    }
    if (settings.disclaimerAcceptedAt) {
      allowedSettings.disclaimerAcceptedAt = settings.disclaimerAcceptedAt;
    }
    if (typeof settings.notifications === 'boolean') {
      allowedSettings.notifications = settings.notifications;
    }
    if (typeof settings.soundAlerts === 'boolean') {
      allowedSettings.soundAlerts = settings.soundAlerts;
    }
    if (typeof settings.confirmTrades === 'boolean') {
      allowedSettings.confirmTrades = settings.confirmTrades;
    }
    if (typeof settings.darkMode === 'boolean') {
      allowedSettings.darkMode = settings.darkMode;
    }
    if (typeof settings.minimizedByDefault === 'boolean') {
      allowedSettings.minimizedByDefault = settings.minimizedByDefault;
    }

    // Build update payload
    const updatePayload = {
      settings: allowedSettings,
      settingsUpdatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    // Copy allocations stored at top-level on user doc (not inside settings)
    if (settings.copyAllocations && typeof settings.copyAllocations === 'object') {
      // Sanitise: only keep numeric values keyed by profile IDs
      const clean = {};
      for (const [k, v] of Object.entries(settings.copyAllocations)) {
        const num = Number(v);
        if (k && !isNaN(num) && num >= 1 && num <= 200) {
          clean[k] = num;
        }
      }
      updatePayload.copyAllocations = clean;
    }

    // Update user's settings in Firestore
    await db.collection('users').doc(uid).update({
      settings: admin.firestore.FieldValue.delete() // Clear old format
    });
    
    await db.collection('users').doc(uid).set(updatePayload, { merge: true });

    return res.status(200).json({
      success: true,
      settings: allowedSettings,
      copyAllocations: updatePayload.copyAllocations || undefined
    });

  } catch (error) {
    console.error('Save settings error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = corsMiddleware(authMiddleware(handler));
