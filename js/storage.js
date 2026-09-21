// ============================================================
// storage.js - LocalStorage Data Layer with PostgreSQL Sync
// ============================================================

const USERS_KEY = 'kyc_users';
const KYC_KEY = 'kyc_records';
const ACTIVITY_KEY = 'kyc_activity';

// ─── PRODUCTION BACKEND URL ────────────────────────────────────
// Railway backend service — update this if the Railway URL changes.
const RAILWAY_BACKEND_URL = 'https://vexaro-coursie-production.up.railway.app/api';

function getBackendApiBase() {
  // 1. Runtime override (e.g. injected via <script> before storage.js)
  const explicitConfig = window.VEXARO_API_BASE;
  if (explicitConfig) return explicitConfig.replace(/\/$/, '');

  // 2. Local dev or file:// protocol — hit the local Express server
  const isLocalHost = ['localhost', '127.0.0.1', '', '::1'].includes(window.location.hostname) || window.location.protocol === 'file:';
  if (isLocalHost) return 'http://localhost:5000/api';

  // 3. Production — use the Railway backend URL directly
  return RAILWAY_BACKEND_URL;
}

const BACKEND_URL = `${getBackendApiBase()}/sync`;

// Debug: Log the API base URL
console.log('Vexaro API Base:', getBackendApiBase());
console.log('Backend URL:', BACKEND_URL);

function summarizeSyncPayload(endpoint, payload = {}) {
  if (!payload || typeof payload !== 'object') return payload;
  if (endpoint === '/kyc') {
    return {
      id: payload.id,
      userId: payload.userId,
      email: payload.email,
      status: payload.status,
      updatedAt: payload.updatedAt,
      documents: {
        aadhaarFront: Boolean(payload.aadhaarFront),
        aadhaarBack: Boolean(payload.aadhaarBack),
        panCard: Boolean(payload.panCard),
        passbookPhoto: Boolean(payload.passbookPhoto)
      }
    };
  }
  if (endpoint === '/user') {
    return {
      id: payload.id,
      email: payload.email,
      role: payload.role,
      kycStatus: payload.kycStatus,
      updatedAt: payload.updatedAt
    };
  }
  if (endpoint === '/activity') {
    return {
      userId: payload.userId,
      userName: payload.userName,
      action: payload.action,
      timestamp: payload.timestamp
    };
  }
  return payload;
}

function normalizePanValue(value) {
  const cleaned = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleaned) ? cleaned : null;
}

function normalizeDigitsValue(value, length) {
  const cleaned = String(value || '').replace(/\D/g, '');
  return cleaned.length === length ? cleaned : null;
}

function normalizeUserForSync(user = {}) {
  const normalized = { ...user };
  if (normalized.email) normalized.email = String(normalized.email).trim().toLowerCase();
  if (normalized.mobile) normalized.mobile = normalizeDigitsValue(normalized.mobile, 10) || '';
  if (normalized.aadharNum) normalized.aadharNum = normalizeDigitsValue(normalized.aadharNum, 12);
  if (normalized.panNum) normalized.panNum = normalizePanValue(normalized.panNum);
  return normalized;
}

// ─── SYNC STATUS OVERLAYS & NOTIFICATIONS ─────────────────────

function showSyncOverlay(show) {
  let overlay = document.getElementById('initial-sync-overlay');
  if (show) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'initial-sync-overlay';
      overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(15,23,42,0.95);display:flex;flex-direction:column;align-items:center;justify-content:center;z-index:999999;color:#ffffff;font-family:sans-serif;transition:opacity 0.3s ease;';
      
      const spinner = document.createElement('div');
      spinner.style.cssText = 'width:50px;height:50px;border:5px solid rgba(255,255,255,0.1);border-top:5px solid #FF6B00;border-radius:50%;animation:spin 1s linear infinite;margin-bottom:20px;';
      
      const style = document.createElement('style');
      style.innerHTML = '@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }';
      document.head.appendChild(style);

      const text = document.createElement('div');
      text.style.cssText = 'font-size:16px;font-weight:bold;letter-spacing:0.05em;';
      text.textContent = 'Synchronizing with Vexaro Database...';

      overlay.appendChild(spinner);
      overlay.appendChild(text);
      document.body.appendChild(overlay);
    }
  } else {
    if (overlay) {
      overlay.style.opacity = '0';
      setTimeout(() => overlay.remove(), 300);
    }
  }
}

function showOfflineBanner(show) {
  const banner = document.getElementById('offline-sync-banner');
  if (banner) banner.remove();
}

// ─── OFFLINE SYNC QUEUE ────────────────────────────────────────

async function processOfflineQueue() {
  let queue = [];
  try { queue = JSON.parse(localStorage.getItem('kyc_offline_queue')) || []; } catch {}
  if (queue.length === 0) return;

  const remainingQueue = [];
  for (const item of queue) {
    try {
      const res = await fetch(`${BACKEND_URL}${item.endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item.payload)
      });
      const data = await res.json();
      if (!res.ok || data.success === false) {
        remainingQueue.push(item);
      }
    } catch (err) {
      remainingQueue.push(item);
    }
  }

  localStorage.setItem('kyc_offline_queue', JSON.stringify(remainingQueue));
  if (remainingQueue.length === 0) {
    showOfflineBanner(false);
  } else {
    showOfflineBanner(true);
  }
}

async function syncPost(endpoint, payload, options = {}) {
  const { critical = false } = options;
  if (endpoint === '/user') payload = normalizeUserForSync(payload);
  if (!payload.updatedAt) payload.updatedAt = Date.now();

  try {
    console.log('[syncPost] outgoing request', {
      endpoint,
      critical,
      payload: summarizeSyncPayload(endpoint, payload)
    });
    const res = await fetch(`${BACKEND_URL}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    console.log('[syncPost] response received', {
      endpoint,
      status: res.status,
      ok: res.ok,
      success: data && data.success,
      message: data && data.message,
      id: data && data.data && data.data.id,
      userId: data && data.data && data.data.user_id
    });
    if (!res.ok || data.success === false) {
      const detailText = data.details
        ? ` (${[data.details.message, data.details.code, data.details.detail].filter(Boolean).join(' | ')})`
        : '';
      throw new Error(`${data.message || 'Sync failed'}${detailText}`);
    }
    if (!isAdminPage()) processOfflineQueue();
    return data;
  } catch (err) {
    const isNetworkError = err instanceof TypeError || (err.message && (
      err.message.includes('Failed to fetch') ||
      err.message.includes('NetworkError') ||
      err.message.includes('Network Error') ||
      err.message.includes('LOAD_FAILED')
    ));

    if (!isNetworkError && (critical || isAdminPage())) {
      throw err;
    }

    console.warn(`[syncPost] Sync attempt failed (${err.message}). Queuing payload for retry.`, { endpoint, critical });
    let queue = [];
    try { queue = JSON.parse(localStorage.getItem('kyc_offline_queue')) || []; } catch {}
    
    // Deduplicate: Keep only the latest update for user/kyc endpoints
    if (endpoint === '/user') {
      const payloadId = payload.id;
      const payloadEmail = payload.email;
      queue = queue.filter(item => {
        if (item.endpoint !== '/user') return true;
        const itemId = item.payload ? item.payload.id : null;
        const itemEmail = item.payload ? item.payload.email : null;
        if (payloadId && itemId && payloadId === itemId) return false;
        if (payloadEmail && itemEmail && payloadEmail.toLowerCase() === itemEmail.toLowerCase()) return false;
        return true;
      });
    } else if (endpoint === '/kyc') {
      const payloadUserId = payload.userId;
      queue = queue.filter(item => {
        if (item.endpoint !== '/kyc') return true;
        const itemUserId = item.payload ? item.payload.userId : null;
        return !(payloadUserId && itemUserId && payloadUserId === itemUserId);
      });
    } else if (endpoint === '/activity') {
      // Prune old activities so they don't bloat the queue
      const activityCount = queue.filter(item => item.endpoint === '/activity').length;
      if (activityCount >= 5) {
        const firstActivityIdx = queue.findIndex(item => item.endpoint === '/activity');
        if (firstActivityIdx !== -1) {
          queue.splice(firstActivityIdx, 1);
        }
      }
    }

    queue.push({ endpoint, payload, timestamp: Date.now() });
    
    try {
      localStorage.setItem('kyc_offline_queue', JSON.stringify(queue));
    } catch (writeErr) {
      console.warn('LocalStorage quota exceeded for offline queue:', writeErr.message);
      // Fallback: prune activity items from the queue
      queue = queue.filter(item => item.endpoint !== '/activity');
      try {
        localStorage.setItem('kyc_offline_queue', JSON.stringify(queue));
      } catch (finalErr) {
        console.error('Critical: LocalStorage full. Dropping older queue items to free up space.');
        if (queue.length > 1) {
          queue = queue.slice(Math.floor(queue.length / 2));
          try {
            localStorage.setItem('kyc_offline_queue', JSON.stringify(queue));
          } catch (e) {
            localStorage.removeItem('kyc_offline_queue');
          }
        } else {
          localStorage.removeItem('kyc_offline_queue');
        }
      }
    }
    showOfflineBanner(true);
    return { success: true, offline: true };
  }
}

// ─── INCREMENTAL SYNC & CONFLICT RESOLUTION ───────────────────

function isAdminPage() {
  // Match both /admin-detail.html (local) and /admin-detail (Railway strips .html in production)
  return /(^|\/)admin-(dashboard|detail)(\.html)?$/i.test(window.location.pathname);
}

function isAdminDetailPage() {
  return /(^|\/)admin-detail(\.html)?$/i.test(window.location.pathname);
}

// Admin pages use PostgreSQL as the sole source of truth (in-memory cache only).
// Never persist heavy admin datasets or document binaries (base64/PDFs) to browser storage —
// doing so quickly exceeds storage quotas (5MB) and triggers QuotaExceededError.
// We persist only lightweight metadata (users, KYC status, recent activity) in sessionStorage.
const ADMIN_SESSION_CACHE_KEY = 'vexaro_admin_cache';
const ADMIN_SESSION_CACHE_TTL_MS = 5 * 60 * 1000;
const ADMIN_CACHE_VERSION = 2;
const MAX_CACHED_ACTIVITIES = 50;

const SENSITIVE_USER_KEYS = new Set([
  'password', 'password_hash', 'passwordHash', 'token', 'authToken', 'secret', 'jwt'
]);

function sanitizeUserForAdminCache(user) {
  if (!user || typeof user !== 'object') return null;
  const clean = {};
  for (const [k, v] of Object.entries(user)) {
    if (SENSITIVE_USER_KEYS.has(k)) continue;
    // Strip oversized base64 profile pictures if any
    if (k === 'profilePhoto' && typeof v === 'string' && v.startsWith('data:') && v.length > 50000) {
      continue;
    }
    clean[k] = v;
  }
  return clean;
}

function sanitizeDocumentMeta(doc) {
  if (!doc) return null;
  return {
    name: doc.name || 'document',
    size: doc.size || 0,
    type: doc.type || 'image/png',
    hasData: Boolean(doc.data || doc.base64 || doc.path)
  };
}

function sanitizeRecordForAdminCache(rec) {
  if (!rec || typeof rec !== 'object') return null;
  return {
    id: rec.id,
    userId: rec.userId,
    status: rec.status,
    rejectionReason: rec.rejectionReason || null,
    submittedAt: rec.submittedAt || null,
    reviewedAt: rec.reviewedAt || null,
    reviewedBy: rec.reviewedBy || null,
    approvedOn: rec.approvedOn || null,
    timeline: Array.isArray(rec.timeline) ? rec.timeline : [],
    updatedAt: rec.updatedAt || Date.now(),
    whatsapp: rec.whatsapp || null,
    // Store only document metadata — NEVER large base64/PDF binaries!
    aadhaarFront: sanitizeDocumentMeta(rec.aadhaarFront),
    aadhaarBack: sanitizeDocumentMeta(rec.aadhaarBack),
    panCard: sanitizeDocumentMeta(rec.panCard),
    passbookPhoto: sanitizeDocumentMeta(rec.passbookPhoto)
  };
}

function sanitizeActivityForAdminCache(act) {
  if (!act || typeof act !== 'object') return null;
  let details = act.details;
  if (details && typeof details === 'object') {
    try {
      const str = JSON.stringify(details);
      if (str.length > 500) {
        details = { summary: str.slice(0, 200) + '...' };
      }
    } catch {
      details = {};
    }
  }
  return {
    id: act.id,
    userId: act.userId,
    userName: act.userName,
    action: act.action,
    timestamp: act.timestamp,
    details: details || {}
  };
}

const adminDataCache = {
  users: null,
  records: null,
  activities: null,
  loadedAt: 0
};

let adminDataLoadPromise = null;

function clearAdminDataCache() {
  adminDataCache.users = null;
  adminDataCache.records = null;
  adminDataCache.activities = null;
  adminDataCache.loadedAt = 0;
  adminDataCache.source = 'database';
  if (typeof safeStorageRemoveItem === 'function') {
    safeStorageRemoveItem(sessionStorage, ADMIN_SESSION_CACHE_KEY);
  } else {
    try { sessionStorage.removeItem(ADMIN_SESSION_CACHE_KEY); } catch {}
  }
}

function readLocalArray(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function buildAdminLocalFallbackData() {
  const users = readLocalArray(USERS_KEY);
  const records = readLocalArray(KYC_KEY);
  const activities = normalizeActivityLogs(readLocalArray(ACTIVITY_KEY));

  if (users.length === 0 && records.length === 0 && activities.length === 0) {
    return null;
  }

  return { users, records, activities, source: 'localStorage' };
}

function hasAdminCache(options = {}) {
  if (!isAdminPage() || !Array.isArray(adminDataCache.users)) return false;
  // If on admin-detail page or requireDocuments is requested, verify document data exists in memory
  if (options.requireDocuments || isAdminDetailPage()) {
    const records = adminDataCache.records;
    if (!Array.isArray(records) || records.length === 0) return true;
    const hasAnyDocsExpected = records.some(r =>
      (r.aadhaarFront && (r.aadhaarFront.name || r.aadhaarFront.hasData)) ||
      (r.panCard && (r.panCard.name || r.panCard.hasData)) ||
      (r.passbookPhoto && (r.passbookPhoto.name || r.passbookPhoto.hasData))
    );
    const hasAnyDocData = records.some(r =>
      (r.aadhaarFront && r.aadhaarFront.data) ||
      (r.panCard && r.panCard.data) ||
      (r.passbookPhoto && r.passbookPhoto.data)
    );
    if (hasAnyDocsExpected && !hasAnyDocData) {
      return false; // Document metadata only — need fresh DB fetch to populate binaries
    }
  }
  return true;
}

function persistAdminCacheToSession(users, records, activities) {
  if (!isAdminPage()) return;
  try {
    const cleanUsers = Array.isArray(users) ? users.map(sanitizeUserForAdminCache).filter(Boolean) : [];
    const cleanRecords = Array.isArray(records) ? records.map(sanitizeRecordForAdminCache).filter(Boolean) : [];
    const cleanActivities = Array.isArray(activities)
      ? activities.slice(0, MAX_CACHED_ACTIVITIES).map(sanitizeActivityForAdminCache).filter(Boolean)
      : [];

    const cachePayload = {
      version: ADMIN_CACHE_VERSION,
      cachedAt: Date.now(),
      users: cleanUsers,
      records: cleanRecords,
      activities: cleanActivities
    };

    if (typeof safeStorageSetItem === 'function') {
      safeStorageSetItem(sessionStorage, ADMIN_SESSION_CACHE_KEY, cachePayload, {
        onQuotaExceeded: (storage, key) => {
          storage.removeItem(key);
        }
      });
    } else if (typeof window !== 'undefined' && window.safeStorage?.setItem) {
      window.safeStorage.setItem(sessionStorage, ADMIN_SESSION_CACHE_KEY, cachePayload);
    } else {
      try {
        sessionStorage.setItem(ADMIN_SESSION_CACHE_KEY, JSON.stringify(cachePayload));
      } catch (quotaErr) {
        console.warn('[Admin Cache] Admin session cache skipped (storage quota):', quotaErr.message);
        try { sessionStorage.removeItem(ADMIN_SESSION_CACHE_KEY); } catch {}
      }
    }
  } catch (err) {
    // Graceful fallback: Never crash the application if optional session caching fails
    console.warn('[Admin Cache] Session cache write skipped:', err.message);
  }
}

function hydrateAdminCacheFromSession() {
  if (!isAdminPage() || hasAdminCache()) return false;
  try {
    let parsed;
    if (typeof safeStorageGetItem === 'function') {
      parsed = safeStorageGetItem(sessionStorage, ADMIN_SESSION_CACHE_KEY);
    } else {
      const raw = sessionStorage.getItem(ADMIN_SESSION_CACHE_KEY);
      parsed = raw ? JSON.parse(raw) : null;
    }
    if (!parsed || typeof parsed !== 'object') return false;

    // Validate version and TTL; discard stale or obsolete cache entries
    if (parsed.version !== ADMIN_CACHE_VERSION || (Date.now() - (parsed.cachedAt || 0) > ADMIN_SESSION_CACHE_TTL_MS)) {
      if (typeof safeStorageRemoveItem === 'function') {
        safeStorageRemoveItem(sessionStorage, ADMIN_SESSION_CACHE_KEY);
      } else {
        sessionStorage.removeItem(ADMIN_SESSION_CACHE_KEY);
      }
      return false;
    }

    if (!validateSyncPayload(parsed)) {
      if (typeof safeStorageRemoveItem === 'function') {
        safeStorageRemoveItem(sessionStorage, ADMIN_SESSION_CACHE_KEY);
      } else {
        sessionStorage.removeItem(ADMIN_SESSION_CACHE_KEY);
      }
      return false;
    }

    if (parsed.records.length === 0) {
      const fallback = buildAdminLocalFallbackData();
      if (fallback && fallback.records.length > 0) {
        setAdminCache(fallback.users, fallback.records, fallback.activities, {
          persist: false,
          source: fallback.source
        });
        return true;
      }
    }

    setAdminCache(parsed.users, parsed.records, parsed.activities, { persist: false });
    return true;
  } catch (err) {
    console.warn('[Admin Cache] Failed to hydrate admin cache from session:', err.message);
    try { sessionStorage.removeItem(ADMIN_SESSION_CACHE_KEY); } catch {}
    return false;
  }
}

function setAdminCache(users, records, activities, options = {}) {
  const { persist = true, source = 'database' } = options;
  adminDataCache.users = users;
  adminDataCache.records = records;
  adminDataCache.activities = activities;
  adminDataCache.loadedAt = Date.now();
  adminDataCache.source = source;
  if (persist) persistAdminCacheToSession(users, records, activities);
}

function ensureAdminDataLoaded(options = {}) {
  const forceRefresh = options.forceRefresh === true;
  if (!forceRefresh) {
    if (hasAdminCache(options)) return Promise.resolve(adminDataCache);
    if (adminDataLoadPromise) return adminDataLoadPromise;

    hydrateAdminCacheFromSession();
    if (hasAdminCache(options)) return Promise.resolve(adminDataCache);
  }

  if (adminDataLoadPromise) return adminDataLoadPromise;

  adminDataLoadPromise = refreshAdminDataFromDatabase({
    silent: options.silent !== false,
    forceFull: true
  }).finally(() => {
    adminDataLoadPromise = null;
  });
  return adminDataLoadPromise;
}

function validateSyncPayload(data) {
  return Boolean(
    data &&
    data.success !== false &&
    Array.isArray(data.users) &&
    Array.isArray(data.records) &&
    Array.isArray(data.activities)
  );
}

async function syncDelete(endpoint, payload) {
  try {
    const res = await fetch(`${BACKEND_URL}${endpoint}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || data.success === false) {
      throw new Error(data.message || 'Delete sync failed');
    }
    return data;
  } catch (err) {
    console.warn('[syncDelete] Backend delete sync failed:', err.message);
    return { success: false, error: err.message };
  }
}

// ─── DEDUPLICATION HELPERS ────────────────────────────────────

function deduplicateUsers(users) {
  if (!Array.isArray(users)) return [];
  const seenIds = new Set();
  const seenEmails = new Set();
  const result = [];

  for (const user of users) {
    if (!user) continue;
    const idKey = user.id ? String(user.id) : null;
    const emailKey = user.email ? String(user.email).trim().toLowerCase() : null;

    if (idKey && seenIds.has(idKey)) continue;
    if (emailKey && seenEmails.has(emailKey)) continue;

    if (idKey) seenIds.add(idKey);
    if (emailKey) seenEmails.add(emailKey);
    result.push(user);
  }
  return result;
}

function deduplicateRecords(records) {
  if (!Array.isArray(records)) return [];
  const seenIds = new Set();
  const seenUserIds = new Set();
  const result = [];

  for (const rec of records) {
    if (!rec) continue;
    const idKey = rec.id ? String(rec.id) : null;
    const userIdKey = rec.userId ? String(rec.userId) : null;

    if (idKey && seenIds.has(idKey)) continue;
    if (userIdKey && seenUserIds.has(userIdKey)) continue;

    if (idKey) seenIds.add(idKey);
    if (userIdKey) seenUserIds.add(userIdKey);
    result.push(rec);
  }
  return result;
}

function deduplicateActivities(activities) {
  if (!Array.isArray(activities)) return [];
  const seenIds = new Set();
  const result = [];

  for (const act of activities) {
    if (!act || !act.id) continue;
    const idKey = String(act.id);
    if (seenIds.has(idKey)) continue;
    seenIds.add(idKey);
    result.push(act);
  }
  return result;
}

async function initStorageFromBackend(options = {}) {
  const { forceFull = false, requireDatabase = false, replaceCache = false } = options;

  const now = Date.now();
  const rawLastSync = localStorage.getItem('kyc_last_sync');
  let parsedLastSync = Number(rawLastSync) || 0;

  // Detect invalid, missing, zero, negative, NaN, or future timestamps
  let lastSync = parsedLastSync;
  if (forceFull || isNaN(parsedLastSync) || parsedLastSync <= 0 || parsedLastSync > now + 60000) {
    if (parsedLastSync > now + 60000) {
      console.warn(`[initStorageFromBackend] Recovering from invalid future kyc_last_sync timestamp (${parsedLastSync} vs current ${now}). Performing FULL SYNC.`);
    }
    lastSync = 0;
  }

  try {
    console.log('[initStorageFromBackend] fetching sync data', {
      since: lastSync,
      rawLastSync,
      forceFull,
      requireDatabase,
      replaceCache,
      adminPage: isAdminPage()
    });
    const res = await fetch(`${BACKEND_URL}?since=${lastSync}`);
    const data = await res.json();
    console.log('[initStorageFromBackend] fetch response', {
      status: res.status,
      ok: res.ok,
      success: data && data.success,
      syncType: data && data.syncType,
      serverTime: data && data.serverTime,
      users: Array.isArray(data && data.users) ? data.users.length : null,
      records: Array.isArray(data && data.records) ? data.records.length : null,
      activities: Array.isArray(data && data.activities) ? data.activities.length : null
    });
    if (!res.ok || data.success === false) throw new Error(data.message || 'Sync request failed');

    showOfflineBanner(false);

    const isFullSyncPayload = lastSync === 0 || replaceCache || data.syncType === 'FULL' || data.isFullSync === true;

    if (isFullSyncPayload) {
      if (!validateSyncPayload(data)) {
        throw new Error('Invalid database response — existing records were kept');
      }

      let users = deduplicateUsers(data.users || []);
      let records = deduplicateRecords(data.records || []);
      let activities = deduplicateActivities(data.activities || []);
      let source = 'database';

      if (isAdminPage() && records.length === 0) {
        const fallback = buildAdminLocalFallbackData();
        if (fallback && fallback.records.length > 0) {
          console.warn('[admin-data] database returned no KYC records; showing old browser data instead', {
            users: fallback.users.length,
            records: fallback.records.length,
            activities: fallback.activities.length
          });
          users = deduplicateUsers(fallback.users);
          records = deduplicateRecords(fallback.records);
          activities = deduplicateActivities(fallback.activities);
          source = fallback.source;
        }
      }

      if (isAdminPage()) {
        setAdminCache(users, records, activities, { source });
      } else {
        saveUsers(users);
        saveKYCRecords(records);
        saveActivityLogs(activities);
      }

      const finalSyncTs = data.serverTime || Date.now();
      localStorage.setItem('kyc_last_sync', String(finalSyncTs));
      if (!isAdminPage()) processOfflineQueue();
      window.dispatchEvent(new CustomEvent('vexaro-admin-data-refreshed'));
      return { users, records, activities };
    }

    // ── Incremental sync merging ──
    if (data.users && data.users.length > 0) {
      let localUsers = getUsers();
      data.users.forEach(dbU => {
        const idx = localUsers.findIndex(u => (u.id && dbU.id && String(u.id) === String(dbU.id)) || u.email.toLowerCase() === dbU.email.toLowerCase());
        if (idx === -1) {
          localUsers.push(dbU);
        } else {
          const localUpdatedAt = localUsers[idx].updatedAt || 0;
          if ((dbU.updatedAt || 0) >= localUpdatedAt) {
            localUsers[idx] = { ...localUsers[idx], ...dbU };
          }
        }
      });
      localUsers = deduplicateUsers(localUsers);
      if (isAdminPage()) {
        setAdminCache(localUsers, getKYCRecords(), getActivityLogs());
      } else {
        saveUsers(localUsers);
      }
    }

    if (data.records && data.records.length > 0) {
      let localRecords = getKYCRecords();
      data.records.forEach(dbK => {
        const idx = localRecords.findIndex(r => idsMatch(r.userId, dbK.userId));
        if (idx === -1) {
          localRecords.push(dbK);
        } else {
          const localUpdatedAt = localRecords[idx].updatedAt || 0;
          if ((dbK.updatedAt || 0) >= localUpdatedAt) {
            localRecords[idx] = { ...localRecords[idx], ...dbK };
          }
        }
      });
      localRecords = deduplicateRecords(localRecords);
      if (isAdminPage()) {
        setAdminCache(getUsers(), localRecords, getActivityLogs());
      } else {
        saveKYCRecords(localRecords);
      }
    }

    if (data.activities && data.activities.length > 0) {
      let localActivities = getActivityLogs();
      data.activities.forEach(dbA => {
        const idx = localActivities.findIndex(a => String(a.id) === String(dbA.id));
        if (idx === -1) {
          localActivities.unshift(dbA);
        }
      });
      localActivities = deduplicateActivities(localActivities);
      localActivities.sort((a, b) => b.timestamp - a.timestamp);
      if (isAdminPage()) {
        setAdminCache(getUsers(), getKYCRecords(), localActivities.slice(0, 500));
      } else {
        saveActivityLogs(localActivities.slice(0, 500));
      }
    }

    if (isAdminPage() && (data.users?.length > 0 || data.records?.length > 0 || data.activities?.length > 0)) {
      window.dispatchEvent(new CustomEvent('vexaro-admin-data-refreshed'));
    }

    const finalSyncTs = data.serverTime || Date.now();
    localStorage.setItem('kyc_last_sync', String(finalSyncTs));
    processOfflineQueue();
    return true;

  } catch (err) {
    console.warn('Backend sync unavailable, using localStorage cache:', err.message);
    if (isAdminPage()) {
      const fallback = buildAdminLocalFallbackData();
      if (fallback) {
        setAdminCache(fallback.users, fallback.records, fallback.activities, {
          source: fallback.source,
          persist: false
        });
        window.dispatchEvent(new CustomEvent('vexaro-admin-data-refreshed'));
        return fallback;
      }
    }
    if (requireDatabase) {
      showOfflineBanner(false);
      throw err;
    }
    showOfflineBanner(true);
    return false;
  }
}

function refreshAdminDataFromDatabase(options = {}) {
  const isBackground = options.isBackground || false;
  return initStorageFromBackend({
    forceFull: isBackground ? false : (options.forceFull !== undefined ? options.forceFull : true),
    requireDatabase: !options.silent,
    replaceCache: !isBackground
  });
}

// ─── User CRUD ───────────────────────────────────────────────

function getUsers() {
  if (isAdminPage()) {
    if (!hasAdminCache()) {
      // Auto-refresh from database if cache is empty (e.g., after page refresh)
      refreshAdminDataFromDatabase({ silent: true }).catch(err => {
        console.warn('Failed to auto-refresh admin data:', err.message);
      });
    }
    return hasAdminCache() ? adminDataCache.users : [];
  }
  try { return JSON.parse(localStorage.getItem(USERS_KEY)) || []; }
  catch { return []; }
}

function saveUsers(users) {
  if (isAdminPage()) {
    adminDataCache.users = users;
    return;
  }
  try {
    localStorage.setItem(USERS_KEY, JSON.stringify(users));
  } catch (err) {
    console.error('Failed to save users to localStorage (quota exceeded):', err);
  }
}

function normalizeId(value) {
  if (value === undefined || value === null) return { raw: '', number: null };
  const raw = String(value).trim().toLowerCase();
  const match = raw.match(/^(?:user|kyc|u|k)?-?(\d+)$/);
  return {
    raw,
    number: match ? Number(match[1]) : null
  };
}

function idsMatch(a, b) {
  const left = normalizeId(a);
  const right = normalizeId(b);
  if (!left.raw || !right.raw) return false;
  if (left.raw === right.raw) return true;
  return left.number !== null && right.number !== null && left.number === right.number;
}

function getUserById(id) {
  return getUsers().find(u => idsMatch(u.id, id)) || null;
}

function getUserByEmail(email) {
  return getUsers().find(u => u.email.toLowerCase() === email.toLowerCase()) || null;
}

async function createUser(userData) {
  const users = getUsers();
  const cleanEmail = (userData.email || '').trim().toLowerCase();
  const cleanMobile = (userData.mobile || '').replace(/\D/g, '');

  // Check local duplicate by email or mobile first
  const existingLocal = users.find(u => 
    (cleanEmail && u.email && u.email.toLowerCase() === cleanEmail) ||
    (cleanMobile && u.mobile && u.mobile.replace(/\D/g, '') === cleanMobile)
  );

  if (existingLocal) {
    const err = new Error('Account already exists. Please log in.');
    err.status = 409;
    throw err;
  }

  const nameParts = (userData.name || '').trim().split(' ');
  const firstName = nameParts[0] || '';
  const lastName = nameParts.slice(1).join(' ') || '';

  const newUser = {
    id: generateId(),
    name: userData.name || '',
    firstName: firstName,
    lastName: lastName,
    email: cleanEmail,
    mobile: cleanMobile || (userData.mobile || ''),
    address: userData.address || '',
    city: userData.city || '',
    state: userData.state || '',
    pincode: userData.pincode || '',
    gender: userData.gender || 'male',
    agencyName: userData.agencyName || 'Vexaro Courier and Cargo',
    amazonTag: userData.amazonTag || 'na',
    isActive: userData.isActive !== undefined ? userData.isActive : true,
    isBlocked: userData.isBlocked !== undefined ? userData.isBlocked : false,
    passwordReset: userData.passwordReset !== undefined ? userData.passwordReset : false,
    createdBy: userData.createdBy || 'self',
    profilePhoto: userData.profilePhoto || null,
    role: userData.role || 'user',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    kycStatus: 'not_started',
    kycId: null,
    ...userData
  };

  try {
    const syncRes = await syncPost('/user', newUser, { critical: true });
    if (syncRes && syncRes.data && syncRes.data.id) {
      newUser.id = 'u' + syncRes.data.id;
    }
    users.push(newUser);
    saveUsers(users);
    return newUser;
  } catch (syncErr) {
    console.error('[createUser] Registration/Sync rejected:', syncErr.message);
    throw syncErr;
  }
}

async function updateUser(id, data, options = {}) {
  const users = getUsers();
  const idx = users.findIndex(u => idsMatch(u.id, id));
  if (idx === -1) return null;

  if (data.name !== undefined) {
    const nameParts = (data.name || '').trim().split(' ');
    data.firstName = nameParts[0] || '';
    data.lastName = nameParts.slice(1).join(' ') || '';
  }

  users[idx] = { ...users[idx], ...data, updatedAt: Date.now() };
  saveUsers(users);
  if (options.sync !== false) {
    await syncPost('/user', users[idx], { critical: options.critical === true || isAdminPage() });
  }
  return users[idx];
}

async function deleteUser(id) {
  const user = getUserById(id);
  const users = getUsers().filter(u => !idsMatch(u.id, id));
  saveUsers(users);

  // Update admin cache if present
  if (typeof adminDataCache !== 'undefined' && adminDataCache) {
    if (Array.isArray(adminDataCache.users)) {
      adminDataCache.users = adminDataCache.users.filter(u => !idsMatch(u.id, id));
    }
    if (Array.isArray(adminDataCache.records)) {
      adminDataCache.records = adminDataCache.records.filter(k => !idsMatch(k.userId, id));
    }
  }

  // Attempt backend API route delete first (/api/users/:id), fall back to syncDelete
  try {
    const isNumericId = typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id));
    if (isNumericId) {
      const token = localStorage.getItem('vexaro_token');
      const res = await fetch(`${getBackendApiBase()}/users/${id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      });
      if (res.ok) return;
    }
  } catch (apiErr) {
    console.warn('[deleteUser] /api/users/:id fetch error, attempting sync delete:', apiErr.message);
  }

  if (user?.email || id) {
    await syncDelete('/user', { email: user?.email, id });
  }
}

// ─── KYC Records CRUD ────────────────────────────────────────

function getKYCRecords() {
  if (isAdminPage()) {
    if (!hasAdminCache()) {
      // Auto-refresh from database if cache is empty (e.g., after page refresh)
      refreshAdminDataFromDatabase({ silent: true }).catch(err => {
        console.warn('Failed to auto-refresh admin data:', err.message);
      });
    }
    return hasAdminCache() ? adminDataCache.records : [];
  }
  try { return JSON.parse(localStorage.getItem(KYC_KEY)) || []; }
  catch { return []; }
}

function saveKYCRecords(records) {
  if (isAdminPage()) {
    adminDataCache.records = records;
    return;
  }
  try {
    localStorage.setItem(KYC_KEY, JSON.stringify(records));
  } catch (err) {
    console.error('Failed to save KYC records to localStorage (quota exceeded):', err);
  }
}

function getKYCByUserId(userId) {
  return getKYCRecords().find(k => idsMatch(k.userId, userId)) || null;
}

function getKYCById(id) {
  return getKYCRecords().find(k => idsMatch(k.id, id)) || null;
}

async function createKYC(kycData, options = {}) {
  const records = getKYCRecords();
  const requireBackend = options.requireBackend === true;
  const newKYC = {
    id: generateId(),
    userId: kycData.userId,
    aadhaarFront: kycData.aadhaarFront || null,
    aadhaarBack: kycData.aadhaarBack || null,
    panCard: kycData.panCard || null,
    passbookPhoto: kycData.passbook || kycData.passbookPhoto || null,
    status: 'pending',
    submittedAt: Date.now(),
    reviewedAt: null,
    reviewedBy: null,
    rejectionReason: null,
    approvedOn: null,
    timeline: kycData.timeline || [],
    updatedAt: Date.now()
  };

  const user = getUserById(kycData.userId);
  if (!user || !user.email) {
    throw new Error('KYC submission cannot be saved because the user email is missing.');
  }

  function saveRecordLocally(rec) {
    const existingIdx = records.findIndex(k => idsMatch(k.userId, rec.userId));
    if (existingIdx !== -1) {
      records[existingIdx] = { ...records[existingIdx], ...rec, id: records[existingIdx].id || rec.id };
    } else {
      records.push(rec);
    }
    saveKYCRecords(records);
  }

  if (requireBackend) {
    await syncPost('/user', user, { critical: true });
    const kycSyncResult = await syncPost('/kyc', { ...newKYC, email: user.email }, { critical: true });
    
    // Check server confirmation
    const serverConfirmed = kycSyncResult?.success === true && kycSyncResult?.data?.syncConfirmed === true;
    newKYC.syncState = serverConfirmed ? 'synced' : 'pending_sync';
    newKYC.syncConfirmed = serverConfirmed;
    newKYC.documentsStored = kycSyncResult?.data?.documentsStored || null;
    
    saveRecordLocally(newKYC);
    return newKYC;
  }

  // Always save to localStorage FIRST so the record is never lost,
  // then attempt backend sync. A network failure here must NEVER block
  // the user — syncPost already queues the payload for the next retry.
  newKYC.syncState = 'pending_sync';
  saveRecordLocally(newKYC);

  try {
    await syncPost('/user', user, { critical: false });
    const kycSyncResult = await syncPost('/kyc', { ...newKYC, email: user.email }, { critical: false });
    if (kycSyncResult?.success === true && kycSyncResult?.data?.syncConfirmed === true) {
      newKYC.syncState = 'synced';
      newKYC.syncConfirmed = true;
      newKYC.documentsStored = kycSyncResult.data.documentsStored || null;
      saveRecordLocally(newKYC);
    }
  } catch (syncErr) {
    // Backend unavailable — data is already in localStorage and the
    // offline queue will retry automatically every 30 seconds.
    console.warn('[createKYC] Backend sync skipped (offline queue active):', syncErr.message);
  }

  return newKYC;
}

async function updateKYC(id, data) {
  const records = getKYCRecords();
  const idx = records.findIndex(k => idsMatch(k.id, id));
  if (idx === -1) return null;

  records[idx] = { ...records[idx], ...data, updatedAt: Date.now() };
  saveKYCRecords(records);

  const user = getUserById(records[idx].userId);
  const syncResult = await syncPost('/kyc', { ...records[idx], email: user ? user.email : '' }, { critical: isAdminPage() });
  if (syncResult?.data?.whatsapp) {
    records[idx].whatsapp = syncResult.data.whatsapp;
    saveKYCRecords(records);
  }
  return records[idx];
}

async function deleteKYC(id) {
  const record = getKYCById(id);
  const user = record ? getUserById(record.userId) : null;
  saveKYCRecords(getKYCRecords().filter(k => !idsMatch(k.id, id)));

  if (typeof adminDataCache !== 'undefined' && adminDataCache && Array.isArray(adminDataCache.records)) {
    adminDataCache.records = adminDataCache.records.filter(k => !idsMatch(k.id, id));
  }

  try {
    const isNumericId = typeof id === 'number' || (typeof id === 'string' && /^\d+$/.test(id));
    if (isNumericId) {
      const token = localStorage.getItem('vexaro_token');
      const res = await fetch(`${getBackendApiBase()}/kyc/${id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      });
      if (res.ok) return;
    }
  } catch (apiErr) {
    console.warn('[deleteKYC] /api/kyc/:id fetch error, attempting sync delete:', apiErr.message);
  }

  if (user?.email || id) {
    await syncDelete('/kyc', { email: user?.email, id });
  }
}

// In-memory cache for the admin JWT (not persisted — cleared on page reload)
let _adminJwtCache = null;

/**
 * Obtain a JWT for admin-level API calls from the admin HTML pages.
 * The admin session in sessionStorage is already verified via SHA-256 password
 * check (auth.js). This exchanges that verified session for a backend JWT so
 * protected API routes (e.g. /api/email/test in production) accept the request.
 */
async function getAdminJwt() {
  // Prefer a real user JWT already stored (e.g. from the React app login)
  const stored = localStorage.getItem('vexaro_token');
  if (stored) return stored;

  // Return in-memory cached admin JWT if still valid-ish (treat as 6h lifetime)
  if (_adminJwtCache) return _adminJwtCache;

  // Verify we have an active admin session before requesting a token
  const session = (typeof getSession === 'function') ? getSession() : null;
  if (!session || session.role !== 'admin') return null;

  try {
    const res = await fetch(`${getBackendApiBase()}/auth/admin-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminEmail: session.email || 'admin@kycportal.com' })
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    if (data.token) {
      _adminJwtCache = data.token;
      return data.token;
    }
  } catch (err) {
    console.warn('[sendTestEmail] Failed to get admin JWT:', err.message);
  }
  return null;
}

async function sendTestEmail(email, type = 'welcome', options = {}) {
  const token = await getAdminJwt();
  const res = await fetch(`${getBackendApiBase()}/email/test`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({
      email: email,
      type: type,
      name: options.name || '',
      userId: options.userId || null,
      rejectionReason: options.rejectionReason || ''
    })
  });

  const data = await res.json().catch(() => ({ success: false, error: 'Invalid server response' }));
  if (!res.ok || data.success === false) {
    throw new Error(data.error || data.message || `Failed to send email (Status ${res.status})`);
  }
  return data;
}

function getKYCStats() {
  const records = getKYCRecords();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
  return {
    total: records.length,
    pending: records.filter(r => r.status === 'pending').length,
    approved: records.filter(r => r.status === 'approved').length,
    rejected: records.filter(r => r.status === 'rejected').length,
    today: records.filter(r => r.submittedAt >= today.getTime()).length,
    thisMonth: records.filter(r => r.submittedAt >= monthStart).length
  };
}

// ─── Activity Log ─────────────────────────────────────────────

function getActivityLogs() {
  if (isAdminPage()) {
    if (!hasAdminCache()) {
      // Auto-refresh from database if cache is empty (e.g., after page refresh)
      refreshAdminDataFromDatabase({ silent: true }).catch(err => {
        console.warn('Failed to auto-refresh admin data:', err.message);
      });
    }
    return hasAdminCache() ? (adminDataCache.activities || []) : [];
  }
  try { return normalizeActivityLogs(JSON.parse(localStorage.getItem(ACTIVITY_KEY)) || []); }
  catch { return []; }
}

function saveActivityLogsLegacy(newLog) {
    try {
        // 1. Fetch current logs, default to an empty array if empty
        let logs = [];
        const existingLogs = localStorage.getItem('kyc_activity');
        if (existingLogs) {
            logs = JSON.parse(existingLogs);
        }

        // 2. Add the newest log to the very top of the list
        logs.unshift(newLog);

        // 3. 🚨 THE CAP: Slice the array to keep only the 15 most recent logs
        // This stops the data from bloating and exceeding the 5MB quota
        if (logs.length > 15) {
            logs = logs.slice(0, 15);
        }

        // 4. Save the safely capped array back to localStorage
        localStorage.setItem('kyc_activity', JSON.stringify(logs));
    } catch (err) {
        // If it still hits an issue, catch it safely without crashing the UI
        console.warn('LocalStorage quota limit managed. Active stream preferred.', err);
    }
}

function normalizeActivityLogs(value) {
  const list = Array.isArray(value) ? value.flat(Infinity) : [];
  return list
    .filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
    .slice(0, 50);
}

function saveActivityLogs(input) {
  try {
    const existingLogs = normalizeActivityLogs(JSON.parse(localStorage.getItem(ACTIVITY_KEY)) || []);
    const logs = Array.isArray(input)
      ? normalizeActivityLogs(input)
      : normalizeActivityLogs([input, ...existingLogs]);

    try {
      localStorage.setItem(ACTIVITY_KEY, JSON.stringify(logs));
    } catch (quotaErr) {
      localStorage.setItem(ACTIVITY_KEY, JSON.stringify(logs.slice(0, 15)));
    }
  } catch (err) {
    console.warn('LocalStorage quota limit managed. Active stream preferred.', err);
  }
}

function getActivityByUserId(userId) {
  return getActivityLogs().filter(a => idsMatch(a.userId, userId));
}

function logActivity(userId, userName, action, details = {}, icon = '📋') {
  const newLog = { id: generateId(), userId, userName, action, timestamp: Date.now(), details, icon };
  // saveActivityLogs expects a single log object to prepend (not a full array)
  saveActivityLogs(newLog);
  syncPost('/activity', newLog);
}

function getRecentActivity(limit = 10) {
  return getActivityLogs().slice(0, limit);
}

// ─── Demo Data Seeder (Offline Fallback) ───────────────────────

function seedDemoData() {
  if (getUsers().length > 0) return;

  const now = Date.now();
  const day = 86400000;

  const users = [
    { id: 'u1', name: 'Rahul Sharma', firstName: 'Rahul', lastName: 'Sharma', email: 'rahul@example.com', mobile: '9876543210', address: '12 MG Road', addressLine2: 'Near High School', state: 'Maharashtra', city: 'Mumbai', pincode: '400001', billAddress: '12 MG Road', billAddress2: 'Near High School', billLandmark: 'Opposite Police Station', billCity: 'Mumbai', billState: 'Maharashtra', billPinCode: '400001', aadharNum: '592810483920', panNum: 'ABCDE1234F', bankName: 'State Bank of India', gender: 'male', agencyName: 'Vexaro Courier and Cargo', amazonTag: 'na', isActive: true, isBlocked: false, passwordReset: false, createdBy: 'superadmin', profilePhoto: null, role: 'user', createdAt: now - 10 * day, kycStatus: 'pending', kycId: 'k1' },
    { id: 'u2', name: 'Priya Patel', firstName: 'Priya', lastName: 'Patel', email: 'priya@example.com', mobile: '9845678901', address: '45 Nehru Nagar', addressLine2: 'Sector 4', state: 'Gujarat', city: 'Ahmedabad', pincode: '380001', billAddress: '45 Nehru Nagar', billAddress2: 'Sector 4', billLandmark: 'Opposite Garden', billCity: 'Ahmedabad', billState: 'Gujarat', billPinCode: '380001', aadharNum: '918204938201', panNum: 'XYZPQ5678A', bankName: 'HDFC Bank', gender: 'female', agencyName: 'Velocity Logistics', amazonTag: 'vlc101', isActive: true, isBlocked: false, passwordReset: false, createdBy: 'superadmin', profilePhoto: null, role: 'user', createdAt: now - 8 * day, kycStatus: 'approved', kycId: 'k2' },
    { id: 'u3', name: 'Amit Kumar', firstName: 'Amit', lastName: 'Kumar', email: 'amit@example.com', mobile: '9712345678', address: '7 Civil Lines', addressLine2: 'Mall Road', state: 'Delhi', city: 'New Delhi', pincode: '110001', billAddress: '7 Civil Lines', billAddress2: 'Mall Road', billLandmark: 'Near City Metro', billCity: 'New Delhi', billState: 'Delhi', billPinCode: '110001', aadharNum: '782910384910', panNum: 'LMNOP2468B', bankName: 'ICICI Bank', gender: 'male', agencyName: 'Raza Courier And Cargo', amazonTag: 'na', isActive: true, isBlocked: false, passwordReset: false, createdBy: 'superadmin', profilePhoto: null, role: 'user', createdAt: now - 5 * day, kycStatus: 'rejected', kycId: 'k3' },
    { id: 'u4', name: 'Sneha Reddy', firstName: 'Sneha', lastName: 'Reddy', email: 'sneha@example.com', mobile: '9988776655', address: '23 Jubilee Hills', addressLine2: 'Road No 3', state: 'Telangana', city: 'Hyderabad', pincode: '500033', billAddress: '23 Jubilee Hills', billAddress2: 'Road No 3', billLandmark: 'Opposite Cafe', billCity: 'Hyderabad', billState: 'Telangana', billPinCode: '500033', aadharNum: '381920394810', panNum: 'QRSRT9876C', bankName: 'Axis Bank', gender: 'female', agencyName: 'Vexaro Courier and Cargo', amazonTag: 'na', isActive: true, isBlocked: false, passwordReset: false, createdBy: 'superadmin', profilePhoto: null, role: 'user', createdAt: now - 3 * day, kycStatus: 'pending', kycId: 'k4' },
    { id: 'u5', name: 'Vikram Singh', firstName: 'Vikram', lastName: 'Singh', email: 'vikram@example.com', mobile: '9611223344', address: '56 Park Street', addressLine2: 'Floor 3', state: 'West Bengal', city: 'Kolkata', pincode: '700016', billAddress: '56 Park Street', billAddress2: 'Floor 3', billLandmark: 'Next to Museum', billCity: 'Kolkata', billState: 'West Bengal', billPinCode: '700016', aadharNum: '482910384912', panNum: 'UVWXY1357D', bankName: 'Punjab National Bank', gender: 'male', agencyName: 'Vexaro Courier and Cargo', amazonTag: 'na', isActive: true, isBlocked: false, passwordReset: false, createdBy: 'superadmin', profilePhoto: null, role: 'user', createdAt: now - 1 * day, kycStatus: 'not_started', kycId: null },
  ];

  const placeholderDoc = 'data:image/svg+xml;base64,' + btoa(`<svg xmlns='http://www.w3.org/2000/svg' width='400' height='250' viewBox='0 0 400 250'><rect width='400' height='250' fill='#e2e8f0'/><text x='200' y='125' text-anchor='middle' dominant-baseline='middle' font-family='Arial' font-size='18' fill='#94a3b8'>Document Preview</text></svg>`);
  const makeDoc = (name, size) => ({ data: placeholderDoc, name, size, type: 'image/png', uploadedAt: now - Math.floor(Math.random() * 5 * day) });

  const kycRecords = [
    { id: 'k1', userId: 'u1', aadhaarFront: makeDoc('aadhaar_front.png', 420000), aadhaarBack: makeDoc('aadhaar_back.png', 390000), panCard: makeDoc('pan_card.png', 310000), passbookPhoto: null, status: 'pending', submittedAt: now - 9 * day, reviewedAt: null, reviewedBy: null, rejectionReason: null, approvedOn: null, timeline: [] },
    { id: 'k2', userId: 'u2', aadhaarFront: makeDoc('aadhaar_front.png', 510000), aadhaarBack: makeDoc('aadhaar_back.png', 480000), panCard: makeDoc('pan_card.png', 340000), passbookPhoto: null, status: 'approved', submittedAt: now - 7 * day, reviewedAt: now - 5 * day, reviewedBy: 'Admin', rejectionReason: null, approvedOn: now - 5 * day, timeline: [] },
    { id: 'k3', userId: 'u3', aadhaarFront: makeDoc('aadhaar_front.png', 450000), aadhaarBack: makeDoc('aadhaar_back.png', 410000), panCard: makeDoc('pan_card.png', 290000), passbookPhoto: null, status: 'rejected', submittedAt: now - 4 * day, reviewedAt: now - 2 * day, reviewedBy: 'Admin', rejectionReason: 'PAN card image is blurry and unreadable. Please upload a clear, high-resolution image.', approvedOn: null, timeline: [] },
    { id: 'k4', userId: 'u4', aadhaarFront: makeDoc('aadhaar_front.png', 380000), aadhaarBack: makeDoc('aadhaar_back.png', 350000), panCard: makeDoc('pan_card.png', 280000), passbookPhoto: null, status: 'pending', submittedAt: now - 2 * day, reviewedAt: null, reviewedBy: null, rejectionReason: null, approvedOn: null, timeline: [] },
  ];

  saveUsers(users);
  saveKYCRecords(kycRecords);
}

/** Initialize storage — seed fallback data only if localStorage is completely empty */
function initStorage() {
  // Only seed demo data if there are truly no users at all
  // Never seed demo data into admin pages; admin data must come from PostgreSQL.
  if (!isAdminPage() && getUsers().length === 0) {
    seedDemoData();
  }
}

// ─── INITIALIZATION ON IMPORT ──────────────────────────────────
initStorage();
if (isAdminPage()) {
  hydrateAdminCacheFromSession();
} else {
  initStorageFromBackend();
}

// User portal: retry offline queue and incremental sync only.
// Admin pages never poll — they load from PostgreSQL on demand to avoid
// overwriting in-flight admin changes with stale database reads.
if (!isAdminPage()) {
  setInterval(() => {
    processOfflineQueue();
    initStorageFromBackend();
  }, 30000);
}
