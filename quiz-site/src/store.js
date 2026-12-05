/**
 * 数据层：作答记录、进度、收藏，全部存在浏览器 localStorage。
 * 关键设计：只追加「作答记录」，错题本/正确率/进度都从记录推导，不单独维护状态。
 */

const KEY_ATTEMPTS = 'quiz.attempts.v1';
const KEY_POS = 'quiz.pos.v1';
const KEY_FAV = 'quiz.fav.v1';

/** 记录上限，超出后丢弃最旧的，避免 localStorage 无限增长 */
const MAX_ATTEMPTS = 5000;

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`[store] 读取 ${key} 失败`, err);
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    // 隐私模式 / 存储已满时静默降级，页面仍可正常刷题
    console.warn(`[store] 写入 ${key} 失败`, err);
  }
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
  }
}
