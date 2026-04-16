/**
 * Email Utility - SMTP Email Sending Service
 * Sends email notifications for support chat messages
 */
const nodemailer = require('nodemailer');
const { db } = require('./firebase');
const { decrypt } = require('./encryption');

let cachedTransporter = null;
let cachedConfig = null;

/**
 * Get SMTP configuration from Firestore
 */
async function getSmtpConfig() {
  try {
    const doc = await db.collection('system_config').doc('smtp').get();
    if (!doc.exists) return null;
    
    const data = doc.data();
    if (!data.enabled) return null;
    
    return {
      host: data.host || '',
      port: parseInt(data.port) || 587,
      secure: data.secure === true,
      auth: {
        user: decrypt(data.userEncrypted) || data.user || '',
        pass: decrypt(data.passEncrypted) || ''
      },
      fromEmail: data.fromEmail || '',
      fromName: data.fromName || 'Support',
      adminEmail: data.adminEmail || '',
      enabled: data.enabled === true
    };
  } catch (err) {
    console.error('[Email] Failed to get SMTP config:', err.message);
    return null;
  }
}

/**
 * Create or get cached nodemailer transporter
 */
async function getTransporter() {
  const config = await getSmtpConfig();
  if (!config || !config.enabled) return null;
  
  // Check if config changed
  const configKey = JSON.stringify({ host: config.host, port: config.port, user: config.auth.user });
  if (cachedTransporter && cachedConfig === configKey) {
    return cachedTransporter;
  }
  
  cachedTransporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.auth,
    tls: {
      rejectUnauthorized: false // Allow self-signed certs
    }
  });
  
  cachedConfig = configKey;
  return cachedTransporter;
}

/**
 * Send email notification
 * @param {Object} options - Email options
 * @param {string} options.to - Recipient email
 * @param {string} options.subject - Email subject
 * @param {string} options.text - Plain text body
 * @param {string} options.html - HTML body (optional)
 */
async function sendEmail({ to, subject, text, html }) {
  try {
    const config = await getSmtpConfig();
    if (!config || !config.enabled) {
      console.log('[Email] SMTP not configured or disabled, skipping email');
      return { success: false, reason: 'smtp_disabled' };
    }
    
    const transporter = await getTransporter();
    if (!transporter) {
      return { success: false, reason: 'no_transporter' };
    }
    
    const mailOptions = {
      from: `"${config.fromName}" <${config.fromEmail}>`,
      to,
      subject,
      text,
      html: html || text.replace(/\n/g, '<br>')
    };
    
    const info = await transporter.sendMail(mailOptions);
    console.log('[Email] Message sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (err) {
    console.error('[Email] Send error:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Send notification to admin when user submits new ticket
 */
async function notifyAdminNewTicket({ ticketId, userEmail, subject, message, type }) {
  const config = await getSmtpConfig();
  if (!config || !config.adminEmail) return;
  
  const emailSubject = `[New ${type}] ${subject} - from ${userEmail}`;
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: #1a2332; color: #fff; padding: 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; color: #facc15;">📩 New Support Ticket</h2>
      </div>
      <div style="background: #f8fafc; padding: 20px; border: 1px solid #e2e8f0;">
        <p style="margin: 0 0 10px;"><strong>From:</strong> ${userEmail}</p>
        <p style="margin: 0 0 10px;"><strong>Type:</strong> ${type}</p>
        <p style="margin: 0 0 10px;"><strong>Subject:</strong> ${subject}</p>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 15px 0;">
        <div style="background: #fff; padding: 15px; border-radius: 4px; border: 1px solid #e2e8f0;">
          <p style="margin: 0; white-space: pre-wrap;">${escapeHtml(message)}</p>
        </div>
      </div>
      <div style="background: #1a2332; color: #94a3b8; padding: 15px; border-radius: 0 0 8px 8px; text-align: center; font-size: 12px;">
        <p style="margin: 0;">Ticket ID: ${ticketId}</p>
        <p style="margin: 5px 0 0;">Reply from your admin panel to respond to this ticket.</p>
      </div>
    </div>
  `;
  
  return sendEmail({
    to: config.adminEmail,
    subject: emailSubject,
    text: `New ${type} from ${userEmail}\n\nSubject: ${subject}\n\n${message}\n\nTicket ID: ${ticketId}`,
    html: emailHtml
  });
}

/**
 * Send notification to admin when user replies to ticket
 */
async function notifyAdminReply({ ticketId, userEmail, subject, message }) {
  const config = await getSmtpConfig();
  if (!config || !config.adminEmail) return;
  
  const emailSubject = `[Reply] ${subject} - from ${userEmail}`;
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: #1a2332; color: #fff; padding: 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; color: #60a5fa;">💬 New Reply to Ticket</h2>
      </div>
      <div style="background: #f8fafc; padding: 20px; border: 1px solid #e2e8f0;">
        <p style="margin: 0 0 10px;"><strong>From:</strong> ${userEmail}</p>
        <p style="margin: 0 0 10px;"><strong>Subject:</strong> ${subject}</p>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 15px 0;">
        <div style="background: #fff; padding: 15px; border-radius: 4px; border: 1px solid #e2e8f0;">
          <p style="margin: 0; white-space: pre-wrap;">${escapeHtml(message)}</p>
        </div>
      </div>
      <div style="background: #1a2332; color: #94a3b8; padding: 15px; border-radius: 0 0 8px 8px; text-align: center; font-size: 12px;">
        <p style="margin: 0;">Ticket ID: ${ticketId}</p>
      </div>
    </div>
  `;
  
  return sendEmail({
    to: config.adminEmail,
    subject: emailSubject,
    text: `Reply from ${userEmail}\n\nSubject: ${subject}\n\n${message}\n\nTicket ID: ${ticketId}`,
    html: emailHtml
  });
}

/**
 * Send notification to user when admin replies
 */
async function notifyUserReply({ userEmail, subject, message, adminName }) {
  const config = await getSmtpConfig();
  if (!config) return;
  
  const emailSubject = `[Support Reply] ${subject}`;
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: #1a2332; color: #fff; padding: 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; color: #22c55e;">✅ Support Team Response</h2>
      </div>
      <div style="background: #f8fafc; padding: 20px; border: 1px solid #e2e8f0;">
        <p style="margin: 0 0 10px;"><strong>Re:</strong> ${subject}</p>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 15px 0;">
        <div style="background: #fff; padding: 15px; border-radius: 4px; border: 1px solid #e2e8f0;">
          <p style="margin: 0; white-space: pre-wrap;">${escapeHtml(message)}</p>
        </div>
      </div>
      <div style="background: #1a2332; color: #94a3b8; padding: 15px; border-radius: 0 0 8px 8px; text-align: center; font-size: 12px;">
        <p style="margin: 0;">You can reply to this ticket from your dashboard or the extension.</p>
      </div>
    </div>
  `;
  
  return sendEmail({
    to: userEmail,
    subject: emailSubject,
    text: `Support Team Response\n\nRe: ${subject}\n\n${message}\n\nYou can reply from your dashboard.`,
    html: emailHtml
  });
}

/**
 * Send notification when ticket status changes
 */
async function notifyUserStatusChange({ userEmail, subject, status, ticketId }) {
  const config = await getSmtpConfig();
  if (!config) return;
  
  const statusLabels = {
    resolved: '✅ Resolved',
    closed: '🔒 Closed',
    open: '🔓 Reopened'
  };
  
  const statusColors = {
    resolved: '#22c55e',
    closed: '#6b7280',
    open: '#facc15'
  };
  
  const emailSubject = `[Ticket ${status}] ${subject}`;
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: #1a2332; color: #fff; padding: 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; color: ${statusColors[status] || '#fff'};">${statusLabels[status] || status}</h2>
      </div>
      <div style="background: #f8fafc; padding: 20px; border: 1px solid #e2e8f0;">
        <p style="margin: 0 0 10px;">Your support ticket has been marked as <strong>${status}</strong>.</p>
        <p style="margin: 0;"><strong>Subject:</strong> ${subject}</p>
      </div>
      <div style="background: #1a2332; color: #94a3b8; padding: 15px; border-radius: 0 0 8px 8px; text-align: center; font-size: 12px;">
        <p style="margin: 0;">Ticket ID: ${ticketId}</p>
        ${status === 'resolved' ? '<p style="margin: 5px 0 0;">If you need further assistance, simply reply to reopen the ticket.</p>' : ''}
      </div>
    </div>
  `;
  
  return sendEmail({
    to: userEmail,
    subject: emailSubject,
    text: `Your support ticket "${subject}" has been marked as ${status}.\n\nTicket ID: ${ticketId}`,
    html: emailHtml
  });
}

/**
 * Test SMTP connection
 */
async function testSmtpConnection(config) {
  try {
    const transporter = nodemailer.createTransport({
      host: config.host,
      port: parseInt(config.port) || 587,
      secure: config.secure === true,
      auth: {
        user: config.user,
        pass: config.pass
      },
      tls: {
        rejectUnauthorized: false
      }
    });
    
    await transporter.verify();
    return { success: true, message: 'SMTP connection successful!' };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

/**
 * Escape HTML for email content
 */
function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Clear cached transporter (call when settings change)
 */
function clearCache() {
  cachedTransporter = null;
  cachedConfig = null;
}

/**
 * Send notification when payment fails
 */
async function notifyPaymentFailed({ userEmail, userName, reason, attemptCount, invoiceId }) {
  const config = await getSmtpConfig();
  if (!config) return { success: false, reason: 'smtp_disabled' };
  
  const emailSubject = `⚠️ Payment Failed - Action Required`;
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: #1a2332; color: #fff; padding: 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; color: #f59e0b;">⚠️ Payment Failed</h2>
      </div>
      <div style="background: #f8fafc; padding: 20px; border: 1px solid #e2e8f0;">
        <p style="margin: 0 0 15px;">Hi ${escapeHtml(userName || 'there')},</p>
        <p style="margin: 0 0 15px;">We were unable to process your subscription payment.</p>
        
        <div style="background: #fef3c7; border: 1px solid #f59e0b; padding: 15px; border-radius: 4px; margin: 15px 0;">
          <p style="margin: 0 0 8px;"><strong>Reason:</strong> ${escapeHtml(reason || 'Payment could not be processed')}</p>
          <p style="margin: 0;"><strong>Attempt:</strong> ${attemptCount || 1} of 3</p>
        </div>
        
        <p style="margin: 15px 0 0;"><strong>What happens next:</strong></p>
        <ul style="margin: 10px 0; padding-left: 20px; color: #64748b;">
          <li>We'll retry the payment automatically</li>
          <li>After 3 failed attempts, your subscription will be downgraded to Free</li>
          <li>You can update your payment method anytime in the Customer Portal</li>
        </ul>
        
        <div style="text-align: center; margin: 20px 0;">
          <a href="https://binanceconnect.vercel.app/dashboard.html" style="display: inline-block; background: #3b82f6; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 600;">Update Payment Method</a>
        </div>
      </div>
      <div style="background: #1a2332; color: #94a3b8; padding: 15px; border-radius: 0 0 8px 8px; text-align: center; font-size: 12px;">
        <p style="margin: 0;">Invoice ID: ${invoiceId || 'N/A'}</p>
        <p style="margin: 5px 0 0;">If you have questions, contact support from your dashboard.</p>
      </div>
    </div>
  `;
  
  return sendEmail({
    to: userEmail,
    subject: emailSubject,
    text: `Payment Failed\n\nHi ${userName || 'there'},\n\nWe were unable to process your subscription payment.\n\nReason: ${reason || 'Payment could not be processed'}\nAttempt: ${attemptCount || 1} of 3\n\nPlease update your payment method at https://binanceconnect.vercel.app/dashboard.html\n\nInvoice ID: ${invoiceId || 'N/A'}`,
    html: emailHtml
  });
}

/**
 * Send notification when subscription is cancelled/downgraded
 */
async function notifySubscriptionCancelled({ userEmail, userName, reason }) {
  const config = await getSmtpConfig();
  if (!config) return { success: false, reason: 'smtp_disabled' };
  
  const emailSubject = `📋 Subscription Downgraded to Free Plan`;
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: #1a2332; color: #fff; padding: 20px; border-radius: 8px 8px 0 0;">
        <h2 style="margin: 0; color: #6b7280;">📋 Subscription Status Update</h2>
      </div>
      <div style="background: #f8fafc; padding: 20px; border: 1px solid #e2e8f0;">
        <p style="margin: 0 0 15px;">Hi ${escapeHtml(userName || 'there')},</p>
        <p style="margin: 0 0 15px;">Your subscription has been downgraded to the <strong>Free Plan</strong>.</p>
        
        <div style="background: #f1f5f9; border: 1px solid #e2e8f0; padding: 15px; border-radius: 4px; margin: 15px 0;">
          <p style="margin: 0;"><strong>Reason:</strong> ${escapeHtml(reason || 'Subscription ended')}</p>
        </div>
        
        <p style="margin: 15px 0 0;"><strong>What this means:</strong></p>
        <ul style="margin: 10px 0; padding-left: 20px; color: #64748b;">
          <li>Live trading has been disabled</li>
          <li>Paper trading (testnet) is still available</li>
          <li>Your API profiles are preserved</li>
          <li>You can resubscribe anytime to restore full access</li>
        </ul>
        
        <div style="text-align: center; margin: 20px 0;">
          <a href="https://binanceconnect.vercel.app/dashboard.html" style="display: inline-block; background: #22c55e; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 600;">Resubscribe Now</a>
        </div>
      </div>
      <div style="background: #1a2332; color: #94a3b8; padding: 15px; border-radius: 0 0 8px 8px; text-align: center; font-size: 12px;">
        <p style="margin: 0;">Thank you for using Profie. We hope to see you back soon!</p>
      </div>
    </div>
  `;
  
  return sendEmail({
    to: userEmail,
    subject: emailSubject,
    text: `Subscription Downgraded\n\nHi ${userName || 'there'},\n\nYour subscription has been downgraded to the Free Plan.\n\nReason: ${reason || 'Subscription ended'}\n\nLive trading has been disabled, but paper trading is still available.\n\nResubscribe at https://binanceconnect.vercel.app/dashboard.html`,
    html: emailHtml
  });
}

module.exports = {
  sendEmail,
  notifyAdminNewTicket,
  notifyAdminReply,
  notifyUserReply,
  notifyUserStatusChange,
  notifyPaymentFailed,
  notifySubscriptionCancelled,
  testSmtpConnection,
  clearCache,
  getSmtpConfig
};
