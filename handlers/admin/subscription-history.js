/**
 * /api/admin/subscription-history
 * GET - Get subscription history for a user or all users
 * 
 * Retrieves subscription events from subscription_logs collection
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');

async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { userId, limit = 50, startAfter } = req.query;
    
    let query = db.collection('subscription_logs')
      .orderBy('timestamp', 'desc')
      .limit(parseInt(limit));

    // Filter by user if specified
    if (userId) {
      query = db.collection('subscription_logs')
        .where('userId', '==', userId)
        .orderBy('timestamp', 'desc')
        .limit(parseInt(limit));
    }

    // Pagination support
    if (startAfter) {
      const startDoc = await db.collection('subscription_logs').doc(startAfter).get();
      if (startDoc.exists) {
        query = query.startAfter(startDoc);
      }
    }

    const snapshot = await query.get();
    
    const events = [];
    for (const doc of snapshot.docs) {
      const data = doc.data();
      
      // Enrich with user email if needed
      let userEmail = null;
      if (data.userId) {
        try {
          const userDoc = await db.collection('users').doc(data.userId).get();
          if (userDoc.exists) {
            userEmail = userDoc.data().email;
          }
        } catch (e) {
          // Ignore user lookup errors
        }
      }

      events.push({
        id: doc.id,
        userId: data.userId,
        userEmail,
        event: data.event,
        data: data.data || {},
        timestamp: data.timestamp?.toDate?.()?.toISOString() || null
      });
    }

    // Get total count for pagination
    const countQuery = userId 
      ? db.collection('subscription_logs').where('userId', '==', userId)
      : db.collection('subscription_logs');
    
    // Note: Firestore doesn't have a built-in count, so we'll estimate
    const hasMore = events.length === parseInt(limit);
    const lastDocId = events.length > 0 ? events[events.length - 1].id : null;

    return res.status(200).json({
      events,
      hasMore,
      lastDocId,
      count: events.length
    });
  } catch (err) {
    console.error('Get subscription history error:', err);
    res.status(500).json({ error: err.message });
  }
}

// Export with middleware
module.exports = (req, res) => {
  corsMiddleware(req, res, () => {
    authMiddleware(req, res, () => {
      adminMiddleware(req, res, () => {
        handler(req, res);
      });
    });
  });
};
