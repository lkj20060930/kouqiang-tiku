import * as store from './store.js?v=3';

const $view = document.getElementById('view');
const LETTERS = 'ABCDEFGHIJ'.split('');

/** 构建版本：改代码时同步更新 index.html 的 ?v= 和 sw.js 的 CACHE_NAME */
const BUILD = 'v3';

/** 全局状态。answer 在加载时统一转成 0-based 下标。 */
const state = {
  index: [],                 // 章节索引，来自 data/index.json
  chapterCache: new Map(),   // file -> 已加载并规范化的题目数组
  cards: [],
  list: [],
  idx: 0,
  picked: [],
  answered: false,
  meta: { title: '', back: '#home', chapter: null },
  cardIdx: 0,
  cardFlipped: false,
  showPicker: false,
};

/** 渲染序号：异步渲染返回后校验，避免慢请求回来时覆盖用户已切走的页面 */
let renderSeq = 0;

/* ==================== 工具 ==================== */

function esc(value) {
  // 用 == null 代替 ??，兼容 Chromium 80 以下的旧浏览器（可选链会直接语法错误）
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function isCorrect(q, picked) {
  if (!Array.isArray(q.answer) || !Array.isArray(picked)) return false;
  return q.answer.length === picked.length && q.answer.every((i) => picked.includes(i));
}

function letterOf(index) {
  return LETTERS[index] || String(index + 1);
}

function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function setActiveNav(name) {
  document.querySelectorAll('#topbar nav a').forEach((a) => {
    a.classList.toggle('active', a.dataset.nav === name);
  });
}

const APP_NAME = '口腔题库';

function setTitle(title) {
  document.title = title ? `${title} · ${APP_NAME}` : APP_NAME;
}

/* ==================== 启动 ==================== */

function normalize(raw) {
  let skipped = 0;
  const list = [];

  for (const q of raw) {
    const hasOptions = Boolean(q) && Array.isArray(q.options) && q.options.length > 0;
    const valid = q
      && typeof q.id === 'string'
      && typeof q.stem === 'string'
      && Array.isArray(q.answer)
      && q.answer.length > 0
      && (hasOptions || q.type === 'judge');

    if (!valid) {
      skipped += 1;
      continue;
    }

    // 判断题可以不写 options，这里补成「正确 / 错误」
    const options = hasOptions ? q.options : ['正确', '错误'];

    list.push({
      ...q,
      options,
      // 题库里写 1-based（A=1），内部统一转 0-based
      answer: q.answer
        .map((n) => Number(n) - 1)
        .filter((n) => Number.isInteger(n) && n >= 0 && n < options.length)
        .sort((a, b) => a - b),
    });
  }

  if (skipped > 0) {
    console.warn(`[quiz] 跳过了 ${skipped} 道格式不合法的题，检查对应章节文件`);
  }
  return list.filter((q) => q.answer.length > 0);
}

/** 按需加载某一章的题目并缓存；同一章只请求一次。 */
async function loadChapter(file) {
  if (state.chapterCache.has(file)) return state.chapterCache.get(file);
  const res = await fetch(`data/questions/${file}.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.json();
  const list = normalize(raw);
  state.chapterCache.set(file, list);
  return list;
}

async function boot() {
  try {
    const res = await fetch('data/index.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('索引格式错误：顶层应为数组');

    state.index = data;
    if (state.index.length === 0) {
      throw new Error('索引为空，请检查 data/index.json');
    }

    // 背诵卡片是可选数据，加载失败不影响刷题
    try {
      const cardRes = await fetch('data/cards.json', { cache: 'no-store' });
      if (cardRes.ok) {
        const cardData = await cardRes.json();
        state.cards = Array.isArray(cardData) ? cardData : [];
      }
    } catch (cardErr) {
      console.warn('[quiz] 背诵卡片加载失败，已跳过', cardErr);
      state.cards = [];
    }
  } catch (err) {
    $view.innerHTML = `
      <div class="card">
        <h1 class="page-title">题库加载失败</h1>
        <p class="page-sub">${esc(err.message)}</p>
        <p class="page-sub">
          如果你双击打开了 index.html，浏览器会拦截 fetch 读取 JSON。请改用
          <code>start.bat</code> 启动，然后访问 http://localhost:8000 。
        </p>
      </div>`;
    return;
  }

  $view.addEventListener('click', onViewClick);
  window.addEventListener('hashchange', route);
  route();
}

/* ==================== 路由 ==================== */

function route() {
  const seq = ++renderSeq;
  const raw = location.hash.replace(/^#\/?/, '');
  const name = raw.split('/')[0] || 'home';
  setActiveNav(name);

  if (name === 'quiz') {
    // 答题视图由 startChapter / startWrongReview 直接渲染。
    // 走到这里说明是刷新或直接访问 #quiz，回到首页。
    renderHome();
    return;
  }
  if (name === 'cards') renderCards();
  else if (name === 'wrong') renderWrong(seq);
  else if (name === 'stats') renderStats();
  else renderHome();
}

/* ==================== 首页 ==================== */

/** 索引按科目分组：科目 -> 章节条目数组 */
function groupIndexBySubject() {
  const map = new Map();
  for (const item of state.index) {
    if (!map.has(item.subject)) map.set(item.subject, []);
    map.get(item.subject).push(item);
  }
  return map;
}

/** 每章已做题数：从记录里的题目 id（形如 biochem-01-s001）反推章节文件名 */
function doneByFile() {
  const map = new Map();
  for (const qid of store.latestMap().keys()) {
    const file = qid.slice(0, qid.lastIndexOf('-'));
    map.set(file, (map.get(file) || 0) + 1);
  }
  return map;
}

function renderHome() {
  setTitle('首页');
  setActiveNav('home');

  const tree = groupIndexBySubject();
  const latest = store.latestMap();
  const doneMap = doneByFile();
  const pos = store.getPos();

  let resumeHtml = '';
  if (pos) {
    const index = Number.isFinite(Number(pos.index)) ? Number(pos.index) : 0;
    const entry = state.index.find(
      (it) => it.subject === (pos.subject || '未分类') && it.chapter === pos.chapter
    );
    if (entry) {
      const pct = Math.min(100, Math.round(((index + 1) / entry.count) * 100));
      resumeHtml = `
      <div class="card">
        <div class="chapter-item" style="border:none;padding:0">
          <div class="chapter-info">
            <div class="chapter-name">继续上次</div>
            <div class="chapter-meta">${esc(pos.subject || '')} · ${esc(pos.chapter)} · 第 ${index + 1} 题</div>
          </div>
          <div class="chapter-actions">
            <button class="btn btn-primary" data-action="resume">继续刷</button>
          </div>
        </div>
        <div class="progress-track" style="margin-top:14px">
          <div class="progress-fill" style="width:${pct}%"></div>
        </div>
      </div>`;
    }
  }

  const total = state.index.reduce((sum, it) => sum + it.count, 0);
  const done = latest.size;

  const subjectHtml = [...tree.entries()]
    .map(([subject, chapters]) => {
      const items = chapters
        .map((it) => {
          const chapterDone = doneMap.get(it.file) || 0;
          return `
      <div class="chapter-item">
        <div class="chapter-info">
          <div class="chapter-name">${esc(it.chapter)}</div>
          <div class="chapter-meta">${it.count} 题 · 已做 ${chapterDone}</div>
        </div>
        <div class="chapter-actions">
          <button class="btn" data-action="start" data-subject="${esc(it.subject)}" data-chapter="${esc(it.chapter)}" data-file="${esc(it.file)}" data-mode="seq">顺序</button>
          <button class="btn btn-primary" data-action="start" data-subject="${esc(it.subject)}" data-chapter="${esc(it.chapter)}" data-file="${esc(it.file)}" data-mode="random">随机</button>
        </div>
      </div>`;
        })
        .join('');
      return `
      <div class="section-title">${esc(subject)}</div>
      <div class="card">${items}</div>`;
    })
    .join('');

  const kindSummary = Object.entries(
    state.cards.reduce((acc, c) => {
      acc[c.kind] = (acc[c.kind] || 0) + 1;
      return acc;
    }, {})
  )
    .map(([kind, n]) => `${kind} ${n}`)
    .join(' · ');

  const cardsHtml = state.cards.length > 0
    ? `
    <div class="section-title">背诵卡片</div>
    <div class="card">
      <div class="chapter-item">
        <div class="chapter-info">
          <div class="chapter-name">主观题背诵</div>
          <div class="chapter-meta">${kindSummary} · 共 ${state.cards.length} 张</div>
        </div>
        <div class="chapter-actions">
          <button class="btn btn-primary" data-action="start-cards">开始背诵</button>
        </div>
      </div>
    </div>`
    : '';

  $view.innerHTML = `
    <h1 class="page-title">口腔医学题库</h1>
    <p class="page-sub">共 ${total} 题，已做 ${done} 题</p>
    ${resumeHtml}
    ${subjectHtml}
    ${cardsHtml}
    <p class="build-tag">构建版本 ${BUILD}</p>`;
}

/* ==================== 答题 ==================== */

/**
 * 进入答题视图时把 hash 切到 #quiz（用 replaceState 不触发 hashchange）。
 * 否则 hash 停在 #home，点顶栏「首页」不会触发路由，页面会卡在答题界面。
 */
function enterQuizMode() {
  try {
    history.replaceState(null, '', '#quiz');
  } catch (err) {
    // 某些环境不允许改写 history，忽略即可，不影响答题
  }
}

async function startChapter(subject, chapter, file, random = false, startIndex = 0) {
  const seq = ++renderSeq;
  let full;
  try {
    full = await loadChapter(file);
  } catch (err) {
    if (seq !== renderSeq) return;
    $view.innerHTML = `
      <div class="card">
        <h1 class="page-title">章节加载失败</h1>
        <p class="page-sub">${esc(err.message)}</p>
        <p class="page-sub">请检查 data/questions/${esc(file)}.json 是否存在。</p>
      </div>`;
    return;
  }
  if (seq !== renderSeq) return;
  if (full.length === 0) return;

  const list = random ? shuffle(full) : full;
  state.list = list;
  state.idx = Math.min(Math.max(0, startIndex), list.length - 1);
  state.showPicker = false;
  state.meta = { title: `${subject} · ${chapter}`, back: '#home', chapter, subject };
  resetAnswer();
  enterQuizMode();
  renderQuiz();
}

async function startWrongReview() {
  const seq = ++renderSeq;
  const { list } = await loadWrongQuestions();
  if (seq !== renderSeq) return;
  if (list.length === 0) return;

  state.list = list;
  state.idx = 0;
  state.meta = { title: '错题复习', back: '#wrong', chapter: null };
  resetAnswer();
  enterQuizMode();
  renderQuiz();
}

/** 切换到新题时调用：清空选择，并把页面滚回顶部（手机上尤其重要） */
function resetAnswer() {
  state.picked = [];
  state.answered = false;
  window.scrollTo(0, 0);
}

function pickOption(index) {
  const q = state.list[state.idx];
  if (!q || state.answered) return;

  if (q.type === 'multiple') {
    const set = new Set(state.picked);
    if (set.has(index)) set.delete(index);
    else set.add(index);
    state.picked = [...set].sort((a, b) => a - b);
    renderQuiz();
    return;
  }

  state.picked = [index];
  submitAnswer();
}

function submitAnswer() {
  const q = state.list[state.idx];
  if (!q || state.answered || state.picked.length === 0) return;

  const correct = isCorrect(q, state.picked);
  state.answered = true;
  store.addAttempt(q.id, state.picked, correct);

  if (state.meta.chapter) {
    const index = state.list.findIndex((item) => item.id === q.id);
    store.savePos({
      subject: state.meta.subject || '未分类',
      chapter: state.meta.chapter,
      index: index < 0 ? 0 : index,
    });
  }

  renderQuiz();
}

function nextQuestion() {
  if (state.idx < state.list.length - 1) {
    state.idx += 1;
    resetAnswer();
    renderQuiz();
  } else {
    go(state.meta.back || '#home');
  }
}

function prevQuestion() {
  if (state.idx > 0) {
    state.idx -= 1;
    resetAnswer();
    renderQuiz();
  }
}

function renderQuiz() {
  const q = state.list[state.idx];
  if (!q) {
    go(state.meta.back || '#home');
    return;
  }

  setTitle(state.meta.title);
  setActiveNav('');

  const total = state.list.length;
  const multi = q.type === 'multiple';
  const isJudge = q.type === 'judge';
  const ok = state.answered ? isCorrect(q, state.picked) : false;

  const optionsHtml = q.options
    .map((opt, i) => {
      const classes = ['option'];
      if (state.answered) {
        classes.push('locked');
        if (q.answer.includes(i)) classes.push('correct');
        else if (state.picked.includes(i)) classes.push('wrong');
      } else if (state.picked.includes(i)) {
        classes.push('picked');
      }
      const disabled = state.answered ? 'disabled' : '';
      // 判断题直接显示「正确 / 错误」文字，不加字母圈
      const keyHtml = isJudge
        ? ''
        : `<span class="option-key">${letterOf(i)}</span>`;
      return `
        <button class="${classes.join(' ')}" data-action="pick" data-index="${i}" ${disabled}>
          ${keyHtml}
          <span class="option-text">${esc(opt)}</span>
        </button>`;
    })
    .join('');

  let resultHtml = '';
  if (state.answered) {
    const answerText = q.answer
      .map((i) => (isJudge ? esc(q.options[i]) : letterOf(i)))
      .join('、');
    resultHtml = `
      <div class="verdict ${ok ? 'ok' : 'bad'}">
        ${ok ? '✓ 回答正确' : `✗ 回答错误　正确答案：${answerText}`}
      </div>
      <div class="explain">
        <div class="explain-label">解析</div>
        ${esc(q.explain || '暂无解析')}
      </div>`;
  } else if (multi) {
    resultHtml = `<div class="hint-multi">多选题：选好全部选项后点下方「确认答案」</div>`;
  }

  let actions = '';
  if (state.answered) {
    actions = `
      ${state.idx > 0 ? '<button class="btn" data-action="prev">上一题</button>' : ''}
      <button class="btn btn-primary" data-action="next">
        ${state.idx < total - 1 ? '下一题 →' : '完成'}
      </button>`;
  } else if (multi) {
    actions = `
      ${state.idx > 0 ? '<button class="btn" data-action="prev">上一题</button>' : ''}
      <button class="btn btn-primary" data-action="submit" ${state.picked.length ? '' : 'disabled'}>
        确认答案
      </button>`;
  } else {
    actions = state.idx > 0 ? '<button class="btn" data-action="prev">上一题</button>' : '';
  }

  const latest = store.latestMap();
  const pickerHtml = state.showPicker
    ? `
    <div class="picker-mask" data-action="close-picker"></div>
    <div class="picker-panel">
      <div class="picker-head">
        <span>选择题目　${state.idx + 1} / ${total}</span>
        <button class="btn btn-ghost" data-action="close-picker">关闭</button>
      </div>
      <div class="picker-grid">
        ${state.list
          .map((item, i) => {
            const rec = latest.get(item.id);
            const cls = rec ? (rec.correct ? 'ok' : 'bad') : '';
            return `<button class="picker-cell ${cls}${i === state.idx ? ' current' : ''}"
              data-action="jump" data-index="${i}">${i + 1}</button>`;
          })
          .join('')}
      </div>
    </div>`
    : '';

  $view.innerHTML = `
    <div class="quiz-head">
      <span class="quiz-counter">${esc(state.meta.title)}　${state.idx + 1} / ${total}</span>
      <div class="quiz-head-actions">
        <button class="btn btn-ghost" data-action="open-picker">选题</button>
        <button class="btn btn-ghost" data-action="back">退出</button>
      </div>
    </div>
    <div class="progress-track">
      <div class="progress-fill" style="width:${Math.round(((state.idx + 1) / total) * 100)}%"></div>
    </div>
    <div class="card">
      <div class="stem">${esc(q.stem)}</div>
      <div class="options">${optionsHtml}</div>
      ${resultHtml}
    </div>
    <div class="btn-row">${actions}</div>
    ${pickerHtml}`;
}

/* ==================== 背诵卡片 ==================== */

function renderCards() {
  setTitle('背诵');
  setActiveNav('cards');
  state.meta = { title: '背诵', back: '#home', chapter: null };

  if (state.cards.length === 0) {
    $view.innerHTML = `
      <h1 class="page-title">背诵卡片</h1>
      <div class="card empty">
        <div class="empty-icon">📇</div>
        <div>暂无背诵卡片</div>
        <div class="page-sub" style="margin-top:4px">需要在 data/cards.json 里配置主观题</div>
      </div>`;
    return;
  }

  const total = state.cards.length;
  const card = state.cards[state.cardIdx];
  if (!card) {
    state.cardIdx = 0;
    renderCards();
    return;
  }

  const flipped = state.cardFlipped;

  const aiNote = card.ai_filled
    ? `<div class="ai-note">AI 补答 · 建议对照教材核对</div>`
    : '';

  const backHtml = flipped
    ? `<div class="card-divider"></div>
       ${aiNote}
       <div class="card-back">${esc(card.back)}</div>`
    : '';

  const actions = flipped
    ? `<button class="btn" data-action="prev-card" ${state.cardIdx === 0 ? 'disabled' : ''}>上一张</button>
       <button class="btn btn-primary" data-action="next-card">
         ${state.cardIdx < total - 1 ? '下一张 →' : '完成'}
       </button>`
    : `<button class="btn btn-primary" data-action="flip-card">看答案</button>`;

  $view.innerHTML = `
    <div class="quiz-head">
      <span class="quiz-counter">${esc(card.kind)}　${state.cardIdx + 1} / ${total}</span>
      <button class="btn btn-ghost" data-action="back">退出</button>
    </div>
    <div class="progress-track">
      <div class="progress-fill" style="width:${Math.round(((state.cardIdx + 1) / total) * 100)}%"></div>
    </div>
    <div class="card flashcard" ${flipped ? '' : 'data-action="flip-card"'}>
      <div class="card-kind">${esc(card.subject || '')} · ${esc(card.kind)}</div>
      <div class="card-front">${esc(card.front)}</div>
      ${backHtml}
    </div>
    <div class="btn-row">${actions}</div>`;
}

function flipCard() {
  if (state.cardFlipped) return;
  state.cardFlipped = true;
  renderCards();
}

function nextCard() {
  if (state.cardIdx < state.cards.length - 1) {
    state.cardIdx += 1;
    state.cardFlipped = false;
    window.scrollTo(0, 0);
    renderCards();
  } else {
    go('#home');
  }
}

function prevCard() {
  if (state.cardIdx > 0) {
    state.cardIdx -= 1;
    state.cardFlipped = false;
    window.scrollTo(0, 0);
    renderCards();
  }
}

/* ==================== 错题本 ==================== */

/** 按错题 id 反推出的章节文件，逐个加载。返回 {list, failed}。 */
async function loadWrongQuestions() {
  const latest = store.latestMap();
  const wrongIds = [...latest.entries()].filter(([, a]) => !a.correct).map(([qid]) => qid);
  if (wrongIds.length === 0) return { list: [], failed: [] };

  const files = [...new Set(wrongIds.map((qid) => qid.slice(0, qid.lastIndexOf('-'))))];
  const loaded = [];
  const failed = [];
  for (const file of files) {
    try {
      loaded.push(...(await loadChapter(file)));
    } catch (err) {
      console.warn('[quiz] 错题所在章节加载失败', file, err);
      failed.push(file);
    }
  }
  const idSet = new Set(wrongIds);
  return { list: loaded.filter((q) => idSet.has(q.id)), failed };
}

async function renderWrong(seq) {
  setTitle('错题本');
  setActiveNav('wrong');

  const { list, failed } = await loadWrongQuestions();
  if (seq !== renderSeq) return;

  if (list.length === 0) {
    $view.innerHTML = failed.length
      ? `
      <h1 class="page-title">错题本</h1>
      <div class="card">
        <p class="page-sub">有 ${failed.length} 个章节加载失败，暂时无法显示错题。</p>
        <p class="page-sub">请检查网络后重新打开本页。</p>
      </div>`
      : `
      <h1 class="page-title">错题本</h1>
      <div class="card empty">
        <div class="empty-icon">✓</div>
        <div>还没有错题</div>
        <div class="page-sub" style="margin-top:4px">答错的题会自动收集到这里</div>
      </div>`;
    return;
  }

  const items = list
    .map((q) => {
      const plain = q.stem.length > 46 ? `${q.stem.slice(0, 46)}…` : q.stem;
      return `
        <div class="chapter-item">
          <div class="chapter-info">
            <div class="chapter-name" style="font-size:15px;font-weight:500">${esc(plain)}</div>
            <div class="chapter-meta">${esc(q.subject || '')} · ${esc(q.chapter || '未分类')}</div>
          </div>
        </div>`;
    })
    .join('');

  $view.innerHTML = `
    <h1 class="page-title">错题本</h1>
    <p class="page-sub">共 ${list.length} 题，答对后会自动移出</p>
    <div class="btn-row" style="margin-bottom:16px">
      <button class="btn btn-primary" data-action="review-wrong">开始复习</button>
    </div>
    <div class="card">${items}</div>`;
}

/* ==================== 统计 ==================== */

function renderStats() {
  setTitle('统计');
  setActiveNav('stats');

  const attempts = store.getAttempts();
  const latest = store.latestMap();
  const total = state.index.reduce((sum, it) => sum + it.count, 0);
  const done = latest.size;
  const mastered = [...latest.values()].filter((a) => a.correct).length;
  const mastery = done ? Math.round((mastered / done) * 100) : 0;
  const historyRate = attempts.length
    ? Math.round((attempts.filter((a) => a.correct).length / attempts.length) * 100)
    : 0;

  const tree = groupIndexBySubject();
  const doneMap = doneByFile();
  const barsHtml = [...tree.entries()]
    .map(([subject, chapters]) => {
      const rows = chapters
        .map((it) => {
          const chapterDone = doneMap.get(it.file) || 0;
          const pct = Math.round((chapterDone / it.count) * 100);
          return `
        <div class="bar-row">
          <span class="bar-name">${esc(it.chapter)}</span>
          <div class="progress-track" style="margin:0">
            <div class="progress-fill" style="width:${pct}%"></div>
          </div>
          <span class="bar-num">${chapterDone}/${it.count}</span>
        </div>`;
        })
        .join('');
      return `<div class="stat-subject">${esc(subject)}</div>${rows}`;
    })
    .join('');

  $view.innerHTML = `
    <h1 class="page-title">统计</h1>
    <p class="page-sub">按「最后一次作答」计算掌握情况</p>

    <div class="stat-grid">
      <div class="stat-box">
        <div class="stat-value">${done}<small> / ${total}</small></div>
        <div class="stat-label">已做题目</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${mastery}<small>%</small></div>
        <div class="stat-label">当前掌握率</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${attempts.length}</div>
        <div class="stat-label">累计作答次数</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${historyRate}<small>%</small></div>
        <div class="stat-label">历史正确率</div>
      </div>
    </div>

    <div class="section-title">各章节进度</div>
    <div class="card">${barsHtml}</div>

    <div class="btn-row">
      <button class="btn btn-ghost" data-action="reset">清空所有做题记录</button>
    </div>`;
}

/* ==================== 事件 ==================== */

function onViewClick(event) {
  const el = event.target.closest('[data-action]');
  if (!el) return;

  switch (el.dataset.action) {
    case 'start':
      startChapter(
        el.dataset.subject,
        el.dataset.chapter,
        el.dataset.file,
        el.dataset.mode === 'random'
      );
      break;
    case 'resume': {
      const pos = store.getPos();
      if (!pos) break;
      const entry = state.index.find(
        (it) => it.subject === (pos.subject || '未分类') && it.chapter === pos.chapter
      );
      if (entry) {
        startChapter(entry.subject, entry.chapter, entry.file, false, Number(pos.index) || 0);
      }
      break;
    }
    case 'pick':
      pickOption(Number(el.dataset.index));
      break;
    case 'submit':
      submitAnswer();
      break;
    case 'next':
      nextQuestion();
      break;
    case 'prev':
      prevQuestion();
      break;
    case 'open-picker':
      state.showPicker = true;
      renderQuiz();
      break;
    case 'close-picker':
      state.showPicker = false;
      renderQuiz();
      break;
    case 'jump':
      state.showPicker = false;
      state.idx = Math.min(Math.max(0, Number(el.dataset.index)), state.list.length - 1);
      resetAnswer();
      renderQuiz();
      break;
    case 'back':
      go(state.meta.back || '#home');
      break;
    case 'review-wrong':
      startWrongReview();
      break;
    case 'start-cards':
      state.cardIdx = 0;
      state.cardFlipped = false;
      go('#cards');
      break;
    case 'flip-card':
      flipCard();
      break;
    case 'next-card':
      nextCard();
      break;
    case 'prev-card':
      prevCard();
      break;
    case 'reset':
      if (confirm('确定清空所有做题记录？此操作不可撤销。')) {
        store.resetAll();
        renderStats();
      }
      break;
    default:
      break;
  }
}

/**
 * 注册 Service Worker（PWA 离线能力）。
 * 只在 HTTPS 或 localhost 下生效；局域网 http 访问时浏览器不允许，直接跳过。
 */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  const { protocol, hostname } = location;
  const secure = protocol === 'https:'
    || hostname === 'localhost'
    || hostname === '127.0.0.1';
  if (!secure) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => {
      console.warn('[pwa] Service Worker 注册失败', err);
    });
  });
}

registerServiceWorker();
boot();
