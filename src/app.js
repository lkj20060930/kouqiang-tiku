import * as store from './store.js?v=6';

const $view = document.getElementById('view');
const LETTERS = 'ABCDEFGHIJ'.split('');

/** 构建版本：改代码时同步更新 index.html 的 ?v= 和 sw.js 的 CACHE_NAME */
const BUILD = 'v6';

/** 全局状态。answer 在加载时统一转成 0-based 下标。 */
const state = {
  index: [],                 // 章节索引，来自 data/index.json
  chapterCache: new Map(),   // file -> 已加载并规范化的题目数组
  cards: [],
  list: [],
  idx: 0,
  picked: [],
  answered: false,
  revealed: false,            // 按过「显示答案」（未作答，不计入记录）
  meta: { title: '', back: '#home', chapter: null },
  cardIdx: 0,
  cardFlipped: false,
  showPicker: false,
  test: null,          // 正在进行的随机测试
  testResult: null,    // 最近一次测试的结果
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

  // localStorage 里的记录被浏览器清掉时，尝试从 IndexedDB 镜像恢复
  try {
    if (await store.restoreBackupIfNeeded()) {
      console.info('[quiz] 已从本地备份恢复做题记录');
    }
  } catch (err) {
    console.warn('[quiz] 检查本地备份失败', err);
  }
  requestPersistentStorage();

  $view.addEventListener('click', onViewClick);
  $view.addEventListener('change', onViewChange);
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', (event) => {
    if (state.test) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  route();
}

/* ==================== 路由 ==================== */

function route() {
  const seq = ++renderSeq;
  stopTestTimer();
  state.test = null;   // 离开测试视图 = 放弃本次测试（未交卷不记录）
  const raw = location.hash.replace(/^#\/?/, '');
  const name = raw.split('/')[0] || 'home';
  setActiveNav(name);

  if (name === 'quiz') {
    // 答题视图由 startChapter / startWrongReview 直接渲染。
    // 走到这里说明是刷新或直接访问 #quiz，回到首页。
    renderHome();
    return;
  }
  if (name === 'test') renderTestSetup();
  else if (name === 'cards') renderCards();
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
  const storageWarn = store.storageWritable()
    ? ''
    : `<div class="card storage-warn">⚠️ 当前浏览器无法保存做题记录（可能在无痕 / 隐私模式）。关闭页面后记录会丢失，请换普通模式打开。</div>`;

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

  const testHtml = `
    <div class="section-title">随机测试</div>
    <div class="card">
      <div class="chapter-item">
        <div class="chapter-info">
          <div class="chapter-name">随机抽题测试</div>
          <div class="chapter-meta">自选题数 · 题型 · 限时</div>
        </div>
        <div class="chapter-actions">
          <button class="btn btn-primary" data-action="goto-test">开始测试</button>
        </div>
      </div>
    </div>`;

  $view.innerHTML = `
    <h1 class="page-title">口腔医学题库</h1>
    <p class="page-sub">共 ${total} 题，已做 ${done} 题</p>
    ${storageWarn}
    ${resumeHtml}
    ${subjectHtml}
    ${cardsHtml}
    ${testHtml}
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
  state.meta = { title: '错题复习', back: '#wrong', chapter: null, wrongReview: true };
  resetAnswer();
  enterQuizMode();
  renderQuiz();
}

/** 切换到新题时调用：清空选择，并把页面滚回顶部（手机上尤其重要） */
function resetAnswer() {
  state.picked = [];
  state.answered = false;
  state.revealed = false;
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

function revealAnswer() {
  const q = state.list[state.idx];
  if (!q || state.answered || state.revealed) return;
  state.revealed = true;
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
  const revealed = !state.answered && state.revealed;

  const optionsHtml = q.options
    .map((opt, i) => {
      const classes = ['option'];
      if (state.answered) {
        classes.push('locked');
        if (q.answer.includes(i)) classes.push('correct');
        else if (state.picked.includes(i)) classes.push('wrong');
      } else if (revealed) {
        classes.push('locked');
        if (q.answer.includes(i)) classes.push('correct');
      } else if (state.picked.includes(i)) {
        classes.push('picked');
      }
      const disabled = state.answered || revealed ? 'disabled' : '';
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
  } else if (revealed) {
    const answerText = q.answer
      .map((i) => (isJudge ? esc(q.options[i]) : letterOf(i)))
      .join('、');
    resultHtml = `
      <div class="verdict reveal">已显示答案　正确答案：${answerText}</div>
      <div class="explain">
        <div class="explain-label">解析</div>
        ${esc(q.explain || '暂无解析')}
      </div>
      <div class="hint-multi">本题未作答，不计入做题记录</div>`;
  } else if (multi) {
    resultHtml = `<div class="hint-multi">多选题：选好全部选项后点下方「确认答案」</div>`;
  }

  // 错题复习时显示「还差几次移出错题本」
  let wrongNoteHtml = '';
  if (state.answered && state.meta.wrongReview) {
    const threshold = store.getWrongThreshold();
    const streak = store.wrongStreaks().get(q.id) || 0;
    if (ok) {
      wrongNoteHtml = streak >= threshold
        ? `<div class="wrong-note done">已连续答对 ${streak} 次，已移出错题本</div>`
        : `<div class="wrong-note">已连续答对 ${streak} 次，还需再连续答对 ${threshold - streak} 次移出错题本</div>`;
    } else {
      wrongNoteHtml = `<div class="wrong-note bad">连续答对次数已清零，要重新连续答对 ${threshold} 次</div>`;
    }
  }

  let actions = '';
  if (state.answered) {
    actions = `
      ${state.idx > 0 ? '<button class="btn" data-action="prev">上一题</button>' : ''}
      <button class="btn btn-primary" data-action="next">
        ${state.idx < total - 1 ? '下一题 →' : '完成'}
      </button>`;
  } else if (revealed) {
    actions = `
      ${state.idx > 0 ? '<button class="btn" data-action="prev">上一题</button>' : ''}
      <button class="btn" data-action="reanswer">重新作答</button>
      <button class="btn btn-primary" data-action="next">
        ${state.idx < total - 1 ? '下一题 →' : '完成'}
      </button>`;
  } else if (multi) {
    actions = `
      ${state.idx > 0 ? '<button class="btn" data-action="prev">上一题</button>' : ''}
      <button class="btn" data-action="reveal">显示答案</button>
      <button class="btn btn-primary" data-action="submit" ${state.picked.length ? '' : 'disabled'}>
        确认答案
      </button>`;
  } else {
    actions = `
      ${state.idx > 0 ? '<button class="btn" data-action="prev">上一题</button>' : ''}
      <button class="btn" data-action="reveal">显示答案</button>`;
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
      ${wrongNoteHtml}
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
  const wrongIds = [...store.wrongBook().keys()];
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

  const threshold = store.getWrongThreshold();
  const streaks = store.wrongStreaks();

  const optionNums = [1, 2, 3, 4, 5, 10];
  if (optionNums.indexOf(threshold) < 0) optionNums.push(threshold);
  optionNums.sort((a, b) => a - b);
  const optionsHtml = optionNums
    .map((n) => `<option value="${n}"${n === threshold ? ' selected' : ''}>${n} 次</option>`)
    .join('');

  const settingHtml = `
    <div class="card wrong-setting-card">
      <div class="wrong-setting">
        <label for="wrong-threshold">每道错题连续答对</label>
        <select id="wrong-threshold">${optionsHtml}</select>
        <span>次后才移出错题本</span>
      </div>
      <p class="wrong-setting-hint">中间答错一次会清零重来。修改后，已做过的题也会按新标准重新判定。</p>
    </div>`;

  if (list.length === 0) {
    $view.innerHTML = failed.length
      ? `
      <h1 class="page-title">错题本</h1>
      ${settingHtml}
      <div class="card">
        <p class="page-sub">有 ${failed.length} 个章节加载失败，暂时无法显示错题。</p>
        <p class="page-sub">请检查网络后重新打开本页。</p>
      </div>`
      : `
      <h1 class="page-title">错题本</h1>
      ${settingHtml}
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
      const streak = streaks.get(q.id) || 0;
      const left = Math.max(0, threshold - streak);
      return `
        <div class="chapter-item">
          <div class="chapter-info">
            <div class="chapter-name" style="font-size:15px;font-weight:500">${esc(plain)}</div>
            <div class="chapter-meta">${esc(q.subject || '')} · ${esc(q.chapter || '未分类')} · 已连对 ${streak} / ${threshold} 次${left ? `，还差 ${left} 次` : ''}</div>
          </div>
        </div>`;
    })
    .join('');

  $view.innerHTML = `
    <h1 class="page-title">错题本</h1>
    <p class="page-sub">共 ${list.length} 题，连续答对 ${threshold} 次后自动移出</p>
    ${settingHtml}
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

    <div class="section-title">备份</div>
    <div class="card">
      <p class="page-sub" style="margin-top:0">做题记录只保存在当前浏览器。换手机或换浏览器前，先导出备份。</p>
      <div class="btn-row">
        <button class="btn" data-action="export-data">导出备份</button>
        <button class="btn" data-action="import-data">导入备份</button>
      </div>
      <input type="file" id="import-file" accept=".json,application/json" hidden>
    </div>

    <div class="btn-row">
      <button class="btn btn-ghost" data-action="reset">清空所有做题记录</button>
    </div>`;
}

/* ==================== 随机测试 ==================== */

let testTimer = null;

function stopTestTimer() {
  if (testTimer) {
    clearInterval(testTimer);
    testTimer = null;
  }
}

/** 秒 -> mm:ss */
function fmtClock(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function renderTestSetup(error) {
  setTitle('随机测试');
  setActiveNav('test');
  state.meta = { title: '随机测试', back: '#home', chapter: null };

  const subjects = [];
  for (const it of state.index) {
    if (subjects.indexOf(it.subject) < 0) subjects.push(it.subject);
  }

  $view.innerHTML = `
    <h1 class="page-title">随机测试</h1>
    <p class="page-sub">从所选学科随机抽题，限时作答，交卷后统一判分并记入做题记录</p>
    <div class="card">
      <div class="form-row">
        <label class="form-label" for="test-subject">学科</label>
        <select class="form-control" id="test-subject">
          ${subjects.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
        </select>
      </div>
      <div class="form-row">
        <label class="form-label" for="test-count">题数</label>
        <input class="form-control" id="test-count" type="number" min="1" max="200" value="20">
      </div>
      <div class="form-row">
        <span class="form-label">题型</span>
        <div class="type-checks">
          <label><input type="checkbox" id="test-type-single" checked> 单选</label>
          <label><input type="checkbox" id="test-type-multiple" checked> 多选</label>
          <label><input type="checkbox" id="test-type-judge" checked> 判断</label>
        </div>
      </div>
      <div class="form-row">
        <label class="form-label" for="test-minutes">时长</label>
        <input class="form-control" id="test-minutes" type="number" min="1" max="600" value="20">
        <span class="form-unit">分钟</span>
      </div>
      ${error ? `<p class="form-error">${esc(error)}</p>` : ''}
      <div class="btn-row">
        <button class="btn btn-primary" data-action="start-test">开始测试</button>
      </div>
    </div>`;
}

async function startTest() {
  const seq = ++renderSeq;
  const subjectEl = document.getElementById('test-subject');
  const countEl = document.getElementById('test-count');
  const minutesEl = document.getElementById('test-minutes');
  if (!subjectEl || !countEl || !minutesEl) return;

  const subject = subjectEl.value;
  const count = Math.floor(Number(countEl.value));
  const minutes = Math.floor(Number(minutesEl.value));
  const types = ['single', 'multiple', 'judge'].filter((t) => {
    const cb = document.getElementById('test-type-' + t);
    return cb && cb.checked;
  });

  let error = '';
  if (!types.length) error = '至少要选一种题型';
  else if (!Number.isFinite(count) || count < 1) error = '题数要填大于 0 的整数';
  else if (!Number.isFinite(minutes) || minutes < 1) error = '测试时长要填大于 0 的分钟数';
  else if (minutes > 600) error = '测试时长最多 600 分钟';
  if (error) {
    renderTestSetup(error);
    return;
  }

  const entries = state.index.filter((it) => it.subject === subject);
  $view.innerHTML = `<div class="card loading">正在抽取「${esc(subject)}」的题目…</div>`;

  const pool = [];
  try {
    for (const it of entries) {
      const list = await loadChapter(it.file);
      pool.push(...list.filter((q) => types.indexOf(q.type) >= 0));
    }
  } catch (err) {
    if (seq !== renderSeq) return;
    renderTestSetup(`题库加载失败：${err.message}`);
    return;
  }
  if (seq !== renderSeq) return;

  if (pool.length === 0) {
    renderTestSetup('这个学科下没有符合所选条件的题目');
    return;
  }

  const n = Math.min(count, pool.length);
  const picked = shuffle(pool).slice(0, n);
  const startedAt = Date.now();

  stopTestTimer();
  state.test = {
    subject,
    list: picked,
    answers: new Array(n).fill(null),
    idx: 0,
    startedAt,
    endsAt: startedAt + minutes * 60000,
    minutes,
    requestedCount: count,
    poolCount: pool.length,
  };
  state.testResult = null;
  state.showPicker = false;
  state.meta = { title: `随机测试 · ${subject}`, back: '#test', chapter: null, subject };
  enterQuizMode();
  renderTest();
  startTestTimer();
}

function startTestTimer() {
  stopTestTimer();
  testTimer = setInterval(testTick, 1000);
}

function testTick() {
  const t = state.test;
  if (!t) return;
  const remain = Math.ceil((t.endsAt - Date.now()) / 1000);
  const el = document.getElementById('test-timer');
  if (el) el.textContent = fmtClock(remain);
  if (remain <= 0) {
    stopTestTimer();
    submitTest(true);
  }
}

function renderTest() {
  const t = state.test;
  if (!t) { go('#test'); return; }
  const q = t.list[t.idx];
  if (!q) { go('#test'); return; }

  setTitle(`随机测试 · ${t.subject}`);
  setActiveNav('test');

  const total = t.list.length;
  const picked = t.answers[t.idx] || [];
  const multi = q.type === 'multiple';
  const isJudge = q.type === 'judge';
  const answeredCount = t.answers.filter((a) => a && a.length).length;

  const optionsHtml = q.options
    .map((opt, i) => {
      const classes = ['option'];
      if (picked.indexOf(i) >= 0) classes.push('picked');
      const keyHtml = isJudge ? '' : `<span class="option-key">${letterOf(i)}</span>`;
      return `
        <button class="${classes.join(' ')}" data-action="test-pick" data-index="${i}">
          ${keyHtml}
          <span class="option-text">${esc(opt)}</span>
        </button>`;
    })
    .join('');

  const sheetHtml = state.showPicker
    ? `
    <div class="picker-mask" data-action="test-sheet-close"></div>
    <div class="picker-panel">
      <div class="picker-head">
        <span>答题卡　已答 ${answeredCount} / ${total}</span>
        <button class="btn btn-ghost" data-action="test-sheet-close">关闭</button>
      </div>
      <div class="picker-grid">
        ${t.list
          .map((item, i) => {
            const a = t.answers[i];
            const answered = a && a.length ? ' answered' : '';
            return `<button class="picker-cell${answered}${i === t.idx ? ' current' : ''}"
              data-action="test-jump" data-index="${i}">${i + 1}</button>`;
          })
          .join('')}
      </div>
    </div>`
    : '';

  $view.innerHTML = `
    <div class="quiz-head">
      <span class="quiz-counter">${esc(t.subject)}　${t.idx + 1} / ${total}</span>
      <div class="quiz-head-actions">
        <button class="btn btn-ghost" data-action="test-sheet">答题卡</button>
        <button class="btn btn-ghost" data-action="test-exit">退出</button>
      </div>
    </div>
    <div class="test-bar">
      <span>剩余时间</span>
      <strong id="test-timer" class="test-timer">${fmtClock((t.endsAt - Date.now()) / 1000)}</strong>
      <span class="test-answered">已答 ${answeredCount} / ${total}</span>
    </div>
    <div class="progress-track">
      <div class="progress-fill" style="width:${Math.round(((t.idx + 1) / total) * 100)}%"></div>
    </div>
    <div class="card">
      <div class="stem">${esc(q.stem)}</div>
      <div class="options">${optionsHtml}</div>
      ${multi ? '<div class="hint-multi">多选题：选好全部选项后再点「下一题」或「交卷」</div>' : ''}
    </div>
    <div class="btn-row">
      ${t.idx > 0 ? '<button class="btn" data-action="test-prev">上一题</button>' : ''}
      ${t.idx < total - 1 ? '<button class="btn btn-primary" data-action="test-next">下一题 →</button>' : ''}
    </div>
    <div class="btn-row">
      <button class="btn btn-primary" data-action="test-submit">交卷</button>
    </div>
    ${sheetHtml}`;
}

function testPick(index) {
  const t = state.test;
  if (!t) return;
  const q = t.list[t.idx];
  if (!q) return;
  if (q.type === 'multiple') {
    const set = new Set(t.answers[t.idx] || []);
    if (set.has(index)) set.delete(index);
    else set.add(index);
    t.answers[t.idx] = [...set].sort((a, b) => a - b);
  } else {
    t.answers[t.idx] = [index];
  }
  renderTest();
}

function testMove(delta) {
  const t = state.test;
  if (!t) return;
  const next = t.idx + delta;
  if (next < 0 || next >= t.list.length) return;
  t.idx = next;
  state.showPicker = false;
  window.scrollTo(0, 0);
  renderTest();
}

function exitTest() {
  if (!state.test) return;
  if (!confirm('退出后本次测试不保存，确定退出？')) return;
  stopTestTimer();
  state.test = null;
  go('#home');
}

function submitTest(auto) {
  const t = state.test;
  if (!t) return;

  const total = t.list.length;
  const answeredCount = t.answers.filter((a) => a && a.length).length;

  if (!auto && answeredCount < total) {
    if (!confirm(`还有 ${total - answeredCount} 题未作答，确定交卷吗？`)) return;
  }

  stopTestTimer();

  let correct = 0;
  const wrongItems = [];
  let unanswered = 0;

  t.list.forEach((q, i) => {
    const picked = t.answers[i];
    if (!picked || picked.length === 0) {
      unanswered += 1;
      return;
    }
    const ok = isCorrect(q, picked);
    store.addAttempt(q.id, picked, ok);
    if (ok) correct += 1;
    else wrongItems.push({ q, picked });
  });

  state.testResult = {
    subject: t.subject,
    total,
    answered: answeredCount,
    correct,
    wrongItems,
    unanswered,
    timedOut: Boolean(auto),
    durationSec: Math.max(0, Math.round((Date.now() - t.startedAt) / 1000)),
    requestedCount: t.requestedCount,
    poolCount: t.poolCount,
  };
  state.test = null;
  state.showPicker = false;
  renderTestResult();
}

function optionTextOf(q, picked) {
  return picked
    .map((i) => (q.type === 'judge' ? q.options[i] : letterOf(i)))
    .join('、');
}

function renderTestResult() {
  const r = state.testResult;
  if (!r) { go('#test'); return; }

  setTitle('测试结果');
  setActiveNav('test');

  const score = r.total ? Math.round((r.correct / r.total) * 100) : 0;
  const usedMin = String(Math.floor(r.durationSec / 60)).padStart(2, '0');
  const usedSec = String(r.durationSec % 60).padStart(2, '0');

  const wrongHtml = r.wrongItems.length
    ? r.wrongItems
        .map((item) => {
          const q = item.q;
          const plain = q.stem.length > 40 ? `${q.stem.slice(0, 40)}…` : q.stem;
          const yours = optionTextOf(q, item.picked);
          const answer = optionTextOf(q, q.answer);
          return `
        <div class="result-row">
          <div class="result-stem">${esc(plain)}</div>
          <div class="result-meta">你选 <span class="result-bad">${esc(yours)}</span>　正确 <span class="result-ok">${esc(answer)}</span></div>
        </div>`;
        })
        .join('')
    : '<div class="page-sub">本次没有错题</div>';

  $view.innerHTML = `
    <h1 class="page-title">测试结果</h1>
    <p class="page-sub">${esc(r.subject)} · ${r.timedOut ? '时间到，已自动交卷' : '已交卷'}</p>

    <div class="stat-grid">
      <div class="stat-box">
        <div class="stat-value">${score}<small>分</small></div>
        <div class="stat-label">得分</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${r.correct}<small> / ${r.total}</small></div>
        <div class="stat-label">答对题数</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${r.answered}<small> / ${r.total}</small></div>
        <div class="stat-label">已答题数</div>
      </div>
      <div class="stat-box">
        <div class="stat-value">${usedMin}:${usedSec}</div>
        <div class="stat-label">用时</div>
      </div>
    </div>

    ${r.unanswered > 0 ? `<p class="page-sub">未作答 ${r.unanswered} 题</p>` : ''}
    ${r.requestedCount > r.poolCount ? `<p class="page-sub">符合条件的题目只有 ${r.poolCount} 道，已全部抽取。</p>` : ''}

    <div class="section-title">错题回顾（${r.wrongItems.length}）</div>
    <div class="card">${wrongHtml}</div>

    <div class="btn-row">
      <button class="btn" data-action="goto-test">再测一次</button>
      <button class="btn btn-primary" data-action="goto-wrong">去错题本</button>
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
    case 'reveal':
      revealAnswer();
      break;
    case 'reanswer':
      resetAnswer();
      renderQuiz();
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
    case 'goto-test':
      go('#test');
      break;
    case 'start-test':
      startTest();
      break;
    case 'test-pick':
      testPick(Number(el.dataset.index));
      break;
    case 'test-prev':
      testMove(-1);
      break;
    case 'test-next':
      testMove(1);
      break;
    case 'test-submit':
      submitTest(false);
      break;
    case 'test-sheet':
      state.showPicker = true;
      renderTest();
      break;
    case 'test-sheet-close':
      state.showPicker = false;
      renderTest();
      break;
    case 'test-jump':
      if (state.test) {
        state.showPicker = false;
        state.test.idx = Math.min(Math.max(0, Number(el.dataset.index)), state.test.list.length - 1);
        window.scrollTo(0, 0);
        renderTest();
      }
      break;
    case 'test-exit':
      exitTest();
      break;
    case 'goto-wrong':
      go('#wrong');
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
    case 'export-data':
      exportData();
      break;
    case 'import-data': {
      const input = document.getElementById('import-file');
      if (input) input.click();
      break;
    }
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

function exportData() {
  const data = store.exportAll();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  a.href = url;
  a.download = `口腔题库备份-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function importDataFile(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (err) {
    alert('备份文件不是有效的 JSON 文件');
    return;
  }
  if (!data || !Array.isArray(data.attempts)) {
    alert('这个文件不是口腔题库的备份文件');
    return;
  }
  const n = data.attempts.length;
  if (!confirm(`导入 ${n} 条做题记录？\n会覆盖当前浏览器里的做题记录。`)) return;
  if (!store.importAll(data)) {
    alert('备份文件里没有可用的做题记录');
    return;
  }
  alert('导入完成，做题记录已恢复。');
  renderStats();
}

function onViewChange(event) {
  const thresholdEl = event.target.closest('#wrong-threshold');
  if (thresholdEl) {
    store.setWrongThreshold(Number(thresholdEl.value));
    renderWrong(++renderSeq);
    return;
  }
  const fileEl = event.target.closest('#import-file');
  if (fileEl && fileEl.files && fileEl.files[0]) {
    importDataFile(fileEl.files[0]);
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

/** 请求浏览器不要把本站数据当作可随意回收的缓存（Chrome/Edge 等支持时生效）。 */
function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
  } catch (err) { /* 忽略 */ }
}

registerServiceWorker();
boot();
