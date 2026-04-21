/**
 * /api/feedback - Customer Support & Feedback System
 * GET  - List tickets (admin: all, user: own)
 * POST - Submit ticket, reply, or update status
 */
const corsMiddleware = require('../lib/cors');
const { authMiddleware } = require('../lib/auth');
const { db } = require('../lib/firebase');
const admin = require('firebase-admin');
const { notifyAdminNewTicket, notifyAdminReply, notifyUserReply, notifyUserStatusChange } = require('../lib/email');

async function handler(req, res) {
  const { uid, email } = req.user;

  switch (req.method) {
    case 'GET':
      return handleGet(req, res, uid, email);
    case 'POST':
      return handlePost(req, res, uid, email);
    default:
      return res.status(405).json({ error: 'Method not allowed' });
  }
}

async function handleGet(req, res, uid, email) {
  try {
    const isAdmin = req.user.admin === true;
    const { id, unreadOnly } = req.query;

    // Get single ticket by ID
    if (id) {
      const doc = await db.collection('feedback').doc(id).get();
      if (!doc.exists) return res.status(404).json({ error: 'Ticket not found' });
      const d = doc.data();
      // Non-admin can only see their own
      if (!isAdmin && d.uid !== uid) return res.status(403).json({ error: 'Access denied' });
      
      // Mark user's unread replies as read when they view the ticket
      if (!isAdmin && d.userUnread) {
        await db.collection('feedback').doc(id).update({ userUnread: false });
      }
      // Mark admin's unread as read when admin views
      if (isAdmin && d.adminUnread) {
        await db.collection('feedback').doc(id).update({ adminUnread: false });
      }
      
      return res.status(200).json({ 
        ticket: formatTicket(doc.id, d)
      });
    }

    // List tickets — use simple queries to avoid composite index requirements
    let query = db.collection('feedback');
    if (!isAdmin) {
      query = query.where('uid', '==', uid);
    }
    if (unreadOnly === 'true') {
      if (isAdmin) {
        query = query.where('adminUnread', '==', true);
      } else {
        query = query.where('userUnread', '==', true);
      }
    }
    const snap = await query.limit(100).get();
    const tickets = snap.docs
      .map(doc => formatTicket(doc.id, doc.data()))
      .sort((a, b) => {
        const ta = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
        const tb = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
        return tb - ta;
      });
    
    // Get unread count
    let unreadQuery = db.collection('feedback');
    if (!isAdmin) {
      unreadQuery = unreadQuery.where('uid', '==', uid);
    }
    unreadQuery = isAdmin
      ? unreadQuery.where('adminUnread', '==', true)
      : unreadQuery.where('userUnread', '==', true);
    const unreadSnap = await unreadQuery.get();
    const unreadCount = unreadSnap.size;

    res.status(200).json({ tickets, unreadCount });
  } catch (err) {
    console.error('Get feedback error:', err);
    res.status(500).json({ error: err.message });
  }
}

async function handlePost(req, res, uid, email) {
  const { id, status, type, subject, message, reply, source } = req.body || {};
  const isAdmin = req.user.admin === true;

  try {
    // Admin/User replying to existing ticket
    if (id && reply) {
      const doc = await db.collection('feedback').doc(id).get();
      if (!doc.exists) return res.status(404).json({ error: 'Ticket not found' });
      const d = doc.data();
      
      // Verify access
      if (!isAdmin && d.uid !== uid) return res.status(403).json({ error: 'Access denied' });

      const newReply = {
        from: isAdmin ? 'admin' : 'user',
        fromUid: uid,
        fromEmail: email,
        message: reply.trim().slice(0, 2000),
        createdAt: new Date().toISOString()
      };

      const update = {
        replies: admin.firestore.FieldValue.arrayUnion(newReply),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        // Mark unread for the other party
        ...(isAdmin ? { userUnread: true, adminUnread: false } : { adminUnread: true, userUnread: false })
      };
      
      // If user replies to resolved ticket, reopen it
      if (!isAdmin && d.status === 'resolved') {
        update.status = 'open';
      }

      await db.collection('feedback').doc(id).update(update);
      
      // Send email notification
      if (isAdmin) {
        // Admin replied - notify user
        notifyUserReply(d.email, id, d.subject, reply.trim().slice(0, 500)).catch(err => 
          console.error('Email notification failed:', err.message));
      } else {
        // User replied - notify admin
        notifyAdminReply(email, id, d.subject, reply.trim().slice(0, 500)).catch(err => 
          console.error('Email notification failed:', err.message));
      }
      
      return res.status(200).json({ success: true, message: 'Reply sent' });
    }

    // Admin updating status only
    if (id && status && isAdmin) {
      const doc = await db.collection('feedback').doc(id).get();
      if (!doc.exists) return res.status(404).json({ error: 'Ticket not found' });
      const d = doc.data();
      
      const update = { 
        status,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };
      if (status === 'resolved' || status === 'closed') {
        update.resolvedAt = admin.firestore.FieldValue.serverTimestamp();
        update.resolvedBy = uid;
        update.userUnread = true; // Notify user of resolution
      }
      await db.collection('feedback').doc(id).update(update);
      
      // Email user about status change
      notifyUserStatusChange(d.email, id, d.subject, status).catch(err => 
        console.error('Email notification failed:', err.message));
      
      return res.status(200).json({ success: true, message: 'Status updated' });
    }

    // User submitting new ticket
    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Message is required' });
    }

    const validTypes = ['feedback', 'bug', 'feature', 'support', 'billing'];
    const fbType = validTypes.includes(type) ? type : 'feedback';

    const ticketRef = await db.collection('feedback').add({
      uid,
      email,
      type: fbType,
      subject: (subject || '').trim().slice(0, 200) || 'No Subject',
      message: message.trim().slice(0, 2000),
      source: source || 'dashboard', // 'dashboard' or 'extension'
      status: 'open',
      replies: [],
      userUnread: false,
      adminUnread: true,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // Email admin about new ticket
    notifyAdminNewTicket(
      email, 
      ticketRef.id, 
      (subject || '').trim().slice(0, 200) || 'No Subject', 
      fbType, 
      message.trim().slice(0, 500)
    ).catch(err => console.error('Email notification failed:', err.message));

    res.status(201).json({ success: true, message: 'Ticket submitted', ticketId: ticketRef.id });
  } catch (err) {
    console.error('Post feedback error:', err);
    res.status(500).json({ error: err.message });
  }
}

function formatTicket(id, d) {
  return {
    id,
    uid: d.uid,
    email: d.email || '',
    type: d.type || 'feedback',
    subject: d.subject || 'No Subject',
    message: d.message || '',
    source: d.source || 'dashboard',
    status: d.status || 'open',
    replies: d.replies || [],
    userUnread: d.userUnread || false,
    adminUnread: d.adminUnread || false,
    createdAt: d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : d.createdAt,
    updatedAt: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : d.updatedAt,
    resolvedAt: d.resolvedAt?.toDate ? d.resolvedAt.toDate().toISOString() : null,
    resolvedBy: d.resolvedBy || null
  };
}

module.exports = (req, res) => corsMiddleware(authMiddleware(handler))(req, res);
