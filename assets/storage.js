/* =========================================================
   storage.js — Archivio condiviso SMB ottimizzato (Opzione 2+):
   - 4 file di sezione (tasks_NATO/UE/ONU/FOI.json) + log mensili
   - Salvataggio Ottimistico (UI istantanea a 0ms su Windows 10)
   - Write Coalescing (accorpamento scritture ravvicinate 400ms)
   - Singola lettura + merge per ID + singola scrittura su SMB
   - Protezione chiusura scheda (beforeunload) se salvataggi in coda
   ========================================================= */

const LOCAL_TASKS_KEY = 'OI_MULTI_TASKS_FALLBACK';
const LOCAL_USERS_KEY = 'OI_MULTI_USERS_FALLBACK';
const LOCAL_LOGS_KEY  = 'OI_MULTI_LOGS_FALLBACK';
const THEME_KEY       = 'OI_THEME_PREF_V4';
const BASE_SECTIONS   = ['NATO', 'UE', 'ONU', 'FOI'];
const VALID_SECTIONS  = ['NATO', 'UE', 'ONU', 'FOI', 'Ufficio'];
const SEC_PREFIX      = { NATO: 'N', UE: 'U', ONU: 'O', FOI: 'F', Ufficio: 'OI' };
const SEC_COLORS      = { NATO: '#2563eb', UE: '#eab308', ONU: '#06b6d4', FOI: '#10b981', Ufficio: '#eab308' };
const DB_SIGNATURE_FILE = 'db-config.json';
const FS_READ_BATCH_SIZE = 16;
const WRITE_COALESCE_MS  = 400;

function isAdminSetupMode() {
  return typeof window !== 'undefined' && window.APP_MODE === 'admin_setup';
}

function getSectionFilename(sec) {
  return 'tasks_' + sanitizeSection(sec) + '.json';
}

function getMonthlyLogFilename(isoOrDate) {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  const safeD = isNaN(d.getTime()) ? new Date() : d;
  return 'logs_' + safeD.getFullYear() + '-' + String(safeD.getMonth() + 1).padStart(2, '0') + '.json';
}

// Stato archivio
let storageMode = 'none';
let rootDirHandle = null, tasksDirHandle = null, logsDirHandle = null;
let tasks = [], deletedTasks = [], users = [], logs = [];
let currentUser = null;
let isSyncing = false;
let isSavingTask = false;
let syncIntervalId = null;

// Cache incrementale dei 4 file di sezione: sec -> { lastModified, size, tasks }
const sectionFileCache = new Map();
let usersFileMeta = null;
let hasRenderedOnce = false;
let lastMinuteRefresh = 0;

// Coda serializzata per scritture log mensili
let logWriteQueue = Promise.resolve();

// Coda ottimistica + Write Coalescing per sezione (400ms)
const pendingSectionOps = new Map(); // sec -> { upserts: Map<id, task>, deletes: Set<id>, timer: id|null }
const sectionWriteChains = new Map(); // sec -> Promise
let activeWriteCount = 0;

function hasPendingWrites() {
  return activeWriteCount > 0 || pendingSectionOps.size > 0;
}

function updateSaveStatusUI(isError) {
  const statusDot = document.getElementById('sync-status');
  const miniDot = document.getElementById('sync-dot-indicator');
  const syncBtn = document.getElementById('btn-sync-now');
  if (isError) {
    if (statusDot) { statusDot.textContent = '⚠ Errore Salvataggio'; statusDot.style.color = '#fca5a5'; }
    if (miniDot) miniDot.style.background = '#ef4444';
    if (syncBtn) syncBtn.title = 'Errore salvataggio su rete';
    return;
  }
  if (hasPendingWrites()) {
    if (statusDot) { statusDot.textContent = '⏳ Salvataggio su rete...'; statusDot.style.color = '#fde047'; }
    if (miniDot) miniDot.style.background = '#eab308';
    if (syncBtn) syncBtn.title = 'Salvataggio in corso su rete SMB...';
  } else if (storageMode === 'fs' && rootDirHandle) {
    if (statusDot) { statusDot.textContent = '✓ Rete: ' + rootDirHandle.name; statusDot.style.color = '#86efac'; }
    if (miniDot) miniDot.style.background = '#22c55e';
    if (syncBtn) syncBtn.title = 'Sincronizzato con rete (4 sezioni): ' + rootDirHandle.name;
    const metaEl = document.getElementById('sync-meta');
    if (metaEl) metaEl.textContent = 'Salvato ' + new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
}

// Protezione chiusura scheda/browser mentre ci sono scritture SMB in background
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', function(e) {
    if (hasPendingWrites()) {
      e.preventDefault();
      e.returnValue = 'Salvataggio su rete ancora in corso. Attendi un secondo prima di chiudere.';
      return e.returnValue;
    }
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', function() {
    if (!document.hidden && currentUser && storageMode === 'fs') {
      syncAllFromStorage(false, false);
    }
  });
}

/* -------------------------------------------------------------------------
   CODICE AUTOMATICO (N26-001) & UTILITY DATI
   ------------------------------------------------------------------------- */
function sanitizeSection(val) {
  const s = String(val || '').trim().toUpperCase();
  if (s === 'UFFICIO' || s === 'OI') return 'Ufficio';
  return BASE_SECTIONS.includes(s) ? s : 'NATO';
}

function normalizeApprover(val) {
  const s = String(val || '').trim();
  if (!s) return 'CR';
  if (s.toUpperCase() === 'CR III') return 'CR';
  return s;
}

function normalizeDateInput(val) {
  if (!val) return '';
  const s = String(val).trim();
  if (!s) return '';
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return iso[1] + '-' + iso[2].padStart(2, '0') + '-' + iso[3].padStart(2, '0');
  const it = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (it) return it[3] + '-' + it[2].padStart(2, '0') + '-' + it[1].padStart(2, '0');
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {
    const num = Math.floor(parseFloat(s));
    if (num > 25569 && num < 80000) {
      const dt = new Date((num - 25569) * 86400 * 1000);
      if (!isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
    }
  }
  return '';
}

function getTaskYear(t) {
  if (t.insDate && /^\d{4}/.test(t.insDate)) return t.insDate.slice(0, 4);
  if (t.date && /^\d{4}/.test(t.date)) return t.date.slice(0, 4);
  if (t.createdAt && /^\d{4}/.test(t.createdAt)) return t.createdAt.slice(0, 4);
  if (t.code && /^OI(\d{2})-/.test(t.code)) return '20' + t.code.slice(2, 4);
  if (t.code && /^[NUOF](\d{2})-/.test(t.code)) return '20' + t.code.slice(1, 3);
  return String(new Date().getFullYear());
}

function matchesYearFilter(t, yearStr) {
  if (!yearStr) return true;
  if (getTaskYear(t) === yearStr) return true;
  if (t.date && /^\d{4}/.test(t.date) && t.date.slice(0, 4) === yearStr) return true;
  return false;
}

function computeNextCodeFromList(taskList, sec, yearStr) {
  const safeSec = sanitizeSection(sec);
  const prefix = SEC_PREFIX[safeSec] || 'X';
  const yy = String(yearStr || new Date().getFullYear()).slice(-2);
  const regex = new RegExp('^' + prefix + yy + '-(\\d+)$');
  let maxNum = 0;
  taskList.forEach(function(t) {
    if (t && t.code) {
      const m = String(t.code).match(regex);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > maxNum) maxNum = n;
      }
    }
  });
  return prefix + yy + '-' + String(maxNum + 1).padStart(3, '0');
}

async function generateSafeAutoCode(sec, yearStr) {
  return computeNextCodeFromList(tasks.concat(deletedTasks), sec, yearStr);
}

function backfillMissingCodes(taskList) {
  const updated = [];
  taskList.forEach(function(t) {
    if (!t.code) {
      t.code = computeNextCodeFromList(taskList, t.sec || 'NATO', getTaskYear(t));
      updated.push(t);
    }
  });
  return updated;
}

function toISODateLocal(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function formatTimestamp(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' +
         d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

function formatD(isoDate) {
  if (!isoDate) return '-';
  const p = String(isoDate).split('-');
  return p.length === 3 ? (p[2] + '/' + p[1] + '/' + p[0]) : isoDate;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, function(m) {
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m];
  });
}

function isClosedStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  return s.startsWith('completat') || s.startsWith('annullat');
}

/* -------------------------------------------------------------------------
   STORAGE LAYER (FILE SYSTEM ACCESS API + 4 FILE DI SEZIONE)
   ------------------------------------------------------------------------- */
async function readJsonFile(dirHandle, filename) {
  try { return JSON.parse(await (await (await dirHandle.getFileHandle(filename)).getFile()).text()); }
  catch (e) { return null; }
}

async function writeJsonFile(dirHandle, filename, data) {
  const fh = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fh.createWritable();
  await writable.write(JSON.stringify(data));
  await writable.close();
}

async function fileExistsInDir(dirHandle, filename) {
  try {
    await dirHandle.getFileHandle(filename, { create: false });
    return true;
  } catch (e) {
    return false;
  }
}

async function readSectionTasksFromDisk(sec) {
  const safeSec = sanitizeSection(sec);
  const fname = getSectionFilename(safeSec);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await rootDirHandle.getFileHandle(fname, { create: false });
      const file = await fh.getFile();
      const raw = JSON.parse(await file.text());
      const arr = Array.isArray(raw) ? raw : [];
      arr.forEach(function(t) {
        if (t) {
          t.sec = safeSec;
          t.dest = normalizeApprover(t.dest);
        }
      });
      return arr;
    } catch (e) {
      if (e && e.name === 'NotFoundError') return [];
      if (attempt === 0) await new Promise(function(r) { setTimeout(r, 90); });
    }
  }
  const cached = sectionFileCache.get(safeSec);
  return cached && Array.isArray(cached.tasks) ? cached.tasks.slice() : [];
}

async function writeSectionTasksToDisk(sec, list) {
  const safeSec = sanitizeSection(sec);
  const fname = getSectionFilename(safeSec);
  await writeJsonFile(rootDirHandle, fname, list);
  try {
    const fh = await rootDirHandle.getFileHandle(fname, { create: false });
    const file = await fh.getFile();
    sectionFileCache.set(safeSec, { lastModified: file.lastModified, size: file.size, tasks: list.slice() });
  } catch (e) {
    sectionFileCache.delete(safeSec);
  }
}

/* -------------------------------------------------------------------------
   CODA OTTIMISTICA CON WRITE COALESCING (400ms) + SINGOLA LETTURA SMB
   ------------------------------------------------------------------------- */
function getOrCreatePendingBucket(sec) {
  const safeSec = sanitizeSection(sec);
  let bucket = pendingSectionOps.get(safeSec);
  if (!bucket) {
    bucket = { upserts: new Map(), deletes: new Set(), timer: null };
    pendingSectionOps.set(safeSec, bucket);
  }
  return bucket;
}

function enqueueSectionChain(sec, fn) {
  const safeSec = sanitizeSection(sec);
  const prev = sectionWriteChains.get(safeSec) || Promise.resolve();
  const next = prev.then(fn, fn);
  sectionWriteChains.set(safeSec, next.catch(function() {}));
  return next;
}

function flushSectionPending(sec) {
  const safeSec = sanitizeSection(sec);
  const bucket = pendingSectionOps.get(safeSec);
  if (!bucket) return Promise.resolve();
  if (bucket.timer) {
    clearTimeout(bucket.timer);
    bucket.timer = null;
  }
  pendingSectionOps.delete(safeSec);

  const upserts = Array.from(bucket.upserts.values());
  const deletes = Array.from(bucket.deletes);
  if (upserts.length === 0 && deletes.length === 0) {
    updateSaveStatusUI(false);
    return Promise.resolve();
  }

  activeWriteCount++;
  updateSaveStatusUI(false);

  return enqueueSectionChain(safeSec, async function() {
    try {
      // 1 SOLA LETTURA SMB per sezione
      const diskList = await readSectionTasksFromDisk(safeSec);
      const indexMap = new Map();
      diskList.forEach(function(x, idx) {
        if (x && x.id) indexMap.set(x.id, idx);
      });

      let codeAdjusted = false;

      // Merge upserts + controllo anti-collisione codice nella stessa singola lettura
      upserts.forEach(function(item) {
        if (!item || !item.id) return;
        const isNewOnDisk = !indexMap.has(item.id);
        if (isNewOnDisk && item.code) {
          const hasCollision = diskList.some(function(x) {
            return x && x.id && x.id !== item.id && x.code === item.code;
          });
          if (hasCollision) {
            const yr = item.insDate ? item.insDate.slice(0, 4) : String(new Date().getFullYear());
            item.code = computeNextCodeFromList(diskList, safeSec, yr);
            codeAdjusted = true;
          }
        }
        if (indexMap.has(item.id)) {
          diskList[indexMap.get(item.id)] = item;
        } else {
          indexMap.set(item.id, diskList.length);
          diskList.push(item);
        }
      });

      // Applica eventuali eliminazioni definitive o spostamenti fuori sezione
      let finalList = diskList;
      if (deletes.length > 0) {
        const delSet = new Set(deletes);
        finalList = diskList.filter(function(x) { return x && !delSet.has(x.id); });
      }

      // 1 SOLA SCRITTURA SMB per sezione
      await writeSectionTasksToDisk(safeSec, finalList);

      if (codeAdjusted && typeof render === 'function') {
        render();
      }
    } catch (err) {
      console.error('Errore salvataggio SMB su sezione ' + safeSec + ':', err);
      updateSaveStatusUI(true);
      if (typeof showToast === 'function') {
        showToast('⚠️ Errore salvataggio rete (' + safeSec + '): verifica la connessione e premi Sincronizza');
      }
      throw err;
    } finally {
      activeWriteCount = Math.max(0, activeWriteCount - 1);
      updateSaveStatusUI(false);
    }
  });
}

function scheduleSectionFlush(sec, immediate) {
  const safeSec = sanitizeSection(sec);
  const bucket = pendingSectionOps.get(safeSec);
  if (!bucket) return Promise.resolve();
  if (bucket.timer) {
    clearTimeout(bucket.timer);
    bucket.timer = null;
  }
  updateSaveStatusUI(false);
  if (immediate) {
    return flushSectionPending(safeSec);
  }
  bucket.timer = setTimeout(function() {
    bucket.timer = null;
    flushSectionPending(safeSec).catch(function() {});
  }, WRITE_COALESCE_MS);
  return Promise.resolve();
}

// Salvataggio ottimistico non bloccante (UI istantanea, accorpamento 400ms su SMB)
function queueSingleTaskSave(taskObj, nextTasksForLocal, oldSec) {
  if (storageMode !== 'fs') {
    const payload = Array.isArray(nextTasksForLocal) ? nextTasksForLocal : tasks.concat(deletedTasks);
    localStorage.setItem(LOCAL_TASKS_KEY, JSON.stringify(payload));
    return;
  }
  const targetSec = sanitizeSection(taskObj.sec);
  taskObj.sec = targetSec;

  const targetBucket = getOrCreatePendingBucket(targetSec);
  targetBucket.deletes.delete(taskObj.id);
  targetBucket.upserts.set(taskObj.id, taskObj);
  scheduleSectionFlush(targetSec, false);

  if (oldSec && sanitizeSection(oldSec) !== targetSec) {
    const prevSec = sanitizeSection(oldSec);
    const oldBucket = getOrCreatePendingBucket(prevSec);
    oldBucket.upserts.delete(taskObj.id);
    oldBucket.deletes.add(taskObj.id);
    scheduleSectionFlush(prevSec, false);
  }
}

// Salvataggio sincrono/atteso (usato per operazioni critiche/batch) che passa dalla stessa coda serializzata
async function saveSingleTask(taskObj, nextTasksForLocal, oldSec) {
  if (storageMode !== 'fs') {
    const payload = Array.isArray(nextTasksForLocal) ? nextTasksForLocal : tasks.concat(deletedTasks);
    localStorage.setItem(LOCAL_TASKS_KEY, JSON.stringify(payload));
    return;
  }
  const targetSec = sanitizeSection(taskObj.sec);
  taskObj.sec = targetSec;

  const targetBucket = getOrCreatePendingBucket(targetSec);
  targetBucket.deletes.delete(taskObj.id);
  targetBucket.upserts.set(taskObj.id, taskObj);
  await scheduleSectionFlush(targetSec, true);

  if (oldSec && sanitizeSection(oldSec) !== targetSec) {
    const prevSec = sanitizeSection(oldSec);
    const oldBucket = getOrCreatePendingBucket(prevSec);
    oldBucket.upserts.delete(taskObj.id);
    oldBucket.deletes.add(taskObj.id);
    await scheduleSectionFlush(prevSec, true);
  }
}

// Salvataggio massivo ottimizzato: accoda per sezione e fa al max 4 scritture SMB totali
async function saveTasksBatch(itemsToUpsert, nextTasksForLocal, immediate) {
  if (!Array.isArray(itemsToUpsert) || itemsToUpsert.length === 0) return;
  if (storageMode !== 'fs') {
    const payload = Array.isArray(nextTasksForLocal) ? nextTasksForLocal : tasks.concat(deletedTasks);
    localStorage.setItem(LOCAL_TASKS_KEY, JSON.stringify(payload));
    return;
  }
  const touchedSecs = new Set();
  itemsToUpsert.forEach(function(item) {
    if (!item || !item.id) return;
    const s = sanitizeSection(item.sec);
    item.sec = s;
    const bucket = getOrCreatePendingBucket(s);
    bucket.deletes.delete(item.id);
    bucket.upserts.set(item.id, item);
    touchedSecs.add(s);
  });

  if (immediate === false) {
    touchedSecs.forEach(function(s) { scheduleSectionFlush(s, false); });
    return;
  }
  await Promise.all(Array.from(touchedSecs).map(function(s) {
    return scheduleSectionFlush(s, true);
  }));
}

async function deleteSingleTaskFile(taskId, nextTasksForLocal, secHint) {
  if (storageMode !== 'fs') {
    const payload = Array.isArray(nextTasksForLocal) ? nextTasksForLocal : tasks.concat(deletedTasks);
    localStorage.setItem(LOCAL_TASKS_KEY, JSON.stringify(payload));
    return;
  }
  const order = secHint ? [sanitizeSection(secHint)] : VALID_SECTIONS;
  for (let i = 0; i < order.length; i++) {
    const s = order[i];
    const bucket = getOrCreatePendingBucket(s);
    bucket.upserts.delete(taskId);
    bucket.deletes.add(taskId);
    await scheduleSectionFlush(s, true);
  }
}

/* -------------------------------------------------------------------------
   MIGRAZIONE AUTOMATICA ONE-SHOT DAL VECCHIO FORMATO (tasks/*.json + logs/*.json)
   ------------------------------------------------------------------------- */
async function migrateLegacyFilesIfNeeded(rootHandle) {
  let hasAnyNewSectionFile = false;
  for (let i = 0; i < VALID_SECTIONS.length; i++) {
    if (await fileExistsInDir(rootHandle, getSectionFilename(VALID_SECTIONS[i]))) {
      hasAnyNewSectionFile = true;
      break;
    }
  }
  if (hasAnyNewSectionFile) {
    for (let i = 0; i < VALID_SECTIONS.length; i++) {
      const fname = getSectionFilename(VALID_SECTIONS[i]);
      if (!(await fileExistsInDir(rootHandle, fname))) {
        await writeJsonFile(rootHandle, fname, []);
      }
    }
    return false;
  }

  const buckets = { NATO: [], UE: [], ONU: [], FOI: [], Ufficio: [] };
  let migratedTasksCount = 0;

  try {
    const legacyTasksDir = await rootHandle.getDirectoryHandle('tasks', { create: false });
    const handles = [];
    for await (const [name, handle] of legacyTasksDir.entries()) {
      if (handle.kind === 'file' && name.endsWith('.json')) handles.push(handle);
    }
    for (let i = 0; i < handles.length; i += FS_READ_BATCH_SIZE) {
      const chunk = handles.slice(i, i + FS_READ_BATCH_SIZE);
      const objs = await Promise.all(chunk.map(async function(h) {
        try { return JSON.parse(await (await h.getFile()).text()); }
        catch (e) { return null; }
      }));
      objs.forEach(function(obj) {
        if (obj && obj.id) {
          obj.sec = sanitizeSection(obj.sec);
          obj.dest = normalizeApprover(obj.dest);
          buckets[obj.sec].push(obj);
          migratedTasksCount++;
        }
      });
    }
  } catch (e) {}

  for (let i = 0; i < VALID_SECTIONS.length; i++) {
    const s = VALID_SECTIONS[i];
    await writeJsonFile(rootHandle, getSectionFilename(s), buckets[s]);
  }

  try {
    const legacyLogsDir = await rootHandle.getDirectoryHandle('logs', { create: false });
    const logHandles = [];
    for await (const [name, handle] of legacyLogsDir.entries()) {
      if (handle.kind === 'file' && name.endsWith('.json')) logHandles.push(handle);
    }
    const monthlyBuckets = {};
    for (let i = 0; i < logHandles.length; i += FS_READ_BATCH_SIZE) {
      const chunk = logHandles.slice(i, i + FS_READ_BATCH_SIZE);
      const objs = await Promise.all(chunk.map(async function(h) {
        try { return JSON.parse(await (await h.getFile()).text()); }
        catch (e) { return null; }
      }));
      objs.forEach(function(obj) {
        if (obj && obj.ts) {
          const fname = getMonthlyLogFilename(obj.ts);
          if (!monthlyBuckets[fname]) monthlyBuckets[fname] = [];
          monthlyBuckets[fname].push(obj);
        }
      });
    }
    const monthFiles = Object.keys(monthlyBuckets);
    for (let i = 0; i < monthFiles.length; i++) {
      const mf = monthFiles[i];
      monthlyBuckets[mf].sort(function(a, b) { return new Date(b.ts) - new Date(a.ts); });
      await writeJsonFile(rootHandle, mf, monthlyBuckets[mf]);
    }
  } catch (e) {}

  return migratedTasksCount > 0;
}

/* -------------------------------------------------------------------------
   MEMORIA PERSISTENTE DEL DIRECTORY HANDLE (IndexedDB)
   ------------------------------------------------------------------------- */
const HANDLE_DB_NAME = 'OI_TaskTracker_Handles';
const HANDLE_DB_STORE = 'handles';
const HANDLE_DB_KEY = 'rootDir';

function openHandleDB() {
  return new Promise(function(resolve, reject) {
    const req = indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = function() { req.result.createObjectStore(HANDLE_DB_STORE); };
    req.onsuccess = function() { resolve(req.result); };
    req.onerror = function() { reject(req.error); };
  });
}

function txDone(tx) {
  return new Promise(function(resolve, reject) {
    tx.oncomplete = function() { resolve(); };
    tx.onerror = function() { reject(tx.error); };
    tx.onabort = function() { reject(tx.error); };
  });
}

async function saveSavedDirHandle(handle) {
  const db = await openHandleDB();
  const tx = db.transaction(HANDLE_DB_STORE, 'readwrite');
  const done = txDone(tx);
  tx.objectStore(HANDLE_DB_STORE).put(handle, HANDLE_DB_KEY);
  await done;
}

async function getSavedDirHandle() {
  try {
    const db = await openHandleDB();
    return await new Promise(function(resolve) {
      const req = db.transaction(HANDLE_DB_STORE, 'readonly').objectStore(HANDLE_DB_STORE).get(HANDLE_DB_KEY);
      req.onsuccess = function() { resolve(req.result || null); };
      req.onerror = function() { resolve(null); };
    });
  } catch (e) { return null; }
}

function resetFsHandles() {
  storageMode = 'none';
  rootDirHandle = tasksDirHandle = logsDirHandle = null;
  sectionFileCache.clear();
  usersFileMeta = null;
  pendingSectionOps.forEach(function(b) { if (b.timer) clearTimeout(b.timer); });
  pendingSectionOps.clear();
  deletedTasks = [];
  hasRenderedOnce = false;
}

async function enterFsMode(rootHandle) {
  sectionFileCache.clear();
  usersFileMeta = null;
  hasRenderedOnce = false;

  if (!isAdminSetupMode()) {
    const hasUsers = await fileExistsInDir(rootHandle, 'users.json');
    let hasAllSections = true;
    for (let i = 0; i < BASE_SECTIONS.length; i++) {
      if (!(await fileExistsInDir(rootHandle, getSectionFilename(BASE_SECTIONS[i])))) {
        hasAllSections = false;
        break;
      }
    }
    if (hasUsers && hasAllSections && !(await fileExistsInDir(rootHandle, getSectionFilename('Ufficio')))) {
      try { await writeJsonFile(rootHandle, getSectionFilename('Ufficio'), []); } catch (e) {}
    }

    if (!hasUsers || !hasAllSections) {
      let hasLegacyTasks = false;
      try {
        await rootHandle.getDirectoryHandle('tasks', { create: false });
        hasLegacyTasks = true;
      } catch (e) {}

      resetFsHandles();
      if (hasUsers && hasLegacyTasks && !hasAllSections) {
        throw new Error('Cartella non valida: archivio nel formato precedente. L\'Amministratore deve aprire una volta TaskTracker_AdminSetup.html su questa cartella per completare la migrazione ai 4 file di sezione.');
      }
      const hint = (typeof window !== 'undefined' && window.EXPECTED_DB_HINT) ? (': ' + window.EXPECTED_DB_HINT) : '';
      throw new Error('Cartella non valida: non contiene un archivio Uff. OI inizializzato. Seleziona la cartella corretta' + hint);
    }

    try {
      const cfg = await readJsonFile(rootHandle, DB_SIGNATURE_FILE);
      if (cfg && cfg.app && cfg.app !== 'OI_TASK_TRACKER') {
        resetFsHandles();
        throw new Error('Cartella non valida: firma db-config.json non riconosciuta.');
      }
    } catch (e) {
      if (e.message && e.message.startsWith('Cartella non valida')) throw e;
    }

    rootDirHandle = rootHandle;
    storageMode = 'fs';
    try { await saveSavedDirHandle(rootHandle); } catch (e) { console.warn('Handle non memorizzato:', e); }

    await loadUsersFromStorage();
    if (users.length === 0) {
      resetFsHandles();
      const hint = (typeof window !== 'undefined' && window.EXPECTED_DB_HINT) ? (': ' + window.EXPECTED_DB_HINT) : '';
      throw new Error('Cartella non valida: archivio privo di utenti registrati. Seleziona la cartella corretta' + hint);
    }
    await syncAllFromStorage(false, true);
    return false;
  }

  rootDirHandle = rootHandle;
  storageMode = 'fs';
  try { await saveSavedDirHandle(rootHandle); } catch (e) { console.warn('Handle non memorizzato:', e); }

  const didMigrate = await migrateLegacyFilesIfNeeded(rootHandle);

  await loadUsersFromStorage();
  let isFirstRun = false;
  if (users.length === 0) {
    users = [{ id: 'USR-ADMIN', name: 'Admin', sec: 'TUTTE', role: 'admin', pin: '0000' }];
    await saveUsersToStorage();
    isFirstRun = true;
  }

  const existingConfig = await readJsonFile(rootHandle, DB_SIGNATURE_FILE);
  if (!existingConfig || existingConfig.storageVersion !== 2) {
    await writeJsonFile(rootHandle, DB_SIGNATURE_FILE, {
      app: 'OI_TASK_TRACKER',
      storageVersion: 2,
      folderName: rootHandle.name,
      initializedAt: (existingConfig && existingConfig.initializedAt) ? existingConfig.initializedAt : new Date().toISOString(),
      migratedAt: didMigrate ? new Date().toISOString() : undefined
    });
  }

  await syncAllFromStorage(false, true);
  if (didMigrate && typeof showToast === 'function') {
    showToast('✓ Migrazione automatica completata: archivio convertito in 4 file di sezione!');
  }
  return isFirstRun;
}

async function reconnectSavedFolder() {
  const errBox = document.getElementById('folder-error');
  errBox.classList.add('hidden');
  const saved = await getSavedDirHandle();
  if (!saved) {
    errBox.textContent = 'Nessuna cartella memorizzata. Usa 📂 Connetti Cartella Condivisa in Rete.';
    errBox.classList.remove('hidden');
    return;
  }
  try {
    let perm = await saved.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') perm = await saved.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      errBox.textContent = 'Permesso negato dal browser. Clicca di nuovo oppure seleziona la cartella.';
      errBox.classList.remove('hidden');
      return;
    }
    const isFirstRun = await enterFsMode(saved);
    showLoginStep('📁 Archivio riconnesso: <b>' + escapeHtml(rootDirHandle.name) + '</b> (Modalità Rapida 4 Sezioni)', isFirstRun);
  } catch (err) {
    resetFsHandles();
    errBox.textContent = err.message && err.message.startsWith('Cartella non valida')
      ? err.message
      : ('Cartella precedente non più raggiungibile (' + err.message + '). Selezionala di nuovo.');
    errBox.classList.remove('hidden');
  }
}

async function initSharedFolder() {
  const errBox = document.getElementById('folder-error');
  errBox.classList.add('hidden');
  if (typeof window.showDirectoryPicker !== 'function') {
    errBox.textContent = 'Browser non supportato o API cartelle locali bloccata dalle policy di sicurezza. Apri questo file con Microsoft Edge o Google Chrome aggiornati (fuori da finestre in incognito o sandbox).';
    errBox.classList.remove('hidden');
    return;
  }
  try {
    const isFirstRun = await enterFsMode(await window.showDirectoryPicker({ mode: 'readwrite' }));
    showLoginStep('📁 Archivio connesso: <b>' + escapeHtml(rootDirHandle.name) + '</b> (Modalità Rapida 4 Sezioni)', isFirstRun);
  } catch (err) {
    if (err.name !== 'AbortError') {
      resetFsHandles();
      errBox.textContent = err.message && err.message.startsWith('Cartella non valida')
        ? err.message
        : ('Impossibile accedere alla cartella: ' + err.message);
      errBox.classList.remove('hidden');
    }
  }
}

async function initLocalFallback() {
  storageMode = 'local';
  sectionFileCache.clear();
  usersFileMeta = null;
  hasRenderedOnce = false;
  await loadUsersFromStorage();
  let isFirstRun = false;
  if (users.length === 0) {
    users = [{ id: 'USR-ADMIN', name: 'Admin', sec: 'TUTTE', role: 'admin', pin: '0000' }];
    await saveUsersToStorage();
    isFirstRun = true;
  }
  await syncAllFromStorage(true, true);
  showLoginStep('💻 Modalità Locale (Solo questo browser — non condiviso in rete)', isFirstRun);
}

async function loadUsersFromStorage() {
  if (storageMode === 'fs') {
    try {
      const fh = await rootDirHandle.getFileHandle('users.json', { create: false });
      const file = await fh.getFile();
      if (usersFileMeta && usersFileMeta.lastModified === file.lastModified && usersFileMeta.size === file.size) {
        return;
      }
      const data = JSON.parse(await file.text());
      users = Array.isArray(data) ? data : [];
      usersFileMeta = { lastModified: file.lastModified, size: file.size };
    } catch (e) {
      if (e && e.name === 'NotFoundError') {
        users = [];
        usersFileMeta = null;
      }
    }
  } else {
    try { users = JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) || '[]'); } catch (e) { users = []; }
  }
}

async function saveUsersToStorage() {
  if (storageMode === 'fs') {
    await writeJsonFile(rootDirHandle, 'users.json', users);
    usersFileMeta = null;
  } else {
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
  }
}

/* -------------------------------------------------------------------------
   AUDIT LOG MENSILE (logs_YYYY-MM.json) CON CODA SERIALIZZATA
   ------------------------------------------------------------------------- */
function buildAuditLogEntry(action, sec, targetTitle, details, isInternal) {
  const now = new Date();
  const entry = {
    id: 'LOG-' + now.getTime() + '-' + Math.random().toString(36).slice(2, 6),
    ts: now.toISOString(),
    user: currentUser ? currentUser.name : 'Sistema',
    userSec: currentUser ? currentUser.sec : 'ADMIN',
    action: action,
    sec: sec || (currentUser ? currentUser.sec : 'ADMIN'),
    target: targetTitle || '-',
    details: details || ''
  };
  if (isInternal) entry.isInternal = true;
  return entry;
}

function enqueueLogWrite(fn) {
  const next = logWriteQueue.then(fn, fn);
  logWriteQueue = next.catch(function() {});
  return next;
}

async function appendAuditLog(action, sec, targetTitle, details, isInternal) {
  const entry = buildAuditLogEntry(action, sec, targetTitle, details, isInternal);
  logs.unshift(entry);
  if (storageMode === 'fs') {
    return enqueueLogWrite(async function() {
      const fname = getMonthlyLogFilename(entry.ts);
      const existing = await readJsonFile(rootDirHandle, fname);
      const list = Array.isArray(existing) ? existing : [];
      list.unshift(entry);
      await writeJsonFile(rootDirHandle, fname, list);
    });
  } else {
    try { localStorage.setItem(LOCAL_LOGS_KEY, JSON.stringify(logs)); } catch (e) {}
  }
}

async function appendAuditLogsBatch(rawEntries) {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) return;
  const entries = rawEntries.map(function(e) {
    return buildAuditLogEntry(e.action, e.sec, e.target, e.details, Boolean(e.isInternal));
  });
  for (let i = entries.length - 1; i >= 0; i--) {
    logs.unshift(entries[i]);
  }
  if (storageMode === 'fs') {
    return enqueueLogWrite(async function() {
      const byFile = {};
      entries.forEach(function(ent) {
        const fname = getMonthlyLogFilename(ent.ts);
        if (!byFile[fname]) byFile[fname] = [];
        byFile[fname].push(ent);
      });
      const files = Object.keys(byFile);
      for (let i = 0; i < files.length; i++) {
        const fname = files[i];
        const existing = await readJsonFile(rootDirHandle, fname);
        const list = Array.isArray(existing) ? existing : [];
        const merged = byFile[fname].concat(list);
        await writeJsonFile(rootDirHandle, fname, merged);
      }
    });
  } else {
    try { localStorage.setItem(LOCAL_LOGS_KEY, JSON.stringify(logs)); } catch (e) {}
  }
}

async function restoreLogsToStorage(importedLogs) {
  if (!Array.isArray(importedLogs) || importedLogs.length === 0) return;
  if (storageMode === 'fs' && rootDirHandle) {
    return enqueueLogWrite(async function() {
      const byFile = {};
      importedLogs.forEach(function(entry) {
        if (!entry || !entry.ts) return;
        const fname = getMonthlyLogFilename(entry.ts);
        if (!byFile[fname]) byFile[fname] = [];
        byFile[fname].push(entry);
      });
      const files = Object.keys(byFile);
      for (let i = 0; i < files.length; i++) {
        const fname = files[i];
        const existing = await readJsonFile(rootDirHandle, fname);
        const map = new Map();
        if (Array.isArray(existing)) {
          existing.forEach(function(e) { if (e && e.id) map.set(e.id, e); });
        }
        byFile[fname].forEach(function(e) { if (e && e.id) map.set(e.id, e); });
        const merged = Array.from(map.values()).sort(function(a, b) {
          return new Date(b.ts) - new Date(a.ts);
        });
        await writeJsonFile(rootDirHandle, fname, merged);
      }
    });
  } else {
    logs = importedLogs;
    try { localStorage.setItem(LOCAL_LOGS_KEY, JSON.stringify(logs)); } catch (e) {}
  }
}

/* -------------------------------------------------------------------------
   SINCRONIZZAZIONE INCREMENTALE (SOLO 4 FILE DI SEZIONE!)
   ------------------------------------------------------------------------- */
async function syncSectionFileWithRetry(sec) {
  const safeSec = sanitizeSection(sec);
  const fname = getSectionFilename(safeSec);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await rootDirHandle.getFileHandle(fname, { create: false });
      const file = await fh.getFile();
      const cached = sectionFileCache.get(safeSec);
      if (cached && cached.lastModified === file.lastModified && cached.size === file.size) {
        return { changed: false };
      }
      const raw = JSON.parse(await file.text());
      const arr = Array.isArray(raw) ? raw : [];
      const cleanArr = [];
      arr.forEach(function(obj) {
        if (obj && obj.id) {
          obj.sec = safeSec;
          obj.dest = normalizeApprover(obj.dest);
          cleanArr.push(obj);
        }
      });
      sectionFileCache.set(safeSec, { lastModified: file.lastModified, size: file.size, tasks: cleanArr });
      return { changed: true };
    } catch (e) {
      if (e && e.name === 'NotFoundError') {
        sectionFileCache.set(safeSec, { lastModified: 0, size: 0, tasks: [] });
        return { changed: false };
      }
      if (attempt === 0) await new Promise(function(r) { setTimeout(r, 80); });
    }
  }
  return { changed: false };
}

async function syncAllFromStorage(includeLogs, forceRender) {
  if (isSyncing || isSavingTask || hasPendingWrites()) return;
  if (typeof draggedTaskId !== 'undefined' && draggedTaskId) return;

  isSyncing = true;
  const statusDot = document.getElementById('sync-status');
  const miniDot = document.getElementById('sync-dot-indicator');
  const syncBtn = document.getElementById('btn-sync-now');
  let tasksChanged = Boolean(forceRender || !hasRenderedOnce);

  try {
    if (storageMode === 'fs') {
      const results = await Promise.all([
        loadUsersFromStorage(),
        syncSectionFileWithRetry('NATO'),
        syncSectionFileWithRetry('UE'),
        syncSectionFileWithRetry('ONU'),
        syncSectionFileWithRetry('FOI'),
        syncSectionFileWithRetry('Ufficio')
      ]);

      for (let r = 1; r < results.length; r++) {
        if (results[r] && results[r].changed) tasksChanged = true;
      }

      const loadedActive = [];
      const loadedDeleted = [];
      VALID_SECTIONS.forEach(function(s) {
        const entry = sectionFileCache.get(s);
        if (entry && Array.isArray(entry.tasks)) {
          entry.tasks.forEach(function(t) {
            if (t.deleted) loadedDeleted.push(t);
            else loadedActive.push(t);
          });
        }
      });

      const backfilled = backfillMissingCodes(loadedActive.concat(loadedDeleted));
      tasks = loadedActive;
      deletedTasks = loadedDeleted;

      if (backfilled.length > 0 && currentUser) {
        const editableBackfill = backfilled.filter(canEditTask);
        if (editableBackfill.length > 0) {
          saveTasksBatch(editableBackfill, tasks.concat(deletedTasks), false);
        }
      }

      if (includeLogs) {
        const logFileHandles = [];
        for await (const [name, handle] of rootDirHandle.entries()) {
          if (handle.kind === 'file' && /^logs_\d{4}-\d{2}\.json$/.test(name)) {
            logFileHandles.push(handle);
          }
        }
        const loadedLogs = [];
        const seenLogIds = new Set();
        const chunks = await Promise.all(logFileHandles.map(async function(h) {
          try {
            const arr = JSON.parse(await (await h.getFile()).text());
            return Array.isArray(arr) ? arr : [];
          } catch (e) {
            return [];
          }
        }));
        chunks.forEach(function(arr) {
          arr.forEach(function(obj) {
            if (obj && obj.ts) {
              if (obj.id && seenLogIds.has(obj.id)) return;
              if (obj.id) seenLogIds.add(obj.id);
              loadedLogs.push(obj);
            }
          });
        });
        loadedLogs.sort(function(a, b) { return new Date(b.ts) - new Date(a.ts); });
        logs = loadedLogs;
      }

      if (statusDot) { statusDot.textContent = '✓ Rete: ' + rootDirHandle.name; statusDot.style.color = '#86efac'; }
      if (miniDot) miniDot.style.background = '#22c55e';
      if (syncBtn) syncBtn.title = 'Sincronizzato con rete (4 sezioni): ' + rootDirHandle.name;
    } else {
      let localList = [];
      try { localList = JSON.parse(localStorage.getItem(LOCAL_TASKS_KEY) || '[]'); } catch (e) { localList = []; }
      localList.forEach(function(t) {
        t.sec = sanitizeSection(t.sec);
        t.dest = normalizeApprover(t.dest);
      });
      const backfilled = backfillMissingCodes(localList);
      tasks = localList.filter(function(x) { return !x.deleted; });
      deletedTasks = localList.filter(function(x) { return Boolean(x.deleted); });
      if (backfilled.length > 0) {
        try { localStorage.setItem(LOCAL_TASKS_KEY, JSON.stringify(tasks.concat(deletedTasks))); } catch (e) {}
      }
      if (includeLogs) { try { logs = JSON.parse(localStorage.getItem(LOCAL_LOGS_KEY) || '[]'); } catch (e) { logs = []; } }
      if (statusDot) { statusDot.textContent = '💻 Locale (Test)'; statusDot.style.color = '#fde047'; }
      if (miniDot) miniDot.style.background = '#eab308';
      if (syncBtn) syncBtn.title = 'Modalità Locale (Test)';
      tasksChanged = true;
    }

    const metaEl = document.getElementById('sync-meta');
    if (metaEl) metaEl.textContent = 'Agg. ' + new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    const curMinute = Math.floor(Date.now() / 60000);
    const minuteTick = curMinute !== lastMinuteRefresh;
    if (tasksChanged || minuteTick) {
      lastMinuteRefresh = curMinute;
      populateYearLists();
      if (currentUser) {
        hasRenderedOnce = true;
        render();
      }
    }
  } catch (err) {
    if (statusDot) { statusDot.textContent = '⚠ Errore Sync'; statusDot.style.color = '#fca5a5'; }
    if (miniDot) miniDot.style.background = '#ef4444';
    if (syncBtn) syncBtn.title = 'Errore Sincronizzazione';
  } finally {
    isSyncing = false;
  }
}

/* -------------------------------------------------------------------------
   LOGIN & PERMESSI
   ------------------------------------------------------------------------- */
function showLoginStep(infoHtml, isFirstRun) {
  document.getElementById('auth-step-folder').classList.add('hidden');
  document.getElementById('auth-step-login').classList.remove('hidden');
  document.getElementById('connected-folder-info').innerHTML = infoHtml;
  document.getElementById('first-run-hint').classList.toggle('hidden', !isFirstRun);

  const sel = document.getElementById('login-user-select');
  sel.innerHTML = users.map(function(u) {
    const label = u.role === 'admin'
      ? (u.name + ' [AMMINISTRATORE]')
      : (u.role === 'supervisor'
          ? (u.sec === 'TUTTE' ? (u.name + ' [SUPERVISORE]') : (u.name + ' [SUPERVISORE — Sezione ' + u.sec + ']'))
          : (u.name + ' — Sezione ' + u.sec));
    return '<option value="' + escapeHtml(u.id) + '">' + escapeHtml(label) + '</option>';
  }).join('');
  document.getElementById('login-pin').value = '';
  document.getElementById('login-error').classList.add('hidden');
  document.getElementById('login-pin').focus();
}

function performLogin() {
  const uid = document.getElementById('login-user-select').value;
  const pin = document.getElementById('login-pin').value.trim();
  const errEl = document.getElementById('login-error');
  const u = users.find(function(x) { return x.id === uid; });
  if (!u || String(u.pin) !== pin) {
    errEl.textContent = 'PIN errato. Riprova.';
    errEl.classList.remove('hidden');
    return;
  }
  errEl.classList.add('hidden');
  currentUser = u;
  document.getElementById('auth-overlay').classList.add('hidden');

  const initials = u.name.trim().slice(0, 2).toUpperCase();
  const av = document.getElementById('user-av-initials');
  av.textContent = initials;
  av.style.background = SEC_COLORS[u.sec] || '#eab308';
  const pill = document.getElementById('current-user-pill');
  if (pill) pill.title = u.name + ' (' + u.sec + ')';
  const nameLbl = document.getElementById('user-name-lbl');
  if (nameLbl) {
    nameLbl.textContent = u.name + ' (' + u.sec + ')';
    nameLbl.classList.add('hidden');
  }
  document.getElementById('btn-open-admin').classList.toggle('hidden', u.role !== 'admin');

  if (syncIntervalId) clearInterval(syncIntervalId);
  syncIntervalId = setInterval(function() { if (!document.hidden) syncAllFromStorage(false, false); }, 15000);
  hasRenderedOnce = true;
  populateYearLists();
  render();
}

function hasAllSectionsAccess(u) {
  const usr = arguments.length ? u : currentUser;
  return Boolean(usr && (usr.role === 'admin' || usr.role === 'supervisor'));
}
function canViewTask(t) {
  if (!t || !t.isInternal) return true;
  return Boolean(currentUser && currentUser.role !== 'admin' && currentUser.sec === t.sec);
}
function canViewLog(l) {
  if (!l || !l.isInternal) return true;
  return Boolean(currentUser && currentUser.role !== 'admin' && currentUser.sec === l.sec);
}
function canEditSection(sec) { return currentUser && (hasAllSectionsAccess() || currentUser.sec === sec || sec === 'Ufficio'); }
function canEditTask(t) {
  if (!t) return true;
  if (t.isInternal) return canViewTask(t);
  return canEditSection(t.sec);
}

/* -------------------------------------------------------------------------
   GESTIONE CESTINO (SOFT DELETE) & OPERAZIONI AMMINISTRATORE
   ------------------------------------------------------------------------- */
function softDeleteTaskById(id) {
  const t = tasks.find(function(x) { return x.id === id; });
  if (!t) return;
  if (!canEditTask(t)) {
    throw new Error('Permesso negato: puoi eliminare solo le pratiche della tua sezione.');
  }

  t.deleted = true;
  t.deletedBy = currentUser ? (currentUser.name + ' (' + currentUser.sec + ')') : 'Utente';
  t.deletedAt = new Date().toISOString();

  tasks = tasks.filter(function(x) { return x.id !== id; });
  deletedTasks.unshift(t);
  queueSingleTaskSave(t, tasks.concat(deletedTasks));
  appendAuditLog('ELIMINATO', t.sec, '[' + (t.code || '-') + '] ' + t.title, 'Spostata nel Cestino', Boolean(t.isInternal)).catch(function() {});
}

function restoreTaskFromTrash(id) {
  if (!currentUser || currentUser.role !== 'admin') {
    throw new Error('Operazione riservata all\'Amministratore.');
  }
  const t = deletedTasks.find(function(x) { return x.id === id; });
  if (!t) return;

  delete t.deleted;
  delete t.deletedBy;
  delete t.deletedAt;
  t.updatedBy = currentUser.name + ' (ADMIN)';
  t.updatedAt = new Date().toISOString();

  deletedTasks = deletedTasks.filter(function(x) { return x.id !== id; });
  tasks.unshift(t);
  queueSingleTaskSave(t, tasks.concat(deletedTasks));
  appendAuditLog('ADMIN', t.sec, '[' + (t.code || '-') + '] ' + t.title, 'Pratica ripristinata dal Cestino').catch(function() {});
}

async function purgeTaskPermanently(id) {
  if (!currentUser || currentUser.role !== 'admin') {
    throw new Error('Operazione riservata all\'Amministratore.');
  }
  const t = deletedTasks.find(function(x) { return x.id === id; });
  if (!t) return;

  deletedTasks = deletedTasks.filter(function(x) { return x.id !== id; });
  await deleteSingleTaskFile(id, tasks.concat(deletedTasks), t.sec);
  appendAuditLog('ADMIN', t.sec, '[' + (t.code || '-') + '] ' + t.title, 'Pratica eliminata definitivamente dal Cestino').catch(function() {});
}

async function purgeExpiredTrash(days) {
  if (!currentUser || currentUser.role !== 'admin') {
    throw new Error('Operazione riservata all\'Amministratore.');
  }
  const cutoff = Date.now() - (days * 86400000);
  const expired = deletedTasks.filter(function(t) {
    if (!t.deletedAt) return false;
    const dt = new Date(t.deletedAt).getTime();
    return !isNaN(dt) && dt < cutoff;
  });

  if (expired.length === 0) return 0;

  const expiredIds = new Set(expired.map(function(t) { return t.id; }));
  const affectedSecs = new Set(expired.map(function(t) { return sanitizeSection(t.sec); }));

  deletedTasks = deletedTasks.filter(function(x) { return !expiredIds.has(x.id); });
  if (storageMode === 'fs') {
    await Promise.all(Array.from(affectedSecs).map(function(sec) {
      const bucket = getOrCreatePendingBucket(sec);
      expired.forEach(function(t) {
        if (sanitizeSection(t.sec) === sec) {
          bucket.upserts.delete(t.id);
          bucket.deletes.add(t.id);
        }
      });
      return scheduleSectionFlush(sec, true);
    }));
  } else {
    localStorage.setItem(LOCAL_TASKS_KEY, JSON.stringify(tasks.concat(deletedTasks)));
  }

  const visibleCount = expired.filter(canViewTask).length;
  if (visibleCount > 0) {
    appendAuditLog('ADMIN', 'ADMIN', 'Pulizia Cestino', 'Eliminate definitivamente ' + visibleCount + ' pratiche con più di ' + days + ' giorni').catch(function() {});
  }
  return visibleCount;
}
