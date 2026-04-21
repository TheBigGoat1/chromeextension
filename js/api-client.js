/**
 * API Client Module
 * Handles authenticated requests to the backend
 * Sends Firebase ID token for authentication
 */

const ApiClient = (function() {
  'use strict';

  const DEFAULT_BASE_URL = 'https://binanceconnect.vercel.app/api';
  const BACKEND_URL_KEY = 'btep_backend_url';

  async function getBaseUrl() {
    try {
      const stored = await chrome.storage.local.get([BACKEND_URL_KEY]);
      const customUrl = stored[BACKEND_URL_KEY];
      return customUrl || DEFAULT_BASE_URL;
    } catch (_) {
      return DEFAULT_BASE_URL;
    }
  }

  async function setBaseUrl(url) {
    const normalized = (url || '').trim().replace(/\/$/, '');
    await chrome.storage.local.set({ [BACKEND_URL_KEY]: normalized });
    return normalized;
  }

  /**
   * Make an authenticated request to the backend.
   * Handles network failure, empty bodies, and non-JSON error pages safely.
   */
  async function request(endpoint, options = {}) {
    let token = null;
    try {
      if (typeof FirebaseAuth !== 'undefined' && FirebaseAuth.getIdToken) {
        token = await FirebaseAuth.getIdToken();
      }
    } catch (e) {
      console.warn('[ApiClient] getIdToken failed:', e?.message || e);
    }

    let baseUrl;
    try {
      baseUrl = await getBaseUrl();
    } catch (e) {
      console.warn('[ApiClient] getBaseUrl failed, using default:', e?.message || e);
      baseUrl = DEFAULT_BASE_URL;
    }

    const path = String(endpoint || '').startsWith('/') ? endpoint : `/${endpoint || ''}`;
    const url = `${String(baseUrl).replace(/\/+$/, '')}${path}`;

    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    let response;
    try {
      response = await fetch(url, { ...options, headers });
    } catch (e) {
      throw new Error('Network error — check your connection and try again.');
    }

    const rawText = await response.text();
    let data = {};
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch (_) {
        data = { _nonJson: true, raw: rawText.slice(0, 240) };
      }
    }

    if (!response.ok) {
      let msg = `Request failed (${response.status})`;
      if (data && typeof data === 'object') {
        if (typeof data.error === 'string' && data.error.trim()) msg = data.error.trim();
        else if (data.error && typeof data.error.message === 'string') msg = data.error.message.trim();
        else if (typeof data.message === 'string' && data.message.trim()) msg = data.message.trim();
        else if (data._nonJson && data.raw) msg = `Server error (${response.status})`;
      }
      throw new Error(msg);
    }

    return data;
  }

  // === Auth Endpoints ===

  /**
   * Register user on backend (creates Firestore user document)
   */
  async function registerUser(uid, email, displayName) {
    return request('/register', {
      method: 'POST',
      body: JSON.stringify({ uid, email, displayName })
    });
  }

  /**
   * Sync user login with backend
   */
  async function syncLogin(uid, email) {
    return request('/sync-login', {
      method: 'POST',
      body: JSON.stringify({ uid, email })
    });
  }

  // === Profile Endpoints ===

  /**
   * Get all profiles for the current user
   */
  async function getProfiles() {
    return request('/profiles', { method: 'GET' });
  }

  /**
   * Save a profile (create or update)
   */
  async function saveProfile(profile) {
    return request('/profiles', {
      method: 'POST',
      body: JSON.stringify(profile)
    });
  }

  /**
   * Delete a profile
   */
  async function deleteProfile(profileId) {
    return request(`/profiles?id=${profileId}`, {
      method: 'DELETE'
    });
  }

  // === Subscription Endpoints ===

  /**
   * Create Stripe checkout session
   */
  async function createCheckoutSession(plan) {
    const user = FirebaseAuth.getCurrentUser();
    // Normalise plan name: pro_monthly -> pro, premium_monthly -> premium
    const normPlan = plan.replace(/_monthly$/, '');
    const extensionId =
      typeof chrome !== 'undefined' && chrome.runtime?.id && /^[a-p]{32}$/.test(chrome.runtime.id)
        ? chrome.runtime.id
        : '';
    return request('/create-checkout-session', {
      method: 'POST',
      body: JSON.stringify({
        email: user.email,
        plan: normPlan,
        userId: user.uid,
        ...(extensionId ? { extensionId } : {})
      })
    });
  }

  /**
   * Verify subscription status
   */
  async function verifySubscription() {
    const user = FirebaseAuth.getCurrentUser();
    return request('/verify-subscription', {
      method: 'POST',
      body: JSON.stringify({
        userId: user.uid,
        email: user.email
      })
    });
  }

  /**
   * Create Stripe customer portal session
   */
  async function createPortalSession() {
    return request('/create-portal-session', {
      method: 'POST',
      body: JSON.stringify({})
    });
  }

  /**
   * Cancel subscription
   */
  async function cancelSubscription() {
    return request('/cancel-subscription', {
      method: 'POST',
      body: JSON.stringify({})
    });
  }

  /**
   * Save user settings to backend (including disclaimer acceptance)
   */
  async function saveSettings(settings) {
    return request('/save-settings', {
      method: 'POST',
      body: JSON.stringify({ settings })
    });
  }

  /**
   * Save copy trading allocations to the server for persistence
   */
  async function saveCopyAllocations(allocations) {
    return request('/save-settings', {
      method: 'POST',
      body: JSON.stringify({ settings: { copyAllocations: allocations } })
    });
  }

  // Public API
  return {
    request,
    registerUser,
    syncLogin,
    getProfiles,
    saveProfile,
    deleteProfile,
    createCheckoutSession,
    verifySubscription,
    createPortalSession,
    cancelSubscription,
    saveSettings,
    saveCopyAllocations,
    getBaseUrl,
    setBaseUrl,
    DEFAULT_BASE_URL
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ApiClient;
}
