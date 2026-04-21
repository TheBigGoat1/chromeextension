/**
 * /api/admin/pricing
 * GET  - Get pricing plans configuration
 * POST - Update pricing plans
 * 
 * Manages the two default pricing tiers (Pro and Premium) stored in Firestore
 */
const corsMiddleware = require('../../lib/cors');
const { authMiddleware, adminMiddleware } = require('../../lib/auth');
const { db } = require('../../lib/firebase');
const admin = require('firebase-admin');

// Default plan definitions
const DEFAULT_PLANS = {
  pro: {
    id: 'pro',
    name: 'Pro',
    description: 'Perfect for individual traders',
    price: 29,
    currency: 'USD',
    interval: 'month',
    features: [
      '1 Live Trading Account',
      'Up to 5 Paper Accounts',
      'Real-time Position Monitoring',
      'Basic Analytics',
      'Email Support'
    ],
    maxLiveAccounts: 1,
    maxPaperAccounts: 5,
    isActive: true,
    stripePriceId: null
  },
  premium: {
    id: 'premium',
    name: 'Premium',
    description: 'For professional traders',
    price: 79,
    currency: 'USD',
    interval: 'month',
    features: [
      '5 Live Trading Accounts',
      '1 Paper Account',
      'Copy Trading & Multi-account',
      'Real-time Position Monitoring',
      'Advanced Analytics & Reports',
      'Priority Support',
      'API Access'
    ],
    maxLiveAccounts: 5,
    maxPaperAccounts: 1,
    isActive: true,
    stripePriceId: null
  }
};

async function handler(req, res) {
  switch (req.method) {
    case 'GET':
      return handleGet(req, res);
    case 'POST':
      return handlePost(req, res);
    default:
      return res.status(405).json({ error: 'Method not allowed' });
  }
}

// GET - Retrieve pricing plans
async function handleGet(req, res) {
  try {
    const plansDoc = await db.collection('system_config').doc('pricing_plans').get();
    
    if (!plansDoc.exists) {
      // Return default plans if none configured
      return res.status(200).json({
        plans: DEFAULT_PLANS,
        isDefault: true,
        updatedAt: null
      });
    }

    const data = plansDoc.data();
    return res.status(200).json({
      plans: data.plans || DEFAULT_PLANS,
      isDefault: false,
      updatedAt: data.updatedAt?.toDate?.() || null,
      updatedBy: data.updatedBy || null
    });
  } catch (err) {
    console.error('Get pricing plans error:', err);
    res.status(500).json({ error: err.message });
  }
}

// POST - Update pricing plans
async function handlePost(req, res) {
  const { action, plans, planId, planData } = req.body || {};

  try {
    const plansRef = db.collection('system_config').doc('pricing_plans');
    
    if (action === 'update-plan' && planId && planData) {
      // Update a single plan
      const currentDoc = await plansRef.get();
      const currentPlans = currentDoc.exists ? currentDoc.data().plans : { ...DEFAULT_PLANS };
      
      // Validate planId
      if (!['pro', 'premium'].includes(planId)) {
        return res.status(400).json({ error: 'Invalid plan ID. Must be "pro" or "premium".' });
      }

      // Update the specific plan
      currentPlans[planId] = {
        ...currentPlans[planId],
        ...planData,
        id: planId, // Ensure ID remains correct
        updatedAt: new Date().toISOString()
      };

      await plansRef.set({
        plans: currentPlans,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid
      }, { merge: true });

      return res.status(200).json({
        success: true,
        message: `${planId.charAt(0).toUpperCase() + planId.slice(1)} plan updated successfully`,
        plan: currentPlans[planId]
      });
    }

    if (action === 'update-all' && plans) {
      // Update all plans at once
      const updatedPlans = {};
      
      for (const [key, value] of Object.entries(plans)) {
        if (!['pro', 'premium'].includes(key)) continue;
        
        updatedPlans[key] = {
          ...DEFAULT_PLANS[key],
          ...value,
          id: key,
          updatedAt: new Date().toISOString()
        };
      }

      await plansRef.set({
        plans: updatedPlans,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid
      });

      return res.status(200).json({
        success: true,
        message: 'All pricing plans updated successfully',
        plans: updatedPlans
      });
    }

    if (action === 'reset-defaults') {
      // Reset to default plans
      await plansRef.set({
        plans: DEFAULT_PLANS,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid
      });

      return res.status(200).json({
        success: true,
        message: 'Pricing plans reset to defaults',
        plans: DEFAULT_PLANS
      });
    }

    if (action === 'toggle-plan') {
      // Toggle plan active status
      const currentDoc = await plansRef.get();
      const currentPlans = currentDoc.exists ? currentDoc.data().plans : { ...DEFAULT_PLANS };
      
      if (!['pro', 'premium'].includes(planId)) {
        return res.status(400).json({ error: 'Invalid plan ID' });
      }

      currentPlans[planId].isActive = !currentPlans[planId].isActive;
      currentPlans[planId].updatedAt = new Date().toISOString();

      await plansRef.set({
        plans: currentPlans,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid
      }, { merge: true });

      return res.status(200).json({
        success: true,
        message: `${planId} plan ${currentPlans[planId].isActive ? 'enabled' : 'disabled'}`,
        isActive: currentPlans[planId].isActive
      });
    }

    return res.status(400).json({ error: 'Invalid action. Use: update-plan, update-all, reset-defaults, or toggle-plan' });
  } catch (err) {
    console.error('Update pricing plans error:', err);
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
