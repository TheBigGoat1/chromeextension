const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const admin = require('firebase-admin');

require('../lib/firebase');

/**
 * POST /api/extension-web-session
 * Returns a Firebase custom token so the browser (hosted site) can sign in
 * with the same uid as the extension's verified ID token — no second password.
 */
async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const uid = req.user.uid;
    const customToken = await admin.auth().createCustomToken(uid);
    return res.status(200).json({ customToken });
  } catch (error) {
    console.error('extension-web-session error:', error);
    return res.status(500).json({ error: error.message || 'Failed to create web session' });
  }
}

module.exports = corsMiddleware(authMiddleware(handler));
