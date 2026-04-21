/**
 * Firebase Authentication Module
 * Uses Firebase Auth REST API (no SDK needed for Chrome Extension MV3)
 * Handles registration, login, token refresh, and session management
 */

const FirebaseAuth = (function() {
  'use strict';

  const API_KEY = 'AIzaSyA02GtQB3Cw7Kcpa-k66qOs-8u24ep0BYY';
  const PROJECT_ID = 'chromextension-c3c7a';
  const AUTH_BASE = 'https://identitytoolkit.googleapis.com/v1';
  const TOKEN_BASE = 'https://securetoken.googleapis.com/v1';

  // Storage keys
  const STORAGE_KEYS = {
    USER: 'btep_firebase_user',
    ID_TOKEN: 'btep_id_token',
    REFRESH_TOKEN: 'btep_refresh_token',
    TOKEN_EXPIRY: 'btep_token_expiry'
  };

  let currentUser = null;
  let idToken = null;
  let refreshToken = null;
  let tokenExpiry = 0;
  let authStateCallbacks = [];

  const STORAGE_RETRY_ATTEMPTS = 8;
  const STORAGE_RETRY_BASE_MS = 90;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Chrome LevelDB occasionally throws IO / dbtmp errors; short backoff often succeeds. */
  function isTransientChromeStorageError(message) {
    if (!message || typeof message !== 'string') return false;
    const m = message.toLowerCase();
    return (
      m.includes('io error') ||
      m.includes('dbtmp') ||
      m.includes('unable to create writable') ||
      m.includes('newwritablefile') ||
      m.includes('resource temporarily unavailable') ||
      (m.includes('database') && m.includes('locked'))
    );
  }

  function storageUserHint(message) {
    if (isTransientChromeStorageError(message)) {
      return (
        'Chrome could not read or write its local database for this extension (LevelDB / profile folder). ' +
        'Automatic retries already ran. Common causes: low disk space, antivirus locking the Chrome profile, too many tabs, or a damaged extension store. ' +
        'Try: restart Chrome, free disk space, temporarily exclude Chrome’s user-data folder from real-time scanning, then sign in again. ' +
        'If it still fails: remove and reinstall the extension, or use a fresh Chrome profile.'
      );
    }
    return message;
  }

  /**
   * @template T
   * @param {() => Promise<{ ok: true, value: T } | { ok: false, message: string }>} op
   * @returns {Promise<T>}
   */
  async function withChromeStorageRetry(op) {
    let lastMessage = '';
    for (let attempt = 0; attempt < STORAGE_RETRY_ATTEMPTS; attempt++) {
      const out = await op();
      if (out.ok) return out.value;
      lastMessage = out.message || '';
      if (!isTransientChromeStorageError(lastMessage) || attempt === STORAGE_RETRY_ATTEMPTS - 1) {
        break;
      }
      await sleep(STORAGE_RETRY_BASE_MS * (2 ** attempt));
    }
    const err = new Error(storageUserHint(lastMessage || 'Chrome storage failed.'));
    err.code = 'CHROME_STORAGE';
    err.causeMessage = lastMessage;
    throw err;
  }

  function chromeStorageGet(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (result) => {
          const le = chrome.runtime.lastError;
          if (le) {
            resolve({ ok: false, message: le.message });
            return;
          }
          resolve({ ok: true, value: result });
        });
      } catch (e) {
        resolve({ ok: false, message: e?.message || String(e) });
      }
    });
  }

  function chromeStorageSet(obj) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set(obj, () => {
          const le = chrome.runtime.lastError;
          if (le) {
            resolve({ ok: false, message: le.message });
            return;
          }
          resolve({ ok: true, value: undefined });
        });
      } catch (e) {
        resolve({ ok: false, message: e?.message || String(e) });
      }
    });
  }

  function chromeStorageRemove(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.remove(keys, () => {
          const le = chrome.runtime.lastError;
          if (le) {
            resolve({ ok: false, message: le.message });
            return;
          }
          resolve({ ok: true, value: undefined });
        });
      } catch (e) {
        resolve({ ok: false, message: e?.message || String(e) });
      }
    });
  }

  /**
   * Initialize - restore session from storage
   */
  async function initialize() {
    try {
      if (!chrome?.storage?.local) {
        console.warn('[FirebaseAuth] Chrome storage not available');
        notifyAuthStateChange(null);
        return null;
      }

      let result;
      try {
        result = await withChromeStorageRetry(() => chromeStorageGet([
          STORAGE_KEYS.USER,
          STORAGE_KEYS.ID_TOKEN,
          STORAGE_KEYS.REFRESH_TOKEN,
          STORAGE_KEYS.TOKEN_EXPIRY
        ]));
      } catch (e) {
        console.warn('[FirebaseAuth] Storage read failed after retries:', e?.message || e);
        notifyAuthStateChange(null);
        return null;
      }

      const rawUser = result[STORAGE_KEYS.USER];
      currentUser = rawUser && typeof rawUser === 'object' && rawUser.uid ? rawUser : null;
      idToken = result[STORAGE_KEYS.ID_TOKEN] || null;
      if (idToken === '') idToken = null;
      refreshToken = result[STORAGE_KEYS.REFRESH_TOKEN] || null;
      if (refreshToken === '') refreshToken = null;
      tokenExpiry = result[STORAGE_KEYS.TOKEN_EXPIRY] || 0;

      if (refreshToken && currentUser) {
        try {
          if (Date.now() >= tokenExpiry - 300000) {
            await refreshIdToken();
          }
          notifyAuthStateChange(currentUser);
        } catch (error) {
          console.error('[FirebaseAuth] Session restore failed:', error);
          await clearSession();
          notifyAuthStateChange(null);
        }
      } else {
        notifyAuthStateChange(null);
      }

      return currentUser;
    } catch (error) {
      console.error('[FirebaseAuth] Initialize error:', error);
      notifyAuthStateChange(null);
      return null;
    }
  }

  /**
   * Register a new user with email, password, and display name
   */
  async function register(email, password, displayName) {
    // Step 1: Create the account
    const signUpResponse = await fetch(`${AUTH_BASE}/accounts:signUp?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        returnSecureToken: true
      })
    });

    const signUpData = await signUpResponse.json();

    if (signUpData.error) {
      throw new Error(mapAuthError(signUpData.error.message));
    }

    // Step 2: Update profile with display name
    const updateResponse = await fetch(`${AUTH_BASE}/accounts:update?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: signUpData.idToken,
        displayName,
        returnSecureToken: false
      })
    });

    const updateData = await updateResponse.json();
    if (updateData.error) {
      console.warn('Profile update failed:', updateData.error.message);
    }

    // Build user object
    const user = {
      uid: signUpData.localId,
      email: signUpData.email,
      displayName: displayName,
      emailVerified: false,
      createdAt: Date.now()
    };

    // Save session
    await saveSession(user, signUpData.idToken, signUpData.refreshToken, signUpData.expiresIn);

    // Send email verification
    try {
      await sendEmailVerification(signUpData.idToken);
    } catch (e) {
      console.warn('Email verification send failed:', e);
    }

    notifyAuthStateChange(user);
    return user;
  }

  /**
   * Sign in with email and password
   */
  async function login(email, password) {
    const response = await fetch(`${AUTH_BASE}/accounts:signInWithPassword?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        returnSecureToken: true
      })
    });

    const data = await response.json();

    if (data.error) {
      throw new Error(mapAuthError(data.error.message));
    }

    const user = {
      uid: data.localId,
      email: data.email,
      displayName: data.displayName || '',
      emailVerified: data.emailVerified || false,
      createdAt: Date.now()
    };

    await saveSession(user, data.idToken, data.refreshToken, data.expiresIn);
    notifyAuthStateChange(user);
    return user;
  }

  /**
   * Sign out — always notify listeners even if storage.remove fails (MV3 / invalidated context).
   */
  async function logout() {
    try {
      await clearSession();
    } catch (e) {
      console.warn('[FirebaseAuth] clearSession failed:', e?.message || e);
      currentUser = null;
      idToken = null;
      refreshToken = null;
      tokenExpiry = 0;
    } finally {
      notifyAuthStateChange(null);
    }
  }

  /**
   * Send email verification
   */
  async function sendEmailVerification(token) {
    const tkn = token || idToken;
    if (!tkn) throw new Error('Not authenticated');

    const response = await fetch(`${AUTH_BASE}/accounts:sendOobCode?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestType: 'VERIFY_EMAIL',
        idToken: tkn
      })
    });

    const data = await response.json();
    if (data.error) {
      throw new Error(mapAuthError(data.error.message));
    }
    return true;
  }

  /**
   * Send password reset email
   */
  async function sendPasswordResetEmail(email) {
    const response = await fetch(`${AUTH_BASE}/accounts:sendOobCode?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestType: 'PASSWORD_RESET',
        email
      })
    });

    const data = await response.json();
    if (data.error) {
      throw new Error(mapAuthError(data.error.message));
    }
    return true;
  }

  /**
   * Refresh the ID token using refresh token
   */
  async function refreshIdToken() {
    if (!refreshToken) throw new Error('No refresh token');

    const response = await fetch(`${TOKEN_BASE}/token?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: refreshToken
      })
    });

    const data = await response.json();

    if (data.error) {
      throw new Error('Session expired. Please log in again.');
    }

    idToken = data.id_token;
    refreshToken = data.refresh_token;
    tokenExpiry = Date.now() + (parseInt(data.expires_in) * 1000);

    try {
      await withChromeStorageRetry(() =>
        chromeStorageSet({
          [STORAGE_KEYS.ID_TOKEN]: idToken,
          [STORAGE_KEYS.REFRESH_TOKEN]: refreshToken,
          [STORAGE_KEYS.TOKEN_EXPIRY]: tokenExpiry
        })
      );
    } catch (e) {
      console.warn('[FirebaseAuth] Token persisted to memory but not to disk:', e?.message || e);
    }

    return idToken;
  }

  /**
   * Get a valid ID token (refreshes if needed)
   */
  async function getIdToken() {
    if (!idToken || !refreshToken) return null;

    // Refresh if expired or about to expire (5 min buffer)
    if (Date.now() >= tokenExpiry - 300000) {
      await refreshIdToken();
    }

    return idToken;
  }

  /**
   * Get current user
   */
  function getCurrentUser() {
    return currentUser;
  }

  /**
   * Check if user is logged in
   */
  function isLoggedIn() {
    return currentUser !== null && idToken !== null;
  }

  /**
   * Listen for auth state changes
   */
  function onAuthStateChanged(callback) {
    authStateCallbacks.push(callback);
    // Immediately call with current state
    callback(currentUser);
    // Return unsubscribe function
    return () => {
      authStateCallbacks = authStateCallbacks.filter(cb => cb !== callback);
    };
  }

  /**
   * Update user profile (display name)
   */
  async function updateProfile(displayName) {
    const token = await getIdToken();
    if (!token) throw new Error('Not authenticated');

    const response = await fetch(`${AUTH_BASE}/accounts:update?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: token,
        displayName,
        returnSecureToken: false
      })
    });

    const data = await response.json();
    if (data.error) {
      throw new Error(mapAuthError(data.error.message));
    }

    currentUser.displayName = displayName;
    await withChromeStorageRetry(() =>
      chromeStorageSet({ [STORAGE_KEYS.USER]: currentUser })
    );
    return currentUser;
  }

  /**
   * Change password
   */
  async function changePassword(newPassword) {
    const token = await getIdToken();
    if (!token) throw new Error('Not authenticated');

    const response = await fetch(`${AUTH_BASE}/accounts:update?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: token,
        password: newPassword,
        returnSecureToken: true
      })
    });

    const data = await response.json();
    if (data.error) {
      throw new Error(mapAuthError(data.error.message));
    }

    // Update tokens after password change
    await saveSession(currentUser, data.idToken, data.refreshToken, data.expiresIn);
    return true;
  }

  // === Internal helpers ===

  async function saveSession(user, token, refresh, expiresIn) {
    currentUser = user;
    idToken = token;
    refreshToken = refresh;
    tokenExpiry = Date.now() + (parseInt(expiresIn) * 1000);

    await withChromeStorageRetry(() =>
      chromeStorageSet({
        [STORAGE_KEYS.USER]: user,
        [STORAGE_KEYS.ID_TOKEN]: token,
        [STORAGE_KEYS.REFRESH_TOKEN]: refresh,
        [STORAGE_KEYS.TOKEN_EXPIRY]: tokenExpiry
      })
    );
  }

  async function clearSession() {
    currentUser = null;
    idToken = null;
    refreshToken = null;
    tokenExpiry = 0;

    if (!chrome?.storage?.local) return;

    const keys = [
      STORAGE_KEYS.USER,
      STORAGE_KEYS.ID_TOKEN,
      STORAGE_KEYS.REFRESH_TOKEN,
      STORAGE_KEYS.TOKEN_EXPIRY
    ];

    // Best-effort clear with retries (same IO errors as reads).
    try {
      await withChromeStorageRetry(() => chromeStorageRemove(keys));
    } catch (e) {
      console.warn('[FirebaseAuth] clearSession remove:', e?.message || e);
    }
    try {
      await withChromeStorageRetry(() =>
        chromeStorageSet({
          [STORAGE_KEYS.USER]: null,
          [STORAGE_KEYS.ID_TOKEN]: '',
          [STORAGE_KEYS.REFRESH_TOKEN]: '',
          [STORAGE_KEYS.TOKEN_EXPIRY]: 0
        })
      );
    } catch (e) {
      console.warn('[FirebaseAuth] clearSession zeroing keys:', e?.message || e);
    }
  }

  function notifyAuthStateChange(user) {
    authStateCallbacks.forEach(cb => {
      try { cb(user); } catch (e) { console.error('Auth callback error:', e); }
    });
  }

  function mapAuthError(errorCode) {
    const errors = {
      'EMAIL_EXISTS': 'This email is already registered. Please log in instead.',
      'EMAIL_NOT_FOUND': 'No account found with this email address.',
      'INVALID_PASSWORD': 'Incorrect password. Please try again.',
      'INVALID_EMAIL': 'Please enter a valid email address.',
      'WEAK_PASSWORD': 'Password must be at least 6 characters.',
      'USER_DISABLED': 'This account has been disabled. Contact support.',
      'TOO_MANY_ATTEMPTS_TRY_LATER': 'Too many failed attempts. Please try again later.',
      'OPERATION_NOT_ALLOWED': 'Email/password sign-in is not enabled.',
      'INVALID_LOGIN_CREDENTIALS': 'Invalid email or password. Please try again.'
    };
    return errors[errorCode] || `Authentication error: ${errorCode}`;
  }

  // Public API
  return {
    initialize,
    register,
    login,
    logout,
    sendEmailVerification,
    sendPasswordResetEmail,
    refreshIdToken,
    getIdToken,
    getCurrentUser,
    isLoggedIn,
    onAuthStateChanged,
    updateProfile,
    changePassword
  };
})();

// Export for service worker
if (typeof module !== 'undefined' && module.exports) {
  module.exports = FirebaseAuth;
}
