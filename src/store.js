/**
 * 数据层：作答记录、进度、收藏，全部存在浏览器 localStorage。
 * 关键设计：只追加「作答记录」，错题本/正确率/进度都从记录推导，不单独维护状态。
 */

const KEY_ATTEMPTS = 'quiz.attempts.v1';
const KEY_POS = 'quiz.pos.v1';
const KEY_FAV = 'quiz.fav.v1';
const KEY_WRONG_THRESHOLD = 'quiz.wrongThreshold.v1';

/** 记录上限，超出后丢弃最旧的，避免 localStorage 无限增长 */
const MAX_ATTEMPTS = 5000;

/** localStorage 不可用时的内存兜底（仅当前会话有效） */
const memoryFallback = new Map();

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) {
      if (memoryFallback.has(key)) return JSON.parse(memoryFallback.get(key));
      return fallback;
    }
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`[store] 读取 ${key} 失败`, err);
    return fallback;
  }
}

function writeJSON(key, value) {
  const raw = JSON.stringify(value);
  memoryFallback.set(key, raw);
  try {
    localStorage.setItem(key, raw);
  } catch (err) {
    // 隐私模式 / 存储已满时静默降级，页面仍可正常刷题
    console.warn(`[store] 写入 ${key} 失败`, err);
  }
  idbPut(key, value);   // 异步镜像一份，localStorage 被清空时可用来恢复
}

/* ---------------- IndexedDB 备份（localStorage 失守时恢复） ---------------- */

const BACKUP_DB = 'quiz-storage-backup';
const BACKUP_STORE = 'kv';

let backupDbPromise = null;

function openBackupDb() {
  if (backupDbPromise) return backupDbPromise;
  backupDbPromise = new Promise((resolve, reject) => {
    try {
      if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB 不可用')); return; }
      const req = indexedDB.open(BACKUP_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BACKUP_STORE)) db.createObjectStore(BACKUP_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
    } catch (err) { reject(err); }
  });
  backupDbPromise.catch(() => { backupDbPromise = null; });
  return backupDbPromise;
}

function idbPut(key, value) {
  openBackupDb()
    .then((db) => {
      const tx = db.transaction(BACKUP_STORE, 'readwrite');
      tx.objectStore(BACKUP_STORE).put(value, key);
    })
    .catch(() => {});
}

function idbGet(db, key) {
  return new Promise((resolve) => {
    try {
      const req = db.transaction(BACKUP_STORE, 'readonly').objectStore(BACKUP_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch (err) { resolve(undefined); }
  });
}

function idbDelete(key) {
  openBackupDb()
    .then((db) => {
      const tx = db.transaction(BACKUP_STORE, 'readwrite');
      tx.objectStore(BACKUP_STORE).delete(key);
    })
    .catch(() => {});
}

/**
 * 如果 localStorage 里的作答记录不见了（被浏览器清掉），尝试从 IndexedDB 镜像恢复。
 * 只在「本地完全没有这个键」时恢复；主动清空（写成 []）后不会再恢复旧备份。
 */
export async function restoreBackupIfNeeded() {
  let raw = null;
  try { raw = localStorage.getItem(KEY_ATTEMPTS); } catch (err) { return false; }
  if (raw !== null) return false;

  const db = await openBackupDb().catch(() => null);
  if (!db) return false;

  const attempts = await idbGet(db, KEY_ATTEMPTS);
  if (!Array.isArray(attempts) || attempts.length === 0) return false;

  for (const key of [KEY_ATTEMPTS, KEY_POS, KEY_WRONG_THRESHOLD, KEY_FAV]) {
    const val = await idbGet(db, key);
    if (val === undefined) continue;
    try {
      const text = JSON.stringify(val);
      localStorage.setItem(key, text);
      memoryFallback.set(key, text);
    } catch (err) {
      console.warn(`[store] 恢复 ${key} 失败`, err);
    }
  }
  return true;
}

/* ---------------- 作答记录 ---------------- */

/** @returns {Array<{qid:string, chosen:number[], correct:boolean, ts:number}>} */
export function getAttempts() {
  const list = readJSON(KEY_ATTEMPTS, []);
  return Array.isArray(list) ? list : [];
}

export function addAttempt(qid, chosen, correct) {
  const list = getAttempts();
  list.push({ qid, chosen: [...chosen], correct: Boolean(correct), ts: Date.now() });
  if (list.length > MAX_ATTEMPTS) {
    list.splice(0, list.length - MAX_ATTEMPTS);
  }
  writeJSON(KEY_ATTEMPTS, list);
}

/**
 * 每道题只保留「最后一次作答」。
 * @returns {Map<string, {qid:string, chosen:number[], correct:boolean, ts:number}>}
 */
export function latestMap() {
  const map = new Map();
  for (const a of getAttempts()) {
    if (!a || typeof a.qid !== 'string') continue;
    map.set(a.qid, a);
  }
  return map;
}

/* ---------------- 错题本：连续答对多少次才移出 ---------------- */

const DEFAULT_WRONG_THRESHOLD = 1;
const MAX_WRONG_THRESHOLD = 20;

/** 用户设置的「连续答对 N 次后移出错题本」，默认 1 次 */
export function getWrongThreshold() {
  const n = Number(readJSON(KEY_WRONG_THRESHOLD, DEFAULT_WRONG_THRESHOLD));
  return Number.isInteger(n) && n >= 1 && n <= MAX_WRONG_THRESHOLD
    ? n
    : DEFAULT_WRONG_THRESHOLD;
}

export function setWrongThreshold(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1 || n > MAX_WRONG_THRESHOLD) return false;
  writeJSON(KEY_WRONG_THRESHOLD, n);
  return true;
}

/**
 * 每道「曾经答错过」的题：最后一次答错之后连续答对的次数。
 * 中间再答错一次，就归零重来。
 * @returns {Map<string, number>}
 */
export function wrongStreaks() {
  const streaks = new Map();
  const everWrong = new Set();

  for (const a of getAttempts()) {
    if (!a || typeof a.qid !== 'string') continue;
    if (a.correct) {
      streaks.set(a.qid, (streaks.get(a.qid) || 0) + 1);
    } else {
      everWrong.add(a.qid);
      streaks.set(a.qid, 0);
    }
  }

  const out = new Map();
  for (const qid of everWrong) out.set(qid, streaks.get(qid) || 0);
  return out;
}

/**
 * 仍在错题本里的题：曾经答错，且最后一次答错之后连续答对的次数 < 阈值。
 * @returns {Map<string, number>} qid -> 当前连续答对次数
 */
export function wrongBook() {
  const threshold = getWrongThreshold();
  const out = new Map();
  for (const [qid, streak] of wrongStreaks()) {
    if (streak < threshold) out.set(qid, streak);
  }
  return out;
}

/* ---------------- 上次进度 ---------------- */

export function savePos(pos) {
  writeJSON(KEY_POS, { ...pos, at: Date.now() });
}

export function getPos() {
  const pos = readJSON(KEY_POS, null);
  if (!pos || typeof pos.chapter !== 'string') return null;
  return pos;
}

/* ---------------- 收藏 ---------------- */

export function getFavorites() {
  const arr = readJSON(KEY_FAV, []);
  return new Set(Array.isArray(arr) ? arr : []);
}

export function toggleFavorite(qid) {
  const set = getFavorites();
  if (set.has(qid)) set.delete(qid);
  else set.add(qid);
  writeJSON(KEY_FAV, [...set]);
  return set;
}

/* ---------------- 清空 ---------------- */

export function resetAll() {
  for (const key of [KEY_ATTEMPTS, KEY_POS, KEY_FAV]) {
    try {
      localStorage.removeItem(key);
    } catch (err) {
      console.warn(`[store] 清除 ${key} 失败`, err);
    }
    memoryFallback.delete(key);
    idbDelete(key);
  }
  // 写成空数组而不是删掉键：下次启动就不会被 IndexedDB 里的旧备份又「恢复」回来
  writeJSON(KEY_ATTEMPTS, []);
}

/* ---------------- 备份导出 / 导入 ---------------- */

export function exportAll() {
  return {
    app: 'kouqiang-tiku',
    version: 1,
    exportedAt: new Date().toISOString(),
    attempts: getAttempts(),
    pos: readJSON(KEY_POS, null),
    favorites: [...getFavorites()],
    wrongThreshold: getWrongThreshold(),
  };
}

export function importAll(data) {
  if (!data || !Array.isArray(data.attempts)) return false;
  const clean = data.attempts.filter(
    (a) => a && typeof a.qid === 'string' && Array.isArray(a.chosen) && typeof a.correct === 'boolean'
  );
  if (clean.length === 0) return false;

  writeJSON(KEY_ATTEMPTS, clean.slice(-MAX_ATTEMPTS));
  if (data.pos && typeof data.pos === 'object') writeJSON(KEY_POS, data.pos);
  if (Array.isArray(data.favorites)) writeJSON(KEY_FAV, data.favorites);
  const t = Number(data.wrongThreshold);
  if (Number.isInteger(t) && t >= 1 && t <= MAX_WRONG_THRESHOLD) writeJSON(KEY_WRONG_THRESHOLD, t);
  return true;
}

/** localStorage 是否真的能写进去（无痕模式可能抛异常） */
export function storageWritable() {
  try {
    const k = '__quiz_storage_test__';
    localStorage.setItem(k, '1');
    const ok = localStorage.getItem(k) === '1';
    localStorage.removeItem(k);
    return ok;
  } catch (err) {
    return false;
  }
}
