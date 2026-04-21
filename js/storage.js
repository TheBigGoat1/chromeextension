/**
 * Storage Module
 * Handles secure storage of API keys and user settings
 */

const StorageModule = (function() {
  'use strict';

  /**
   * Safe access to chrome.storage.local
   * Returns null when extension context is invalidated (e.g., after update/reload)
   */
  function getStorage() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        return chrome.storage.local;
      }
    } catch (e) { /* extension context invalidated */ }
    return null;
  }

  // Storage keys
  const KEYS = {
    MASTER_KEY: 'btep_master_key',
    USER_ID: 'btep_user_id',
    ACCOUNTS: 'btep_accounts',
    ACTIVE_ACCOUNT: 'btep_active_account',
    SETTINGS: 'btep_settings',
    SUBSCRIPTION: 'btep_subscription',
    TRADE_CONFIG: 'btep_trade_config',
    DEFAULT_TRADE_CONFIG: 'btep_default_trade_config',
    NOTIFICATIONS: 'btep_notifications',
    MAIN_ACCOUNT: 'btep_main_account',
    LOGS: 'btep_logs',
    COPY_ALLOCATIONS: 'btep_copy_allocations'
  };

  // Maximum accounts
  const MAX_ACCOUNTS = 5;

  /**
   * Initialize storage with master key
   */
  async function initialize() {
    const storage = getStorage();
    if (!storage) return { masterKey: null, userId: null };
    return new Promise((resolve) => {
      storage.get([KEYS.MASTER_KEY, KEYS.USER_ID], async (result) => {
        let masterKey = result[KEYS.MASTER_KEY];
        let userId = result[KEYS.USER_ID];

        if (!masterKey) {
          masterKey = CryptoModule.generateMasterKey();
          await storage.set({ [KEYS.MASTER_KEY]: masterKey });
        }

        if (!userId) {
          userId = CryptoModule.generateUserId();
          await storage.set({ [KEYS.USER_ID]: userId });
        }

        resolve({ masterKey, userId });
      });
    });
  }

  /**
   * Get master key and user ID
   */
  async function getCredentials() {
    const storage = getStorage();
    if (!storage) return { masterKey: null, userId: null };
    return new Promise((resolve) => {
      storage.get([KEYS.MASTER_KEY, KEYS.USER_ID], (result) => {
        resolve({
          masterKey: result[KEYS.MASTER_KEY],
          userId: result[KEYS.USER_ID]
        });
      });
    });
  }

  /**
   * Save an account with encrypted API keys
   * @param {object} account
   * @param {string|null} uid - Firebase UID for per-user storage
   */
  async function saveAccount(account, uid = null) {
    const { masterKey, userId } = await getCredentials();
    const accountsKey = uid ? `btep_accounts_${uid}` : KEYS.ACCOUNTS;

    // Encrypt API key
    const encryptedApiKey = await CryptoModule.encrypt(
      account.apiKey,
      masterKey,
      userId
    );

    // Encrypt secret key
    const encryptedSecretKey = await CryptoModule.encrypt(
      account.secretKey,
      masterKey,
      userId
    );

    // Get existing accounts (pass uid so we read the right bucket)
    const accounts = await getAccountsRaw(accountsKey);
    
    // Check max accounts
    if (accounts.length >= MAX_ACCOUNTS) {
      throw new Error(`Maximum ${MAX_ACCOUNTS} accounts allowed`);
    }

    // Create account object
    const accountData = {
      id: account.id || `account_${Date.now()}`,
      name: account.name || `Account ${accounts.length + 1}`,
      type: account.type, // 'testnet' or 'live'
      apiKey: encryptedApiKey,
      secretKey: encryptedSecretKey,
      binanceUid: account.binanceUid || null,
      createdAt: account.createdAt || Date.now(),
      lastUsed: null,
      needsKeys: account.needsKeys || false,
      enabled: account.enabled !== false
    };

    // Check for duplicate
    const existingIndex = accounts.findIndex(a => a.id === accountData.id);
    if (existingIndex >= 0) {
      accounts[existingIndex] = accountData;
    } else {
      accounts.push(accountData);
    }

    // Save to storage
    const storage = getStorage();
    if (!storage) throw new Error('Extension context invalidated. Please reload the page.');
    await storage.set({ [accountsKey]: accounts });

    return accountData.id;
  }

  /**
   * Internal: get raw account array by storage key (includes encrypted fields)
   */
  function getAccountsRaw(key) {
    const storage = getStorage();
    if (!storage) return Promise.resolve([]);
    return new Promise((resolve) => {
      storage.get([key], (result) => {
        resolve(result[key] || []);
      });
    });
  }

  /**
   * Get all saved accounts (without decrypted keys)
   * @param {string|null} uid - Firebase UID for per-user storage
   */
  async function getAccounts(uid = null) {
    const accountsKey = uid ? `btep_accounts_${uid}` : KEYS.ACCOUNTS;
    const storage = getStorage();
    if (!storage) return [];
    return new Promise((resolve) => {
      storage.get([accountsKey], (result) => {
        const accounts = result[accountsKey] || [];
        // Return accounts without encrypted data for display
        resolve(accounts.map(a => ({
          id: a.id,
          name: a.name,
          type: a.type,
          enabled: a.enabled !== false, // Include enabled status
          createdAt: a.createdAt,
          lastUsed: a.lastUsed,
          needsKeys: a.needsKeys || false,
          binanceUid: a.binanceUid || null
        })));
      });
    });
  }

  /**
   * Get decrypted account credentials
   * @param {string} accountId
   * @param {string|null} uid - Firebase UID for per-user storage
   */
  async function getAccountCredentials(accountId, uid = null) {
    const { masterKey, userId } = await getCredentials();
    const accountsKey = uid ? `btep_accounts_${uid}` : KEYS.ACCOUNTS;

    const storage = getStorage();
    if (!storage) throw new Error('Extension context invalidated. Please reload the page.');
    return new Promise((resolve, reject) => {
      storage.get([accountsKey], async (result) => {
        const accounts = result[accountsKey] || [];
        const account = accounts.find(a => a.id === accountId);
        
        if (!account) {
          reject(new Error('Account not found'));
          return;
        }

        try {
          const apiKey = await CryptoModule.decrypt(account.apiKey, masterKey, userId);
          const secretKey = await CryptoModule.decrypt(account.secretKey, masterKey, userId);

          resolve({
            apiKey,
            secretKey,
            type: account.type,
            name: account.name
          });
        } catch (error) {
          reject(new Error('Failed to decrypt credentials'));
        }
      });
    });
  }

  /**
   * Delete an account
   * @param {string} accountId
   * @param {string|null} uid - Firebase UID for per-user storage
   */
  async function deleteAccount(accountId, uid = null) {
    const accountsKey = uid ? `btep_accounts_${uid}` : KEYS.ACCOUNTS;
    const activeKey = uid ? `btep_active_account_${uid}` : KEYS.ACTIVE_ACCOUNT;
    const storage = getStorage();
    if (!storage) return false;
    return new Promise((resolve) => {
      storage.get([accountsKey, activeKey], async (result) => {
        let accounts = result[accountsKey] || [];
        const activeAccount = result[activeKey];

        accounts = accounts.filter(a => a.id !== accountId);
        
        const updates = { [accountsKey]: accounts };
        
        // Clear active account if deleted
        if (activeAccount === accountId) {
          updates[activeKey] = null;
        }

        // No profiles left — clear main-account pointer so UI does not reference a ghost id
        if (accounts.length === 0) {
          const mainKey = uid ? `${KEYS.MAIN_ACCOUNT}_${uid}` : KEYS.MAIN_ACCOUNT;
          updates[mainKey] = null;
          updates[activeKey] = null;
        }

        await storage.set(updates);
        resolve(true);
      });
    });
  }

  /**
   * Set active account
   * @param {string} accountId
   * @param {string|null} uid - Firebase UID for per-user storage
   */
  async function setActiveAccount(accountId, uid = null) {
    const accountsKey = uid ? `btep_accounts_${uid}` : KEYS.ACCOUNTS;
    const activeKey = uid ? `btep_active_account_${uid}` : KEYS.ACTIVE_ACCOUNT;
    const storage = getStorage();
    if (!storage) return false;
    return new Promise((resolve) => {
      storage.get([accountsKey], async (result) => {
        const accounts = result[accountsKey] || [];
        const accountIndex = accounts.findIndex(a => a.id === accountId);
        
        if (accountIndex >= 0) {
          accounts[accountIndex].lastUsed = Date.now();
          await storage.set({
            [activeKey]: accountId,
            [accountsKey]: accounts
          });
          resolve(true);
        } else {
          resolve(false);
        }
      });
    });
  }

  /**
   * Get active account
   * @param {string|null} uid - Firebase UID for per-user storage
   */
  async function getActiveAccount(uid = null) {
    const activeKey = uid ? `btep_active_account_${uid}` : KEYS.ACTIVE_ACCOUNT;
    const storage = getStorage();
    if (!storage) return null;
    return new Promise((resolve) => {
      storage.get([activeKey], (result) => {
        resolve(result[activeKey]);
      });
    });
  }

  /**
   * Save subscription info
   */
  async function saveSubscription(subscription) {
    const storage = getStorage();
    if (!storage) return;
    await storage.set({
      [KEYS.SUBSCRIPTION]: {
        plan: subscription.plan, // 'free', 'pro', 'premium'
        status: subscription.status, // 'active', 'cancelled', 'expired'
        customerId: subscription.customerId,
        subscriptionId: subscription.subscriptionId,
        expiresAt: subscription.expiresAt,
        cancelAtPeriodEnd: !!subscription.cancelAtPeriodEnd,
        active: typeof subscription.active === 'boolean' ? subscription.active : true,
        updatedAt: Date.now()
      }
    });
  }

  /**
   * Get subscription info
   */
  async function getSubscription() {
    const storage = getStorage();
    if (!storage) return { plan: 'free', status: 'active' };
    return new Promise((resolve) => {
      storage.get([KEYS.SUBSCRIPTION], (result) => {
        resolve(result[KEYS.SUBSCRIPTION] || {
          plan: 'free',
          status: 'active',
          cancelAtPeriodEnd: false,
          active: true
        });
      });
    });
  }

  /**
   * Check if user has premium access
   */
  async function hasPremiumAccess() {
    const subscription = await getSubscription();
    
    if (subscription.plan === 'free') {
      return false;
    }

    if (subscription.status !== 'active') {
      return false;
    }

    if (subscription.expiresAt && subscription.expiresAt < Date.now()) {
      return false;
    }

    return true;
  }

  /**
   * Check if user has multi-account access
   */
  async function hasMultiAccountAccess() {
    const subscription = await getSubscription();
    return subscription.plan === 'premium' && subscription.status === 'active';
  }

  /**
   * Save trade configuration
   */
  async function saveTradeConfig(config) {
    const storage = getStorage();
    if (!storage) return;
    await storage.set({ [KEYS.TRADE_CONFIG]: config });
  }

  /**
   * Get trade configuration
   */
  async function getTradeConfig() {
    const storage = getStorage();
    if (!storage) return getDefaultTradeConfig();
    return new Promise((resolve) => {
      storage.get([KEYS.TRADE_CONFIG], (result) => {
        resolve(result[KEYS.TRADE_CONFIG] || getDefaultTradeConfig());
      });
    });
  }

  /**
   * Get default trade configuration
   */
  function getDefaultTradeConfig() {
    return {
      marginMode: '',
      hedgeMode: '',
      marketType: '',
      symbol: '',
      notional: null,
      leverage: null,
      slippage: null,
      reduceOnly: false,
      stopLoss: {
        enabled: false,
        initialStopLoss: null,
        levels: []
      },
      trailingStop: {
        enabled: false,
        levels: [],
        breakevenProtection: {
          enabled: false,
          triggerPct: null
        },
        feeProtection: {
          enabled: false,
          stopLossPct: null
        }
      },
      takeProfit: {
        enabled: false,
        levels: []
      }
    };
  }

  /**
   * Save general settings
   * Also syncs disclaimer acceptance to backend
   */
  async function saveSettings(settings) {
    const storage = getStorage();
    if (!storage) return;
    await storage.set({ [KEYS.SETTINGS]: settings });
    
    // Sync to backend if disclaimer was just accepted
    if (settings.disclaimerAccepted && typeof ApiClient !== 'undefined') {
      try {
        await ApiClient.saveSettings({
          disclaimerAccepted: settings.disclaimerAccepted,
          disclaimerAcceptedAt: settings.disclaimerAcceptedAt
        });
        console.log('[Storage] Disclaimer synced to backend');
      } catch (err) {
        console.warn('[Storage] Failed to sync disclaimer to backend:', err);
        // Don't fail local save if backend sync fails
      }
    }
  }

  /**
   * Get general settings
   */
  async function getSettings() {
    const storage = getStorage();
    if (!storage) return getDefaultSettings();
    return new Promise((resolve) => {
      storage.get([KEYS.SETTINGS], (result) => {
        resolve(result[KEYS.SETTINGS] || getDefaultSettings());
      });
    });
  }

  /**
   * Get default settings
   */
  function getDefaultSettings() {
    return {
      notifications: true,
      soundAlerts: true,
      confirmTrades: false,
      darkMode: true,
      minimizedByDefault: false
    };
  }

  /**
   * Generic get method for arbitrary keys
   */
  async function get(key) {
    const storage = getStorage();
    if (!storage) return null;
    return new Promise((resolve) => {
      storage.get([key], (result) => {
        resolve(result[key] || null);
      });
    });
  }

  /**
   * Generic set method for arbitrary keys
   */
  async function set(key, value) {
    const storage = getStorage();
    if (!storage) return;
    return new Promise((resolve) => {
      storage.set({ [key]: value }, resolve);
    });
  }

  /**
   * Update account metadata (enabled, name, etc.) without re-encrypting keys
   * @param {string} accountId
   * @param {object} updates - Fields to update (e.g. { enabled: true })
   * @param {string|null} uid - Firebase UID for per-user storage
   */
  async function updateAccountMetadata(accountId, updates, uid = null) {
    const accountsKey = uid ? `btep_accounts_${uid}` : KEYS.ACCOUNTS;
    const accounts = await getAccountsRaw(accountsKey);
    
    const index = accounts.findIndex(a => a.id === accountId);
    if (index === -1) {
      // Account not found in local storage - that's OK, it might only exist on backend
      return false;
    }
    
    // Merge updates (don't allow overwriting encrypted fields)
    const safeUpdates = { ...updates };
    delete safeUpdates.apiKey;
    delete safeUpdates.secretKey;
    delete safeUpdates.id;
    
    accounts[index] = { ...accounts[index], ...safeUpdates };
    const storage = getStorage();
    if (!storage) return false;
    await storage.set({ [accountsKey]: accounts });
    return true;
  }

  /**
   * Clear all data
   */
  async function clearAll() {
    const storage = getStorage();
    if (!storage) return;
    await storage.clear();
  }

  /**
   * Save default trade configuration (user-set defaults that persist across sessions)
   */
  async function saveDefaultTradeConfig(config) {
    const storage = getStorage();
    if (!storage) return;
    await storage.set({ [KEYS.DEFAULT_TRADE_CONFIG]: config });
  }

  /**
   * Get user-saved default trade configuration
   */
  async function getDefaultSavedConfig() {
    const storage = getStorage();
    if (!storage) return null;
    return new Promise((resolve) => {
      storage.get([KEYS.DEFAULT_TRADE_CONFIG], (result) => {
        resolve(result[KEYS.DEFAULT_TRADE_CONFIG] || null);
      });
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // NOTIFICATIONS MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Add a notification
   * @param {string} uid - User ID
   * @param {object} notification - { type, title, message, accountName?, timestamp }
   */
  async function addNotification(uid, notification) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.NOTIFICATIONS}_${uid}` : KEYS.NOTIFICATIONS;
    const notifications = await getNotifications(uid);
    
    const newNotification = {
      id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
      type: notification.type || 'info', // 'trade', 'error', 'warning', 'admin', 'info'
      title: notification.title || 'Notification',
      message: notification.message || '',
      accountName: notification.accountName || null,
      timestamp: Date.now(),
      read: false
    };
    
    // Add to beginning (newest first), keep max 50 notifications
    notifications.unshift(newNotification);
    if (notifications.length > 50) notifications.pop();
    
    await storage.set({ [key]: notifications });
    return newNotification;
  }

  /**
   * Get all notifications for a user
   */
  async function getNotifications(uid) {
    const storage = getStorage();
    if (!storage) return [];
    const key = uid ? `${KEYS.NOTIFICATIONS}_${uid}` : KEYS.NOTIFICATIONS;
    return new Promise((resolve) => {
      storage.get([key], (result) => {
        resolve(result[key] || []);
      });
    });
  }

  /**
   * Get unread notification count
   */
  async function getUnreadNotificationCount(uid) {
    const notifications = await getNotifications(uid);
    return notifications.filter(n => !n.read).length;
  }

  /**
   * Mark notification as read
   */
  async function markNotificationRead(uid, notificationId) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.NOTIFICATIONS}_${uid}` : KEYS.NOTIFICATIONS;
    const notifications = await getNotifications(uid);
    const updated = notifications.map(n => 
      n.id === notificationId ? { ...n, read: true } : n
    );
    await storage.set({ [key]: updated });
  }

  /**
   * Mark all notifications as read
   */
  async function markAllNotificationsRead(uid) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.NOTIFICATIONS}_${uid}` : KEYS.NOTIFICATIONS;
    const notifications = await getNotifications(uid);
    const updated = notifications.map(n => ({ ...n, read: true }));
    await storage.set({ [key]: updated });
  }

  /**
   * Delete a notification
   */
  async function deleteNotification(uid, notificationId) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.NOTIFICATIONS}_${uid}` : KEYS.NOTIFICATIONS;
    const notifications = await getNotifications(uid);
    const updated = notifications.filter(n => n.id !== notificationId);
    await storage.set({ [key]: updated });
  }

  /**
   * Clear all notifications
   */
  async function clearNotifications(uid) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.NOTIFICATIONS}_${uid}` : KEYS.NOTIFICATIONS;
    await storage.set({ [key]: [] });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // MAIN ACCOUNT MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Set the main account ID
   */
  async function setMainAccount(uid, accountId) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.MAIN_ACCOUNT}_${uid}` : KEYS.MAIN_ACCOUNT;
    await storage.set({ [key]: accountId });
  }

  /**
   * Get the main account ID
   */
  async function getMainAccount(uid) {
    const storage = getStorage();
    if (!storage) return null;
    const key = uid ? `${KEYS.MAIN_ACCOUNT}_${uid}` : KEYS.MAIN_ACCOUNT;
    return new Promise((resolve) => {
      storage.get([key], (result) => {
        resolve(result[key] || null);
      });
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // COPY ALLOCATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Save copy trading notional allocation percentages
   * Saves locally for fast access AND syncs to server for persistence
   * @param {string} uid - User ID
   * @param {object} allocations - { profileId: percentage }
   */
  async function saveCopyAllocations(uid, allocations) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.COPY_ALLOCATIONS}_${uid}` : KEYS.COPY_ALLOCATIONS;
    await storage.set({ [key]: allocations || {} });

    // Sync to server in background (non-blocking)
    try {
      if (typeof ApiClient !== 'undefined' && ApiClient.saveCopyAllocations) {
        ApiClient.saveCopyAllocations(allocations || {}).catch(e =>
          console.warn('[Storage] Server sync of copyAllocations failed:', e.message)
        );
      }
    } catch (_) { /* ignore — extension context may not have ApiClient */ }
  }

  /**
   * Get copy trading notional allocation percentages
   * @param {string} uid - User ID
   * @returns {object} { profileId: percentage }
   */
  async function getCopyAllocations(uid) {
    const storage = getStorage();
    if (!storage) return {};
    const key = uid ? `${KEYS.COPY_ALLOCATIONS}_${uid}` : KEYS.COPY_ALLOCATIONS;
    return new Promise((resolve) => {
      storage.get([key], (result) => {
        resolve(result[key] || {});
      });
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // LOGS MANAGEMENT (Toast/Alert History)
  // ═══════════════════════════════════════════════════════════════════════════

  const LOG_TYPES = new Set(['success', 'error', 'warning', 'info']);
  const DEFAULT_LOG_ACTION = 'toast.notification';
  /** Skip storing a row if it matches the newest row (same action + message within this window). */
  const LOG_DEDUPE_MS = 3500;

  /**
   * Add a log entry (from toast alerts)
   * @param {string} uid - User ID
   * @param {object} log - { type, message, action?, timestamp? }
   */
  async function addLog(uid, log) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.LOGS}_${uid}` : KEYS.LOGS;
    const logs = await getLogs(uid);

    const rawType = typeof log.type === 'string' ? log.type : 'info';
    const type = LOG_TYPES.has(rawType) ? rawType : 'info';
    const message = typeof log.message === 'string' ? log.message : String(log.message || '');
    let action = typeof log.action === 'string' && log.action.trim()
      ? log.action.trim().slice(0, 96)
      : DEFAULT_LOG_ACTION;

    const now = typeof log.timestamp === 'number' ? log.timestamp : Date.now();
    const head = logs[0];
    if (head && message && head.message === message) {
      const headAction = head.action || DEFAULT_LOG_ACTION;
      if (headAction === action && now - (head.timestamp || 0) < LOG_DEDUPE_MS) {
        return head;
      }
    }

    const newLog = {
      id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
      type,
      action,
      message,
      timestamp: now
    };

    // Add to beginning (newest first), keep max 100 logs
    logs.unshift(newLog);
    if (logs.length > 100) logs.pop();

    await storage.set({ [key]: logs });
    return newLog;
  }

  /**
   * Get all logs for a user
   */
  async function getLogs(uid) {
    const storage = getStorage();
    if (!storage) return [];
    const key = uid ? `${KEYS.LOGS}_${uid}` : KEYS.LOGS;
    return new Promise((resolve) => {
      storage.get([key], (result) => {
        resolve(result[key] || []);
      });
    });
  }

  /**
   * Get log count
   */
  async function getLogCount(uid) {
    const logs = await getLogs(uid);
    return logs.length;
  }

  /**
   * Delete a log entry
   */
  async function deleteLog(uid, logId) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.LOGS}_${uid}` : KEYS.LOGS;
    const logs = await getLogs(uid);
    const updated = logs.filter(l => l.id !== logId);
    await storage.set({ [key]: updated });
  }

  /**
   * Clear all logs
   */
  async function clearLogs(uid) {
    const storage = getStorage();
    if (!storage) return;
    const key = uid ? `${KEYS.LOGS}_${uid}` : KEYS.LOGS;
    await storage.set({ [key]: [] });
  }

  // Public API
  return {
    initialize,
    saveAccount,
    updateAccountMetadata,
    getAccounts,
    getAccountCredentials,
    deleteAccount,
    setActiveAccount,
    getActiveAccount,
    saveSubscription,
    getSubscription,
    hasPremiumAccess,
    hasMultiAccountAccess,
    saveTradeConfig,
    getTradeConfig,
    getDefaultTradeConfig,
    saveDefaultTradeConfig,
    getDefaultSavedConfig,
    saveSettings,
    getSettings,
    getDefaultSettings,
    get,
    set,
    clearAll,
    // Notifications
    addNotification,
    getNotifications,
    getUnreadNotificationCount,
    markNotificationRead,
    markAllNotificationsRead,
    deleteNotification,
    clearNotifications,
    // Main account
    setMainAccount,
    getMainAccount,
    // Copy allocations
    saveCopyAllocations,
    getCopyAllocations,
    // Logs (toast history)
    addLog,
    getLogs,
    getLogCount,
    deleteLog,
    clearLogs,
    MAX_ACCOUNTS
  };
})();

// Export for use in other modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = StorageModule;
}
