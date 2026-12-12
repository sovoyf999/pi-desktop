(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var bridge = window.AndroidBridge || null;
  try {
    window.addEventListener('error', function (e) {
      try {
        localStorage.setItem('pi.lastError', JSON.stringify({
          m: e.message || '', s: e.filename || '', l: e.lineno || 0,
          c: e.colno || 0, stack: String((e.error && e.error.stack) || '').slice(0, 800)
        }));
      } catch (_) {}
    });
    window.addEventListener('unhandledrejection', function (e) {
      try {
        localStorage.setItem('pi.lastError', JSON.stringify({
          m: 'unhandledrejection: ' + ((e.reason && e.reason.message) || e.reason || ''),
          stack: String((e.reason && e.reason.stack) || '').slice(0, 800)
        }));
      } catch (_) {}
    });
  } catch (_) {}

  var S = {
    models: [],
    model: null,
    sessionFile: null,
    rpcRunning: false,
    ttyRunning: false,
    streaming: false,
    mode: 'chat',
    seq: 1,
    pending: Object.create(null),
    messages: [],
    current: null,
    toolCards: Object.create(null),
    bootNotice: null,
    stderr: [],
    term: null,
    fitAddon: null,
    termReady: false,
    renderQueued: false,
    authActive: false,
    authBuffer: '',
    authUrl: '',
    authProvider: '',
    authEnterpriseSent: false,
    filesPath: '',
    previewPath: '',
    stats: null,
    pendingProvider: null,
    images: [],
    tools: [],
    thinkingLevel: null,
    thinkingLevels: []
  };

  var OAUTH_PROVIDERS = [
    { id: 'anthropic', name: 'Anthropic', note: 'Anthropic 账号 / 订阅' },
    { id: 'openai', name: 'OpenAI', note: 'ChatGPT 账号' },
    { id: 'openai-codex', name: 'OpenAI Codex', note: '设备码登录' },
    { id: 'google-ai-ultra', name: 'Google AI Ultra', note: 'Google 账号' },
    { id: 'github-copilot', name: 'GitHub Copilot', note: 'GitHub 账号' }
  ];

  var KEY_PROVIDERS = [
    ['anthropic', 'Anthropic'], ['openai', 'OpenAI'], ['google', 'Google Gemini'],
    ['deepseek', 'DeepSeek'], ['openrouter', 'OpenRouter'], ['xai', 'xAI'],
    ['groq', 'Groq'], ['mistral', 'Mistral'], ['cerebras', 'Cerebras'],
    ['nvidia', 'NVIDIA'], ['together', 'Together'], ['fireworks', 'Fireworks'],
    ['minimax', 'MiniMax'], ['minimax-cn', 'MiniMax 中国'], ['zai', 'Z.AI'],
    ['moonshotai', 'Moonshot / Kimi'], ['moonshotai-cn', 'Moonshot 中国'],
    ['kimi-coding', 'Kimi For Coding'], ['qwen-token-plan', 'Qwen Token Plan'],
    ['qwen-token-plan-individual', 'Qwen Token Plan 个人'],
    ['xiaomi', 'Xiaomi MiMo'], ['opencode', 'OpenCode'], ['opencode-go', 'OpenCode Go'],
    ['huggingface', 'Hugging Face'], ['ant-ling', 'Ant Ling'], ['baseten', 'Baseten'],
    ['meta', 'Meta'], ['radius', 'Radius'], ['vercel-ai-gateway', 'Vercel AI Gateway'],
    ['cloudflare-workers-ai', 'Cloudflare Workers AI'],
    ['cloudflare-ai-gateway', 'Cloudflare AI Gateway'],
    ['typesafe', 'TypeSafe']
  ];

  var chat = $('chat');
  var chatScroll = $('chatScroll');
  var empty = $('empty');
  var input = $('input');
  var sendBtn = $('sendBtn');
  var statusDot = $('statusDot');
  var statusText = $('statusText');
  var statusLine = $('statusLine');
  var curveCanvas = $('curveLoader');
  var curveCtx = (curveCanvas && curveCanvas.getContext) ? curveCanvas.getContext('2d') : null;
  var curveRaf = 0, curveOn = false, curvePhase = 0, curveLast = 0, curveColor = '#0071e3';

  // ---------------- parallel chat slots ----------------
  // Every slot is an independent Pi RPC process on the Java side. Only the
  // active slot is visible; background slots keep streaming into their own
  // DOM container, and switching swaps the view state + which container shows.
  var SLOT_MAX = 4;
  var SLOT_COUNT_KEY = 'pi.slots.count';
  var slots = [];
  var activeSlot = 0;
  var renderSlot = 0;
  var parallelLimit = 1;
  var slotCount = 1;

  function newSlotState(i) {
    return {
      id: i,
      container: null,
      current: null,
      toolCards: Object.create(null),
      streaming: false,
      turnOpen: false,
      turnHadAssistant: false,
      sessionFile: null,
      stats: null,
      bootNotice: null,
      rpcRunning: false,
      model: null,
      thinkingLevel: null,
      promptWasStreaming: false,
      statusKind: '',
      statusText: '',
      turnState: 'idle',
      started: false
    };
  }
  for (var slotI = 0; slotI < SLOT_MAX; slotI++) slots.push(newSlotState(slotI));

  function clampSlot(i) {
    i = parseInt(i, 10);
    if (!(i >= 0)) i = 0;
    if (i >= SLOT_MAX) i = SLOT_MAX - 1;
    return i;
  }
  function isVisibleSlot() { return renderSlot === activeSlot; }

  // Copy the shared S view state into a slot record (or back out of it).
  function captureSlot(sl) {
    if (!sl) return;
    sl.current = S.current;
    sl.toolCards = S.toolCards;
    sl.streaming = S.streaming;
    sl.turnOpen = S.turnOpen;
    sl.turnHadAssistant = S.turnHadAssistant;
    sl.sessionFile = S.sessionFile;
    sl.stats = S.stats;
    sl.bootNotice = S.bootNotice;
    sl.rpcRunning = S.rpcRunning;
    sl.model = S.model;
    sl.thinkingLevel = S.thinkingLevel;
    sl.promptWasStreaming = S.promptWasStreaming;
  }
  function loadSlot(sl) {
    if (!sl) return;
    S.current = sl.current;
    S.toolCards = sl.toolCards;
    S.streaming = sl.streaming;
    S.turnOpen = sl.turnOpen;
    S.turnHadAssistant = sl.turnHadAssistant;
    S.sessionFile = sl.sessionFile;
    S.stats = sl.stats;
    S.bootNotice = sl.bootNotice;
    S.rpcRunning = sl.rpcRunning;
    S.model = sl.model;
    S.thinkingLevel = sl.thinkingLevel;
    S.promptWasStreaming = sl.promptWasStreaming;
    if (sl.container) chat = sl.container;
  }

  // Run fn with slot i's view state loaded. Background slots render into their
  // own container and never touch the visible slot's state.
  function withSlotContext(i, fn) {
    i = clampSlot(i);
    var switched = renderSlot !== i;
    if (switched) {
      captureSlot(slots[renderSlot]);
      loadSlot(slots[i]);
      renderSlot = i;
    }
    try {
      fn();
    } finally {
      captureSlot(slots[i]);
      if (i !== activeSlot) {
        loadSlot(slots[activeSlot]);
        renderSlot = activeSlot;
      }
    }
  }

  var SLOT_CSS = [
    '.pi-slot-bar{display:flex;flex:0 0 auto;min-height:34px;align-items:center;gap:6px;width:100%;max-width:820px;margin:0 auto;padding:4px 12px;box-sizing:border-box;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}',
    '.pi-slot-bar::-webkit-scrollbar{display:none}',
    '.pi-slot-chips{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0}',
    '.pi-slot-chip{-webkit-appearance:none;appearance:none;flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:999px;border:.5px solid rgba(127,127,127,.28);background:transparent;color:var(--fg2,#8a8f98);font-family:var(--sans,sans-serif);font-size:11.5px;line-height:1;white-space:nowrap;-webkit-tap-highlight-color:transparent}',
    '.pi-slot-chip .st{width:6px;height:6px;border-radius:50%;background:#8a8f98;flex:0 0 auto}',
    '.pi-slot-chip .stt{opacity:.72;font-size:10.5px}',
    '.pi-slot-chip.on{border-color:var(--accent,#0071e3);color:var(--accent,#0071e3)}',
    '.pi-slot-chip.on .st{background:var(--accent,#0071e3)}',
    '.pi-slot-chip.busy .st{background:var(--accent,#0071e3);animation:piSlotPulse 1.1s ease-in-out infinite}',
    '.pi-slot-chip.done .st{background:#3fb950}',
    '.pi-slot-chip.off{opacity:.55}',
    '.pi-slot-add{-webkit-appearance:none;appearance:none;flex:0 0 auto;width:26px;height:26px;border-radius:50%;border:.5px dashed rgba(127,127,127,.42);background:transparent;color:var(--fg2,#8a8f98);font-size:16px;line-height:1;display:inline-flex;align-items:center;justify-content:center;-webkit-tap-highlight-color:transparent}',
    '.slot-chat{display:flex;flex-direction:column;gap:18px;width:100%}',
    'body.compact .slot-chat{gap:11px}',
    '@keyframes piSlotPulse{0%,100%{opacity:1}50%{opacity:.3}}'
  ].join('\n');

  function buildSlotBar() {
    if ($('piSlotBar')) return;
    var style = document.createElement('style');
    style.id = 'piSlotStyle';
    style.textContent = SLOT_CSS;
    (document.head || document.documentElement).appendChild(style);
    var bar = document.createElement('div');
    bar.id = 'piSlotBar';
    bar.className = 'pi-slot-bar hidden';
    var chips = document.createElement('div');
    chips.id = 'piSlotChips';
    chips.className = 'pi-slot-chips';
    var add = document.createElement('button');
    add.id = 'piSlotAdd';
    add.type = 'button';
    add.className = 'pi-slot-add';
    add.textContent = '+';
    add.title = '新建并行会话';
    add.addEventListener('click', function () { createSlot(); });
    bar.appendChild(chips);
    bar.appendChild(add);
    var top = $('topbar');
    if (top && top.parentNode) top.parentNode.insertBefore(bar, top.nextSibling);
    else (document.body || document.documentElement).appendChild(bar);
  }

  function slotStateText(sl) {
    if (sl.streaming || sl.turnState === 'busy') return '思考中';
    if (sl.turnState === 'done') return '完成';
    if (sl.rpcRunning) return '空闲';
    if (sl.started) return '连接中';
    return '未启动';
  }

  function renderSlotChips() {
    var bar = $('piSlotBar');
    var box = $('piSlotChips');
    if (!bar || !box) return;
    var visible = Math.min(slotCount, parallelLimit);
    if (parallelLimit <= 1 || visible <= 1) bar.classList.add('hidden');
    else bar.classList.remove('hidden');
    box.innerHTML = '';
    for (var i = 0; i < visible; i++) {
      var sl = slots[i];
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'pi-slot-chip' + (i === activeSlot ? ' on' : '') +
        (sl.streaming || sl.turnState === 'busy' ? ' busy' : '') +
        (sl.turnState === 'done' ? ' done' : '') +
        (!sl.rpcRunning && !sl.started ? ' off' : '');
      var dot = document.createElement('span');
      dot.className = 'st';
      var name = document.createElement('span');
      name.textContent = '会话 ' + (i + 1);
      var st = document.createElement('span');
      st.className = 'stt';
      st.textContent = slotStateText(sl);
      b.appendChild(dot);
      b.appendChild(name);
      b.appendChild(st);
      b.title = sl.sessionFile ? String(sl.sessionFile).split('/').pop() : ('并行会话 ' + (i + 1));
      b.addEventListener('click', (function (idx) { return function () { switchSlot(idx); }; })(i));
      box.appendChild(b);
    }
    var add = $('piSlotAdd');
    if (add) add.classList.toggle('hidden', slotCount >= parallelLimit);
  }

  function initSlots() {
    var root = $('chat');
    if (!root) return;
    for (var i = 0; i < SLOT_MAX; i++) {
      if (slots[i].container) continue;
      var d = document.createElement('div');
      d.className = 'slot-chat' + (i === 0 ? '' : ' hidden');
      d.setAttribute('data-slot', String(i));
      root.appendChild(d);
      slots[i].container = d;
    }
    chat = slots[0].container;
    renderSlot = 0;
    activeSlot = 0;
    try {
      if (bridge && bridge.getParallelSlots) parallelLimit = parseInt(bridge.getParallelSlots(), 10) || 1;
      else if (window.piSettingsBridge && window.piSettingsBridge.getSettings) {
        parallelLimit = parseInt((window.piSettingsBridge.getSettings() || {}).parallel_slots || 1, 10) || 1;
      }
    } catch (e) { parallelLimit = 1; }
    if (parallelLimit < 1) parallelLimit = 1;
    if (parallelLimit > SLOT_MAX) parallelLimit = SLOT_MAX;
    try { slotCount = parseInt(localStorage.getItem(SLOT_COUNT_KEY) || '1', 10) || 1; } catch (e) { slotCount = 1; }
    if (slotCount < 1) slotCount = 1;
    if (slotCount > SLOT_MAX) slotCount = SLOT_MAX;
    if (slotCount > parallelLimit) slotCount = parallelLimit;
    buildSlotBar();
    renderSlotChips();
  }

  function ensureSlotStarted(i) {
    i = clampSlot(i);
    var sl = slots[i];
    if (sl.rpcRunning || sl.started) return;
    sl.started = true;
    sl.turnState = 'starting';
    renderSlotChips();
    if (!bridge) return;
    if (bridge.startRpcSlot) bridge.startRpcSlot(i);
    else if (i === 0 && bridge.startRpc) bridge.startRpc();
  }

  function switchSlot(i) {
    i = clampSlot(i);
    if (i >= Math.min(slotCount, parallelLimit)) return;
    if (i === activeSlot) {
      if (!slots[i].rpcRunning) ensureSlotStarted(i);
      return;
    }
    if (S.extUi) {
      try { respondExt({ cancelled: true }); } catch (e) {}
      try { closeExtUi(); } catch (e) {}
    }
    try { if (input && input.value) saveDraft(); } catch (e) {}
    try { clearTimeout(draftTimer); } catch (e) {}
    captureSlot(slots[activeSlot]);
    activeSlot = i;
    loadSlot(slots[i]);
    renderSlot = i;
    if (input) { input.value = ''; autoGrow(); }
    for (var k = 0; k < SLOT_MAX; k++) {
      if (slots[k].container) slots[k].container.classList.toggle('hidden', k !== i);
    }
    if (slots[i].turnState === 'done') slots[i].turnState = 'idle';
    setSendStop(!!slots[i].streaming);
    if (slots[i].statusText || slots[i].statusKind) setStatus(slots[i].statusKind, slots[i].statusText);
    else setStatus(slots[i].rpcRunning ? 'live' : 'busy', slots[i].rpcRunning ? '就绪' : '正在启动…');
    renderStats();
    renderThinking();
    if (slots[i].model) setModel(slots[i].model);
    else updateModelUI();
    if (!input.value) loadDraft();
    var hasMsg = !!(slots[i].container && slots[i].container.querySelector('.msg, .login-card, .notice'));
    setEmptyVisible(!hasMsg);
    resetScrollAnchor();
    scrollBottom(true);
    renderSlotChips();
    if (!slots[i].rpcRunning) ensureSlotStarted(i);
    else {
      sendCmdTo(i, 'get_state', {}, null);
      sendCmdTo(i, 'get_session_stats', {}, null);
    }
  }

  function createSlot() {
    var visible = Math.min(slotCount, parallelLimit);
    if (parallelLimit <= 1) { toast('先在设置里把并行会话数调到 2 以上'); return; }
    if (visible >= parallelLimit) { toast('并行会话已满（' + parallelLimit + ' 个）'); return; }
    slotCount = visible + 1;
    try { localStorage.setItem(SLOT_COUNT_KEY, String(slotCount)); } catch (e) {}
    switchSlot(slotCount - 1);
    renderSlotChips();
  }

  function applyParallelLimit(n) {
    n = parseInt(n, 10) || 1;
    if (n < 1) n = 1;
    if (n > SLOT_MAX) n = SLOT_MAX;
    for (var bi2 = n; bi2 < SLOT_MAX; bi2++) {
      if (slots[bi2].streaming) {
        toast('会话 ' + (bi2 + 1) + ' 还在跑，先停止再减少并行数');
        return parallelLimit;
      }
    }
    try {
      if (bridge && bridge.setParallelSlots) n = parseInt(bridge.setParallelSlots(n), 10) || n;
      else if (bridge && bridge.setPiPref) bridge.setPiPref('parallel_slots', String(n));
    } catch (e) {}
    parallelLimit = n;
    if (activeSlot >= n) switchSlot(0);
    for (var i = n; i < SLOT_MAX; i++) {
      if (slots[i].started || slots[i].rpcRunning) {
        try { if (bridge && bridge.stopRpcSlot) bridge.stopRpcSlot(i); } catch (e) {}
        slots[i].started = false;
        slots[i].rpcRunning = false;
        slots[i].streaming = false;
        slots[i].turnState = 'idle';
      }
    }
    renderSlotChips();
    return n;
  }
  function getParallelLimit() { return parallelLimit; }

  function curveReduced() {
    try { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }
  function curveDraw(phase) {
    if (!curveCtx || !curveCanvas) return;
    var w = curveCanvas.width || 36, h = curveCanvas.height || 36, c = w / 2;
    curveCtx.clearRect(0, 0, w, h);
    curveCtx.lineCap = 'round';
    curveCtx.lineJoin = 'round';
    curveCtx.fillStyle = curveColor;
    for (var i = 0; i < 58; i++) {
      var t = phase - i * 0.034;
      var r = 8.2 * (0.72 + 0.28 * Math.sin(t * 0.9)) * Math.cos(5 * t);
      var x = c + Math.cos(t) * r * 1.55;
      var y = c + Math.sin(t) * r * 1.55;
      var a = Math.pow(1 - i / 58, 1.65) * 0.88;
      curveCtx.globalAlpha = a;
      curveCtx.beginPath();
      curveCtx.arc(x, y, i < 3 ? 1.9 : 1.15, 0, Math.PI * 2);
      curveCtx.fill();
    }
    curveCtx.globalAlpha = 1;
    var headT = phase;
    var headR = 8.2 * (0.72 + 0.28 * Math.sin(headT * 0.9)) * Math.cos(5 * headT);
    var hx = c + Math.cos(headT) * headR * 1.55;
    var hy = c + Math.sin(headT) * headR * 1.55;
    curveCtx.shadowColor = curveColor;
    curveCtx.shadowBlur = 5;
    curveCtx.beginPath();
    curveCtx.arc(hx, hy, 2.1, 0, Math.PI * 2);
    curveCtx.fill();
    curveCtx.shadowBlur = 0;
  }
  function curveStart() {
    if (!curveCanvas || !curveCtx) return;
    if (curveOn) return;
    try { curveColor = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#0071e3'; } catch (e) {}
    curveCanvas.classList.add('on');
    if (curveReduced()) { curveDraw(1.2); return; }
    curveOn = true;
    curveLast = (window.performance && performance.now) ? performance.now() : Date.now();
    function frame(now) {
      if (!curveOn) return;
      var dt = Math.min(64, now - curveLast);
      curveLast = now;
      curvePhase += dt / 1200 * Math.PI * 2;
      curveDraw(curvePhase);
      curveRaf = requestAnimationFrame(frame);
    }
    curveRaf = requestAnimationFrame(frame);
  }
  function curveStop() {
    curveOn = false;
    if (curveRaf) { try { cancelAnimationFrame(curveRaf); } catch (e) {} curveRaf = 0; }
    if (curveCanvas) curveCanvas.classList.remove('on');
  }
  var modelName = $('modelName');
  var modelBtn = $('modelBtn');
  var termPage = $('termPage');
  var toastEl = $('toast');

  // ---------------- basics ----------------
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function b64decodeUtf8(b64) {
    var bin = atob(b64);
    var u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(u);
  }

  function b64encodeUtf8(str) {
    var u = new TextEncoder().encode(str);
    var bin = '';
    for (var i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
    return btoa(bin);
  }

  function md(text) {
    try {
      return DOMPurify.sanitize(marked.parse(String(text || '')));
    } catch (e) {
      return esc(text).replace(/\n/g, '<br>');
    }
  }

  function decorateCodeBlocks(root) {
    if (!root || !root.querySelectorAll) return;
    Array.prototype.forEach.call(root.querySelectorAll('pre'), function (pre) {
      if (pre.closest && pre.closest('.code-shell')) return;
      if (pre.querySelector('.code-copy')) return;
      var codeEl = pre.querySelector('code');
      var langName = 'code';
      try {
        var cm = (codeEl && codeEl.className ? String(codeEl.className) : '').match(/language-([\w+-]+)/);
        if (cm) langName = cm[1];
      } catch (e) {}
      var shell = document.createElement('div');
      shell.className = 'code-shell';
      var head = document.createElement('div');
      head.className = 'code-head';
      var lang = document.createElement('span');
      lang.className = 'code-lang';
      lang.textContent = langName;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'code-copy';
      btn.textContent = '复制';
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var clone = pre.cloneNode(true);
        var b = clone.querySelector('.code-copy');
        if (b) b.parentNode.removeChild(b);
        var code = clone.querySelector('code');
        var text = code ? code.textContent : clone.textContent;
        try {
          if (bridge && bridge.copyText) bridge.copyText(text || '');
          btn.classList.add('copied');
          btn.textContent = '已复制';
          clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(function () { btn.classList.remove('copied'); btn.textContent = '复制'; }, 1200);
          toast('代码已复制');
        } catch (e) { toast('复制失败'); }
      });
      head.appendChild(lang);
      head.appendChild(btn);
      var parent = pre.parentNode;
      if (!parent) return;
      parent.insertBefore(shell, pre);
      shell.appendChild(head);
      shell.appendChild(pre);
    });
    // 表格：包一层 .table-shell 并加“复制”按钮（输出 TSV）
    // 历史消息是先在离屏节点上渲染再插入 #chat 的，所以 .text 根也算聊天内容
    var chatRoot = !!(root.closest && root.closest('#chat')) ||
      !!(root.classList && root.classList.contains('text'));
    if (!chatRoot) return;
    Array.prototype.forEach.call(root.querySelectorAll('table'), function (table) {
      if (table.closest && table.closest('.table-shell')) return;
      if (table.querySelector('.table-copy')) return;
      var shell = document.createElement('div');
      shell.className = 'table-shell';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'table-copy';
      btn.textContent = '复制';
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var rows = [];
        Array.prototype.forEach.call(table.querySelectorAll('tr'), function (tr) {
          var cells = [];
          Array.prototype.forEach.call(tr.children, function (cell) {
            if (!cell || (cell.tagName !== 'TD' && cell.tagName !== 'TH')) return;
            cells.push(String(cell.textContent || '').replace(/\s+/g, ' ').trim());
          });
          if (cells.length) rows.push(cells.join('\t'));
        });
        var tsv = rows.join('\n');
        try {
          if (bridge && bridge.copyText) bridge.copyText(tsv);
          btn.classList.add('copied');
          btn.textContent = '已复制';
          clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(function () { btn.classList.remove('copied'); btn.textContent = '复制'; }, 1200);
          toast('表格已复制');
        } catch (e) { toast('复制失败'); }
      });
      var parent = table.parentNode;
      if (!parent) return;
      parent.insertBefore(shell, table);
      shell.appendChild(btn);
      shell.appendChild(table);
    });
  }

  var toastTimer = 0, toastOutTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden', 'out');
    clearTimeout(toastTimer);
    clearTimeout(toastOutTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('out');
      toastOutTimer = setTimeout(function () { toastEl.classList.add('hidden'); }, 170);
    }, 2200);
  }

  function setStatus(kind, text) {
    if (!isVisibleSlot()) {
      var sl = slots[renderSlot];
      sl.statusKind = kind || '';
      sl.statusText = text || '';
      return;
    }
    statusDot.className = kind || '';
    statusText.textContent = text || '';
    if (statusLine) statusLine.classList.toggle('busy', kind === 'busy');
    if (kind === 'busy') curveStart(); else curveStop();
  }

  function setEmptyVisible(show) {
    if (!isVisibleSlot()) return;
    if (show) empty.classList.remove('hidden');
    else empty.classList.add('hidden');
  }

  function updateSendBtn() {
    if (!sendBtn || !isVisibleSlot()) return;
    sendBtn.disabled = !S.streaming && !String((input && input.value) || '').trim();
  }
  function setSendStop(stop) {
    var was = S.streaming;
    S.streaming = !!stop;
    if (!isVisibleSlot()) return;
    sendBtn.innerHTML = icon(stop ? 'stop' : 'arrow-up');
    sendBtn.classList.toggle('stop', !!stop);
    updateSendBtn();
    if (was !== !!stop) {
      sendBtn.classList.remove('pop');
      void sendBtn.offsetWidth;
      sendBtn.classList.add('pop');
    }
  }

  function nearBottom() {
    // Keep this small: a large threshold makes streaming output yank the chat
    // back down while the user is trying to read the last screen, which reads
    // as the view "bobbing". The composer overlay is handled by padding, not
    // by an aggressive follow window.
    return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 80;
  }

  var scrollRafId = 0;
  var scrollHeightSeen = 0;
  function resetScrollAnchor() { scrollHeightSeen = 0; }

  function scrollBottom(force) {
    // 后台会话的流式输出不能把当前可见会话滚走
    if (!isVisibleSlot()) return;
    // 每帧最多排一次滚动，流式输出时 delta 再多也只滚一帧
    if (scrollRafId) return;
    if (!force && !nearBottom()) return;
    scrollRafId = requestAnimationFrame(function () {
      scrollRafId = 0;
      var h = chatScroll.scrollHeight;
      // Markdown 流式重绘会短暂缩短内容；跟着缩短往上跳正是“上下鬼畜”的来源。
      if (!force && h < scrollHeightSeen - 1) return;
      scrollHeightSeen = h;
      chatScroll.scrollTop = h;
    });
  }

  function contentText(c) {
    if (typeof c === 'string') return c;
    if (!Array.isArray(c)) return '';
    return c.filter(function (b) { return b && b.type === 'text'; })
      .map(function (b) { return b.text || ''; }).join('\n');
  }

  function pretty(v) {
    try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); }
  }

  // ---------------- artifacts (files this task produced) ----------------
  function artifactKey() { return 'pi.artifacts.' + (S.sessionFile || 'current'); }
  function recordArtifact(p) {
    try {
      if (!p) return;
      var k = artifactKey();
      var arr = JSON.parse(localStorage.getItem(k) || '[]');
      if (!Array.isArray(arr)) arr = [];
      if (arr.indexOf(p) < 0) {
        arr.unshift(p);
        if (arr.length > 200) arr.pop();
        localStorage.setItem(k, JSON.stringify(arr));
      }
      if (!document.getElementById('artifactSheet').classList.contains('hidden')) renderArtifacts();
    } catch (e) {}
  }
  function renderArtifacts() {
    var box = $('artifactList');
    if (!box) return;
    var arr = [];
    try { arr = JSON.parse(localStorage.getItem(artifactKey()) || '[]'); } catch (e) {}
    box.innerHTML = '';
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'dw-empty';
      d.textContent = '这一轮还没有产出文件';
      box.appendChild(d);
      return;
    }
    arr.forEach(function (p) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'artifact-item';
      var ico = document.createElement('span');
      ico.className = 'artifact-ico';
      ico.innerHTML = '<svg class="icon"><use href="#i-file"></use></svg>';
      var txt = document.createElement('span');
      txt.className = 'artifact-txt';
      var nm = document.createElement('b');
      nm.textContent = String(p).split('/').pop() || p;
      var sub = document.createElement('small');
      sub.textContent = String(p);
      txt.appendChild(nm); txt.appendChild(sub);
      var ch = document.createElement('span');
      ch.className = 'dw-item-chev';
      ch.textContent = '\u203A';
      b.appendChild(ico); b.appendChild(txt); b.appendChild(ch);
      b.addEventListener('click', function () {
        closeArtifacts();
        openFiles();
        setTimeout(function () { openPreview(p); }, 90);
      });
      box.appendChild(b);
    });
  }
  function openArtifacts() {
    closeDrawer();
    renderArtifacts();
    showSheetLayer($('artifactSheet'), $('artifactScrim'));
  }
  function closeArtifacts() {
    hideSheetLayer($('artifactSheet'), $('artifactScrim'));
  }

  // ---------------- rpc commands ----------------
  function rpcSendTo(slot, obj) {
    try {
      if (bridge && bridge.rpcSendTo) bridge.rpcSendTo(slot, JSON.stringify(obj));
      else if (slot === 0 && bridge && bridge.rpcSend) bridge.rpcSend(JSON.stringify(obj));
    } catch (e) {}
  }

  function sendCmdTo(slot, type, extra, cb) {
    slot = clampSlot(slot);
    var sl = slots[slot];
    var ready = sl && (slot === renderSlot ? S.rpcRunning : sl.rpcRunning);
    if (!bridge || !sl || !ready) {
      if (cb) cb({ success: false, error: 'not connected' });
      return null;
    }
    var id = 'r' + (S.seq++);
    var obj = { id: id, type: type };
    if (extra) for (var k in extra) obj[k] = extra[k];
    if (cb) S.pending[id] = cb;
    rpcSendTo(slot, obj);
    return id;
  }

  // Commands default to the slot currently being rendered, which is the
  // visible slot unless we are replaying a background slot's event.
  function parseTokenNum(v) {
    if (typeof v === 'number') return v | 0;
    var s2 = String(v == null ? '' : v).trim().toLowerCase().replace(/,/g, '');
    var m2 = /^([0-9]*\.?[0-9]+)\s*([kmw]?)$/.exec(s2);
    if (!m2) return parseInt(s2, 10) || 0;
    var n = parseFloat(m2[1]);
    if (m2[2] === 'k') n *= 1000;
    else if (m2[2] === 'm') n *= 1000000;
    else if (m2[2] === 'w') n *= 10000;
    return Math.round(n);
  }

  function sendCmd(type, extra, cb) {
    return sendCmdTo(renderSlot, type, extra, cb);
  }

  function startRpc() {
    if (!bridge) {
      setStatus('err', '未连接 Android 运行时');
      return;
    }
    ensureSlotStarted(activeSlot);
    setStatus('busy', '正在启动 Pi…');
  }

  function restartRpc() {
    if (!bridge) {
      setStatus('err', '未连接 Android 运行时');
      return;
    }
    for (var ri = 0; ri < SLOT_MAX; ri++) {
      if (slots[ri].streaming) {
        toast('会话 ' + (ri + 1) + ' 还在跑，先停止再重启');
        return;
      }
    }
    S.rpcRunning = false;
    slots[activeSlot].started = false;
    slots[activeSlot].rpcRunning = false;
    setStatus('busy', '正在启动 Pi…');
    var target = activeSlot;
    if (bridge.restartRpc) bridge.restartRpc();
    else bridge.startRpc();
    setTimeout(function () {
      if (!slots[target].rpcRunning && !slots[target].started) ensureSlotStarted(target);
    }, 1500);
  }

  function reload() {
    sendCmd('get_state');
    sendCmd('get_available_models');
    sendCmd('get_messages');
    sendCmd('get_session_stats');
  }

  // ---------------- rendering: messages ----------------
  function addNotice(text) {
    var el = document.createElement('div');
    el.className = 'notice';
    el.textContent = text;
    chat.appendChild(el);
    scrollBottom();
    return el;
  }

  function addBootNotice(text) {
    if (!S.bootNotice) {
      S.bootNotice = document.createElement('div');
      S.bootNotice.className = 'notice';
      chat.appendChild(S.bootNotice);
    }
    S.bootNotice.textContent = text;
    setEmptyVisible(false);
    scrollBottom();
  }

  function clearBootNotice() {
    if (S.bootNotice) {
      S.bootNotice.remove();
      S.bootNotice = null;
    }
  }

  var bookmarkCache = null;
  function invalidateBookmarks() { bookmarkCache = null; }
  function getBookmarks() {
    if (bookmarkCache) return bookmarkCache;
    try { bookmarkCache = JSON.parse(bridge.listBookmarks() || '[]') || []; } catch (e) { bookmarkCache = []; }
    return bookmarkCache;
  }
  function findBookmark(role, text, session) {
    var arr = getBookmarks();
    for (var i = 0; i < arr.length; i++) {
      var b = arr[i] || {};
      if (b.role === role && b.text === text && (b.session || '') === (session || '')) return b;
    }
    return null;
  }

  function addMsgActions(el, role, getText) {
    if (!el || el.querySelector('.msg-actions')) return;
    var bar = document.createElement('div');
    bar.className = 'msg-actions';

    function act(name, label, handler) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'msg-act';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.innerHTML = icon(name);
      b.addEventListener('click', handler);
      return b;
    }

    var copy = act('copy', '复制', function () {
      var t = getText();
      try {
        if (bridge && bridge.copyText) bridge.copyText(t);
        copy.classList.add('copied');
        clearTimeout(copy._copyTimer);
        copy._copyTimer = setTimeout(function () { copy.classList.remove('copied'); }, 900);
        toast('已复制');
      } catch (e) { toast('复制失败'); }
    });

    var bm = act('bookmark', '收藏', function () {
      var t = getText();
      if (!t) return;
      var session = S.sessionFile || '';
      var existing = findBookmark(role, t, session);
      if (existing) {
        var d = {};
        try { d = JSON.parse(bridge.deleteBookmark(existing.id) || '{}'); } catch (e) {}
        if (d.ok) { bm.classList.remove('saved'); invalidateBookmarks(); toast('已移出收藏'); }
        else toast(d.error || '移出收藏失败');
        return;
      }
      var r = {};
      try { r = JSON.parse(bridge.addBookmark(role, t, session) || '{}'); } catch (e) {}
      if (r.ok) {
        bm.classList.add('saved');
        invalidateBookmarks();
        toast(r.duplicate ? '已经加过收藏了' : '已加入收藏');
      } else toast(r.error || '保存收藏失败');
    });
    var initialText = '';
    try { initialText = getText() || ''; } catch (e) {}
    if (initialText && findBookmark(role, initialText, S.sessionFile || '')) bm.classList.add('saved');

    var regen = null, opinion = null;
    if (role === 'assistant') {
      regen = act('refresh', '重新生成', function () {
        if (S.streaming) return;
        var node = el.previousElementSibling;
        while (node && !(node.classList && node.classList.contains('user'))) node = node.previousElementSibling;
        var bubble = node ? node.querySelector('.bubble-text') : null;
        var text = bubble ? String(bubble.textContent || '').trim() : '';
        if (!text) { toast('找不到上一条提问'); return; }
        input.value = text;
        autoGrow();
        updateSendBtn();
        submit();
      });
      opinion = act('plus', '追加意见', function () {
        input.value = '关于这条回答：';
        autoGrow();
        updateSendBtn();
        try { input.focus(); } catch (e) {}
        try {
          var n = input.value.length;
          input.setSelectionRange(n, n);
        } catch (e) {}
      });
    }

    bar.appendChild(copy);
    if (regen) bar.appendChild(regen);
    if (opinion) bar.appendChild(opinion);
    bar.appendChild(bm);
    el.appendChild(bar);
  }

  function icon(name, cls) {
    return '<svg class="icon' + (cls ? ' ' + cls : '') + '"><use href="#i-' + name + '"></use></svg>';
  }

  function addUser(text, images) {
    var el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = '<div class="bubble"><div class="bubble-text"></div><div class="bubble-imgs"></div></div>';
    el.querySelector('.bubble-text').textContent = text;
    var imgs = el.querySelector('.bubble-imgs');
    (images || []).forEach(function (im) {
      var img = document.createElement('img');
      img.className = 'bubble-img';
      img.src = 'data:' + (im.mimeType || 'image/jpeg') + ';base64,' + im.data;
      img.alt = im.name || '图片';
      imgs.appendChild(img);
    });
    if (!images || !images.length) imgs.remove();
    addMsgActions(el, 'user', function () { return text; });
    chat.appendChild(el);
    setEmptyVisible(false);
    scrollBottom(true);
    return el;
  }

  function addLoginCard() {
    if (chat.querySelector('.login-card')) return;
    var el = document.createElement('div');
    el.className = 'login-card';
    el.innerHTML =
      '<div class="lc-title">还没有可用模型</div>' +
      '<div class="lc-sub">可以直接用账号登录，或粘贴一个 API Key。整个过程都在应用内，不需要输入命令。</div>' +
      '<div class="card-cta"><button id="loginGo">账号登录</button><button id="loginRefresh">用 API Key</button><button id="loginCustom">自定义接口</button></div>';
    chat.appendChild(el);
    setEmptyVisible(false);
    el.querySelector('#loginGo').addEventListener('click', function () { openLogin('oauth'); });
    el.querySelector('#loginRefresh').addEventListener('click', function () { openLogin('key'); });
    el.querySelector('#loginCustom').addEventListener('click', function () { openLogin('custom'); });
    scrollBottom(true);
  }

  function removeLoginCard() {
    var el = chat.querySelector('.login-card');
    if (el) el.remove();
    if (!chat.querySelector('.msg')) setEmptyVisible(true);
  }

  function toolSummaryArg(name, args) {
    if (!args) return '';
    if (args.command) return String(args.command);
    if (args.path) return String(args.path);
    if (args.file_path) return String(args.file_path);
    if (args.query) return String(args.query);
    if (args.pattern) return String(args.pattern);
    if (args.url) return String(args.url);
    return '';
  }

  function ensureToolCard(id, name, args, parent) {
    var card = S.toolCards[id];
    if (card) return card;
    var el = document.createElement('details');
    el.className = 'tool';
    el.innerHTML =
      '<summary><span class="tool-name"></span><span class="tool-arg"></span><span class="tool-state">运行中</span><button type="button" class="tool-copy">复制</button></summary>' +
      '<div class="tool-body"><div class="label">参数</div><pre class="tool-args"></pre><div class="label">输出</div><pre class="tool-out"></pre></div>';
    el.querySelector('.tool-name').textContent = name || 'tool';
    el.querySelector('.tool-arg').textContent = toolSummaryArg(name, args);
    el.querySelector('.tool-args').textContent = pretty(args || {});
    (parent || chat).appendChild(el);
    card = {
      el: el,
      argsEl: el.querySelector('.tool-args'),
      outEl: el.querySelector('.tool-out'),
      stateEl: el.querySelector('.tool-state'),
      argEl: el.querySelector('.tool-arg'),
      nameEl: el.querySelector('.tool-name'),
      fullText: ''
    };
    el.querySelector('.tool-copy').addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var text = card.fullText || card.outEl.textContent || '';
      try { if (bridge && bridge.copyText) bridge.copyText(text); toast('完整输出已复制'); }
      catch (e) { toast('复制失败'); }
    });
    S.toolCards[id] = card;
    return card;
  }

  function toolResultText(result) {
    if (!result) return '';
    if (typeof result === 'string') return result;
    if (Array.isArray(result)) return result.map(toolResultText).join('\n');
    if (result.content) return toolResultText(result.content);
    if (result.type === 'text') return result.text || '';
    if (result.text) return result.text;
    return pretty(result);
  }

  function updateToolCard(id, name, args, result, isError, stateText) {
    try {
      var nm = String(name || '').toLowerCase();
      if (/write|edit|patch|create|apply|move|copy/.test(nm)) {
        var p2 = '';
        if (typeof args === 'string') p2 = args;
        else if (args) p2 = args.path || args.file || args.filePath || args.file_path || args.target || '';
        if (p2 && String(p2).indexOf('/') === 0) recordArtifact(String(p2));
      }
    } catch (e) {}
    var card = ensureToolCard(id, name, args, null);
    if (args) {
      card.argsEl.textContent = pretty(args);
      card.argEl.textContent = toolSummaryArg(name, args);
    }
    if (result !== undefined && result !== null) {
      card.fullText = toolResultText(result);
      card.outEl.textContent = card.fullText.slice(0, 20000);
    }
    if (stateText) {
      card.stateEl.textContent = stateText;
    }
    if (isError === true) {
      card.stateEl.textContent = '出错';
      card.stateEl.className = 'tool-state err';
    } else if (isError === false) {
      card.stateEl.textContent = '完成';
      card.stateEl.className = 'tool-state ok';
    }
    scrollBottom();
    return card;
  }

  function openToolResult(id) {
    var card = S.toolCards[id];
    if (card) card.el.open = true;
  }

  function renderContentBlocks(blocks, parent, toolResults) {
    var textEls = {};
    (blocks || []).forEach(function (block, idx) {
      if (!block) return;
      if (block.type === 'text') {
        var t = document.createElement('div');
        t.className = 'text';
        t.innerHTML = md(block.text || '');
        decorateCodeBlocks(t);
        parent.appendChild(t);
        textEls[idx] = t;
      } else if (block.type === 'thinking') {
        if (!block.thinking || !String(block.thinking).trim()) return;
        var det = document.createElement('details');
        det.className = 'thinking';
        det.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
        det.querySelector('.think-body').textContent = block.thinking || '';
        det.open = false;
        parent.appendChild(det);
      } else if (block.type === 'toolCall') {
        var res = toolResults && toolResults[block.id];
        var card = ensureToolCard(block.id, block.name, block.arguments, parent);
        if (res) {
          card.fullText = toolResultText(res.content);
          card.outEl.textContent = card.fullText.slice(0, 20000);
          card.stateEl.textContent = res.isError ? '出错' : '完成';
          card.stateEl.className = 'tool-state ' + (res.isError ? 'err' : 'ok');
        }
      }
    });
    return textEls;
  }

  function renderAssistantMessage(msg, toolResults) {
    var el = document.createElement('div');
    el.className = 'msg bot';
    el.innerHTML = '<div class="who"><span class="dot"></span>Pi</div><div class="body"></div>';
    var body = el.querySelector('.body');
    renderContentBlocks(msg.content, body, toolResults);
    if (msg.stopReason === 'error' && msg.errorMessage) {
      var er = document.createElement('div');
      er.className = 'card-error';
      er.textContent = msg.errorMessage;
      body.appendChild(er);
    }
    addMsgActions(el, 'assistant', function () {
      return (msg.content || []).filter(function (b) { return b && b.type === 'text'; }).map(function (b) { return b.text || ''; }).join('\n');
    });
    chat.appendChild(el);
    setEmptyVisible(false);
    return el;
  }

  function renderHistory(messages) {
    chat.innerHTML = '';
    S.toolCards = Object.create(null);
    S.current = null;
    S.bootNotice = null;
    var toolResults = Object.create(null);
    (messages || []).forEach(function (m) {
      if (m && m.role === 'toolResult' && m.toolCallId) toolResults[m.toolCallId] = m;
    });
    var shown = 0;
    (messages || []).forEach(function (m) {
      if (!m || !m.role) return;
      if (m.role === 'system') return;
      if (m.role === 'toolResult') return;
      if (m.role === 'user') {
        var txt = contentText(m.content);
        if (txt) { addUser(txt); shown++; }
      } else if (m.role === 'assistant') {
        renderAssistantMessage(m, toolResults);
        shown++;
      } else if (m.role === 'bashExecution') {
        var card = updateToolCard('bash-' + (m.timestamp || shown), 'bash', { command: m.command }, m.output, m.exitCode !== 0, m.exitCode === 0 ? '完成' : ('退出 ' + m.exitCode));
        shown++;
      } else if (m.role === 'compactionSummary') {
        addNotice('上下文已压缩（' + (m.tokensBefore || 0) + ' tokens）');
      } else if (m.role === 'branchSummary') {
        addNotice('分支摘要：' + (m.summary || '').slice(0, 200));
      } else if (m.role === 'custom' && m.display) {
        var txt2 = contentText(m.content);
        if (txt2) { addNotice(txt2); shown++; }
      }
    });
    if (shown > 0) {
      setEmptyVisible(false);
    } else if (!chat.querySelector('.login-card')) {
      setEmptyVisible(true);
    }
    if (S.models.length === 0) addLoginCard();
    resetScrollAnchor();
    scrollBottom(true);
  }

  // ---------------- streaming assistant ----------------
  function startAssistant() {
    var prev = chat.lastElementChild;
    if (prev && prev.classList && prev.classList.contains('bot') && prev._view) {
      // one task = one card: reuse the previous assistant card across tool loops
      var v = prev._view;
      var acts = prev.querySelector('.msg-actions');
      if (acts && acts.parentNode) acts.parentNode.removeChild(acts);
      v.blocks = {};
      v.textEls = {};
      v.thinkEls = {};
      v.toolEls = {};
      v.el.classList.add('streaming');
      S.current = v;
      scrollBottom();
      return v;
    }
    var el = document.createElement('div');
    el.className = 'msg bot streaming';
    el.innerHTML = '<div class="who"><span class="dot"></span>Pi</div><div class="body"></div>';
    chat.appendChild(el);
    setEmptyVisible(false);
    var view = {
      el: el,
      body: el.querySelector('.body'),
      blocks: {},
      textEls: {},
      thinkEls: {},
      toolEls: {}
    };
    el._view = view;
    S.current = view;
    scrollBottom();
    return view;
  }

  function ensureCurrent() {
    return S.current || startAssistant();
  }

  function queueTextRender(view, idx, text) {
    var block = view.blocks[idx];
    if (!block) {
      block = view.blocks[idx] = { type: 'text', text: '' };
      var textEl = document.createElement('div');
      textEl.className = 'text';
      view.body.appendChild(textEl);
      view.textEls[idx] = textEl;
    }
    block.text = text;
    var el = view.textEls[idx];
    if (!el) return;
    // 只重绘本帧真正变化过的文本块，避免每个 delta 重刷整条消息
    el._pendingText = text;
    if (!view._renderQueued) {
      view._renderQueued = true;
      clearTimeout(view._renderTimer);
      view._renderTimer = setTimeout(function () {
        view._renderQueued = false;
        Object.keys(view.textEls).forEach(function (k) {
          var te = view.textEls[k];
          if (te && te._pendingText != null) {
            var pending = te._pendingText;
            te._pendingText = null;
            if (te.isConnected) te.innerHTML = md(pending);
          }
        });
        if (slots[activeSlot] && slots[activeSlot].current === view) scrollBottom();
      }, 70);
    }
  }

  function handleMessageUpdate(ev) {
    var up = ev.assistantMessageEvent;
    if (!up) return;
    var view = ensureCurrent();
    var idx = up.contentIndex;
    if (up.type === 'text_start') {
      view.blocks[idx] = { type: 'text', text: '' };
      var el = document.createElement('div');
      el.className = 'text';
      view.body.appendChild(el);
      view.textEls[idx] = el;
    } else if (up.type === 'text_delta') {
      var block = view.blocks[idx];
      if (!block || block.type !== 'text') {
        block = view.blocks[idx] = { type: 'text', text: '' };
        var e2 = document.createElement('div');
        e2.className = 'text';
        view.body.appendChild(e2);
        view.textEls[idx] = e2;
      }
      block.text += up.delta || '';
      queueTextRender(view, idx, block.text);
    } else if (up.type === 'text_end') {
      var b3 = view.blocks[idx] || (view.blocks[idx] = { type: 'text', text: '' });
      if (up.content != null) b3.text = up.content;
      if (view.textEls[idx]) {
        view.textEls[idx]._pendingText = null;
        view.textEls[idx].innerHTML = md(b3.text);
        decorateCodeBlocks(view.textEls[idx]);
      }
      scrollBottom();
    } else if (up.type === 'thinking_start') {
      var det = document.createElement('details');
      det.className = 'thinking';
      det.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
      det.open = false;
      view.body.appendChild(det);
      view.blocks[idx] = { type: 'thinking', text: '' };
      view.thinkEls[idx] = det.querySelector('.think-body');
    } else if (up.type === 'thinking_delta') {
      if (!view.blocks[idx] || view.blocks[idx].type !== 'thinking') {
        var d2 = document.createElement('details');
        d2.className = 'thinking';
        d2.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
        view.body.appendChild(d2);
        view.blocks[idx] = { type: 'thinking', text: '' };
        view.thinkEls[idx] = d2.querySelector('.think-body');
      }
      view.blocks[idx].text += up.delta || '';
      view.thinkEls[idx].textContent = view.blocks[idx].text;
      scrollBottom();
    } else if (up.type === 'thinking_end') {
      if (!view.blocks[idx]) view.blocks[idx] = { type: 'thinking', text: '' };
      if (up.content != null) view.blocks[idx].text = up.content;
      if (view.thinkEls[idx]) {
        view.thinkEls[idx].textContent = view.blocks[idx].text;
        if (!String(view.blocks[idx].text || '').trim()) {
          var detEmpty = view.thinkEls[idx].parentElement;
          if (detEmpty && detEmpty.classList.contains('thinking')) detEmpty.remove();
          view.thinkEls[idx] = null;
        }
      }
    } else if (up.type === 'toolcall_start') {
      var card = ensureToolCard(up.id, up.toolName, {}, view.body);
      view.blocks[idx] = { type: 'toolCall', id: up.id, name: up.toolName, argsText: '' };
      view.toolEls[idx] = card;
    } else if (up.type === 'toolcall_delta') {
      var tb = view.blocks[idx];
      if (!tb) {
        tb = view.blocks[idx] = { type: 'toolCall', id: 'pending-' + idx, name: 'tool', argsText: '' };
      }
      tb.argsText = (tb.argsText || '') + (up.delta || '');
      var c2 = S.toolCards[tb.id];
      if (c2) c2.argsEl.textContent = tb.argsText;
    } else if (up.type === 'toolcall_end') {
      var tc = up.toolCall || {};
      var tb2 = view.blocks[idx];
      if (!tb2) tb2 = view.blocks[idx] = { type: 'toolCall', id: tc.id, name: tc.name, argsText: '' };
      tb2.id = tc.id || tb2.id;
      tb2.name = tc.name || tb2.name;
      tb2.args = tc.arguments || {};
      if (S.toolCards[tb2.id]) {
        S.toolCards[tb2.id].argsEl.textContent = pretty(tb2.args);
        S.toolCards[tb2.id].argEl.textContent = toolSummaryArg(tb2.name, tb2.args);
      } else {
        ensureToolCard(tb2.id, tb2.name, tb2.args, view.body);
      }
    }
  }

  function finishAssistant(msg) {
    var view = S.current;
    if (!view) {
      renderAssistantMessage(msg, null);
      scrollBottom();
      return;
    }
    // 用权威内容更新已有块
    (msg.content || []).forEach(function (block, idx) {
      if (!block) return;
      if (block.type === 'text') {
        var b = view.blocks[idx];
        if (!b || b.type !== 'text') {
          b = view.blocks[idx] = { type: 'text', text: '' };
          var el = document.createElement('div');
          el.className = 'text';
          // 插到对应位置不严格，追加即可
          view.body.appendChild(el);
          view.textEls[idx] = el;
        }
        b.text = block.text || '';
        view.textEls[idx]._pendingText = null;
        view.textEls[idx].innerHTML = md(b.text);
        decorateCodeBlocks(view.textEls[idx]);
      } else if (block.type === 'thinking') {
        if (!block.thinking || !String(block.thinking).trim()) {
          if (view.thinkEls[idx]) {
            var oldDet = view.thinkEls[idx].parentElement;
            if (oldDet && oldDet.classList.contains('thinking')) oldDet.remove();
            view.thinkEls[idx] = null;
          }
          return;
        }
        var merged = view.body.querySelector('.thinking .think-body');
        if (merged) {
          var add = String(block.thinking || '').trim();
          if (add && merged.textContent.indexOf(add) < 0) {
            merged.textContent = (merged.textContent ? merged.textContent + '\n\n' : '') + add;
          }
          view.thinkEls[idx] = merged;
          return;
        }
        if (!view.thinkEls[idx]) {
          var det = document.createElement('details');
          det.className = 'thinking';
          det.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
          view.body.appendChild(det);
          view.thinkEls[idx] = det.querySelector('.think-body');
        }
        view.blocks[idx] = view.blocks[idx] || { type: 'thinking', text: '' };
        view.blocks[idx].text = block.thinking || '';
        view.thinkEls[idx].textContent = view.blocks[idx].text;
      } else if (block.type === 'toolCall') {
        var card = ensureToolCard(block.id, block.name, block.arguments, view.body);
        card.argsEl.textContent = pretty(block.arguments || {});
        card.argEl.textContent = toolSummaryArg(block.name, block.arguments);
      }
    });
    if (msg.stopReason === 'error' && msg.errorMessage) {
      var er = document.createElement('div');
      er.className = 'card-error';
      er.textContent = msg.errorMessage;
      view.body.appendChild(er);
    }
    view.el.classList.remove('streaming');
    addMsgActions(view.el, 'assistant', function () {
      var out = [];
      Object.keys(view.blocks).forEach(function (k) {
        var b = view.blocks[k];
        if (b && b.type === 'text' && b.text) out.push(b.text);
      });
      return out.join('\n');
    });
    S.current = null;
    scrollBottom();
  }

  // ---------------- events ----------------
  function rpcRaw(obj) {
    rpcSendTo(renderSlot, obj);
  }
  function closeExtUi() {
    hideSheetLayer($('extuiSheet'), $('extuiScrim'));
  }
  function respondExt(extra) {
    var cur = S.extUi;
    if (!cur) return;
    S.extUi = null;
    closeExtUi();
    var o = { type: 'extension_ui_response', id: cur.id };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
    rpcSendTo(cur.slot == null ? renderSlot : cur.slot, o);
  }
  function handleExtensionUi(ev, slot) {
    if (!ev || !ev.method) return;
    if (ev.method === 'notify') { toast(ev.message || ''); return; }
    if (ev.method === 'setStatus' || ev.method === 'setWidget' || ev.method === 'setTitle' || ev.method === 'set_editor_text') return;
    if (S.extUi) respondExt({ cancelled: true });
    if (ev.method === 'input' || ev.method === 'editor') {
      var target = slot == null ? renderSlot : slot;
      piPrompt(ev.title || '', ev.prefill || ev.placeholder || '').then(function (v) {
        rpcSendTo(target, { type: 'extension_ui_response', id: ev.id, ...(v == null ? { cancelled: true } : { value: v }) });
      });
      return;
    }
    S.extUi = { id: ev.id, method: ev.method, slot: slot == null ? renderSlot : slot };
    $('extuiTitle').textContent = ev.title || (ev.method === 'select' ? '请选择' : '确认');
    $('extuiMessage').textContent = ev.message || '';
    var opts = $('extuiOptions');
    opts.innerHTML = '';
    if (ev.method === 'select' && Array.isArray(ev.options)) {
      ev.options.forEach(function (o) {
        var b = document.createElement('button');
        b.className = 'set-btn';
        b.textContent = String(o);
        b.addEventListener('click', function () { respondExt({ value: o }); });
        opts.appendChild(b);
      });
      $('extuiAllow').classList.add('hidden');
      $('extuiDeny').textContent = '取消';
    } else {
      $('extuiAllow').classList.remove('hidden');
      $('extuiDeny').textContent = '拒绝';
    }
    showSheetLayer($('extuiSheet'), $('extuiScrim'));
  }

  function handleEvent(ev, slot) {
    slot = slot == null ? renderSlot : clampSlot(slot);
    switch (ev.type) {
      case 'extension_ui_request':
        // A hidden slot cannot show the confirmation sheet, so cancel at once
        // instead of blocking that slot's tool call.
        if (slot !== activeSlot) {
          var m = ev.method || '';
          if (m === 'setStatus' || m === 'setWidget' || m === 'setTitle' || m === 'set_editor_text') break;
          if (m === 'notify') { addNotice('后台会话：' + (ev.message || '')); break; }
          rpcSendTo(slot, { type: 'extension_ui_response', id: ev.id, cancelled: true });
          addNotice('后台会话请求确认，已自动取消');
          break;
        }
        handleExtensionUi(ev, slot);
        break;
      case 'agent_start':
        S.turnOpen = true;
        S.turnHadAssistant = false;
        slots[slot].turnState = 'busy';
        renderSlotChips();
        setStatus('busy', '正在干活…');
        setSendStop(true);
        break;
      case 'agent_end':
        if (ev.willRetry) setStatus('busy', '准备重试…');
        break;
      case 'agent_settled':
        S.turnOpen = false;
        try {
          if (bridge && bridge.notifyDone) {
            bridge.notifyDone('Pi 已完成', '会话 ' + (slot + 1) + (ev.aborted ? ' 已停止' : ' 回答完成'));
          }
        } catch (e) {}
        if (slot === activeSlot) {
          slots[slot].turnState = 'idle';
          try { document.dispatchEvent(new CustomEvent('pi:assistant-done')); } catch (e) {}
        } else {
          slots[slot].turnState = 'done';
        }
        renderSlotChips();
        setSendStop(false);
        setStatus('live', ev.aborted ? '已停止' : '就绪');
        sendCmd('get_state');
        sendCmd('get_session_stats');
        if (slot === activeSlot) setTimeout(enforceThink, 260);
        break;
      case 'message_start':
        if (ev.message && ev.message.role === 'assistant') startAssistant();
        break;
      case 'message_update':
        handleMessageUpdate(ev);
        break;
      case 'message_end':
        if (ev.message && ev.message.role === 'assistant') finishAssistant(ev.message);
        break;
      case 'tool_execution_start':
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, null, null, '运行中');
        break;
      case 'tool_execution_update':
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, ev.partialResult, null, '运行中');
        break;
      case 'tool_execution_end':
        updateToolCard(ev.toolCallId, ev.toolName, ev.args, ev.result, ev.isError, ev.isError ? '出错' : '完成');
        break;
      case 'queue_update': {
        var n = (ev.steering ? ev.steering.length : 0) + (ev.followUp ? ev.followUp.length : 0);
        if (n > 0) setStatus('busy', '排队中 ' + n);
        break;
      }
      case 'compaction_start':
        addNotice('正在压缩上下文…');
        setStatus('busy', '压缩上下文…');
        break;
      case 'compaction_end':
        if (ev.aborted) addNotice('压缩已取消');
        else if (ev.errorMessage) addNotice('压缩失败：' + ev.errorMessage);
        else addNotice('上下文已压缩');
        setStatus('live', '就绪');
        break;
      case 'auto_retry_start':
        setStatus('busy', '重试 ' + ev.attempt + '/' + ev.maxAttempts + '…');
        break;
      case 'auto_retry_end':
        if (!ev.success) addNotice('自动重试失败：' + (ev.finalError || ''));
        break;
      case 'session_info_changed':
        if (ev.name && slot === activeSlot) $('subtitle').textContent = ev.name;
        break;
      case 'extension_error':
        addNotice('扩展出错：' + (ev.error || ''));
        break;
      default:
        break;
    }
  }

  function handleResponse(rec, slot) {
    var cb = rec.id && S.pending[rec.id];
    if (cb) {
      delete S.pending[rec.id];
      cb(rec);
    }
    if (!rec.success) {
      if (rec.command !== 'abort') {
        setStatus('err', '操作失败');
        if (rec.error) addNotice(rec.error.split('\n')[0]);
        if (rec.command === 'prompt') {
          if (!S.promptWasStreaming) setSendStop(false);
          var em = String(rec.error || '').toLowerCase();
          if ((!S.models || !S.models.length) && /key|auth|login|credential|401|unauthor|登录/.test(em)) addLoginCard();
          var er = document.createElement('div');
          er.className = 'card-error';
          er.textContent = rec.error || '发送失败';
          chat.appendChild(er);
          scrollBottom();
        }
      }
      return;
    }
    var d = rec.data || {};
    switch (rec.command) {
      case 'get_state':
        S.sessionFile = d.sessionFile || null;
        S.tools = d.tools || [];
        if (d.thinkingLevel !== undefined && d.thinkingLevel !== null) S.thinkingLevel = d.thinkingLevel;
        renderThinking();
        if (isVisibleSlot() && !input.value) loadDraft();
        if (d.model && d.model.id && d.model.id !== 'unknown') setModel(d.model);
        renderSlotChips();
        if (d.isStreaming) {
          setSendStop(true);
          setStatus('busy', '正在干活…');
        }
        break;
      case 'get_available_models':
        S.models = (d.models || []);
        updateModelUI();
        if (S.models.length === 0) {
          addLoginCard();
        } else {
          removeLoginCard();
          if (!S.model || !S.model.id || S.model.id === 'unknown') {
            var pref = null;
            if (S.pendingProvider) {
              pref = S.models.filter(function (m) { return m.provider === S.pendingProvider; })[0] || null;
            }
            if (!pref) {
              var last = '';
              try { last = localStorage.getItem('pi.lastModel') || ''; } catch (e) { }
              if (last) pref = S.models.filter(function (m) { return m.id === last; })[0] || null;
            }
            if (!pref) pref = S.models[0];
            S.pendingProvider = null;
            if (pref) {
              sendCmd('set_model', { provider: pref.provider, modelId: pref.id }, function (r) {
                if (r.success) setModel(pref);
              });
            }
          }
        }
        break;
      case 'get_session_stats':
        S.stats = d || null;
        renderStats();
        break;
      case 'get_messages':
        // 初始历史可能比用户的第一条消息晚到；这时别把刚画出来的对话清掉
        if (S.streaming || S.current || chat.querySelector('.msg.user')) break;
        renderHistory(d.messages || []);
        break;
      case 'new_session':
        chat.innerHTML = '';
        S.current = null;
        S.toolCards = Object.create(null);
        S.stats = null;
        renderStats();
        setEmptyVisible(true);
        setStatus('live', '新会话');
        sendCmd('get_state');
        sendCmd('get_session_stats');
        break;
      case 'set_model':
        if (d && d.id) setModel(d);
        toast('已切换模型');
        break;
      case 'set_thinking_level':
        if (d && d.level !== undefined && d.level !== null) S.thinkingLevel = d.level;
        break;
      case 'prompt':
        if (d && d.disposition === 'handled') {
          if (!S.promptWasStreaming) {
            setSendStop(false);
            setStatus('live', '就绪');
          }
        }
        break;
      case 'abort':
        toast('已请求停止');
        break;
    }
  }

  function handleRecord(rec, slot) {
    if (!rec || !rec.type) return;
    if (rec.type === 'response') handleResponse(rec, slot);
    else handleEvent(rec, slot);
  }

  function setModel(m) {
    S.model = m;
    try { if (m && m.id) localStorage.setItem('pi.lastModel', m.id); } catch (e) { }
    if (!isVisibleSlot()) return;
    var name = (m && (m.name || m.id)) || '未配置模型';
    modelName.textContent = (m && m.provider ? m.provider + ' · ' : '') + name;
    modelBtn.textContent = name;
  }

  function renderStats() {
    if (!isVisibleSlot()) return;
    var bar = $('ctxText');
    var right = $('ctxRight');
    var cu = S.stats && S.stats.contextUsage;
    var fmt = function (n) {
      n = Number(n) || 0;
      return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);
    };
    var text = '上下文 —';
    if (cu && cu.contextWindow) {
      text = '上下文 ' + fmt(cu.tokens) + ' / ' + fmt(cu.contextWindow) + ' · ' + Math.round(Number(cu.percent) || 0) + '%';
    }
    if (bar) bar.textContent = text;
    if (right) {
      var sessTokens = cu ? (Number(cu.tokens) || 0) : 0;
      try {
        var day = new Date().toISOString().slice(0, 10);
        var rec = JSON.parse(localStorage.getItem('pi.today.tokens') || '{}');
        if (!rec || rec.day !== day) rec = { day: day, n: 0 };
        var last = Number(localStorage.getItem('pi.last.tokens') || 0);
        if (sessTokens > last) rec.n = (Number(rec.n) || 0) + (sessTokens - last);
        localStorage.setItem('pi.last.tokens', String(sessTokens));
        localStorage.setItem('pi.today.tokens', JSON.stringify(rec));
        right.textContent = '今日 ' + fmt(rec.n) + ' · 会话 ' + fmt(sessTokens);
      } catch (e) {
        right.textContent = '会话 ' + fmt(sessTokens);
      }
    }
    // 同步原生灵动的上下文进度（0~100），函数由原生侧注入
    var pct = 0;
    if (cu && cu.contextWindow) {
      var used = Number(cu.tokens) || 0;
      var limit = Number(cu.contextWindow) || 0;
      if (limit > 0) pct = Math.max(0, Math.min(100, used / limit * 100));
    }
    try { if (typeof window.piSetContext === 'function') window.piSetContext(pct); } catch (e) {}
  }

  function updateModelUI() {
    if (!isVisibleSlot()) return;
    if (S.model && S.model.id) setModel(S.model);
    else if (S.models.length) {
      var m = S.models[0];
      // 不自动切换；只显示 chip
      modelBtn.textContent = '选择模型';
      modelName.textContent = '';
    } else {
      modelBtn.textContent = '未配置模型';
      modelName.textContent = '';
    }
    renderModelList();
  }

  // ---------------- terminal ----------------
  function initTerm() {
    if (S.term || typeof Terminal === 'undefined') return;
    var term = new Terminal({
      fontFamily: "'Pi Mono', 'Droid Sans Mono', 'Noto Sans Mono CJK SC', monospace",
      fontSize: (function () { try { return parseInt(localStorage.getItem('pi.fontSize') || '13', 10); } catch (e) { return 13; } })(),
      lineHeight: 1.0,
      letterSpacing: 0,
      cursorBlink: true,
      cursorStyle: 'block',
      scrollback: 6000,
      allowProposedApi: true,
      convertEol: false,
      theme: {
        background: '#0b0b0c', foreground: '#d6d6d8', cursor: '#e8e8ec',
        cursorAccent: '#0b0b0c', selectionBackground: '#2c3a55',
        black: '#1b1b1e', red: '#ff5f56', green: '#5fd75f', yellow: '#e5c07b',
        blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d6d6d8',
        brightBlack: '#5c6370', brightRed: '#ff7a72', brightGreen: '#7ee787',
        brightYellow: '#f0d39a', brightBlue: '#8cc4f7', brightMagenta: '#d99ae5',
        brightCyan: '#7fd6df', brightWhite: '#ffffff'
      }
    });
    S.fitAddon = new FitAddon.FitAddon();
    term.loadAddon(S.fitAddon);
    term.open($('term'));
    term.onData(function (data) {
      if (bridge) bridge.send(b64encodeUtf8(data));
    });
    term.attachCustomKeyEventHandler(function (ev) {
      if (ev.type === 'keydown' && ev.key === 'Enter' && ev.shiftKey) {
        if (bridge) bridge.send(b64encodeUtf8('\x1b\r'));
        return false;
      }
      return true;
    });
    S.term = term;
    S.termReady = true;
  }

  function fitTerm() {
    if (!S.fitAddon) return;
    try {
      S.fitAddon.fit();
      if (S.term && bridge) bridge.resize(Math.max(20, S.term.cols), Math.max(5, S.term.rows));
    } catch (e) { }
  }

  function startTerminal(mode) {
    S.termMode = mode === 'shell' ? 'shell' : 'pi';
    var title = $('termTitle');
    if (title) title.textContent = S.termMode === 'shell' ? '终端 · Shell' : '终端 · Pi';
    var mb = $('termMode');
    if (mb) mb.textContent = S.termMode === 'shell' ? 'Pi' : 'Shell';
    var cols = S.term ? Math.max(20, S.term.cols) : 80;
    var rows = S.term ? Math.max(5, S.term.rows) : 24;
    if (!bridge) return;
    if (S.termMode === 'shell') {
      if (bridge.startShell) bridge.startShell(cols, rows);
      else bridge.startTty(cols, rows);
    } else {
      bridge.startTty(cols, rows);
    }
  }
  function showTerminal(mode) {
    var busySlot = -1;
    for (var bi = 0; bi < SLOT_MAX; bi++) { if (slots[bi].streaming) { busySlot = bi; break; } }
    if (busySlot >= 0) {
      toast('会话 ' + (busySlot + 1) + ' 还在跑，先停止再切到终端');
      return;
    }
    // Switching to the terminal kills every RPC process on the service side.
    for (var di = 0; di < SLOT_MAX; di++) {
      slots[di].rpcRunning = false;
      slots[di].started = false;
      slots[di].turnState = 'idle';
    }
    S.rpcRunning = false;
    closeDrawer();
    closeSheet();
    closeFiles();
    S.mode = 'terminal';
    termPage.classList.remove('hidden');
    initTerm();
    if (S.term) { try { S.term.reset(); } catch (e) { } }
    requestAnimationFrame(function () {
      fitTerm();
      if (S.term) {
        try { S.term.focus(); } catch (e) { }
      }
      startTerminal(mode || S.termMode || 'pi');
    });
  }

  function showChat() {
    S.mode = 'chat';
    termPage.classList.add('hidden');
    closeFiles();
    // The terminal replaced all RPC processes; restart the visible slot.
    S.rpcRunning = false;
    slots[activeSlot].rpcRunning = false;
    slots[activeSlot].started = false;
    startRpc();
    setStatus('busy', '正在连接 Pi…');
  }

  // ---------------- model sheet / drawer ----------------
  function renderModelList() {
    var list = $('modelList');
    list.innerHTML = '';
    if (!S.models.length) {
      var d = document.createElement('div');
      d.className = 'model-empty';
      d.textContent = '还没有可用模型。先打开终端运行 /login，或在终端里配置 API key。';
      list.appendChild(d);
      var b = document.createElement('button');
      b.className = 'drawer-item';
      b.textContent = '登录模型';
      b.addEventListener('click', function () { openLogin('oauth'); });
      list.appendChild(b);
      return;
    }
    S.models.forEach(function (m) {
      var b = document.createElement('button');
      b.className = 'model-item' + (S.model && S.model.id === m.id ? ' active' : '');
      var ctx = m.contextWindow ? Math.round(m.contextWindow / 1000) + 'k ctx' : '';
      var cost = m.cost ? ' · $' + (m.cost.input || 0) + '/' + (m.cost.output || 0) : '';
      b.innerHTML = '<span class="mi-name">' + esc(m.name || m.id) + '</span>' +
        '<span class="mi-meta">' + esc((m.provider || '') + (ctx ? ' · ' + ctx : '') + cost) + '</span>';
      b.addEventListener('click', function () {
        sendCmd('set_model', { provider: m.provider, modelId: m.id }, function (r) {
          if (r.success) { setModel(m); loadThinkingLevels(); closeSheet(); }
          else toast('切换失败：' + (r.error || ''));
        });
      });
      list.appendChild(b);
    });
  }

  // Pi may only advertise ['off']; the picker always offers the same five levels.
  var THINK_CHOICES = ['', 'low', 'high', 'max', 'off'];
  var THINK_LABEL = { '': '默认 (Auto)', low: '低', high: '高', max: '最大', off: '关闭' };
  function thinkingCandidates() {
    return THINK_CHOICES;
  }
  function setThinkingLevel(lv) {
    sendCmd('set_thinking_level', { level: lv }, function (r) {
      if (!r.success) {
        // models often under-report thinking support; keep the user's pick
        S.thinkingLevel = lv;
        renderThinking();
        toast('已强制设为 ' + (THINK_LABEL[lv] || lv));
        return;
      }
      sendCmd('get_state', {}, function (st) {
        var actual = st && st.success && st.data ? st.data.thinkingLevel : undefined;
        if (actual !== undefined && actual !== null) {
          // keep the requested level in the UI even if Pi reports a fallback;
          // enforceThink() re-applies it on every turn
          S.thinkingLevel = lv;
          renderThinking();
        } else {
          S.thinkingLevel = lv;
          renderThinking();
          toast('思考强度: ' + (THINK_LABEL[lv] || lv));
        }
      });
    });
  }
  var thinkForceLast = 0;
  function enforceThink() {
    var forced = '';
    try {
      var st = window.piSettingsBridge && window.piSettingsBridge.getSettings
        ? window.piSettingsBridge.getSettings() : {};
      forced = (st && st.think_default) || '';
    } catch (e) { forced = ''; }
    if (!forced || forced === 'off') return;
    var now = Date.now();
    if (now - thinkForceLast < 1200) return;
    thinkForceLast = now;
    if (S.thinkingLevel === forced) return;
    sendCmd('set_thinking_level', { level: forced }, function (r) {
      if (r && r.success) { S.thinkingLevel = forced; renderThinking(); }
    });
  }
  function renderThinking() {
    if (!isVisibleSlot()) return;
    var levels = thinkingCandidates();
    var reportedLevels = S.thinkingLevels || [];
    var note = $('plusThinkNote');
    if (note) note.textContent = (reportedLevels.length === 1 && reportedLevels[0] === 'off') ? '当前模型只报告了 off' : '';
    [ ['thinkWrap', 'thinkLevels'], ['plusThinkWrap', 'plusThinkLevels'] ].forEach(function (pair) {
      var wrap = $(pair[0]), box = $(pair[1]);
      if (!box) return;
      if (wrap) wrap.classList.remove('hidden');
      box.innerHTML = '';
      levels.forEach(function (lv) {
        var on = lv === '' ? !S.thinkingLevel : S.thinkingLevel === lv;
        var b = document.createElement('button');
        b.className = 'think-btn' + (on ? ' on' : '');
        b.textContent = THINK_LABEL[lv];
        b.title = lv || 'auto';
        b.addEventListener('click', function () { setThinkingLevel(lv); });
        box.appendChild(b);
      });
    });
    updateThinkChip();
    var tl = $('thinkSheet');
    if (tl && !tl.classList.contains('hidden') && !thinkOpening) renderThinkOptions();
  }
  function updateThinkChip() {
    var b = $('thinkChip');
    if (!b) return;
    var lv = S.thinkingLevel || '';
    b.textContent = '思考强度: ' + (THINK_LABEL[lv] || lv);
    b.classList.toggle('off', lv === 'off');
  }
  function loadThinkingLevels() {
    sendCmd('get_available_thinking_levels', {}, function (r) {
      if (r.success) { S.thinkingLevels = (r.data && r.data.levels) || []; renderThinking(); }
    });
  }
  var THINK_DESC = {
    '': '由模型决定，不强制档位',
    low: '少量思考，响应更快',
    high: '更深入的思考',
    max: '最深入，通常最慢',
    off: '不思考，响应最快'
  };
  function openDiagnostics() {
    closeSettings();
    var box = $('diagBody');
    if (!box) return;
    box.innerHTML = '';
    var ver = '';
    try { ver = bridge.versionName ? bridge.versionName() : ''; } catch (e) {}
    var ws = '';
    try { ws = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) {}
    var wsShort = ws ? ws.split('/').filter(Boolean).slice(-2).join('/') : '—';
    var bat = welcomeBattery();
    var rows = [
      ['应用版本', ver || '1.1.2'],
      ['Pi 进程', S.rpcRunning ? (S.streaming ? '运行中（生成中）' : '运行中') : '未连接'],
      ['模型', S.model ? (S.model.name || S.model.id) : '未选择'],
      ['接口', S.model && S.model.provider ? S.model.provider : '—'],
      ['工作区', wsShort],
      ['电池优化', bat ? '已加入白名单' : '未加入'],
      ['最近错误', S.stderr.length ? (S.stderr.length + ' 条') : '无']
    ];
    rows.forEach(function (r) {
      var d = document.createElement('div');
      d.className = 'diag-row';
      var k = document.createElement('span'); k.textContent = r[0];
      var v = document.createElement('b'); v.textContent = r[1];
      d.appendChild(k); d.appendChild(v);
      box.appendChild(d);
    });
    if (S.stderr.length) {
      var pre = document.createElement('pre');
      pre.className = 'diag-log';
      pre.textContent = S.stderr.slice(-12).join('\n');
      box.appendChild(pre);
    }
    $('diagScrim').classList.remove('hidden');
    $('diagSheet').classList.remove('hidden');
  }
  function closeDiagnostics() {
    $('diagScrim').classList.add('hidden');
    $('diagSheet').classList.add('hidden');
  }
  function diagnosticsText() {
    var lines = [];
    Array.prototype.forEach.call(document.querySelectorAll('#diagBody .diag-row'), function (r) {
      lines.push((r.children[0].textContent || '') + ': ' + (r.children[1].textContent || ''));
    });
    if (S.stderr.length) {
      lines.push('--- 最近日志 ---');
      lines.push(S.stderr.slice(-20).join('\n'));
    }
    return lines.join('\n');
  }
  function copyDiagnostics() {
    try { bridge.copyText(diagnosticsText()); toast('诊断信息已复制'); } catch (e) { toast('复制失败'); }
  }
  function safeModeRestart() {
    try {
      bridge.setPiPref('skills', '0');
      bridge.setPiPref('mcp', '0');
      bridge.setPiPref('extensions', '0');
    } catch (e) {}
    closeDiagnostics();
    toast('已进入安全模式：扩展、技能、MCP 已关闭');
    restartRpc();
  }

  // ---------------- sheet open/close motion ----------------
  var SHEET_CLOSE_MS = 230;
  function resetSheetEl(el) {
    if (!el) return;
    clearTimeout(el._closeTimer);
    el._closeTimer = 0;
    el.classList.remove('closing');
    el.classList.remove('hidden');
  }
  function showSheetLayer(sheet, scrim) {
    resetSheetEl(scrim);
    resetSheetEl(sheet);
  }
  function hideSheetLayer(sheet, scrim) {
    if (sheet) clearTimeout(sheet._closeTimer);
    if (scrim) clearTimeout(scrim._closeTimer);
    // Already hidden: just clear any stale closing state.
    if (!sheet || sheet.classList.contains('hidden')) {
      if (sheet) { sheet._closeTimer = 0; sheet.classList.remove('closing'); }
      if (scrim) { scrim._closeTimer = 0; scrim.classList.remove('closing'); scrim.classList.add('hidden'); }
      return;
    }
    sheet.classList.add('closing');
    if (scrim && !scrim.classList.contains('hidden')) scrim.classList.add('closing');
    var done = function () {
      sheet.classList.add('hidden');
      sheet.classList.remove('closing');
      sheet._closeTimer = 0;
      if (scrim) {
        scrim.classList.add('hidden');
        scrim.classList.remove('closing');
        scrim._closeTimer = 0;
      }
    };
    sheet._closeTimer = setTimeout(done, SHEET_CLOSE_MS);
    if (scrim) scrim._closeTimer = sheet._closeTimer;
  }

  var thinkOpening = false;
  var thinkOpenRaf = 0;
  var thinkRefreshTimer = 0;
  function openThinkSheet() {
    if (!S.rpcRunning) { toast('还没连上 Pi'); return; }
    closeDrawer();
    thinkOpening = true;
    // Build every row before the sheet gets a layout box: no DOM work while
    // the glass box is animating in, so no backdrop-filter recompute flash.
    renderThinkOptions();
    var sheet = $('thinkSheet'), scrim = $('thinkScrim');
    if (thinkOpenRaf) cancelAnimationFrame(thinkOpenRaf);
    // Scrim and sheet become visible in the same frame.
    thinkOpenRaf = requestAnimationFrame(function () {
      thinkOpenRaf = 0;
      showSheetLayer(sheet, scrim);
      // Level discovery re-renders the list; keep it out of the entry animation.
      clearTimeout(thinkRefreshTimer);
      thinkRefreshTimer = setTimeout(function () {
        thinkOpening = false;
        loadThinkingLevels();
      }, 320);
    });
  }
  function closeThinkSheet() {
    thinkOpening = false;
    clearTimeout(thinkRefreshTimer);
    if (thinkOpenRaf) { cancelAnimationFrame(thinkOpenRaf); thinkOpenRaf = 0; }
    $('thinkScrim').classList.add('hidden');
    $('thinkSheet').classList.add('hidden');
  }
  function renderThinkOptions() {
    var box = $('thinkList');
    if (!box) return;
    box.innerHTML = '';
    var frag = document.createDocumentFragment();
    var supported = S.thinkingLevels || [];
    if (supported.length === 1 && supported[0] === 'off') {
      var onlyOff = document.createElement('div');
      onlyOff.className = 'think-auto';
      onlyOff.innerHTML = '<b>当前模型只报告 Off</b><span>模型未声明其他档位；选低/高/最大时，Pi 会按自己的支持情况处理。</span>';
      frag.appendChild(onlyOff);
    }
    thinkingCandidates().forEach(function (lv) {
      var on = lv === '' ? !S.thinkingLevel : S.thinkingLevel === lv;
      var b = document.createElement('button');
      b.className = 'think-item' + (on ? ' on' : '');
      var main = document.createElement('span');
      main.className = 'think-item-main';
      var name = document.createElement('b');
      name.textContent = THINK_LABEL[lv];
      var desc = document.createElement('small');
      desc.textContent = THINK_DESC[lv] || '';
      main.appendChild(name); main.appendChild(desc);
      var check = document.createElement('span');
      check.className = 'think-check';
      check.textContent = '✓';
      b.appendChild(main); b.appendChild(check);
      b.addEventListener('click', function () {
        setThinkingLevel(lv);
        closeThinkSheet();
      });
      frag.appendChild(b);
    });
    box.appendChild(frag);
  }

  function openSheet() {
    closeDrawer();
    renderModelList();
    loadThinkingLevels();
    showSheetLayer($('modelSheet'), $('sheetScrim'));
  }

  function closeSheet() {
    hideSheetLayer($('modelSheet'), $('sheetScrim'));
  }

  var drawerQuery = '';
  function drawerWhen(t) {
    var d = new Date(t);
    var now = new Date();
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = 86400000;
    if (t >= startToday) return '今天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (t >= startToday - day) return '昨天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (t >= startToday - 6 * day) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function renderDrawerRecent() {
    var box = $('drawerRecent');
    if (!box) return;
    box.innerHTML = '';
    var arr = [];
    try { if (bridge && bridge.listSessions) arr = JSON.parse(bridge.listSessions() || '[]'); } catch (e) { arr = []; }
    var q = (drawerQuery || '').trim().toLowerCase();
    if (q) {
      arr = arr.filter(function (it) {
        return String(it.name || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    var count = $('drawerCount');
    if (count) count.textContent = arr.length ? String(arr.length) : '';
    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'dw-empty';
      empty.textContent = q ? '没有匹配的对话' : '还没有对话';
      box.appendChild(empty);
      return;
    }
    var now = new Date();
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var day = 86400000;
    var groups = [
      { label: '今天', test: function (t) { return t >= startToday; } },
      { label: '昨天', test: function (t) { return t >= startToday - day && t < startToday; } },
      { label: '本周', test: function (t) { return t >= startToday - 7 * day && t < startToday - day; } },
      { label: '更早', test: function () { return true; } },
    ];
    var placed = {};
    groups.forEach(function (g) {
      var rows = arr.filter(function (it) {
        if (placed[it.path]) return false;
        try { if (!g.test(it.time)) return false; } catch (e) { return false; }
        placed[it.path] = true;
        return true;
      });
      if (!rows.length) return;
      var head = document.createElement('div');
      head.className = 'dw-group';
      head.textContent = g.label;
      box.appendChild(head);
      rows.forEach(function (it) {
        var b = document.createElement('button');
        b.className = 'dw-item' + (it.path === S.sessionFile ? ' on' : '');
        b.type = 'button';
        var dot = document.createElement('span');
        dot.className = 'dw-item-dot';
        var txt = document.createElement('span');
        txt.className = 'dw-item-txt';
        var nm = document.createElement('b');
        nm.textContent = it.name || '未命名对话';
        var meta = document.createElement('small');
        var kb = Math.max(1, Math.round((it.size || 0) / 1024));
        meta.textContent = drawerWhen(it.time) + ' · ' + kb + ' KB';
        txt.appendChild(nm); txt.appendChild(meta);
        var chev = document.createElement('span');
        chev.className = 'dw-item-chev';
        chev.textContent = '›';
        b.appendChild(dot); b.appendChild(txt); b.appendChild(chev);
        b.addEventListener('click', function () { closeDrawer(); switchSession(it.path); });
        box.appendChild(b);
      });
    });
  }
  function openDrawer() {
    renderDrawerRecent();
    var dw = $('drawer'), sc = $('scrim');
    if (dw) {
      clearTimeout(dw._closeTimer);
      dw._closeTimer = 0;
      dw.classList.remove('closing');
      // Let the dwIn keyframes own the transform again on the way in.
      dw.style.animation = '';
      dw.style.transition = '';
      dw.style.transform = '';
      dw.style.opacity = '';
    }
    if (sc) {
      clearTimeout(sc._closeTimer);
      sc._closeTimer = 0;
      sc.classList.remove('closing');
      sc.classList.remove('hidden');
    }
    if (dw) dw.classList.remove('hidden');
  }

  function closeDrawer() {
    var dw = $('drawer'), sc = $('scrim');
    if (dw && !dw.classList.contains('hidden')) {
      clearTimeout(dw._closeTimer);
      try {
        var anim = dw.animate(
          [{ transform: 'translateX(0)', opacity: 1 },
           { transform: 'translateX(-100%)', opacity: 0 }],
          { duration: 240, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }
        );
        dw._closeAnim = anim;
        anim.onfinish = function () {
          dw.classList.add('hidden');
          try { anim.cancel(); } catch (e) {}
        };
      } catch (e) {
        dw.classList.add('hidden');
      }
    }
    if (sc) {
      clearTimeout(sc._closeTimer);
      try {
        var sa = sc.animate([{ opacity: 1 }, { opacity: 0 }],
          { duration: 200, easing: 'ease', fill: 'forwards' });
        sa.onfinish = function () { sc.classList.add('hidden'); try { sa.cancel(); } catch (e) {} };
      } catch (e) { sc.classList.add('hidden'); }
    }
  }


  function setDock(name, animate) {
    var items = document.querySelectorAll('#dock .dock-item');
    var target = null;
    var prevOn = document.querySelector('#dock .dock-item.on');
    var prevName = prevOn ? prevOn.getAttribute('data-dock') : '';
    if (name === 'chat' && prevName && prevName !== 'chat') {
      var chatEl = document.getElementById('chat');
      if (chatEl) {
        chatEl.classList.remove('enter');
        void chatEl.offsetWidth;
        chatEl.classList.add('enter');
        setTimeout(function () { chatEl.classList.remove('enter'); }, 300);
      }
    }
    var order = { chat: 0, projects: 1, bookmarks: 2, settings: 3 };
    if (prevName && prevName !== name && order[prevName] != null && order[name] != null) {
      document.body.style.setProperty('--tab-from', (order[name] > order[prevName] ? 1 : -1) * 22 + 'px');
    }
    Array.prototype.forEach.call(items, function (b) {
      var on = b.getAttribute('data-dock') === name;
      b.classList.toggle('on', on);
      if (on) target = b;
    });
    try { if (bridge && bridge.dockSelected) bridge.dockSelected(order[name] == null ? 0 : order[name]); } catch (e) {}
    var blob = $('dockBlob');
    if (!blob || !target) return;
    var tw = target.offsetWidth;
    var lw = blob.offsetWidth || 87;
    var to = Math.round(target.offsetLeft + (tw - lw) / 2);
    if (!target.offsetWidth) return;
    var prev = parseFloat(blob.getAttribute('data-x'));
    if (animate === false || !isFinite(prev)) {
      blob.style.transition = 'none';
      blob.style.setProperty('--dock-x', to + 'px');
      blob.setAttribute('data-x', String(to));
      void blob.offsetWidth;
      blob.style.transition = '';
      return;
    }
    blob.style.setProperty('--dock-x', to + 'px');
    blob.setAttribute('data-x', String(to));
  }

  var lastDockDragEnd = 0;
  function dockRestX(item) {
    var blob = $('dockBlob');
    if (!blob || !item) return 0;
    return item.offsetLeft + (item.offsetWidth - blob.offsetWidth) / 2;
  }
  function activateDockTab(k) {
    if (k === 'projects') openProjects();
    else if (k === 'bookmarks') openBookmarks();
    else if (k === 'settings') openSettings();
    else {
      closeProjectSheet(true);
      closeBookmarks(true);
      closeSettings(true);
      closeDrawer();
      setDock('chat', true);
    }
  }
  function installDockDrag() {
    var inner = document.querySelector('#dock .dock-inner');
    if (!inner || !window.PointerEvent) return;
    var drag = null;
    inner.addEventListener('pointerdown', function (e) {
      if (e.isPrimary === false) return;
      var item = e.target && e.target.closest ? e.target.closest('.dock-item') : null;
      if (!item || !item.classList.contains('on')) return;
      var blob = $('dockBlob');
      if (!blob) return;
      var base = parseFloat(blob.getAttribute('data-x'));
      drag = { id: e.pointerId, startX: e.clientX, baseX: isFinite(base) ? base : 0, moved: false };
      blob.classList.remove('flying');
      blob.classList.add('dragging');
      try { inner.setPointerCapture(e.pointerId); } catch (err) {}
    });
    inner.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.startX;
      if (!drag.moved && Math.abs(dx) < 5) return;
      drag.moved = true;
      if (e.cancelable) e.preventDefault();
      var blob = $('dockBlob');
      var items = document.querySelectorAll('#dock .dock-item');
      if (!blob || !items.length) return;
      var min = dockRestX(items[0]);
      var max = dockRestX(items[items.length - 1]);
      var x = Math.max(min, Math.min(max, drag.baseX + dx));
      blob.style.setProperty('--dock-x', Math.round(x) + 'px');
      blob.setAttribute('data-x', String(Math.round(x)));
    });
    function end(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var d = drag;
      drag = null;
      var blob = $('dockBlob');
      if (!blob) return;
      blob.classList.remove('dragging');
      try { inner.releasePointerCapture(e.pointerId); } catch (err) {}
      if (!d.moved) return;
      lastDockDragEnd = Date.now();
      var items = document.querySelectorAll('#dock .dock-item');
      var lensCenter = (parseFloat(blob.getAttribute('data-x')) || 0) + blob.offsetWidth / 2;
      var best = null, bestDist = Infinity;
      Array.prototype.forEach.call(items, function (b) {
        var dist = Math.abs(b.offsetLeft + b.offsetWidth / 2 - lensCenter);
        if (dist < bestDist) { bestDist = dist; best = b; }
      });
      if (best) activateDockTab(best.getAttribute('data-dock'));
    }
    inner.addEventListener('pointerup', end);
    inner.addEventListener('pointercancel', end);
  }

  // ---------------- sessions ----------------
  var THEME_KEY = 'pi.theme';
  function applyAccessChip() {
    var b = $('accessChip');
    if (!b) return;
    var on = true;
    try { if (bridge && bridge.getApproveTools) on = !!bridge.getApproveTools(); } catch (e) {}
    b.textContent = '工具确认 ' + (on ? '开' : '关');
    b.classList.toggle('off', !on);
    var at = $('approveTools');
    if (at) { at.classList.toggle('on', on); at.textContent = on ? '开' : '关'; }
  }

  function resolveThemeLight(mode) {
    if (mode === 'system') {
      try { return !window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return true; }
    }
    return mode !== false && mode !== 'dark';
  }
  function applyTheme(mode) {
    var stored = mode === true ? 'light' : (mode === false ? 'dark' : (mode || 'light'));
    if (stored !== 'system' && stored !== 'light' && stored !== 'dark') stored = 'light';
    var light = resolveThemeLight(stored);
    document.body.classList.toggle('light', light);
    document.body.classList.toggle('dark', !light);
    try { localStorage.setItem(THEME_KEY, stored); } catch (e) {}
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(light); } catch (e) {}
    try { if (bridge && bridge.dockTheme) bridge.dockTheme(!light); } catch (e) {}
    try { document.documentElement.classList.toggle('m-theme-dark', !light); } catch (e) {}
    scheduleComposerRect();
    try {
      if (window.miuixSettings && window.miuixSettings.isOpen && window.miuixSettings.isOpen()) {
        // let the Vue settings page reflect system theme changes
        if (window.miuixSettings.refreshTheme) window.miuixSettings.refreshTheme();
      }
    } catch (e) {}
  }
  function syncPageBg() {
    try {
      var bg = getComputedStyle(document.body).getPropertyValue('--bg').trim();
      if (bg && bridge && bridge.pageBg) bridge.pageBg(bg);
    } catch (e) {}
  }
  function composerCovered() {
    try {
      if (nativeModalOpen()) return true;
      var st = $('miuixSettingsRoot');
      if (st && !st.classList.contains('hidden')) return true;
      var pages = document.querySelectorAll('.page');
      for (var i = 0; i < pages.length; i++) {
        if (!pages[i].classList.contains('hidden')) return true;
      }
    } catch (e) {}
    return false;
  }
  var composerRectRaf = 0;
  // The HTML composer paints its own live glass; the native layer is retired.
  // Reporting the rect on every keystroke only forced Compose recompositions.
  var NATIVE_COMPOSER_GLASS = false;
  function reportComposerRect() {
    composerRectRaf = 0;
    if (!NATIVE_COMPOSER_GLASS) return;
    try {
      var el = $('composer');
      if (!el || !bridge || !bridge.composerRect) return;
      var r = el.getBoundingClientRect();
      var cs = getComputedStyle(el);
      var radius = parseFloat(cs.borderTopLeftRadius) || 18;
      bridge.composerRect(r.left, r.top, r.width, r.height, radius, true);
    } catch (e) {}
  }
  function scheduleComposerRect() {
    if (composerRectRaf) return;
    composerRectRaf = requestAnimationFrame(reportComposerRect);
  }
  function watchComposerRect() {
    try {
      window.addEventListener('resize', scheduleComposerRect);
      window.addEventListener('orientationchange', function () { setTimeout(scheduleComposerRect, 240); });
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleComposerRect);
      }
      if (window.ResizeObserver) {
        var ro = new ResizeObserver(scheduleComposerRect);
        var c = $('composer');
        if (c) ro.observe(c);
      }
      var inp = $('input');
      if (inp) inp.addEventListener('input', scheduleComposerRect);
    } catch (e) {}
  }

  function watchSystemTheme() {
    try {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var handler = function () {
        if (currentThemeMode() !== 'system') return;
        applyTheme('system');
      };
      if (mq.addEventListener) mq.addEventListener('change', handler);
      else if (mq.addListener) mq.addListener(handler);
    } catch (e) {}
  }
  var ACCENT_KEY = 'pi.accent';
  function currentAccent() {
    try { return localStorage.getItem(ACCENT_KEY) || '#0071e3'; } catch (e) { return '#0071e3'; }
  }
  function accentInk(color) {
    var hex = String(color || '').replace(/^#/, '');
    if (/^[0-9a-f]{8}$/i.test(hex)) hex = hex.slice(0, 6);
    var m = /^([0-9a-f]{6})$/i.exec(hex);
    if (!m) return '#ffffff';
    var n = parseInt(m[1], 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    function chan(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    var lum = 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
    // prefer white ink on the accent; only very light accents switch to dark
    return lum > 0.62 ? '#101215' : '#ffffff';
  }
  function applyAccent(color) {
    color = String(color || '').trim() || '#0071e3';
    // 支持 #RRGGBBAA：ink 只看前 6 位，--accent 保留完整 8 位
    var am = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
    if (am) color = '#' + am[1] + (am[2] || '');
    var ink = accentInk(color);
    document.body.style.setProperty('--accent', color);
    document.body.style.setProperty('--on-accent', ink);
    try { document.documentElement.style.setProperty('--on-accent', ink); } catch (e) {}
    try {
      var root = document.getElementById('miuixSettingsRoot');
      if (root) root.style.setProperty('--m-color-on-primary', ink);
    } catch (e) {}
    try { localStorage.setItem(ACCENT_KEY, color); } catch (e) {}
  }
  // ---------------- Apple liquid glass: real SVG refraction ----------------
  var LG_SEQ = 0;
  // 参考 xiaojiaenen/liquid-glass：bezel 20~30、thickness 150、scale=2*bezel 效果最明显。
  // 这里按 411dp 屏的底栏尺寸缩了一档，同时保留足够大的位移。
  var LG_TARGETS = [
    { sel: '#composer', radius: 24, bezel: 16, thickness: 110, scale: 0.85, profile: 'convex_squircle', cssBlur: 4, filterBlur: 0.5, saturate: 1.3 },
    { sel: '#topbar', radius: 0, bezel: 14, thickness: 100, scale: 0.85, profile: 'convex_squircle', cssBlur: 5, filterBlur: 0.5, saturate: 1.3 },
    { sel: '#drawer', radius: 28, bezel: 14, thickness: 120, scale: 0.85, profile: 'convex_squircle', cssBlur: 7, filterBlur: 0.5, saturate: 1.35 },
    { sel: '#dock .dock-bg', radius: 30, bezel: 11, thickness: 140, scale: 1.0, profile: 'convex_squircle', cssBlur: 5, filterBlur: 0.5, saturate: 1.45, dock: true },
    { sel: '#dock .dock-blob', radius: 26, bezel: 10, thickness: 150, scale: 1.35, profile: 'convex_squircle', cssBlur: 1, filterBlur: 0.4, saturate: 1.6, dock: true },
  ];
  function drawAmbientArt() {
    var svg = $('ambientArt');
    if (!svg) return;
    if (!document.body.classList.contains('ambient-art')) { svg.innerHTML = ''; return; }
    var w = Math.max(320, window.innerWidth || 430);
    var h = Math.max(560, window.innerHeight || 932);
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    var out = [];
    function path(fn, n) {
      var d = '';
      for (var i = 0; i <= n; i++) {
        var p = fn(i / n);
        d += (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2);
      }
      return d + 'Z';
    }
    // 大玫瑰线：右上角，玻璃边缘会把它弯出弧
    var cx = w * 0.82, cy = h * 0.26, R = Math.min(w, h) * 0.38;
    out.push('<path class="art-a" d="' + path(function (u) {
      var t = u * Math.PI * 2;
      var r = R * (0.34 + 0.10 * Math.sin(7 * t));
      return [cx + Math.cos(t) * r, cy + Math.sin(t) * r];
    }, 420) + '"/>');
    // 同心细线，增加可被折射的细节
    for (var k = 1; k <= 3; k++) {
      out.push('<path class="art-b" d="' + path(function (u) {
        var t = u * Math.PI * 2;
        var rr = R * (0.24 + k * 0.09 + 0.05 * Math.sin(5 * t + k));
        return [cx + Math.cos(t) * rr, cy + Math.sin(t) * rr];
      }, 320) + '"/>');
    }
    // 左下的 Lissajous 曲线
    var lx = w * 0.08, ly = h * 0.78, LR = Math.min(w, h) * 0.30;
    out.push('<path class="art-a" d="' + path(function (u) {
      var t = u * Math.PI * 2;
      return [lx + Math.sin(3 * t + 0.6) * LR, ly + Math.sin(4 * t) * LR * 0.72];
    }, 420) + '"/>');
    svg.innerHTML = out.join('');
  }

  function lgSupported() {
    try {
      return !!(window.CSS && CSS.supports && (CSS.supports('backdrop-filter', 'url(#x)') || CSS.supports('-webkit-backdrop-filter', 'url(#x)')));
    } catch (e) { return false; }
  }
  function lgSurface(profile, x) {
    if (profile === 'flat') return x;
    if (profile === 'concave') return 1 - Math.pow(1 - Math.pow(1 - x, 4), 1 / 4);
    if (profile === 'pill') return Math.sin(x * Math.PI / 2);
    return Math.pow(1 - Math.pow(1 - x, 4), 1 / 4);
  }
  function lgDisplacement1D(gt, bw, profile, ri, samples) {
    var e = 1 / ri, out = [], s = samples || 128;
    for (var i = 0; i < s; i++) {
      var x = i / s, y = lgSurface(profile, x);
      var dx = x < 1 ? 0.0001 : -0.0001;
      var d = (lgSurface(profile, Math.max(0, Math.min(1, x + dx))) - y) / dx;
      var m = Math.sqrt(d * d + 1);
      var n0 = -d / m, n1 = -1 / m;
      var dt = n1;
      var k = 1 - e * e * (1 - dt * dt);
      if (k < 0) { out.push(0); continue; }
      var rf0 = -(e * dt + Math.sqrt(k)) * n0;
      var rf1 = e - (e * dt + Math.sqrt(k)) * n1;
      out.push(rf0 * ((y * bw + gt) / rf1));
    }
    return out;
  }
  function lgMakeCanvas(w, h) {
    var c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  function lgMaps(w, h, radius, bezel, thickness, ri, angle, rim, profile) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    var rad = Math.min(radius, Math.min(w, h) / 2);
    var pMap = lgDisplacement1D(thickness, bezel, profile, ri);
    var md = 1;
    for (var i = 0; i < pMap.length; i++) md = Math.max(md, Math.abs(pMap[i]));
    var disp = document.createElement('canvas'); disp.width = w; disp.height = h;
    var ctx = disp.getContext('2d');
    if (!ctx || !ctx.createImageData) return null;
    var img = ctx.createImageData(w, h);
    for (var j = 0; j < img.data.length; j += 4) { img.data[j] = 128; img.data[j + 1] = 128; img.data[j + 3] = 255; }
    var rp1Sq = (rad + 1) * (rad + 1);
    var rmBwSq = Math.max(0, rad - bezel) * Math.max(0, rad - bezel);
    var wB = w - rad * 2, hB = h - rad * 2;
    for (var yy = 0; yy < h; yy++) {
      for (var xx = 0; xx < w; xx++) {
        var x = xx < rad ? xx - rad : xx >= w - rad ? xx - rad - wB : 0;
        var y = yy < rad ? yy - rad : yy >= h - rad ? yy - rad - hB : 0;
        var dSq = x * x + y * y;
        if (dSq <= rp1Sq && dSq >= rmBwSq) {
          var dist = Math.sqrt(dSq);
          var op = dSq < rad * rad ? 1 : 1 - (dist - rad) / (Math.sqrt(rp1Sq) - rad);
          var bIdx = Math.floor(Math.max(0, Math.min(1, (rad - dist) / bezel)) * pMap.length);
          var dVal = pMap[Math.max(0, Math.min(bIdx, pMap.length - 1))] || 0;
          var dX = md > 0 ? (-(dist > 0 ? x / dist : 0) * dVal) / md : 0;
          var dY = md > 0 ? (-(dist > 0 ? y / dist : 0) * dVal) / md : 0;
          var idx = (yy * w + xx) * 4;
          img.data[idx] = Math.max(0, Math.min(255, 128 + dX * 127 * op));
          img.data[idx + 1] = Math.max(0, Math.min(255, 128 + dY * 127 * op));
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    var spec = document.createElement('canvas'); spec.width = w; spec.height = h;
    var sctx = spec.getContext('2d');
    if (!sctx || !sctx.createImageData) return null;
    var simg = sctx.createImageData(w, h);
    var a = angle * Math.PI / 180, sv0 = Math.cos(a), sv1 = Math.sin(a);
    var rmSSq = Math.max(0, rad - rim) * Math.max(0, rad - rim);
    for (var sy = 0; sy < h; sy++) {
      for (var sx = 0; sx < w; sx++) {
        var x2 = sx < rad ? sx - rad : sx >= w - rad ? sx - rad - (w - rad * 2) : 0;
        var y2 = sy < rad ? sy - rad : sy >= h - rad ? sy - rad - (h - rad * 2) : 0;
        var d2 = x2 * x2 + y2 * y2;
        if (d2 <= rp1Sq && d2 >= rmSSq) {
          var dist2 = Math.sqrt(d2);
          var op2 = d2 < rad * rad ? 1 : 1 - (dist2 - rad) / (Math.sqrt(rp1Sq) - rad);
          var dp = Math.abs((dist2 > 0 ? x2 / dist2 : 0) * sv0 + (dist2 > 0 ? -y2 / dist2 : 0) * sv1);
          var cf = dp * Math.sqrt(1 - Math.pow(1 - Math.max(0, Math.min(1, (rad - dist2) / rim)), 2));
          var c = Math.min(255, 255 * cf);
          var si = (sy * w + sx) * 4;
          simg.data[si] = simg.data[si + 1] = simg.data[si + 2] = c;
          simg.data[si + 3] = Math.min(255, c * cf * op2);
        }
      }
    }
    sctx.putImageData(simg, 0, 0);
    return { disp: disp.toDataURL(), spec: spec.toDataURL(), w: w, h: h };
  }
  function lgDefs() {
    var d = document.getElementById('lgDefs');
    if (!d) {
      d = document.createElement('div');
      d.id = 'lgDefs';
      d.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
      document.body.appendChild(d);
    }
    return d;
  }
  function lgClear(el) {
    if (!el) return;
    try { el.style.removeProperty('backdrop-filter'); el.style.removeProperty('-webkit-backdrop-filter'); } catch (e) {}
    el.classList.remove('lg-refract');
    if (el.__lgId) {
      try { var old = document.getElementById(el.__lgId); if (old && old.parentNode) old.parentNode.removeChild(old); } catch (e) {}
    }
    el.__lgId = null;
    el.__lgSize = null;
    el.__lgChain = null;
  }
  function lgApply(el, opts) {
    if (!el || !lgSupported()) return;
    // #composer is drawn by the native backdrop layer in the app shell
    if (el.id === 'composer' && document.body.classList.contains('native-shell')) { lgClear(el); return; }
    if (!liquidGlassEnabled()) { lgClear(el); return; }
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var blurOn = !document.body.classList.contains('no-blur');
    var cssBlur = blurOn ? (opts.cssBlur == null ? 0 : opts.cssBlur) : 0;
    var key = Math.round(r.width) + 'x' + Math.round(r.height) + '|' + (blurOn ? 1 : 0) + '|' + (opts.scale || 1);
    if (el.__lgSize === key && el.__lgId) return;
    var maps = lgMaps(r.width, r.height, opts.radius, opts.bezel, opts.thickness, 1.5, 60, 1.5, opts.profile);
    if (!maps) return;
    if (el.__lgId) { try { var old = document.getElementById(el.__lgId); if (old && old.parentNode) old.parentNode.removeChild(old); } catch (e) {} }
    var id = 'lgf' + (++LG_SEQ);
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(maps.w)); svg.setAttribute('height', String(maps.h));
    svg.setAttribute('style', 'position:absolute;width:0;height:0;pointer-events:none');
    svg.innerHTML = '<defs><filter id="' + id + '" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">' +
      '<feGaussianBlur in="SourceGraphic" stdDeviation="' + (opts.filterBlur == null ? 0.5 : opts.filterBlur) + '" result="blurred"/>' +
      '<feImage href="' + maps.disp + '" x="0" y="0" width="' + maps.w + '" height="' + maps.h + '" preserveAspectRatio="none" result="dm"/>' +
      '<feDisplacementMap in="blurred" in2="dm" scale="' + (2 * opts.bezel * opts.scale).toFixed(2) + '" xChannelSelector="R" yChannelSelector="G" result="displaced"/>' +
      '<feColorMatrix in="displaced" type="saturate" values="' + (opts.saturate || 1.35) + '" result="sat"/>' +
      '<feImage href="' + maps.spec + '" x="0" y="0" width="' + maps.w + '" height="' + maps.h + '" preserveAspectRatio="none" result="spec"/>' +
      '<feComponentTransfer in="spec" result="specFaded"><feFuncA type="linear" slope="1"/></feComponentTransfer>' +
      '<feBlend in="specFaded" in2="sat" mode="screen"/></filter></defs>';
    lgDefs().appendChild(svg);
    el.__lgId = id;
    el.__lgSize = key;
    var chain = (cssBlur ? 'blur(' + cssBlur + 'px) ' : '') + 'url(#' + id + ')';
    el.__lgChain = chain;
    el.style.setProperty('backdrop-filter', chain, 'important');
    el.style.setProperty('-webkit-backdrop-filter', chain, 'important');
    el.classList.add('lg-refract');
  }
  function lgRefreshAll() {
    if (!lgSupported()) return;
    var nativeShell = document.body.classList.contains('native-shell');
    LG_TARGETS.forEach(function (t) {
      var el = document.querySelector(t.sel);
      if (!el) return;
      // In the native shell the page background is a native solid surface and the
      // composer/dock glass is drawn by the native backdrop layer; the SVG engine
      // has nothing to refract, so keep it off to avoid artifacts.
      if (nativeShell) { lgClear(el); return; }
      lgApply(el, t);
    });
  }
  var lgTimer = 0;
  function lgSchedule() {
    clearTimeout(lgTimer);
    lgTimer = setTimeout(lgRefreshAll, 140);
  }

  var GLASS_KEY = 'pi.glass';
  var GLASS_PCT_KEY = 'pi.glassPct';
  function currentGlass() {
    var v = null;
    try { v = localStorage.getItem(GLASS_KEY); } catch (e) {}
    return (v === 'soft' || v === 'clear' || v === 'vivid' || v === 'off') ? v : 'soft';
  }
  function currentGlassPct() {
    var n = 100;
    try { n = parseInt(localStorage.getItem(GLASS_PCT_KEY) || '100', 10); } catch (e) { n = 100; }
    if (!(n >= 0 && n <= 200)) n = 100;
    return n;
  }
  function glassBase(preset) {
    if (preset === 'clear') return 14;
    if (preset === 'vivid') return 46;
    if (preset === 'off') return 0;
    return 28;
  }
  function glassSat(preset) {
    if (preset === 'clear') return 1.45;
    if (preset === 'vivid') return 2.2;
    if (preset === 'off') return 1;
    return 1.85;
  }
  function applyGlass(preset, pct) {
    preset = (preset === 'soft' || preset === 'clear' || preset === 'vivid' || preset === 'off') ? preset : 'soft';
    pct = parseInt(pct, 10);
    if (!(pct >= 0 && pct <= 200)) pct = 100;
    document.body.setAttribute('data-glass', preset);
    document.body.style.setProperty('--g-blur', Math.round(glassBase(preset) * pct / 100) + 'px');
    document.body.style.setProperty('--g-sat', String(glassSat(preset)));
    try { localStorage.setItem(GLASS_KEY, preset); localStorage.setItem(GLASS_PCT_KEY, String(pct)); } catch (e) {}
  }
  var BLUR_KEY = 'pi.blur';
  var FLOAT_DOCK_KEY = 'pi.floatDock';
  var LIQUID_KEY = 'pi.liquid';
  var PREDICTIVE_KEY = 'pi.predictiveBack';
  var EDGE_SWIPE_KEY = 'pi.edgeSwipe';
  var UI_SCALE_KEY = 'pi.uiScale';
  function prefBool(key, def) {
    try { var v = localStorage.getItem(key); return v == null ? def : v === '1'; } catch (e) { return def; }
  }
  function setPrefBool(key, on) { try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) {} }
  function blurEnabled() { return prefBool(BLUR_KEY, true); }
  function floatDockEnabled() { return prefBool(FLOAT_DOCK_KEY, true); }
  function liquidGlassEnabled() { return prefBool(LIQUID_KEY, true); }
  function predictiveBackEnabled() { return prefBool(PREDICTIVE_KEY, true); }
  function swipeGestureEnabled() { return false; } // edge swipe is off by design now
  function currentUiScale() {
    var n = 100;
    try { n = parseInt(localStorage.getItem(UI_SCALE_KEY) || '100', 10); } catch (e) { n = 100; }
    if (!(n >= 80 && n <= 120)) n = 100;
    return n;
  }
  function dockReposition() {
    var a = document.querySelector('#dock .dock-item.on');
    if (a) setDock(a.getAttribute('data-dock'), false);
  }
  function applyBlur(on) {
    on = on !== false;
    document.body.classList.toggle('no-blur', !on);
    setPrefBool(BLUR_KEY, on);
    try { if (bridge && bridge.dockBlur) bridge.dockBlur(on); } catch (e) {}
    lgSchedule();
  }
  function applyFloatDock(on) {
    on = on !== false;
    document.body.classList.toggle('dock-flat', !on);
    setPrefBool(FLOAT_DOCK_KEY, on);
    try { if (bridge && bridge.dockFloat) bridge.dockFloat(on); } catch (e) {}
    requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyLiquidGlass(on) {
    on = on !== false;
    document.body.classList.toggle('no-liquid', !on);
    setPrefBool(LIQUID_KEY, on);
    try { if (bridge && bridge.dockGlass) bridge.dockGlass(on); } catch (e) {}
    requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyPredictiveBack(on) {
    on = on !== false;
    setPrefBool(PREDICTIVE_KEY, on);
    try { if (bridge && bridge.setPredictiveBack) bridge.setPredictiveBack(on); } catch (e) {}
  }
  function applySwipeGesture(on) { setPrefBool(EDGE_SWIPE_KEY, on !== false); }
  function applyUiScale(n, silent) {
    n = parseInt(n, 10);
    if (!(n >= 80 && n <= 120)) n = 100;
    try { localStorage.setItem(UI_SCALE_KEY, String(n)); } catch (e) {}
    document.documentElement.style.zoom = n === 100 ? '' : String(n / 100);
    document.body.setAttribute('data-ui-scale', String(n));
    if (!silent) requestAnimationFrame(dockReposition);
    lgSchedule();
  }
  function applyLookAll() {
    // these three are fixed on now that their switches are gone
    applyBlur(true);
    applyFloatDock(true);
    applyLiquidGlass(true);
    applyUiScale(currentUiScale(), true);
    applySwipeGesture(false);
  }

  var BACK_SCRIMS = {
    dlgBox: 'dlgScrim', extuiSheet: 'extuiScrim', configSheet: 'configScrim',
    loginSheet: 'loginScrim', settingsSheet: 'settingsScrim', plusSheet: 'plusScrim',
    searchSheet: 'searchScrim', librarySheet: 'libraryScrim', extSheet: 'extScrim',
    diagSheet: 'diagScrim', thinkSheet: 'thinkScrim', lineageSheet: 'lineageScrim',
    forkSheet: 'forkScrim', schedSheet: 'schedScrim', bookmarkSheet: 'bookmarkScrim',
    usageSheet: 'usageScrim', projectSheet: 'projectScrim', sessionSheet: 'sheetScrim',
    modelSheet: 'sheetScrim', drawer: 'scrim'
  };
  var BACK_LAYERS = ['dlgBox', 'extuiSheet', 'configSheet', 'loginSheet', 'miuixSettingsRoot',
    'settingsSheet', 'plusSheet', 'searchSheet', 'librarySheet', 'extSheet', 'diagSheet',
    'thinkSheet', 'lineageSheet', 'forkSheet', 'schedSheet', 'bookmarkSheet', 'usageSheet',
    'projectSheet', 'sessionSheet', 'modelSheet', 'filesPage', 'drawer', 'welcome'];
  function edgeBackLayer() {
    if (!swipeGestureEnabled()) return null;
    for (var i = 0; i < BACK_LAYERS.length; i++) {
      var el = $(BACK_LAYERS[i]);
      if (el && !el.classList.contains('hidden')) return el;
    }
    return null;
  }
  function installEdgeBack() {
    var startX = 0, startY = 0, dx = 0, t0 = 0;
    var layer = null, scrim = null, active = false, decided = false, pendingDrawer = false;
    var drawerEl = null, drawerScrim = null;
    function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
    function reset(el, sc) {
      if (!el) return;
      el.style.transform = '';
      el.style.transition = '';
      if (sc) { sc.style.opacity = ''; sc.style.transition = ''; }
    }
    document.addEventListener('touchstart', function (e) {
      if (!swipeGestureEnabled() || e.touches.length !== 1) return;
      // never hijack a tap on a control (menu button, session row, composer...)
      try {
        var tg = e.target;
        if (tg && tg.closest && tg.closest('button, a, input, textarea, select, label, [role="button"], .msg-act')) return;
      } catch (err) {}
      var t = e.touches[0];
      var w = window.innerWidth || document.documentElement.clientWidth;
      if (t.clientX > 56 && t.clientX < w - 56) return;
      var el = edgeBackLayer();
      if (!el) {
        // no overlay is open: a right swipe from the left edge pulls the drawer out
        var dw = $('drawer');
        if (dw && dw.classList.contains('hidden') && t.clientX <= 56) {
          pendingDrawer = true; layer = null; active = true; decided = false; dx = 0;
          startX = t.clientX; startY = t.clientY; t0 = now(); scrim = null;
          drawerEl = dw; drawerScrim = $('scrim');
          if (predictiveBackEnabled()) {
            // follow the finger: the drawer slides out with the gesture
            dw.classList.remove('hidden');
            dw.classList.add('dragging');
            dw.style.transform = 'translateX(-100%)';
            if (drawerScrim) {
              drawerScrim.classList.remove('hidden');
              drawerScrim.style.opacity = '0';
              drawerScrim.style.transition = 'none';
            }
          }
        }
        return;
      }
      layer = el; active = true; decided = false; dx = 0; pendingDrawer = false;
      startX = t.clientX; startY = t.clientY; t0 = now();
      var sid = BACK_SCRIMS[el.id];
      scrim = sid ? $(sid) : null;
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!active) return;
      if (pendingDrawer) {
        var pt = e.touches[0];
        var pdx = pt.clientX - startX, pdy = pt.clientY - startY;
        if (!decided) {
          if (Math.abs(pdx) < 8 && Math.abs(pdy) < 8) return;
          if (Math.abs(pdy) >= Math.abs(pdx) || pdx <= 0) { active = false; pendingDrawer = false; return; }
          decided = true;
        }
        dx = pdx;
        if (drawerEl && predictiveBackEnabled() && decided) {
          var dwW = drawerEl.offsetWidth || 1;
          var shift = Math.max(-dwW, Math.min(0, pdx - dwW));
          drawerEl.style.transform = 'translateX(' + shift + 'px)';
          if (drawerScrim) drawerScrim.style.opacity = String(Math.min(0.55, 0.55 * pdx / dwW));
        }
        return;
      }
      if (!layer) return;
      var t = e.touches[0];
      var mx = t.clientX - startX, my = t.clientY - startY;
      if (!decided) {
        if (Math.abs(mx) < 6 && Math.abs(my) < 6) return;
        if (Math.abs(my) >= Math.abs(mx)) { active = false; layer = null; scrim = null; return; }
        decided = true;
      }
      var w = window.innerWidth || document.documentElement.clientWidth;
      if ((startX <= 56 && mx < 0) || (startX >= w - 56 && mx > 0)) { active = false; return; }
      if (e.cancelable) e.preventDefault();
      dx = mx;
      if (predictiveBackEnabled()) {
        var full = isFullScreenLayer(layer);
        layer.style.transition = 'none';
        layer.style.transform = 'translateX(' + Math.round(dx * (full ? 1 : 0.45)) + 'px)';
        if (scrim) scrim.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / Math.max(240, w * 0.9)));
      }
    }, { passive: false });

    document.addEventListener('touchend', function () {
      if (pendingDrawer) {
        var pull = active && decided && (dx > 64 || (dx > 34 && Math.abs(dx) / Math.max(1, now() - t0) > 0.4));
        var dEl = drawerEl, dSc = drawerScrim;
        active = false; pendingDrawer = false; drawerEl = null; drawerScrim = null;
        if (dEl && predictiveBackEnabled()) {
          dEl.classList.remove('dragging');
          if (pull) {
            dEl.style.transition = 'transform .2s cubic-bezier(.22,1.1,.36,1)';
            dEl.style.transform = 'translateX(0)';
            if (dSc) { dSc.style.transition = 'opacity .2s ease'; dSc.style.opacity = ''; }
            setTimeout(function () {
              dEl.style.transform = ''; dEl.style.transition = ''; dEl.style.opacity = '';
              if (dSc) dSc.style.transition = '';
              try { openDrawer(); } catch (e) {}
            }, 170);
          } else {
            dEl.style.transition = 'transform .18s ease';
            dEl.style.transform = 'translateX(-100%)';
            if (dSc) { dSc.style.transition = 'opacity .18s ease'; dSc.style.opacity = '0'; }
            setTimeout(function () {
              dEl.classList.add('hidden');
              dEl.style.transform = ''; dEl.style.transition = '';
              if (dSc) { dSc.style.transition = ''; dSc.style.opacity = ''; dSc.classList.add('hidden'); }
            }, 190);
          }
        } else if (pull) {
          try { openDrawer(); } catch (e) {}
        }
        return;
      }
      if (!active || !layer) { active = false; return; }
      active = false;
      var el = layer, sc = scrim;
      layer = null; scrim = null;
      var w = window.innerWidth || document.documentElement.clientWidth;
      var dt = Math.max(1, now() - t0);
      var speed = Math.abs(dx) / dt;
      var passed = Math.abs(dx) > Math.min(140, w * 0.3) || (speed > 0.45 && Math.abs(dx) > 36);
      var animate = predictiveBackEnabled();
      var factor = isFullScreenLayer(el) ? 1 : 0.45;
      if (passed) {
        if (animate) {
          el.style.transition = 'transform .17s cubic-bezier(.4,0,.7,.2)';
          el.style.transform = 'translateX(' + (dx > 0 ? w : -w) * factor + 'px)';
          if (sc) { sc.style.transition = 'opacity .17s linear'; sc.style.opacity = '0'; }
        }
        setTimeout(function () {
          try { if (window.piBack) window.piBack(); } catch (e) {}
          setTimeout(function () { reset(el, sc); }, 30);
        }, animate ? 150 : 0);
      } else {
        if (animate) {
          el.style.transition = 'transform .3s cubic-bezier(.22,1.1,.36,1)';
          el.style.transform = '';
          if (sc) { sc.style.transition = 'opacity .25s ease'; sc.style.opacity = ''; }
        }
        setTimeout(function () { reset(el, sc); }, animate ? 330 : 0);
      }
    }, { passive: true });
  }
  function isFullScreenLayer(el) {
    if (!el) return false;
    var id = el.id;
    return id === 'miuixSettingsRoot' || id === 'settingsSheet' || id === 'filesPage' || id === 'welcome';
  }

  var SEND_MODE_KEY = 'pi.sendMode';
  function currentSendMode() {
    var v = null;
    try { v = localStorage.getItem(SEND_MODE_KEY); } catch (e) {}
    return v === 'followUp' ? 'followUp' : 'steer';
  }
  function applySendMode(mode) {
    mode = mode === 'followUp' ? 'followUp' : 'steer';
    try { localStorage.setItem(SEND_MODE_KEY, mode); } catch (e) {}
  }
  var COMPACT_KEY = 'pi.compact';
  function applyCompact(on) {
    document.body.classList.toggle('compact', !!on);
    try { localStorage.setItem(COMPACT_KEY, on ? '1' : '0'); } catch (e) {}
    setSwitch($('compactMode'), !!on);
  }
  function setSwitch(btn, on) {
    if (!btn) return;
    btn.classList.toggle('on', !!on);
    btn.textContent = on ? '开' : '关';
  }
  function switchOn(btn) { return !!(btn && btn.classList.contains('on')); }
  function currentThemeMode() {
    var v = null;
    try { v = localStorage.getItem(THEME_KEY); } catch (e) {}
    if (v === 'system' || v === 'light' || v === 'dark') return v;
    return 'light';
  }
  function currentThemeLight() {
    return resolveThemeLight(currentThemeMode());
  }

  var CHAT_FONT_KEY = 'pi.chatFont';
  function currentChatFont() {
    var n = 15;
    try { n = parseInt(localStorage.getItem(CHAT_FONT_KEY) || '15', 10); } catch (e) { n = 15; }
    if (!(n >= 12 && n <= 22)) n = 15;
    return n;
  }
  function applyChatFont(n) {
    n = Math.max(12, Math.min(22, n));
    document.body.style.setProperty('--chat-font', n + 'px');
    try { localStorage.setItem(CHAT_FONT_KEY, String(n)); } catch (e) {}
    var el = $('setFont'); if (el) el.textContent = String(n);
  }
  function statsNotice() {
    var s = S.stats || {};
    var cu = s.contextUsage || {};
    var lines = [];
    if (cu.contextWindow) lines.push('上下文 ' + Math.round(Number(cu.tokens) || 0) + ' / ' + cu.contextWindow + '（' + Math.round(Number(cu.percent) || 0) + '%）');
    if (s.tokens) lines.push('本会话 tokens：输入 ' + (s.tokens.input || 0) + ' · 输出 ' + (s.tokens.output || 0));
    if (s.cost != null) lines.push('花费：$' + Number(s.cost || 0).toFixed(4));
    addNotice(lines.length ? lines.join('\n') : '暂时还没有统计数据，先发一条消息。');
  }
  var SCHED_KEY = 'pi.schedules';
  function getSchedules() {
    try { return JSON.parse(localStorage.getItem(SCHED_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function saveSchedules(a) {
    try { localStorage.setItem(SCHED_KEY, JSON.stringify(a)); } catch (e) {}
    try { if (bridge && bridge.setSchedules) bridge.setSchedules(JSON.stringify(a)); } catch (e) {}
  }
  function renderSchedules() {
    var box = $('schedList');
    if (!box) return;
    box.innerHTML = '';
    var arr = getSchedules();
    if (!arr.length) {
      var e = document.createElement('div');
      e.className = 'sched-empty';
      e.textContent = '还没有定时任务';
      box.appendChild(e);
      return;
    }
    arr.forEach(function (s) {
      var row = document.createElement('div');
      row.className = 'sched-row';
      var time = document.createElement('span'); time.className = 'sched-row-time'; time.textContent = s.time || '--:--';
      var text = document.createElement('span'); text.className = 'sched-row-text'; text.textContent = s.prompt || '';
      var del = document.createElement('button'); del.className = 'set-btn'; del.textContent = '删除';
      del.addEventListener('click', function () {
        saveSchedules(getSchedules().filter(function (x) { return x.id !== s.id; }));
        renderSchedules();
      });
      row.appendChild(time); row.appendChild(text); row.appendChild(del);
      box.appendChild(row);
    });
  }
  function openSchedules() {
    closeDrawer();
    renderSchedules();
    showSheetLayer($('schedSheet'), $('schedScrim'));
  }
  function closeSchedules() {
    hideSheetLayer($('schedSheet'), $('schedScrim'));
  }
  function addSchedule() {
    var time = ($('schedTime').value || '').trim();
    var prompt = ($('schedPrompt').value || '').trim();
    if (!/^\d{2}:\d{2}$/.test(time)) { toast('先选时间'); return; }
    if (!prompt) { toast('写一句到点要发的话'); return; }
    var arr = getSchedules();
    arr.push({ id: String(Date.now()), time: time, prompt: prompt, last: '' });
    saveSchedules(arr);
    $('schedPrompt').value = '';
    renderSchedules();
    toast('已添加 ' + time);
  }
  function checkSchedules() {
    if (bridge && bridge.setSchedules) return;   // Android AlarmManager handles it
    var arr = getSchedules();
    if (!arr.length) return;
    var now = new Date();
    var hh = String(now.getHours()).padStart(2, '0'), mm = String(now.getMinutes()).padStart(2, '0');
    var key = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate() + ' ' + hh + ':' + mm;
    var changed = false;
    arr.forEach(function (s) {
      if (s.time !== (hh + ':' + mm) || s.last === key) return;
      s.last = key; changed = true;
      if (S.rpcRunning && !S.streaming) {
        sendCmd('prompt', { message: s.prompt });
        addNotice('定时任务 ' + s.time + '：' + s.prompt);
      } else {
        addNotice('定时任务 ' + s.time + ' 到点，但 Pi 正忙或未连接，已跳过这一次。');
      }
    });
    if (changed) saveSchedules(arr);
  }
  setInterval(checkSchedules, 20000);

  var SEARCH_MAX_ROWS = 60;
  var SEARCH_RECENT_KEY = 'pi.searchRecent';
  var searchTimer = null;
  var searchSessionsCache = [];
  var searchFilesCache = [];

  function getSearchRecent() {
    try {
      var arr = JSON.parse(localStorage.getItem(SEARCH_RECENT_KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (s) { return typeof s === 'string' && s; }).slice(0, 5);
    } catch (e) { return []; }
  }
  function rememberSearch(q) {
    q = String(q || '').trim();
    if (!q) return;
    var arr = getSearchRecent().filter(function (s) { return s.toLowerCase() !== q.toLowerCase(); });
    arr.unshift(q);
    try { localStorage.setItem(SEARCH_RECENT_KEY, JSON.stringify(arr.slice(0, 5))); } catch (e) {}
  }
  function clearSearchRecent() {
    try { localStorage.removeItem(SEARCH_RECENT_KEY); } catch (e) {}
  }
  function syncSearchClear() {
    var input = $('searchInput'), btn = $('searchClear');
    if (input && btn) btn.classList.toggle('hidden', !String(input.value || '').length);
  }
  function primeSearchCaches() {
    searchSessionsCache = [];
    searchFilesCache = [];
    try {
      if (bridge && bridge.listSessions) {
        var s = JSON.parse(bridge.listSessions() || '[]');
        if (Array.isArray(s)) searchSessionsCache = s;
      }
    } catch (e) {}
    try {
      if (bridge && bridge.listRecentFiles) {
        var f = JSON.parse(bridge.listRecentFiles() || '[]');
        if (Array.isArray(f)) searchFilesCache = f;
      }
    } catch (e) {}
  }
  function cleanSearchSnippet(raw, q) {
    var s = String(raw || '');
    s = s.replace(/\\n/g, ' ').replace(/\\r/g, ' ').replace(/\\t/g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    var ql = String(q || '').toLowerCase();
    var at = ql ? s.toLowerCase().indexOf(ql) : -1;
    var key = '"text":"';
    var from = at >= 0 ? s.lastIndexOf(key, at) : s.lastIndexOf(key);
    if (from >= 0) {
      s = s.slice(from + key.length);
      var m = s.match(/"[\]\},]/);
      if (m && m.index >= 0) s = s.slice(0, m.index);
    } else {
      s = s.replace(/^[\[{,:"]+/, '').replace(/[\]}",:]+$/, '');
    }
    return s.replace(/\s+/g, ' ').trim();
  }
  function makeSearchRow(item) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'search-row';
    var ic = document.createElement('span'); ic.className = 'search-row-ico'; ic.innerHTML = icon(item.icon || 'search');
    var main = document.createElement('span'); main.className = 'search-row-main';
    var title = document.createElement('span'); title.className = 'search-row-title'; title.textContent = item.title || '';
    var sub = document.createElement('span'); sub.className = 'search-row-sub'; sub.textContent = item.sub || '';
    main.appendChild(title); main.appendChild(sub);
    var chev = document.createElement('span'); chev.className = 'search-row-chev'; chev.innerHTML = icon('chevron-right');
    b.appendChild(ic); b.appendChild(main); b.appendChild(chev);
    b.addEventListener('click', item.run);
    return b;
  }
  function appendSearchGroup(box, label, items, limit) {
    if (!items || !items.length || limit <= 0) return 0;
    var group = document.createElement('div'); group.className = 'search-group';
    var head = document.createElement('div'); head.className = 'search-group-head'; head.textContent = label;
    group.appendChild(head);
    var n = Math.min(items.length, limit);
    for (var i = 0; i < n; i++) group.appendChild(makeSearchRow(items[i]));
    box.appendChild(group);
    return n;
  }
  function renderSearchHomeState(box) {
    var empty = document.createElement('div'); empty.className = 'search-empty';
    var ico = document.createElement('span'); ico.className = 'search-empty-ico'; ico.innerHTML = icon('search');
    var title = document.createElement('div'); title.className = 'search-empty-title'; title.textContent = '输入关键词开始搜索';
    var sub = document.createElement('div'); sub.className = 'search-empty-sub'; sub.textContent = '可以搜索会话标题、消息正文和最近文件';
    empty.appendChild(ico); empty.appendChild(title); empty.appendChild(sub);
    box.appendChild(empty);
    var recent = getSearchRecent();
    if (!recent.length) return;
    var wrap = document.createElement('div'); wrap.className = 'search-recent';
    var head = document.createElement('div'); head.className = 'search-recent-head';
    var label = document.createElement('span'); label.textContent = '最近搜索';
    var clear = document.createElement('button'); clear.type = 'button'; clear.className = 'search-recent-clear'; clear.textContent = '清除全部';
    clear.addEventListener('click', function () { clearSearchRecent(); renderSearchResults(''); });
    head.appendChild(label); head.appendChild(clear);
    var chips = document.createElement('div'); chips.className = 'search-chips';
    recent.forEach(function (r) {
      var chip = document.createElement('button'); chip.type = 'button'; chip.className = 'search-chip'; chip.textContent = r;
      chip.addEventListener('click', function () {
        var input = $('searchInput');
        input.value = r;
        syncSearchClear();
        renderSearchResults(r);
        input.focus();
      });
      chips.appendChild(chip);
    });
    wrap.appendChild(head); wrap.appendChild(chips);
    box.appendChild(wrap);
  }
  function renderSearchNoResults(box, q) {
    var empty = document.createElement('div'); empty.className = 'search-empty';
    var ico = document.createElement('span'); ico.className = 'search-empty-ico'; ico.innerHTML = icon('search');
    var title = document.createElement('div'); title.className = 'search-empty-title'; title.textContent = '没有找到“' + q + '”';
    var sub = document.createElement('div'); sub.className = 'search-empty-sub';
    sub.textContent = q.length < 2 ? '消息全文搜索至少需要两个字，换个关键词试试' : '换个关键词试试，支持会话、消息和文件';
    empty.appendChild(ico); empty.appendChild(title); empty.appendChild(sub);
    box.appendChild(empty);
  }
  function renderSearchResults(q) {
    q = String(q || '').trim();
    var box = $('searchResults');
    if (!box) return;
    box.innerHTML = '';
    if (!q) { renderSearchHomeState(box); return; }
    var ql = q.toLowerCase();
    var sessions = searchSessionsCache.filter(function (it) {
      return it && String(it.name || '').toLowerCase().indexOf(ql) >= 0;
    });
    var files = searchFilesCache.filter(function (f) {
      return f && String(f.name || '').toLowerCase().indexOf(ql) >= 0;
    });
    var nameByPath = Object.create(null);
    searchSessionsCache.forEach(function (it) {
      if (it && it.path) nameByPath[it.path] = it.name || '';
    });
    var hits = [];
    if (q.length >= 2 && bridge && bridge.searchSessions) {
      try {
        var raw = JSON.parse(bridge.searchSessions(q) || '[]');
        if (Array.isArray(raw)) hits = raw;
      } catch (e) { hits = []; }
    }
    var sessionItems = sessions.map(function (it) {
      var when = '';
      try { when = new Date(it.time).toLocaleString(); } catch (e) {}
      return {
        icon: 'book',
        title: it.name || it.path || '未命名会话',
        sub: when || '会话',
        run: function () {
          rememberSearch(q);
          closeSearch();
          switchSession(it.path);
        }
      };
    });
    var messageItems = hits.map(function (r) {
      if (!r) return null;
      var snippet = cleanSearchSnippet(r.snippet || '', q);
      var sessionName = nameByPath[r.path] || '';
      var when = r.name || '';
      var sub = sessionName && when ? (sessionName + ' · ' + when) : (sessionName || when || '会话');
      return {
        icon: 'chat',
        title: snippet || '消息命中',
        sub: sub,
        run: function () {
          rememberSearch(q);
          closeSearch();
          if (r.path === S.sessionFile) { jumpToBookmark(snippet); return; }
          switchSession(r.path, function () { jumpToBookmark(snippet); });
        }
      };
    }).filter(function (x) { return !!x; });
    var fileItems = files.map(function (f) {
      return {
        icon: 'file',
        title: f.name || f.path || '文件',
        sub: (f.path && f.path !== f.name ? f.path + ' · ' : '') + fmtSize(f.size),
        run: function () {
          rememberSearch(q);
          closeSearch();
          openFiles();
          setTimeout(function () { openPreview(f.path); }, 60);
        }
      };
    });
    if (!sessionItems.length && !messageItems.length && !fileItems.length) {
      renderSearchNoResults(box, q);
      return;
    }
    var used = 0;
    used += appendSearchGroup(box, '会话', sessionItems, Math.min(12, SEARCH_MAX_ROWS - used));
    used += appendSearchGroup(box, '消息', messageItems, Math.min(30, SEARCH_MAX_ROWS - used));
    used += appendSearchGroup(box, '文件', fileItems, Math.min(18, SEARCH_MAX_ROWS - used));
  }
  function openLibrary() {
    closeDrawer();
    var box = $('libraryList');
    box.innerHTML = '';
    var arr = [];
    try { arr = JSON.parse(bridge.listRecentFiles() || '[]'); } catch (e) { arr = []; }
    if (!arr.length) {
      var e = document.createElement('div'); e.className = 'ext-empty'; e.textContent = '工作区里还没有文件'; box.appendChild(e);
    } else arr.forEach(function (f) {
      var b = document.createElement('button');
      b.className = 'library-item';
      var n = document.createElement('span'); n.className = 'library-name'; n.textContent = f.name;
      var m = document.createElement('span'); m.className = 'library-meta';
      var sz = Number(f.size) || 0;
      m.textContent = (sz >= 1048576 ? (sz / 1048576).toFixed(1) + ' MB' : sz >= 1024 ? Math.round(sz / 1024) + ' KB' : sz + ' B');
      b.appendChild(n); b.appendChild(m);
      b.addEventListener('click', function () { closeLibrary(); openFiles(); setTimeout(function () { openPreview(f.path); }, 60); });
      box.appendChild(b);
    });
    showSheetLayer($('librarySheet'), $('libraryScrim'));
  }
  function closeLibrary() {
    hideSheetLayer($('librarySheet'), $('libraryScrim'));
  }

  function openSearch() {
    closeDrawer();
    primeSearchCaches();
    $('searchInput').value = '';
    syncSearchClear();
    renderSearchResults('');
    showSheetLayer($('searchSheet'), $('searchScrim'));
    setTimeout(function () { $('searchInput').focus(); }, 50);
  }
  function closeSearch() {
    // 关闭只做廉价操作：不重渲染搜索列表，避免收起时卡顿
    clearTimeout(searchTimer);
    $('searchInput').blur();
    hideSheetLayer($('searchSheet'), $('searchScrim'));
    try { syncNativeDock(); } catch (e) {}
  }

  var SKILL_TEMPLATES = [
    { id: 'code-review', name: '代码审查', desc: '检查改动里的 bug、边界和回归风险',
      body: '# 代码审查\n\n检查当前项目的改动：优先找真实 bug、边界条件、并发/资源泄漏和回归风险。\n输出按严重程度排序，给出文件、行号和可执行的修复建议；不要为了凑数提风格问题。' },
    { id: 'data-analysis', name: '数据分析', desc: '读取 CSV/JSON，做清洗、统计和图表建议',
      body: '# 数据分析\n\n先确认数据文件、字段含义和缺失值，再做清洗与统计。\n给出可复现的命令或脚本；结论要带数字和不确定性，不要编造数据。' },
    { id: 'doc-writer', name: '文档写作', desc: '把代码/需求整理成结构清晰的中文文档',
      body: '# 文档写作\n\n先读相关代码和现有文档，再写结构清晰、可直接使用的中文文档。\n保留准确的命令、路径和版本号；不要写空泛的营销话术。' }
  ];
  function installSkillTemplate(s) {
    var content = '---\nname: ' + s.id + '\ndescription: ' + s.desc + '\n---\n\n' + s.body + '\n';
    var r = {};
    try { r = JSON.parse(bridge.writePiSkill(s.id, content) || '{}'); } catch (e) {}
    if (!r.ok) { toast(r.error || '安装失败'); return; }
    toast('已安装技能「' + s.name + '」，重启 Pi 后生效');
    restartRpc();
  }

  function openExtensions() {
    closeDrawer();
    var box = $('extBody');
    box.innerHTML = '';
    var d = {};
    try { d = JSON.parse(bridge.listPiExtensions() || '{}'); } catch (e) { d = {}; }
    var presetTitle = document.createElement('div');
    presetTitle.className = 'ext-sec'; presetTitle.textContent = '内置技能';
    box.appendChild(presetTitle);
    SKILL_TEMPLATES.forEach(function (s) {
      var b = document.createElement('button');
      b.className = 'ext-preset';
      b.textContent = s.name + ' · ' + s.desc;
      b.addEventListener('click', function () { installSkillTemplate(s); });
      box.appendChild(b);
    });
    var sec = function (title, arr, empty) {
      var h = document.createElement('div'); h.className = 'ext-sec'; h.textContent = title;
      box.appendChild(h);
      if (!arr || !arr.length) {
        var t = document.createElement('div'); t.className = 'ext-empty'; t.textContent = empty; box.appendChild(t);
      } else arr.forEach(function (x) {
        var row = document.createElement('div'); row.className = 'ext-item'; row.textContent = String(x); box.appendChild(row);
      });
    };
    sec('MCP 服务器', d.mcp, '还没有配置 MCP');
    sec('扩展', d.extensions, '~/.pi/agent/extensions 里没有扩展');
    sec('技能', d.skills, '~/.pi/agent/skills 里没有技能');
    var ph = document.createElement('div'); ph.className = 'ext-sec'; ph.textContent = '常用指令';
    box.appendChild(ph);
    if (!d.prompts || !d.prompts.length) {
      var pe = document.createElement('div'); pe.className = 'ext-empty'; pe.textContent = '~/.pi/agent/prompts 里没有指令'; box.appendChild(pe);
    } else d.prompts.forEach(function (name) {
      var pb = document.createElement('button'); pb.className = 'ext-preset'; pb.textContent = '/' + String(name).replace(/\.md$/i, '');
      pb.addEventListener('click', function () {
        closeExtensions();
        input.value = '/' + String(name).replace(/\.md$/i, '') + ' ';
        input.focus();
        autoGrow();
        updateSendBtn();
      });
      box.appendChild(pb);
    });
    showSheetLayer($('extSheet'), $('extScrim'));
  }
  function closeExtensions() {
    hideSheetLayer($('extSheet'), $('extScrim'));
  }

  function openLineage() {
    closeDrawer();
    var box = $('lineageList');
    box.innerHTML = '';
    var arr = [];
    try { arr = JSON.parse(bridge.listSessions() || '[]'); } catch (e) { arr = []; }
    var total = arr.length;
    if (!total) {
      var e = document.createElement('div');
      e.className = 'lineage-empty';
      e.innerHTML = '<b>还没有足迹</b><span>发一条消息、完成一次对话后，这里会按天排好，点一下就能接着聊。</span>';
      box.appendChild(e);
    } else {
      var groups = [];
      var byKey = {};
      arr.forEach(function (it) {
        var dt = new Date(it.time || 0);
        var key = dt.getFullYear() + '-' + dt.getMonth() + '-' + dt.getDate();
        if (!byKey[key]) { byKey[key] = { key: key, dt: dt, items: [] }; groups.push(byKey[key]); }
        byKey[key].items.push(it);
      });
      var summary = document.createElement('div');
      summary.className = 'lineage-summary';
      summary.innerHTML = '<span>' + total + ' 段对话</span><span>' + groups.length + ' 天</span><span>点一条继续</span>';
      box.appendChild(summary);
      groups.forEach(function (g) {
        var h = document.createElement('div');
        h.className = 'lineage-day';
        var label = dayLabel(g.dt);
        var week = ['周日','周一','周二','周三','周四','周五','周六'][g.dt.getDay()];
        h.innerHTML = '<b>' + label + '</b><span>' + week + ' · ' + (g.dt.getMonth() + 1) + '月' + g.dt.getDate() + '日</span><span class="lineage-count">' + g.items.length + '</span>';
        box.appendChild(h);
        g.items.forEach(function (it) {
          var b = document.createElement('button');
          b.className = 'lineage-item' + (it.path === S.sessionFile ? ' on' : '');
          var dot = document.createElement('span'); dot.className = 'lineage-dot';
          var main = document.createElement('span'); main.className = 'lineage-main';
          var n = document.createElement('span'); n.className = 'lineage-name'; n.textContent = it.name || '未命名会话';
          var sub = document.createElement('span'); sub.className = 'lineage-sub';
          try {
            var d2 = new Date(it.time);
            sub.textContent = d2.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + (it.size ? ' · ' + fmtBytes(it.size) : '');
          } catch (e2) { sub.textContent = ''; }
          main.appendChild(n); main.appendChild(sub);
          b.appendChild(dot); b.appendChild(main);
          if (it.path === S.sessionFile) {
            var cur = document.createElement('span'); cur.className = 'lineage-cur'; cur.textContent = '当前';
            b.appendChild(cur);
          }
          b.addEventListener('click', function () { closeLineage(); switchSession(it.path); });
          box.appendChild(b);
        });
      });
    }
    showSheetLayer($('lineageSheet'), $('lineageScrim'));
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }
  function dayLabel(dt) {
    var today = new Date(); today.setHours(0,0,0,0);
    var t = new Date(dt); t.setHours(0,0,0,0);
    var diff = Math.round((today.getTime() - t.getTime()) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff === 2) return '前天';
    if (dt.getFullYear() === new Date().getFullYear()) return (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
    return dt.getFullYear() + ' 年 ' + (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
  }
  function closeLineage() {
    hideSheetLayer($('lineageSheet'), $('lineageScrim'));
  }

  function openFork() {
    closePlus();
    closeDrawer();
    var list = $('forkList');
    list.innerHTML = '<div class="fork-empty">读取历史消息…</div>';
    showSheetLayer($('forkSheet'), $('forkScrim'));
    sendCmd('get_fork_messages', {}, function (r) {
      list.innerHTML = '';
      var msgs = (r.success && r.data && r.data.messages) || [];
      if (!msgs.length) {
        list.innerHTML = '<div class="fork-empty">还没有可编辑的用户消息。先发一条试试。</div>';
        return;
      }
      msgs.slice().reverse().forEach(function (m) {
        var b = document.createElement('button');
        b.className = 'fork-item';
        var txt = document.createElement('span');
        txt.className = 'fork-text';
        txt.textContent = m.text || '（空消息）';
        var meta = document.createElement('span');
        meta.className = 'fork-meta';
        meta.textContent = '从这条之前分叉';
        b.appendChild(txt); b.appendChild(meta);
        b.addEventListener('click', function () { chooseFork(m); });
        list.appendChild(b);
      });
    });
  }
  function closeFork() {
    hideSheetLayer($('forkSheet'), $('forkScrim'));
  }
  function chooseFork(m) {
    closeFork();
    sendCmd('fork', { entryId: m.entryId }, function (r) {
      if (!r.success) { toast(r.error || '分叉失败'); return; }
      if (r.data && r.data.cancelled) { toast('分叉被取消'); return; }
      var text = (r.data && r.data.text) || m.text || '';
      S.streaming = false;
      S.current = null;
      setSendStop(false);
      setStatus('live', '就绪');
      chat.innerHTML = '';
      input.value = text;
      autoGrow();
      updateSendBtn();
      sendCmd('get_messages');
      sendCmd('get_state');
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 120);
      toast('已分叉到新会话，原文已填入输入框');
    });
  }

  function closeUsage() {
    hideSheetLayer($('usageSheet'), $('usageScrim'));
  }
  function renderUsage(d) {
    var box = $('usageBody');
    if (!box) return;
    d = d || {};
    var cu = d.contextUsage || {};
    var tk = d.tokens || {};
    var ctxTokens = Math.round(Number(cu.tokens) || 0);
    var ctxWindow = Number(cu.contextWindow) || 0;
    var pct = Math.max(0, Math.min(100, Number(cu.percent) || (ctxWindow ? ctxTokens / ctxWindow * 100 : 0)));
    var input = Number(tk.input) || 0;
    var output = Number(tk.output) || 0;
    var cacheRead = Number(tk.cacheRead) || 0;
    var cacheWrite = Number(tk.cacheWrite) || 0;
    var total = input + output + cacheRead + cacheWrite;
    var model = S.model ? (S.model.name || S.model.id) : '未选择模型';
    var provider = S.model && S.model.provider ? S.model.provider : '—';

    box.innerHTML = '';
    var hero = document.createElement('div');
    hero.className = 'usage-hero';
    var ring = document.createElement('div');
    ring.className = 'usage-ring';
    ring.style.setProperty('--pct', pct.toFixed(1));
    var ringInner = document.createElement('div');
    ringInner.className = 'usage-ring-inner';
    var pctEl = document.createElement('b');
    pctEl.textContent = Math.round(pct) + '%';
    var pctLabel = document.createElement('span');
    pctLabel.textContent = '上下文';
    ringInner.appendChild(pctEl); ringInner.appendChild(pctLabel);
    ring.appendChild(ringInner);
    var heroMeta = document.createElement('div');
    heroMeta.className = 'usage-hero-meta';
    var line1 = document.createElement('b'); line1.textContent = model;
    var line2 = document.createElement('span');
    line2.textContent = provider + ' · ' + (ctxWindow ? (fmtK(ctxTokens) + ' / ' + fmtK(ctxWindow) + ' tokens') : '上下文未知');
    var line3 = document.createElement('span');
    line3.className = 'usage-cost';
    line3.textContent = '$' + Number(d.cost || 0).toFixed(4);
    heroMeta.appendChild(line1); heroMeta.appendChild(line2); heroMeta.appendChild(line3);
    hero.appendChild(ring); hero.appendChild(heroMeta);
    box.appendChild(hero);

    var grid = document.createElement('div');
    grid.className = 'usage-grid';
    [['输入', input], ['输出', output], ['缓存读', cacheRead], ['缓存写', cacheWrite]].forEach(function (pair) {
      var cell = document.createElement('div');
      cell.className = 'usage-cell';
      var label = document.createElement('span'); label.textContent = pair[0];
      var val = document.createElement('b'); val.textContent = fmtK(pair[1]);
      cell.appendChild(label); cell.appendChild(val);
      grid.appendChild(cell);
    });
    box.appendChild(grid);

    var bars = document.createElement('div');
    bars.className = 'usage-bars';
    [['输入', input, 'bar-in'], ['输出', output, 'bar-out'], ['缓存读', cacheRead, 'bar-cache'], ['缓存写', cacheWrite, 'bar-write']].forEach(function (row, idx) {
      var wrap = document.createElement('div');
      wrap.className = 'usage-bar-row';
      var head = document.createElement('div'); head.className = 'usage-bar-head';
      var name = document.createElement('span'); name.textContent = row[0];
      var num = document.createElement('span'); num.textContent = fmtK(row[1]);
      head.appendChild(name); head.appendChild(num);
      var track = document.createElement('div'); track.className = 'usage-bar-track';
      var fill = document.createElement('i'); fill.className = 'usage-bar-fill ' + row[2];
      var pct = total > 0 ? Math.max(2, row[1] / total * 100) / 100 : 0;
      fill.style.transform = 'scaleX(' + pct + ')';
      track.appendChild(fill);
      wrap.appendChild(head); wrap.appendChild(track);
      bars.appendChild(wrap);
      if (!curveReduced() && fill.animate) {
        fill.animate([
          { transform: 'scaleX(0)' },
          { transform: 'scaleX(' + pct + ')' }
        ], { duration: 520, delay: 60 + idx * 55, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
      }
    });
    box.appendChild(bars);

    var foot = document.createElement('div');
    foot.className = 'usage-foot';
    foot.textContent = '会话 · ' + (S.sessionFile ? S.sessionFile.split('/').pop() : '尚未保存') + ' · 合计 ' + fmtK(total) + ' tokens';
    box.appendChild(foot);
  }
  function fmtK(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return String(Math.round(n));
  }
  function loadUsage() {
    sendCmd('get_session_stats', {}, function (r) {
      if (r.success) renderUsage(r.data || {});
      else toast('读取统计失败：' + (r.error || ''));
    });
  }
  function openUsage() {
    closeDrawer();
    renderUsage({});
    showSheetLayer($('usageSheet'), $('usageScrim'));
    loadUsage();
  }
  function jumpToBookmark(text) {
    var needle = String(text || '').trim().slice(0, 80);
    if (!needle) return;
    var msgs = Array.prototype.slice.call(document.querySelectorAll('.msg'));
    var hit = msgs.filter(function (el) { return (el.textContent || '').indexOf(needle) >= 0; })[0];
    if (!hit) { toast('在当前会话里找不到这条消息'); return; }
    try { hit.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { hit.scrollIntoView(); }
    hit.classList.add('flash');
    setTimeout(function () { hit.classList.remove('flash'); }, 1600);
  }

  function closeBookmarks(keepDock) {
    hideSheetLayer($('bookmarkSheet'), $('bookmarkScrim'));
    document.body.classList.remove('tab-bookmarks');
    if (!keepDock) setDock('chat');
  }
  function renderBookmarks() {
    var box = $('bookmarkList');
    if (!box) return;
    box.innerHTML = '';
    var arr = getBookmarks();
    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'bookmark-empty';
      empty.innerHTML = icon('bookmark');
      var emptyHint = document.createElement('span');
      emptyHint.textContent = '还没有收藏。在消息下面点收藏图标，把有用的回答存起来。';
      empty.appendChild(emptyHint);
      box.appendChild(empty);
      return;
    }
    arr.slice().reverse().forEach(function (b) {
      var el = document.createElement('div');
      el.className = 'bookmark-item';
      var text = document.createElement('div');
      text.className = 'bookmark-text';
      text.textContent = (b.text || '').slice(0, 220);
      text.title = '跳到这条消息';
      text.addEventListener('click', function () {
        if (b.session && b.session !== S.sessionFile) {
          switchSession(b.session, function () { jumpToBookmark(b.text); });
        } else {
          jumpToBookmark(b.text);
        }
      });
      var meta = document.createElement('div');
      meta.className = 'bookmark-meta ' + (b.role || '');
      try { meta.textContent = (b.role === 'user' ? '你' : 'Pi') + ' · ' + new Date(b.time || 0).toLocaleString(); } catch (e) { meta.textContent = b.role || ''; }
      var acts = document.createElement('div');
      acts.className = 'bookmark-acts';
      var cp = document.createElement('button'); cp.className = 'set-btn'; cp.textContent = '复制';
      cp.addEventListener('click', function () { try { bridge.copyText(b.text || ''); toast('已复制'); } catch (e) {} });
      var del = document.createElement('button'); del.className = 'set-btn'; del.textContent = '移出收藏';
      del.addEventListener('click', function () {
        var r = {};
        try { r = JSON.parse(bridge.deleteBookmark(b.id) || '{}'); } catch (e) {}
        if (r.ok) { invalidateBookmarks(); renderBookmarks(); } else toast(r.error || '删除失败');
      });
      acts.appendChild(cp); acts.appendChild(del);
      el.appendChild(text); el.appendChild(meta); el.appendChild(acts);
      box.appendChild(el);
    });
  }
  function openBookmarks() {
    closeDrawer();
    closeProjectSheet(true);
    closeSettings(true);
    invalidateBookmarks();
    renderBookmarks();
    document.body.classList.add('tab-bookmarks');
    // Bookmarks is a dock tab page: no scrim, but clear any pending close.
    resetSheetEl($('bookmarkScrim'));
    if ($('bookmarkScrim')) $('bookmarkScrim').classList.add('hidden');
    showSheetLayer($('bookmarkSheet'), null);
    setDock('bookmarks', true);
  }

  var CONFIG_NAME = 'mcp.json';
  function openConfigEditor(name, title, hint) {
    CONFIG_NAME = name || 'mcp.json';
    $('configTitle').textContent = title || 'Pi 配置';
    $('configHint').textContent = hint || '';
    var d = {};
    try { d = JSON.parse(bridge.readPiConfig(CONFIG_NAME) || '{}'); } catch (e) { d = {}; }
    if (!d.ok) { toast(d.error || '读取失败'); return; }
    $('configText').value = d.content || '';
    closePlus();
    showSheetLayer($('configSheet'), $('configScrim'));
  }
  function closeConfigEditor() {
    hideSheetLayer($('configSheet'), $('configScrim'));
  }
  function saveConfigEditor() {
    var r = {};
    try { r = JSON.parse(bridge.savePiConfig(CONFIG_NAME, $('configText').value) || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r.ok) { toast(r.error || '保存失败'); return; }
    closeConfigEditor();
    toast('已保存，重启 Pi 后生效');
    restartRpc();
  }

  function openProjects() {
    closeDrawer();
    var list = $('projectList');
    list.innerHTML = '';
    var arr = [];
    try { arr = JSON.parse(bridge.listProjects() || '[]'); } catch (e) { arr = []; }
    var curPath = '';
    try { curPath = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) {}
    var current = arr.filter(function (p) { return p.current; })[0] || arr[0] || null;

    if (current) {
      var hero = document.createElement('div');
      hero.className = 'project-hero';
      hero.innerHTML = '<span class="project-hero-ico">' + icon('folder') + '</span>' +
        '<span class="project-hero-main"><b></b><small></small></span><span class="project-badge">当前</span>';
      hero.querySelector('b').textContent = current.name || '工作区根目录';
      hero.querySelector('small').textContent = curPath || '';
      list.appendChild(hero);
    }

    var sec = document.createElement('div');
    sec.className = 'project-sec';
    sec.textContent = '切换项目';
    list.appendChild(sec);

    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'project-empty';
      empty.textContent = '工作区里还没有子文件夹。新建一个项目，Pi 和终端就会切到那个目录工作。';
      list.appendChild(empty);
    } else {
      arr.forEach(function (p) {
        var b = document.createElement('button');
        b.className = 'project-item' + (p.current ? ' on' : '');
        var ico = document.createElement('span');
        ico.className = 'project-ico';
        ico.innerHTML = icon(p.path ? 'projects' : 'folder');
        var main = document.createElement('span');
        main.className = 'project-main';
        var n = document.createElement('b'); n.textContent = p.name || p.path || '项目';
        var sub = document.createElement('small');
        sub.textContent = p.path ? ('工作区 / ' + p.path) : '工作区根目录，所有项目都在这里';
        main.appendChild(n); main.appendChild(sub);
        var mark = document.createElement('span');
        mark.className = p.current ? 'project-check on' : 'project-check';
        mark.textContent = p.current ? '✓' : '›';
        b.appendChild(ico); b.appendChild(main); b.appendChild(mark);
        b.addEventListener('click', function () {
          if (p.current) { closeProjectSheet(); return; }
          var r = {};
          try { r = JSON.parse(bridge.selectProject(p.path || '') || '{}'); } catch (e) {}
          if (!r.ok) { toast(r.error || '切换失败'); return; }
          closeProjectSheet();
          toast('已切换到 ' + (p.name || '工作区根目录'));
          try { $('workspacePath').textContent = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e2) {}
          try { $('subtitle').textContent = (p.name || 'workspace'); } catch (e2) {}
          restartRpc();
        });
        list.appendChild(b);
      });
    }

    var add = document.createElement('button');
    add.className = 'project-new';
    add.innerHTML = icon('plus') + '<span>新建项目</span><small>在工作区里建一个独立文件夹</small>';
    add.addEventListener('click', function () {
      piPrompt('项目名称', '').then(function (v) {
        if (v == null) return;
        v = (v || '').trim();
        if (!v) { toast('名称不能为空'); return; }
        if (/[/\\]/.test(v) || v === '.' || v === '..' || v.charAt(0) === '.') { toast('名称不能包含斜杠，也不能以点开头'); return; }
        var r = {};
        try { r = JSON.parse(bridge.selectProject(v) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        closeProjectSheet();
        toast('已创建并切换到 ' + v);
        try { $('subtitle').textContent = v; } catch (e2) {}
        restartRpc();
      });
    });
    list.appendChild(add);
    closeBookmarks(true);
    closeSettings(true);
    document.body.classList.add('tab-projects');
    // Projects is a dock tab page: no scrim, but clear any pending close.
    resetSheetEl($('projectScrim'));
    if ($('projectScrim')) $('projectScrim').classList.add('hidden');
    showSheetLayer($('projectSheet'), null);
    setDock('projects', true);
  }
  function closeProjectSheet(keepDock) {
    hideSheetLayer($('projectSheet'), $('projectScrim'));
    document.body.classList.remove('tab-projects');
    if (!keepDock) setDock('chat');
  }
  function openPlus() {
    closeDrawer();
    var v = $('plusModelVal');
    if (v) v.textContent = S.model ? (S.model.name || S.model.id) : '';
    renderThinking();
    loadThinkingLevels();
    showSheetLayer($('plusSheet'), $('plusScrim'));
  }
  function closePlus() {
    hideSheetLayer($('plusSheet'), $('plusScrim'));
  }
  function runPlusCommand(cmd) {
    closePlus();
    if (cmd === '/config') { openSettings(); return; }
    if (cmd === '/context' || cmd === '/cost' || cmd === '/usage') {
      sendCmd('get_session_stats', {}, function (r) {
        if (r.success) statsNotice();
        else toast('读取统计失败：' + (r.error || ''));
      });
      return;
    }
    if (cmd === '/compact') {
      addNotice('正在压缩上下文…');
      sendCmd('compact', {}, function (r) {
        if (!r.success) toast('压缩失败：' + (r.error || ''));
      });
      return;
    }
    if (cmd === '/mcp') {
      openConfigEditor('mcp.json', 'MCP 服务器', '格式：{"mcpServers":{"名字":{"command":"命令","args":[],"env":{}}}}。保存后重启 Pi。');
      return;
    }
    if (cmd === '/agents') {
      addNotice('子代理：直接在对话里让 Pi 把任务分派给子代理即可；详细记录在 Pi 会话目录里。');
      return;
    }
    sendCmd('prompt', { message: cmd });
  }

  // ---------------- first-run welcome / setup wizard ----------------
  var welcomeStep = 0;
  var welcomeCurveRaf = 0;
  function welcomeVisible() {
    var el = $('welcome');
    return !!el && !el.classList.contains('hidden');
  }
  function welcomeAuth() {
    try { return !!(bridge && bridge.authConfigured && bridge.authConfigured()); } catch (e) { return false; }
  }
  function welcomeBattery() {
    try { return !!(bridge && bridge.isIgnoringBatteryOptimizations && bridge.isIgnoringBatteryOptimizations()); } catch (e) { return false; }
  }
  function welcomePrimary() {
    if (welcomeStep === 0) { welcomeGo(1); return; }
    if (welcomeStep === 1) {
      if (welcomeAuth()) welcomeGo(2); else openLogin('key');
      return;
    }
    if (welcomeStep === 2) { welcomeGo(3); return; }
    closeWelcome(true);
  }
  function welcomeSecondary() {
    if (welcomeStep === 1) {
      if (welcomeAuth()) openLogin('key'); else welcomeGo(2);
      return;
    }
    if (welcomeStep === 2) {
      var ok = true;
      try { ok = bridge.requestIgnoreBatteryOptimizations(); } catch (e) { ok = false; }
      if (ok === false) toast('无法打开电池设置，请到系统设置里手动允许');
      else toast('已打开电池设置，返回后会自动刷新');
      return;
    }
    if (welcomeStep === 3) { refreshWelcomeStatus(); toast('已重新检查配置'); }
  }
  function welcomeGo(step) {
    welcomeStep = Math.max(0, Math.min(3, step));
    Array.prototype.forEach.call(document.querySelectorAll('#welcome .w-step'), function (el) {
      el.classList.toggle('on', Number(el.getAttribute('data-step')) === welcomeStep);
    });
    var prog = $('wProgress');
    if (prog) prog.setAttribute('aria-valuenow', String(welcomeStep + 1));
    Array.prototype.forEach.call(document.querySelectorAll('#wProgress i'), function (el, i) {
      el.classList.toggle('on', i <= welcomeStep);
      el.classList.toggle('cur', i === welcomeStep);
    });
    $('wBack').classList.toggle('hidden', welcomeStep === 0);
    $('wSkip').classList.toggle('hidden', welcomeStep === 3);
    try { $('wScroll').scrollTop = 0; } catch (e) {}
    renderWelcomeFooter();
  }
  function renderWelcomeFooter() {
    var auth = welcomeAuth();
    var primary = $('wPrimary'), secondary = $('wSecondary');
    if (!primary || !secondary) return;
    secondary.classList.add('hidden');
    if (welcomeStep === 0) {
      primary.textContent = '开始设置';
    } else if (welcomeStep === 1) {
      primary.textContent = auth ? '继续' : '配置接口';
      if (!auth) {
        secondary.textContent = '稍后配置';
        secondary.classList.remove('hidden');
      }
    } else if (welcomeStep === 2) {
      primary.textContent = '继续';
      if (!welcomeBattery()) {
        secondary.textContent = '去设置电池';
        secondary.classList.remove('hidden');
      }
    } else {
      primary.textContent = '开始使用';
      secondary.textContent = '重新检查';
      secondary.classList.remove('hidden');
    }
  }
  function refreshWelcomeStatus() {
    if (!welcomeVisible()) return;
    var auth = welcomeAuth();
    var bat = welcomeBattery();
    var apiTitle = $('wApiTitle'), apiDesc = $('wApiDesc'), apiDot = $('wApiDot'), apiBtn = $('wApiConfig');
    if (apiTitle) apiTitle.textContent = auth ? '已配置' : '尚未配置';
    if (apiDesc) apiDesc.textContent = auth ? '模型接口已就绪，Pi 可以直接开始工作。' : '配置后 Pi 才能调用模型。支持 Anthropic / OpenAI / 自定义兼容接口。';
    if (apiDot) apiDot.classList.toggle('ok', auth);
    if (apiBtn) apiBtn.textContent = auth ? '重新配置' : '配置接口';
    var apiNote = $('wApiNote');
    if (apiNote) apiNote.textContent = auth
      ? '接口已就绪。可以在「登录模型」里更换 Provider 或 API Key。'
      : '也可以稍后在「登录模型」里配置。没有接口时，聊天会提示先登录。';
    var batDesc = $('wBatteryDesc'), batBtn = $('wBatteryBtn');
    if (batDesc) batDesc.textContent = bat ? '已加入电池白名单，锁屏后更稳。' : '未加入白名单，锁屏后可能被系统停掉。';
    if (batBtn) batBtn.textContent = bat ? '已设置' : '去设置';
    var ws = '';
    try { ws = bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { ws = ''; }
    var wsShort = ws ? ws.split('/').filter(Boolean).slice(-1)[0] : '应用私有目录';
    var ww = $('wWorkspace');
    if (ww) ww.textContent = wsShort || '应用私有工作区';
    var sum = $('wSummary');
    if (sum) {
      sum.innerHTML = '';
      function row(label, value, cls) {
        var r = document.createElement('div');
        r.className = 'w-sum-row';
        var a = document.createElement('span'); a.textContent = label;
        var b = document.createElement('span'); b.textContent = value;
        if (cls) b.className = cls;
        r.appendChild(a); r.appendChild(b);
        sum.appendChild(r);
      }
      row('模型接口', auth ? '已配置' : '稍后配置', auth ? 'ok' : 'warn');
      row('电池优化', bat ? '已加入白名单' : '未设置', bat ? 'ok' : 'warn');
      row('工作区', wsShort || '应用私有目录');
    }
    renderWelcomeFooter();
  }
  function closeTransientOverlays() {
    function safe(fn) { try { if (fn) fn(); } catch (e) {} }
    safe(closeDrawer);
    safe(closeSheet);
    safe(closeSessions);
    safe(closeLineage);
    safe(closeFork);
    safe(closeThinkSheet);
    safe(closeBookmarks);
    safe(closeUsage);
    safe(closeSchedules);
    safe(closeProjectSheet);
    safe(closeConfigEditor);
    safe(closeExtensions);
    safe(closeDiagnostics);
    safe(closeSearch);
    safe(closeLibrary);
    safe(closeSettings);
    safe(function () { if ($('dlgBox') && !$('dlgBox').classList.contains('hidden')) closeDlg(null); });
    safe(function () { if ($('loginSheet') && !$('loginSheet').classList.contains('hidden')) { if (S.authActive) cancelAuth(); else closeLogin(); } });
    safe(closeFiles);
    safe(function () { termPage.classList.add('hidden'); });
    safe(function () { setDock('chat'); });
  }
  function openWelcome(force) {
    try { if (bridge && bridge.requestNotifPermission) bridge.requestNotifPermission(); } catch (e) {}
    var el = $('welcome');
    if (!el) return;
    closeTransientOverlays();
    el.classList.remove('hidden');
    document.body.classList.add('welcome-open');
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(false); } catch (e) {}
    welcomeGo(0);
    refreshWelcomeStatus();
    startWelcomeCurve();
  }
  function closeWelcome(done) {
    var el = $('welcome');
    if (!el || el.classList.contains('hidden')) return;
    el.classList.add('hidden');
    document.body.classList.remove('welcome-open');
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(currentThemeLight()); } catch (e) {}
    stopWelcomeCurve();
    if (done) {
      try { bridge.completeOnboarding && bridge.completeOnboarding(); } catch (e) {}
    }
    try { bridge.ready(80, 24); } catch (e) {}
    if (!S.rpcRunning) startRpc();
    try { if (!input.value) input.focus(); } catch (e) {}
  }
  function startWelcomeCurve() {
    stopWelcomeCurve();
    var c = $('wCurve');
    if (!c || !c.getContext) return;
    var ctx = c.getContext('2d');
    if (!ctx) return;
    var reduce = false;
    try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
    var start = (window.performance && performance.now) ? performance.now() : Date.now();
    function frame(now) {
      if (!welcomeVisible()) { welcomeCurveRaf = 0; return; }
      var w = c.width, h = c.height;
      ctx.clearRect(0, 0, w, h);
      var elapsed = ((now || Date.now()) - start) / 1000;
      var t = reduce ? 0 : elapsed;
      var cx = w / 2, cy = h / 2, k = w / 100 * 2.8;
      var base = 7, detail = 3, petals = 7;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * 0.12);
      var span = Math.PI * 2 * 0.52;
      var head = t * 0.5;
      var N = 54;
      for (var i = 0; i < N; i++) {
        var p = head - (i / N) * span;
        var s = 0.86 + 0.14 * Math.sin(t * 1.2);
        var x = (base * Math.cos(p) - detail * s * Math.cos(petals * p)) * k;
        var y = (base * Math.sin(p) - detail * s * Math.sin(petals * p)) * k;
        var a = (1 - i / N) * 0.55;
        ctx.fillStyle = 'rgba(228,184,99,' + (a * 1.5).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(x, y, i < 3 ? 2.2 : 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      for (var j = 0; j <= 180; j++) {
        var pp = j / 180 * Math.PI * 2;
        var xx = (base * Math.cos(pp) - detail * Math.cos(petals * pp)) * k;
        var yy = (base * Math.sin(pp) - detail * Math.sin(petals * pp)) * k;
        if (j === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
      }
      ctx.strokeStyle = 'rgba(228,184,99,.13)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      if (!reduce) welcomeCurveRaf = requestAnimationFrame(frame);
    }
    welcomeCurveRaf = requestAnimationFrame(frame);
  }
  function stopWelcomeCurve() {
    if (welcomeCurveRaf) {
      try { cancelAnimationFrame(welcomeCurveRaf); } catch (e) {}
      welcomeCurveRaf = 0;
    }
  }
  window.piCurve = { start: curveStart, stop: curveStop };
  window.piOpenWelcome = function (force) { openWelcome(force); };
  window.piSetDock = function (name, animate) { setDock(name, animate); };
  window.piNativeTab = function (index) {
    var names = ['chat', 'projects', 'bookmarks', 'settings'];
    activateDockTab(names[index] || 'chat');
  };
  function nativeDockVisible(v) {
    try { if (bridge && bridge.dockVisible) bridge.dockVisible(!!v); } catch (e) {}
  }
  function nativeModalOpen() {
    // The glass editor keeps the native dock as its live preview.
    var ge = document.getElementById('glassEditor');
    if (ge && !ge.classList.contains('hidden')) return false;
    // 项目/收藏/设置是底部 tab 页面，dock 要保持可见；这里只列真正的临时浮层
    var ids = ['welcome', 'loginSheet', 'plusSheet', 'searchSheet', 'extuiSheet', 'dlgBox',
      'configSheet', 'modelSheet', 'sessionSheet', 'thinkSheet', 'forkSheet', 'usageSheet',
      'schedSheet', 'lineageSheet', 'extSheet', 'diagSheet', 'filesPage', 'termPage', 'drawer',
      'librarySheet', 'artifactSheet'];
    for (var i = 0; i < ids.length; i++) {
      var el = $(ids[i]);
      if (el && !el.classList.contains('hidden')) return true;
    }
    // 设置页里的选择器弹层仍是临时浮层，收起时 dock 再回来
    if (document.body.classList.contains('settings-picker-open')) return true;
    return false;
  }
  var kbdLatched = false;
  function keyboardOpen() {
    try {
      var vv = window.visualViewport;
      if (!vv) return false;
      var gap = window.innerHeight - vv.height - (vv.offsetTop || 0);
      // 键盘弹出/收起是动画过程，单阈值会让输入框在 86px 与 6px 之间来回跳。
      // 开：>150px 才认定；关：<64px 才解除。
      if (gap > 150) kbdLatched = true;
      else if (gap < 64) kbdLatched = false;
      return kbdLatched;
    } catch (e) { return false; }
  }
  var dockSig = '';
  function syncNativeDock() {
    var kbd = keyboardOpen();
    var modal = nativeModalOpen();
    var sig = (kbd ? '1' : '0') + (modal ? '1' : '0');
    if (sig === dockSig) return;
    dockSig = sig;
    try { document.body.classList.toggle('kbd-open', kbd); } catch (e) {}
    nativeDockVisible(!modal && !kbd);
    syncChatPadding();
  }
  function installNativeDockWatch() {
    if (!document.body || !window.MutationObserver) return;
    var timer = 0;
    try {
      new MutationObserver(function () {
        clearTimeout(timer);
        timer = setTimeout(syncNativeDock, 60);
      }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    } catch (e) {}
    var scrollTimer = 0;
    function refreshGlassBands() {
      try { if (bridge && bridge.dockRefresh) bridge.dockRefresh(); } catch (e) {}
    }
    document.addEventListener('scroll', function (e) {
      // 只有聊天主列表滚动才值得重拍底栏背景；textarea / statusLine 的滚动
      // 事件以前也会触发整张 WebView 抓图，这是输入时掉帧的主要来源之一。
      var t = e.target;
      if (t !== chatScroll && t !== document) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(refreshGlassBands, 200);
    }, true);
    try {
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', function () {
          syncNativeDock();
          scheduleComposerRect();
        });
      }
    } catch (e) {}
    syncNativeDock();
  }
  window.piDockMetrics = function () {
    function rect(el) {
      if (!el) return null;
      var b = el.getBoundingClientRect();
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
    }
    var inner = document.querySelector('#dock .dock-inner');
    return {
      dock: rect(inner),
      blob: rect(document.getElementById('dockBlob')),
      items: Array.prototype.map.call(document.querySelectorAll('#dock .dock-item'), function (b) {
        var label = b.querySelector('.dock-label');
        return { name: b.getAttribute('data-dock'), on: b.classList.contains('on'), rect: rect(b), label: label ? label.textContent : '' };
      })
    };
  };
  window.piOnResume = function () {
    if (welcomeVisible()) refreshWelcomeStatus();
    // Pick up a native/settings change to parallel_slots without a reload.
    try {
      if (bridge && bridge.getParallelSlots) {
        var n = parseInt(bridge.getParallelSlots(), 10) || 1;
        if (n !== parallelLimit) applyParallelLimit(n);
      }
    } catch (e) {}
  };

  window.piSettingsBridge = {
    getSettings: function () { try { return JSON.parse(bridge.getPiSettings() || '{}'); } catch (e) { return {}; } },
    setPref: function (k, v) { savePiPref(k, v); },
    setAllApprovals: function (on) { setAllApprovals(on); },
    modelName: function () { return S.model ? (S.model.name || S.model.id) : '未选择'; },
    workspace: function () { try { return bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { return ''; } },
    openFiles: function () { if (window.miuixSettings) window.miuixSettings.close(); openFiles(); },
    currentTheme: function () { return currentThemeLight(); },
    themeMode: function () { return currentThemeMode(); },
    currentAccent: function () { return currentAccent(); },
    currentFont: function () { return currentChatFont(); },
    isCompact: function () { return document.body.classList.contains('compact'); },
    applyTheme: function (v) { applyTheme(v); },
    applyAccent: function (v) { applyAccent(v); },
    applyFont: function (v) { applyChatFont(v); },
    applyCompact: function (v) { applyCompact(v); },
    glassMode: function () { return currentGlass(); },
    glassPercent: function () { return currentGlassPct(); },
    sendMode: function () { return currentSendMode(); },
    applySendMode: function (m) { applySendMode(m); },
    parallelSlots: function () { return getParallelLimit(); },
    setParallelSlots: function (n) { return applyParallelLimit(n); },
    applyGlass: function (p, n) { applyGlass(p, n); },
    blurEnabled: function () { return blurEnabled(); },
    floatDock: function () { return floatDockEnabled(); },
    liquidGlass: function () { return liquidGlassEnabled(); },
    predictiveBack: function () { return predictiveBackEnabled(); },
    edgeSwipe: function () { return swipeGestureEnabled(); },
    uiScale: function () { return currentUiScale(); },
    applyBlur: function (on) { applyBlur(on); },
    applyFloatDock: function (on) { applyFloatDock(on); },
    applyLiquidGlass: function (on) { applyLiquidGlass(on); },
    applyPredictiveBack: function (on) { applyPredictiveBack(on); },
    applySwipeGesture: function (on) { applySwipeGesture(on); },
    applyUiScale: function (n) { applyUiScale(n); },
    toast: function (m) { toast(m); },
    openModel: function () { closeSettings(); openSheet(); },
    openProvider: function () { closeSettings(); openLogin('key'); },
    openConfig: function (n, ti, h) { closeSettings(); openConfigEditor(n, ti, h); },
    openWelcome: function () { closeSettings(); openWelcome(true); },
    closeSettingsOverlay: function () { closeSettings(); },
    openDiagnostics: function () { closeSettings(); openDiagnostics(); },
    restart: function () { closeSettings(); restartRpc(); },
    openUrl: function (u) { try { if (bridge.openUrl) bridge.openUrl(u); } catch (e) {} },
    newSession: function () { closeSettings(); newSession(); },
  };

  function loadPiSettings() {
    var s = {};
    try { s = JSON.parse(bridge.getPiSettings() || '{}'); } catch (e) { s = {}; }
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref]'), function (b) {
      var k = b.getAttribute('data-pref');
      setSwitch(b, s[k] !== false);
    });
    var td = $('thinkDefault');
    if (td) td.value = s.think_default || '';
    var cm = $('compactMode');
    if (cm) setSwitch(cm, document.body.classList.contains('compact'));
    applyAccessChip();
  }
  function savePiPref(key, value) {
    var v = (typeof value === 'boolean') ? (value ? '1' : '0') : String(value == null ? '' : value);
    if (key === 'parallel_slots') { applyParallelLimit(v); return; }
    try { if (bridge && bridge.setPiPref) bridge.setPiPref(key, v); } catch (e) {}
    if (String(key).indexOf('approve_') === 0) { try { applyAccessChip(); } catch (e) {} }
  }
  function setAllApprovals(on) {
    ['approve_tools', 'approve_bash', 'approve_edit', 'approve_write'].forEach(function (k) { savePiPref(k, on); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref^="approve_"]'), function (b) { setSwitch(b, on); });
    applyAccessChip();
    toast(on ? '已设为逐项确认' : '已全部放行，重启 Pi 生效');
  }

  function watchSettingsPicker() {
    var root = $('miuixSettingsRoot');
    if (!root || !window.MutationObserver) return;
    function sync() {
      document.body.classList.toggle('settings-picker-open', !!root.querySelector('.ms-picker-scrim'));
    }
    try { new MutationObserver(sync).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] }); } catch (e) {}
    sync();
  }
  function openSettings(section) {
    closeDrawer();
    closeProjectSheet(true);
    closeBookmarks(true);
    document.body.classList.add('settings-open');
    document.body.classList.remove('settings-picker-open');
    setDock('settings', true);
    if (window.miuixSettings && window.miuixSettings.open) { window.miuixSettings.open(section); return; }
    $('setModel').textContent = S.model ? (S.model.name || S.model.id) : '未选择';
    try { $('setWorkspace').textContent = bridge && bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { $('setWorkspace').textContent = ''; }
    applyTheme(currentThemeMode());
    applyAccent(currentAccent());
    applyChatFont(currentChatFont());
    loadPiSettings();
    saveSchedules(getSchedules());
    $('settingsScrim').classList.add('hidden');
    $('settingsSheet').classList.remove('hidden');
  }
  function closeSettings(keepDock) {
    $('settingsScrim').classList.add('hidden');
    $('settingsSheet').classList.add('hidden');
    document.body.classList.remove('settings-open');
    document.body.classList.remove('settings-picker-open');
    try { if (window.miuixSettings) window.miuixSettings.close(); } catch (e) {}
    if (!keepDock) setDock('chat');
  }

  function closeSessions() {
    hideSheetLayer($('sessionSheet'), $('sessionScrim'));
  }

  function openSessions() {
    closeDrawer();
    closeSheet();
    var list = $('sessionList');
    list.innerHTML = '';
    var arr = [];
    try {
      if (bridge && bridge.listSessions) arr = JSON.parse(bridge.listSessions() || '[]');
    } catch (e) { arr = []; }
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'session-empty';
      d.textContent = '还没有历史会话。发一条消息后会出现在这里。';
      list.appendChild(d);
    } else {
      arr.forEach(function (it) {
        var row = document.createElement('div');
        row.className = 'session-row';
        var b = document.createElement('button');
        b.className = 'session-item' + (it.path === S.sessionFile ? ' active' : '');
        var name = document.createElement('span');
        name.className = 'si-name';
        name.textContent = it.name || it.path;
        var meta = document.createElement('span');
        meta.className = 'si-meta';
        try { meta.textContent = new Date(it.time).toLocaleString(); } catch (e) { meta.textContent = ''; }
        b.appendChild(name); b.appendChild(meta);
        b.addEventListener('click', function () { switchSession(it.path); });
        var acts = document.createElement('span');
        acts.className = 'session-acts';
        var ren = document.createElement('button');
        ren.className = 'session-act';
        ren.innerHTML = icon('pencil');
        ren.title = '重命名';
        ren.addEventListener('click', function () {
          piPrompt('会话名称', it.name || '').then(function (v) {
            if (v == null) return;
            var r = {};
            try { r = JSON.parse(bridge.renameSession(it.path, v) || '{}'); } catch (e) {}
            if (!r.ok) { toast(r.error || '重命名失败'); return; }
            openSessions();
          });
        });
        var share = document.createElement('button');
        share.className = 'session-act';
        share.innerHTML = icon('share');
        share.title = '分享';
        share.addEventListener('click', function () {
          var r = {};
          try { r = JSON.parse(bridge.shareSession(it.path) || '{}'); } catch (e) {}
          if (!r.ok) toast(r.error || '分享失败');
        });
        var del = document.createElement('button');
        del.className = 'session-act danger';
        del.innerHTML = icon('trash');
        del.title = '删除';
        del.addEventListener('click', function () {
          piConfirm('删除这个会话？删了就找不回来了。', '删除', true).then(function (ok) {
            if (!ok) return;
            var r = {};
            try { r = JSON.parse(bridge.deleteSession(it.path) || '{}'); } catch (e) {}
            if (!r.ok) { toast(r.error || '删除失败'); return; }
            if (it.path === S.sessionFile) { S.sessionFile = ''; newSession(); }
            openSessions();
          });
        });
        acts.appendChild(share); acts.appendChild(ren); acts.appendChild(del);
        row.appendChild(b); row.appendChild(acts);
        list.appendChild(row);
      });
    }
    var q = $('sessionSearch');
    if (q) {
      q.value = '';
      q.oninput = function () {
        var s = q.value.trim().toLowerCase();
        Array.prototype.forEach.call(list.querySelectorAll('.session-row'), function (row) {
          row.style.display = !s || (row.textContent || '').toLowerCase().indexOf(s) >= 0 ? '' : 'none';
        });
      };
    }
    showSheetLayer($('sessionSheet'), $('sessionScrim'));
  }

  var draftTimer = null;
  function draftKey() { return 'pi.draft.' + (S.sessionFile || (activeSlot ? 'new' + activeSlot : 'new')); }
  function saveDraft() {
    try { localStorage.setItem(draftKey(), input.value || ''); } catch (e) {}
  }
  function loadDraft() {
    try {
      var v = localStorage.getItem(draftKey()) || '';
      if (v) { input.value = v; autoGrow(); updateSendBtn(); }
    } catch (e) {}
  }
  function clearDraft() {
    try { localStorage.removeItem(draftKey()); } catch (e) {}
  }

  function switchSession(path, done) {
    if (!path) return;
    if (S.streaming) { toast('这一轮还在跑，先停止再切换会话'); return; }
    closeSessions();
    setStatus('busy', '正在切换会话…');
    sendCmd('switch_session', { sessionPath: path }, function (r) {
      if (r.success && !(r.data && r.data.cancelled)) {
        chat.innerHTML = '';
        S.current = null;
        S.toolCards = Object.create(null);
        S.sessionFile = path;
        S.stats = null;
        input.value = '';
        loadDraft();
        updateSendBtn();
        renderStats();
        setStatus('live', '就绪');
        sendCmd('get_state');
        sendCmd('get_messages');
        sendCmd('get_session_stats');
        if (done) setTimeout(done, 500);
      } else if (r.success && r.data && r.data.cancelled) {
        toast('切换被取消');
      } else {
        toast('切换失败：' + (r.error || ''));
      }
    });
  }

  // ---------------- workspace files ----------------
  function closeFiles() {
    var fp = $('filesPage');
    if (fp) fp.classList.add('hidden');
    var pv = $('filePreview');
    if (pv) pv.classList.add('hidden');
    S.previewPath = '';
    if (S.mode === 'files') S.mode = 'chat';
  }

  function openFiles() {
    closeDrawer();
    closeSheet();
    closeSessions();
    termPage.classList.add('hidden');
    S.mode = 'files';
    $('filesPage').classList.remove('hidden');
    $('filePreview').classList.add('hidden');
    loadFiles('');
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n >= 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  function loadFiles(rel) {
    S.filesPath = rel || '';
    $('filesTitle').textContent = S.filesPath ? ('工作区 / ' + S.filesPath) : '工作区';
    var list = $('filesList');
    list.innerHTML = '';
    var arr = [];
    try {
      if (bridge && bridge.listFiles) arr = JSON.parse(bridge.listFiles(S.filesPath) || '[]');
    } catch (e) { arr = []; }
    if (!arr.length) {
      var d = document.createElement('div');
      d.className = 'files-empty';
      d.textContent = '这个目录是空的。让 Pi 写点东西，或者切到终端操作。';
      list.appendChild(d);
      return;
    }
    arr.forEach(function (it) {
      var b = document.createElement('button');
      b.className = 'file-row' + (it.dir ? ' dir' : '');
      var ico = document.createElement('span');
      ico.className = 'file-ico';
      ico.textContent = it.dir ? '▸' : (function () {
        var n = String(it.name || '').toLowerCase();
        var i = n.lastIndexOf('.');
        return i > 0 ? n.slice(i + 1, i + 4).toUpperCase() : '·';
      })();
      var main = document.createElement('span');
      main.className = 'file-main';
      var nm = document.createElement('span');
      nm.className = 'file-name';
      nm.textContent = it.name;
      var meta = document.createElement('span');
      meta.className = 'file-meta';
      meta.textContent = it.dir ? '目录' : (fmtSize(it.size) + ' · ' + new Date(it.time).toLocaleString());
      main.appendChild(nm); main.appendChild(meta);
      b.appendChild(ico); b.appendChild(main);
      b.addEventListener('click', function () {
        if (it.dir) loadFiles(it.path);
        else openPreview(it.path);
      });
      list.appendChild(b);
    });
  }

  function closePreview() {
    $('filePreview').classList.add('hidden');
    S.previewPath = '';
  }

  function openPreview(path) {
    if (!bridge || !bridge.readFile) { toast('文件接口未连接'); return; }
    var d;
    try { d = JSON.parse(bridge.readFile(path)); } catch (e) { toast('读取失败'); return; }
    if (!d || !d.ok) { toast((d && d.error) || '读取失败'); return; }
    S.previewPath = path;
    S.previewData = d;
    S.previewEditing = false;
    $('previewEdit').textContent = '编辑';
    $('previewEdit').classList.toggle('hidden', d.type === 'image');
    $('previewTitle').textContent = d.name || path;
    var body = $('previewBody');
    body.innerHTML = '';
    if (d.truncated) {
      var note = document.createElement('div');
      note.className = 'preview-note';
      note.textContent = '文件较大，只显示前 1 MB（' + fmtSize(d.size) + '）';
      body.appendChild(note);
    }
    if (d.type === 'image') {
      var img = document.createElement('img');
      img.src = 'data:' + d.mime + ';base64,' + d.data;
      img.alt = d.name || '';
      body.appendChild(img);
    } else {
      var fname = (d.name || path || '').toLowerCase();
      var ext = fname.indexOf('.') >= 0 ? fname.split('.').pop() : '';
      var rich = !d.truncated && (ext === 'md' || ext === 'markdown' || ext === 'html' || ext === 'htm');
      if (rich) {
        var toolbar = document.createElement('div');
        toolbar.className = 'preview-toolbar';
        var note = document.createElement('span');
        note.textContent = ext === 'html' || ext === 'htm' ? 'HTML 沙箱预览' : 'Markdown 预览';
        var toggle = document.createElement('button');
        toggle.className = 'chip';
        toggle.textContent = '源码';
        toolbar.appendChild(note); toolbar.appendChild(toggle);
        var view = document.createElement('div');
        view.className = 'preview-rich';
        body.appendChild(toolbar); body.appendChild(view);
        var sourceMode = false;
        var paint = function () {
          view.innerHTML = '';
          if (sourceMode) {
            view.className = 'preview-rich';
            var pre = document.createElement('pre');
            pre.className = 'preview-source';
            pre.textContent = d.content || '';
            view.appendChild(pre);
            decorateCodeBlocks(view);
            toggle.textContent = '预览';
          } else if (ext === 'html' || ext === 'htm') {
            view.className = 'preview-rich';
            var iframe = document.createElement('iframe');
            iframe.className = 'preview-html';
            iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
            iframe.srcdoc = d.content || '';
            view.appendChild(iframe);
            toggle.textContent = '源码';
          } else {
            view.className = 'preview-rich preview-md';
            view.innerHTML = md(d.content || '');
            decorateCodeBlocks(view);
            toggle.textContent = '源码';
          }
        };
        toggle.addEventListener('click', function () { sourceMode = !sourceMode; paint(); });
        paint();
      } else {
        var pre = document.createElement('pre');
        pre.textContent = d.content || '';
        body.appendChild(pre);
        decorateCodeBlocks(body);
      }
    }
    $('filePreview').classList.remove('hidden');
    body.scrollTop = 0;
  }

  function togglePreviewEdit() {
    var d = S.previewData;
    if (!d || d.type === 'image') return;
    var body = $('previewBody');
    if (!S.previewEditing) {
      S.previewEditing = true;
      body.innerHTML = '';
      var ta = document.createElement('textarea');
      ta.id = 'previewEditor';
      ta.value = d.content || '';
      ta.spellcheck = false;
      body.appendChild(ta);
      $('previewEdit').textContent = '保存';
      ta.focus();
      return;
    }
    var ed = $('previewEditor');
    if (!ed) return;
    if (!bridge || !bridge.saveFile) { toast('保存接口未连接'); return; }
    var r;
    try { r = JSON.parse(bridge.saveFile(S.previewPath, ed.value)); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r || !r.ok) { toast((r && r.error) || '保存失败'); return; }
    d.content = ed.value;
    d.size = r.size || ed.value.length;
    d.truncated = false;
    S.previewEditing = false;
    $('previewEdit').textContent = '编辑';
    toast('已保存');
    openPreview(S.previewPath);
  }

  function filesBackAction() {
    if (!$('filePreview').classList.contains('hidden')) { closePreview(); return true; }
    var fp = $('filesPage');
    if (fp && !fp.classList.contains('hidden')) {
      if (S.filesPath) {
        var i = S.filesPath.lastIndexOf('/');
        loadFiles(i >= 0 ? S.filesPath.slice(0, i) : '');
      } else {
        closeFiles();
      }
      return true;
    }
    return false;
  }

  // ---------------- graphical login ----------------
  function stripAnsiJs(s) {
    return String(s || '')
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
      .replace(/\x1b[()][A-Za-z0-9]/g, '')
      .replace(/\r/g, '');
  }

  function openLogin(tab) {
    closeDrawer();
    closeSheet();
    renderOAuthProviders();
    renderKeyProviders();
    showSheetLayer($('loginSheet'), $('loginScrim'));
    setLoginTab(tab || 'oauth');
    if (S.authActive) {
      $('oauthFlow').classList.remove('hidden');
      updateAuthView();
    } else {
      $('oauthFlow').classList.add('hidden');
    }
  }

  function closeLogin() {
    hideSheetLayer($('loginSheet'), $('loginScrim'));
    if (welcomeVisible()) refreshWelcomeStatus();
  }

  function setLoginTab(tab) {
    var isOauth = tab === 'oauth' || !tab;
    var isKey = tab === 'key';
    var isCustom = tab === 'custom';
    $('tabOauth').classList.toggle('active', isOauth);
    $('tabKey').classList.toggle('active', isKey);
    $('tabCustom').classList.toggle('active', isCustom);
    $('oauthPane').classList.toggle('hidden', !isOauth);
    $('keyPane').classList.toggle('hidden', !isKey);
    $('customPane').classList.toggle('hidden', !isCustom);
    if (isCustom) renderCustomProviders($('customExisting').value);
  }

  function renderOAuthProviders() {
    var box = $('oauthProviders');
    if (box.childNodes.length) return;
    OAUTH_PROVIDERS.forEach(function (p) {
      var b = document.createElement('button');
      b.className = 'provider-btn';
      b.innerHTML = '<span class="p-name"></span><span class="p-note"></span>';
      b.querySelector('.p-name').textContent = p.name;
      b.querySelector('.p-note').textContent = p.note;
      b.addEventListener('click', function () { startOAuthFlow(p.id, p.name); });
      box.appendChild(b);
    });
  }

  var customProviderCache = [];
  function renderCustomProviders(selectId) {
    var sel = $('customExisting');
    if (!sel) return;
    customProviderCache = [];
    try {
      if (bridge && bridge.listCustomProviders) {
        customProviderCache = JSON.parse(bridge.listCustomProviders() || '[]') || [];
      }
    } catch (e) { customProviderCache = []; }
    sel.innerHTML = '';
    var opt0 = document.createElement('option');
    opt0.value = '';
    opt0.textContent = customProviderCache.length ? '＋ 新建接口' : '还没有保存的接口';
    sel.appendChild(opt0);
    customProviderCache.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      var n = (p.models || []).length;
      o.textContent = (p.name || p.id) + ' · ' + n + ' 个模型';
      sel.appendChild(o);
    });
    if (selectId) sel.value = selectId;
    if (sel._dd) sel._dd.sync();
  }

  function fillCustomProvider(id) {
    var p = null;
    for (var i = 0; i < customProviderCache.length; i++) {
      if (customProviderCache[i].id === id) { p = customProviderCache[i]; break; }
    }
    if (!p) {
      $('customId').value = ''; $('customName').value = ''; $('customUrl').value = '';
      $('customApi').value = 'openai-completions'; $('customKey').value = '';
      $('customKey').placeholder = '可选';
      $('customModels').value = ''; $('customCtx').value = '';
      $('customError').textContent = '';
      return;
    }
    $('customId').value = p.id || '';
    $('customName').value = p.name || '';
    $('customUrl').value = p.baseUrl || '';
    $('customApi').value = p.api || 'openai-completions';
    $('customKey').value = '';
    $('customKey').placeholder = p.hasKey ? '已保存，留空保持不变' : '可选';
    $('customModels').value = (p.models || []).join(', ');
    $('customCtx').value = p.contextWindow || '';
    $('customError').textContent = '';
  }

  // ---- custom dropdowns (system <select> popups look alien here) ----
  function makeDropdown(sel) {
    if (!sel || sel._dd) return sel && sel._dd;
    sel.style.display = 'none';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dd-btn';
    sel.parentNode.insertBefore(btn, sel);
    var menu = document.createElement('div');
    menu.className = 'dd-menu hidden';
    document.body.appendChild(menu);
    function label() {
      var o = sel.options[sel.selectedIndex];
      btn.textContent = o ? o.textContent : '\u2014';
    }
    function close() { menu.classList.add('hidden'); btn.classList.remove('open'); }
    function openMenu() {
      menu.innerHTML = '';
      Array.prototype.forEach.call(sel.options, function (o, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'dd-item' + (i === sel.selectedIndex ? ' on' : '');
        b.textContent = o.textContent;
        b.addEventListener('click', function () {
          sel.selectedIndex = i;
          label();
          close();
          try { sel.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
        });
        menu.appendChild(b);
      });
      var r = btn.getBoundingClientRect();
      menu.style.left = Math.round(r.left) + 'px';
      menu.style.width = Math.round(r.width) + 'px';
      menu.style.top = Math.round(r.bottom + 6) + 'px';
      menu.classList.remove('hidden');
      btn.classList.add('open');
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menu.classList.contains('hidden')) openMenu(); else close();
    });
    document.addEventListener('click', function (e) {
      if (e.target !== btn && !menu.contains(e.target)) close();
    });
    label();
    var api = { sync: label };
    sel._dd = api;
    return api;
  }

  function renderKeyProviders() {
    var sel = $('keyProvider');
    if (sel.options.length) return;
    KEY_PROVIDERS.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p[0];
      o.textContent = p[1];
      sel.appendChild(o);
    });
  }

  function resetAuthFlow() {
    S.authActive = false;
    S.authBuffer = '';
    S.authUrl = '';
    S.authProvider = '';
    S.authEnterpriseSent = false;
    $('oauthStatus').textContent = '';
    $('deviceCode').classList.add('hidden');
    $('deviceCode').textContent = '';
    $('oauthUrlRow').classList.add('hidden');
    $('oauthCodeRow').classList.add('hidden');
    $('authCode').value = '';
  }

  function startOAuthFlow(id, name) {
    for (var oi = 0; oi < SLOT_MAX; oi++) {
      if (slots[oi].streaming) { toast('会话 ' + (oi + 1) + ' 还在跑，先停止再登录'); return; }
    }
    resetAuthFlow();
    S.authActive = true;
    S.authProvider = id;
    S.rpcRunning = false;
    for (var si2 = 0; si2 < SLOT_MAX; si2++) {
      slots[si2].rpcRunning = false;
      slots[si2].started = false;
      slots[si2].turnState = 'idle';
    }
    renderSlotChips();
    setSendStop(false);
    $('oauthFlow').classList.remove('hidden');
    $('oauthStatus').textContent = '正在启动 ' + (name || id) + ' 登录…';
    setStatus('busy', '正在登录…');
    if (bridge) bridge.startOAuth(id);
  }

  function authViewStatus(text) {
    $('oauthStatus').textContent = text;
  }

  function updateAuthView() {
    if (!S.authActive) return;
    var buf = S.authBuffer;
    if (!buf) return;
    var low = buf.toLowerCase();

    var m = buf.match(/https:\/\/[^\s"'<>\u001b]+/);
    if (m) {
      var url = m[0].replace(/[),.;]+$/, '');
      if (url.indexOf('authorize') >= 0 || url.indexOf('oauth') >= 0 || url.indexOf('device') >= 0 || url.indexOf('login') >= 0 || !S.authUrl) {
        S.authUrl = url;
      }
    }

    var dev = buf.match(/(?:enter code|device code)[:\s]*([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+)/i);
    if (dev) {
      $('deviceCode').classList.remove('hidden');
      $('deviceCode').textContent = dev[1];
    }

    // GitHub Copilot 先问企业域名，留空就是 github.com
    if (/github enterprise url\/domain/i.test(buf) && !S.authEnterpriseSent) {
      S.authEnterpriseSent = true;
      if (bridge) bridge.authInput('');
    }

    var needsCode = /paste the code|code#state|final redirect|redirect url|paste the final|paste the authorization|authorization code|callback url/i.test(low);
    if (needsCode) {
      $('oauthCodeRow').classList.remove('hidden');
      $('authCode').placeholder = /redirect|callback url/i.test(low)
        ? '粘贴浏览器地址栏里的最终回调地址'
        : '粘贴页面上的授权码（code#state）';
    }

    if (S.authUrl) $('oauthUrlRow').classList.remove('hidden');

    if (needsCode) {
      authViewStatus('登录页已打开。请把页面上的授权码 / 回调地址粘贴到下面提交。');
    } else if (dev) {
      authViewStatus('在登录页里输入设备码 ' + dev[1] + '，完成后会自动继续。');
    } else if (S.authUrl) {
      authViewStatus('登录链接已生成，点“打开登录页”在应用内完成。');
    } else {
      var tail = buf.slice(-220).trim();
      if (tail) authViewStatus(tail);
    }
  }

  function submitAuthCode() {
    var v = $('authCode').value.trim();
    if (!v) { toast('先粘贴授权码或回调地址'); return; }
    if (bridge) bridge.authInput(v);
    authViewStatus('已提交，正在完成登录…');
  }

  function cancelAuth() {
    if (bridge) bridge.authCancel();
    resetAuthFlow();
    $('oauthFlow').classList.add('hidden');
    closeLogin();
    setTimeout(startRpc, 400);
  }

  function saveKey() {
    if (S.streaming) { toast('先停止当前这一轮'); return; }
    var provider = $('keyProvider').value;
    var key = $('keyInput').value.trim();
    $('keyError').textContent = '';
    if (!key) { $('keyError').textContent = 'API Key 不能为空'; return; }
    if (!bridge || !bridge.saveApiKey) { $('keyError').textContent = '运行时未连接'; return; }
    var r = bridge.saveApiKey(provider, key);
    if (r === 'ok') {
      $('keyInput').value = '';
      closeLogin();
      toast('已保存，正在连接…');
      S.pendingProvider = provider;
      S.model = null;
      setStatus('busy', '正在连接…');
      restartRpc();
      setTimeout(reload, 1200);
    } else {
      $('keyError').textContent = String(r || '保存失败');
    }
  }

  function saveCustom() {
    if (S.streaming) { toast('先停止当前这一轮'); return; }
    var id = $('customId').value.trim().toLowerCase();
    var name = $('customName').value.trim();
    var url = $('customUrl').value.trim();
    var api = $('customApi').value;
    var key = $('customKey').value.trim();
    var modelsCsv = $('customModels').value.trim();
    var ctx = parseTokenNum($('customCtx').value || '0');
    $('customError').textContent = '';
    if (!id) { $('customError').textContent = '标识不能为空'; return; }
    if (!url) { $('customError').textContent = '接口地址不能为空'; return; }
    if (!modelsCsv) { $('customError').textContent = '至少填一个模型 ID'; return; }
    if (!bridge || !bridge.saveCustomProvider) { $('customError').textContent = '运行时未连接'; return; }
    var r = bridge.saveCustomProvider(id, name, url, api, key, modelsCsv, isNaN(ctx) ? 0 : ctx);
    if (r === 'ok') {
      closeLogin();
      toast('接口已保存，正在连接…');
      S.pendingProvider = id;
      S.model = null;
      setStatus('busy', '正在连接…');
      restartRpc();
      setTimeout(reload, 1800);
    } else {
      $('customError').textContent = String(r || '保存失败');
    }
  }

  function piAuthLine(text) {
    if (!S.authActive) return;
    var clean = stripAnsiJs(text);
    if (!clean) return;
    S.authBuffer += clean;
    if (S.authBuffer.length > 8000) S.authBuffer = S.authBuffer.slice(-8000);
    updateAuthView();
  }

  function piAuthState(state, detail) {
    if (state === 'running') {
      setStatus('busy', '正在登录…');
      authViewStatus('等待授权…');
    } else if (state === 'success') {
      resetAuthFlow();
      $('oauthFlow').classList.add('hidden');
      closeLogin();
      toast('登录成功');
      S.pendingProvider = null;
      S.model = null;
      setStatus('busy', '正在连接…');
      restartRpc();
      setTimeout(reload, 1200);
    } else if (state === 'cancelled') {
      authViewStatus('登录已取消');
    } else if (state === 'error') {
      S.authActive = false;
      setStatus('err', '登录失败');
      $('oauthFlow').classList.remove('hidden');
      $('oauthCodeRow').classList.remove('hidden');
      authViewStatus('登录失败：\n' + (detail || ''));
    }
  }

  // ---------------- send ----------------
  var chatPadSig = '';
  function syncChatPadding() {
    try {
      var cw = $('composerWrap');
      if (!cw) return;
      var h = cw.getBoundingClientRect().height || 100;
      var bottom = document.body.classList.contains('kbd-open') ? 8 : 86;
      var sig = Math.round(h) + ':' + bottom;
      if (sig === chatPadSig) return;
      chatPadSig = sig;
      // 24px breathing room keeps the last copy/bookmark row above the pill
      // even after the textarea grows to several lines.
      document.documentElement.style.setProperty('--chat-pad', Math.round(h + bottom + 24) + 'px');
    } catch (e) {}
  }

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(168, input.scrollHeight) + 'px';
    syncChatPadding();
  }

  var voiceBase = '', voiceActive = false;
  function stopVoiceUi() {
    voiceActive = false;
    var b = $('voiceBtn');
    if (b) b.classList.remove('rec');
  }
  function toggleVoice() {
    if (voiceActive) {
      try { if (bridge && bridge.stopVoice) bridge.stopVoice(); } catch (e) {}
      stopVoiceUi();
      return;
    }
    voiceBase = input.value;
    voiceActive = true;
    var b = $('voiceBtn');
    if (b) b.classList.add('rec');
    if (bridge && bridge.startVoice) bridge.startVoice();
    else { stopVoiceUi(); toast('语音接口未连接'); }
  }

  function renderAttachChips() {
    var box = $('attachChips');
    box.innerHTML = '';
    if (!S.images || !S.images.length) { box.classList.add('hidden'); syncChatPadding(); return; }
    box.classList.remove('hidden');
    S.images.forEach(function (img, i) {
      var c = document.createElement('span');
      c.className = 'attach-chip';
      c.textContent = img.name || ('图片 ' + (i + 1));
      var x = document.createElement('button');
      x.textContent = '×';
      x.addEventListener('click', function () { S.images.splice(i, 1); renderAttachChips(); });
      c.appendChild(x);
      box.appendChild(c);
    });
    syncChatPadding();
  }
  function addAttachFiles(files) {
    if (!S.images) S.images = [];
    Array.prototype.slice.call(files || []).forEach(function (f) {
      if (/^image\//.test(f.type || '')) {
        if (f.size > 8 * 1024 * 1024) { toast('图片太大（超过 8 MB）'); return; }
        var rd = new FileReader();
        rd.onload = function () {
          var s = String(rd.result || '');
          var comma = s.indexOf(',');
          if (comma > 0) S.images.push({ data: s.slice(comma + 1), mimeType: f.type, name: f.name || '' });
          renderAttachChips();
        };
        rd.readAsDataURL(f);
        return;
      }
      if (f.size > 25 * 1024 * 1024) { toast('文件太大（超过 25 MB）'); return; }
      var rd2 = new FileReader();
      rd2.onload = function () {
        var s = String(rd2.result || '');
        var comma = s.indexOf(',');
        if (comma <= 0) { toast('读取失败'); return; }
        var r = {};
        try { r = JSON.parse(bridge.importFile(f.name || 'file', s.slice(comma + 1)) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '导入失败'); return; }
        input.value = (input.value ? input.value + ' ' : '') + '@' + r.path + ' ';
        autoGrow();
        updateSendBtn();
        input.focus();
        toast('已附加 ' + (f.name || '文件'));
      };
      rd2.readAsDataURL(f);
    });
  }

  function submit() {
    var text = input.value.trim();
    if (!text) return;
    if (!S.rpcRunning) {
      toast('还没连上 Pi，正在重试…');
      startRpc();
      return;
    }
    var imgs = (S.images || []).slice();
    S.promptWasStreaming = !!S.streaming;
    addUser(text, imgs);
    input.value = '';
    autoGrow();
    setStatus('busy', '已发送');
    setSendStop(true);
    var extra = { message: text };
    if (S.streaming) extra.streamingBehavior = currentSendMode();
    if (imgs.length) {
      extra.images = imgs.map(function (x) { return { type: 'image', data: x.data, mimeType: x.mimeType }; });
    }
    var promptSlot = renderSlot;
    var sentAt = Date.now();
    var fanSlots = [];
    try {
      if (localStorage.getItem('pi.multiAgent') !== '0') {
        var lim = Math.min(parallelLimit || 1, SLOT_MAX);
        for (var fi = 0; fi < lim; fi++) {
          if (fi !== activeSlot && slots[fi].rpcRunning && !slots[fi].streaming) fanSlots.push(fi);
        }
      }
    } catch (e) {}
    fanSlots.forEach(function (fi) {
      try { sendCmdTo(fi, 'prompt', { message: text }, null); } catch (e) {}
    });
    if (fanSlots.length) toast('子代理：已同时派给 ' + (fanSlots.length + 1) + ' 个会话');
    sendCmd('prompt', extra, function (r) {
      if (r && !r.success) {
        setSendStop(false);
        addNotice('发送失败：' + (r.error || '未连接') + '（会话 ' + (promptSlot + 1) + '）');
      }
    });
    setTimeout(function () {
      var sl = slots[promptSlot];
      var quiet = !sl || (!sl.streaming && !sl.current && Date.now() - sentAt > 9000);
      if (quiet) {
        addNotice('Pi 没有响应。点右上角菜单 → 刷新连接，或打开终端查看错误。');
        setStatus('err', '无响应');
        setSendStop(false);
      }
    }, 10000);
    clearDraft();
    S.images = [];
    renderAttachChips();
  }

  function abort() {
    if (!S.rpcRunning) return;
    sendCmd('abort');
    setStatus('busy', '正在停止…');
  }

  function newSession() {
    closeDrawer();
    var limit = Math.min(Math.max(1, parallelLimit || 1), SLOT_MAX);
    if (S.streaming) {
      // Never kill a running task: hop to an idle parallel slot instead.
      if (limit > 1) {
        var target = -1;
        for (var i = 0; i < limit; i++) {
          if (i !== activeSlot && !slots[i].streaming) { target = i; break; }
        }
        if (target >= 0) {
          if (target >= slotCount) {
            slotCount = target + 1;
            try { localStorage.setItem(SLOT_COUNT_KEY, String(slotCount)); } catch (e) {}
          }
          switchSlot(target);
          if (!slots[target].rpcRunning) {
            slots[target].pendingNew = true;
            ensureSlotStarted(target);
          } else {
            sendCmdTo(target, 'new_session', {}, null);
          }
          toast('已切到新会话，原任务继续跑');
          return;
        }
        toast('并行槽都占满了，先停一个再开');
        return;
      }
      try { sendCmd('stop'); } catch (e) {}
      setTimeout(function () { try { sendCmdTo(activeSlot, 'new_session'); } catch (e) {} }, 260);
      toast('已停止当前轮，正在新建会话');
      return;
    }
    if (!S.rpcRunning) { startRpc(); return; }
    clearDraft();
    input.value = '';
    autoGrow();
    updateSendBtn();
    sendCmd('new_session');
    toast('新会话');
  }


  // ---------------- wiring ----------------
  function wire() {
    $('menuBtn').addEventListener('click', openDrawer);
    $('wPrimary').addEventListener('click', welcomePrimary);
    $('wSecondary').addEventListener('click', welcomeSecondary);
    $('wBack').addEventListener('click', function () { if (welcomeStep > 0) welcomeGo(welcomeStep - 1); });
    $('wSkip').addEventListener('click', function () { closeWelcome(true); toast('可以随时在设置 → 设置向导里重新打开'); });
    $('wApiRefresh').addEventListener('click', function () { refreshWelcomeStatus(); toast('已刷新接口状态'); });
    $('wApiConfig').addEventListener('click', function () { openLogin('key'); });
    $('wBatteryBtn').addEventListener('click', function () {
      var ok = true;
      try { ok = bridge.requestIgnoreBatteryOptimizations(); } catch (e) { ok = false; }
      if (ok === false) toast('无法打开电池设置，请到系统设置里手动允许');
    });
    $('diagScrim').addEventListener('click', closeDiagnostics);
    $('diagClose').addEventListener('click', closeDiagnostics);
    $('diagCopy').addEventListener('click', copyDiagnostics);
    $('diagApp').addEventListener('click', function () { var ok = true; try { ok = bridge.openAppSettings(); } catch (e) { ok = false; } if (ok === false) toast('无法打开应用设置'); });
    $('diagSafe').addEventListener('click', safeModeRestart);
    $('wAppSettingsBtn').addEventListener('click', function () {
      var ok = true;
      try { ok = bridge.openAppSettings(); } catch (e) { ok = false; }
      if (ok === false) toast('无法打开应用设置');
    });
    Array.prototype.forEach.call(document.querySelectorAll('#dock .dock-item'), function (b) {
      b.addEventListener('click', function () {
        if (Date.now() - lastDockDragEnd < 420) return;
        activateDockTab(b.getAttribute('data-dock'));
      });
    });
    installDockDrag();
    window.addEventListener('resize', function () {
      var active = document.querySelector('#dock .dock-item.on');
      if (active) setDock(active.getAttribute('data-dock'), false);
    });
    $('thinkChip').addEventListener('click', openThinkSheet);
    $('thinkScrim').addEventListener('click', closeThinkSheet);
    $('thinkClose').addEventListener('click', closeThinkSheet);
    $('dlgScrim').addEventListener('click', function () { closeDlg(null); });
    $('dlgCancel').addEventListener('click', function () { closeDlg(null); });
    $('dlgOk').addEventListener('click', function () {
      var inp = $('dlgInput');
      closeDlg(inp.classList.contains('hidden') ? true : inp.value);
    });
    $('dlgInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('dlgOk').click(); }
    });
    $('drawerClose').addEventListener('click', closeDrawer);
    $('scrim').addEventListener('click', closeDrawer);
    $('sheetScrim').addEventListener('click', closeSheet);
    $('sheetClose').addEventListener('click', closeSheet);
    modelBtn.addEventListener('click', openSheet);
    $('newBtn').addEventListener('click', newSession);
    $('filesBtn').addEventListener('click', openFiles);
    $('termBtn').addEventListener('click', showTerminal);
    $('termBack').addEventListener('click', showChat);

    $('sessionScrim').addEventListener('click', closeSessions);
    $('sessionClose').addEventListener('click', closeSessions);
    $('loginScrim').addEventListener('click', closeLogin);
    $('loginClose').addEventListener('click', closeLogin);
    $('tabOauth').addEventListener('click', function () { setLoginTab('oauth'); });
    $('tabKey').addEventListener('click', function () { setLoginTab('key'); renderKeyProviders(); });
    $('tabCustom').addEventListener('click', function () { setLoginTab('custom'); });
    try {
      makeDropdown($('keyProvider'));
      makeDropdown($('customApi'));
      makeDropdown($('customExisting'));
    } catch (e) {}
    var customExistingSel = $('customExisting');
    if (customExistingSel) customExistingSel.addEventListener('change', function () { fillCustomProvider(customExistingSel.value); });
    var customDeleteBtn = $('customDelete');
    if (customDeleteBtn) customDeleteBtn.addEventListener('click', function () {
      var id = $('customExisting').value;
      if (!id) { $('customError').textContent = '先选一个已保存的接口'; return; }
      if (!bridge || !bridge.deleteCustomProvider) return;
      var r = bridge.deleteCustomProvider(id);
      if (r === 'ok') {
        toast('接口已删除');
        renderCustomProviders('');
        fillCustomProvider('');
      } else {
        $('customError').textContent = String(r || '删除失败');
      }
    });
    $('oauthOpen').addEventListener('click', function () {
      if (S.authUrl && bridge && bridge.openOAuth) bridge.openOAuth(S.authUrl);
      else toast('登录链接还没生成');
    });
    $('oauthBrowser').addEventListener('click', function () {
      if (S.authUrl && bridge && bridge.openUrl) bridge.openUrl(S.authUrl);
      else toast('登录链接还没生成');
    });
    $('authSubmit').addEventListener('click', submitAuthCode);
    $('authCancel').addEventListener('click', cancelAuth);
    $('keySave').addEventListener('click', saveKey);
    $('customSave').addEventListener('click', saveCustom);

    $('voiceBtn').addEventListener('click', toggleVoice);
    $('attachBtn').addEventListener('click', openPlus);
    $('configScrim').addEventListener('click', closeConfigEditor);
    $('configClose').addEventListener('click', closeConfigEditor);
    $('configSave').addEventListener('click', saveConfigEditor);
    $('plusScrim').addEventListener('click', closePlus);    $('plusScrim').addEventListener('click', closePlus);
    $('plusClose').addEventListener('click', closePlus);
    $('plusAttach').addEventListener('click', function () { closePlus(); $('attachInput').click(); });
    $('plusBrowse').addEventListener('click', function () { closePlus(); openFiles(); });
    $('plusCamera').addEventListener('click', function () {
      closePlus();
      if (bridge && bridge.takePhoto) bridge.takePhoto();
      else toast('相机接口未连接');
    });
    $('plusShot').addEventListener('click', function () { closePlus(); if (bridge && bridge.captureScreen) bridge.captureScreen(); else toast('当前版本不支持截屏'); });
    $('plusModel').addEventListener('click', function () { closePlus(); openSheet(); });
    $('plusNew').addEventListener('click', function () { closePlus(); newSession(); });
    $('plusCaps').addEventListener('click', function () {
      closePlus();
      openSettings('capabilities');
    });
    Array.prototype.forEach.call(document.querySelectorAll('#plusSheet [data-cmd]'), function (b) {
      b.addEventListener('click', function () { runPlusCommand(b.getAttribute('data-cmd')); });
    });
    $('attachInput').addEventListener('change', function (e) {
      addAttachFiles(e.target.files);
      e.target.value = '';
    });
    sendBtn.addEventListener('click', function () {
      if (S.streaming) {
        if (input.value.trim()) submit(); else abort();
      } else submit();
    });
    input.addEventListener('input', function () {
      autoGrow();
      updateSendBtn();
      if (draftTimer) clearTimeout(draftTimer);
      draftTimer = setTimeout(saveDraft, 250);
    });
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        if (S.streaming) {
          if (input.value.trim()) submit(); else abort();
        } else submit();
      }
    });

    chat.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (/^https?:/i.test(href)) {
        ev.preventDefault();
        if (bridge && bridge.openUrl) bridge.openUrl(href);
        else toast(href);
      }
    });

    Array.prototype.forEach.call(document.querySelectorAll('.hint'), function (b) {
      b.addEventListener('click', function () {
        input.value = b.getAttribute('data-hint') || '';
        autoGrow();
        updateSendBtn();
        input.focus();
      });
    });

    var drawerSessionsBtn = $('drawerSessions');
    if (drawerSessionsBtn) drawerSessionsBtn.addEventListener('click', openSessions);
    var drawerNewBtn = $('drawerNew');
    if (drawerNewBtn) drawerNewBtn.addEventListener('click', function () { closeDrawer(); newSession(); });
    var drawerSearchInput = $('drawerSearch');
    if (drawerSearchInput) drawerSearchInput.addEventListener('input', function () {
      drawerQuery = drawerSearchInput.value || '';
      renderDrawerRecent();
    });
    $('drawerFiles').addEventListener('click', openFiles);
    $('filesBack').addEventListener('click', filesBackAction);
    $('filesNewFile').addEventListener('click', function () {
      piPrompt('新建文件名', 'untitled.txt').then(function (name) {
        if (!name) return;
        var p = S.filesPath ? S.filesPath + '/' + name : name;
        var r = {};
        try { r = JSON.parse(bridge.saveFile(p, '') || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        loadFiles(S.filesPath);
      });
    });
    $('filesMkdir').addEventListener('click', function () {
      piPrompt('新建文件夹名', 'new-folder').then(function (name) {
        if (!name) return;
        var p = S.filesPath ? S.filesPath + '/' + name : name;
        var r = {};
        try { r = JSON.parse(bridge.mkdir(p) || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '创建失败'); return; }
        loadFiles(S.filesPath);
      });
    });
    $('filesRefresh').addEventListener('click', function () { loadFiles(S.filesPath); });
    $('previewBack').addEventListener('click', closePreview);
    $('previewEdit').addEventListener('click', togglePreviewEdit);
    $('previewCopy').addEventListener('click', function () {
      var p = $('workspacePath').textContent || '';
      if (S.previewPath) p = p.replace(/\/$/, '') + '/' + S.previewPath;
      if (bridge && bridge.copyText) bridge.copyText(p);
      toast('路径已复制');
    });
    $('drawerLogin').addEventListener('click', function () { openLogin('oauth'); });
    $('drawerTerm').addEventListener('click', showTerminal);
    $('drawerModel').addEventListener('click', openSheet);
    $('drawerCaps').addEventListener('click', function () { closeDrawer(); $('plusCaps').click(); });
    $('drawerExt').addEventListener('click', openExtensions);
    $('extScrim').addEventListener('click', closeExtensions);
    $('extClose').addEventListener('click', closeExtensions);
    $('extMcp').addEventListener('click', function () { closeExtensions(); openConfigEditor('mcp.json', 'MCP 服务器', '格式：{"mcpServers":{"名字":{"command":"命令","args":[],"env":{}}}}。保存后重启 Pi。'); });
    $('extInstall').addEventListener('click', function () { closeExtensions(); showTerminal('shell'); });
    $('drawerLineage').addEventListener('click', openLineage);
    $('plusFork').addEventListener('click', openFork);
    $('forkScrim').addEventListener('click', closeFork);
    $('forkClose').addEventListener('click', closeFork);
    $('lineageScrim').addEventListener('click', closeLineage);
    $('lineageClose').addEventListener('click', closeLineage);
    $('drawerLibrary').addEventListener('click', openLibrary);
    $('libraryScrim').addEventListener('click', closeLibrary);
    $('libraryClose').addEventListener('click', closeLibrary);
    $('searchBtn').addEventListener('click', openSearch);
    $('searchScrim').addEventListener('click', closeSearch);
    $('searchClose').addEventListener('click', closeSearch);
    $('searchInput').addEventListener('input', function (e) {
      syncSearchClear();
      clearTimeout(searchTimer);
      var q = e.target.value;
      searchTimer = setTimeout(function () { renderSearchResults(q); }, 180);
    });
    $('searchInput').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      clearTimeout(searchTimer);
      var q = e.target.value;
      rememberSearch(q);
      renderSearchResults(q);
      e.target.blur();
    });
    $('searchClear').addEventListener('click', function () {
      var input = $('searchInput');
      input.value = '';
      syncSearchClear();
      clearTimeout(searchTimer);
      renderSearchResults('');
      input.focus();
    });
    $('drawerSched').addEventListener('click', openSchedules);
    $('schedScrim').addEventListener('click', closeSchedules);
    $('schedClose').addEventListener('click', closeSchedules);
    $('schedAdd').addEventListener('click', addSchedule);
    $('drawerUsage').addEventListener('click', openUsage);
    $('drawerBookmarks').addEventListener('click', openBookmarks);
    $('extuiAllow').addEventListener('click', function () { respondExt({ confirmed: true }); });
    $('extuiDeny').addEventListener('click', function () {
      if (S.extUi && S.extUi.method === 'select') respondExt({ cancelled: true });
      else respondExt({ confirmed: false });
    });
    $('extuiScrim').addEventListener('click', function () { respondExt({ cancelled: true }); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref]'), function (b) {
      b.addEventListener('click', function () {
        var on = !switchOn(b);
        setSwitch(b, on);
        savePiPref(b.getAttribute('data-pref'), on);
        applyAccessChip();
        toast((on ? '已开启：' : '已关闭：') + b.getAttribute('data-pref') + '，重启 Pi 生效');
      });
    });
    $('accessChip').addEventListener('click', function () {
      var on = $('accessChip').textContent.indexOf('开') < 0;
      savePiPref('approve_tools', on);
      var s = $('approveTools'); if (s) setSwitch(s, on);
      applyAccessChip();
      toast('工具确认已' + (on ? '打开' : '关闭') + '，重启 Pi 生效');
    });
    $('allowAll').addEventListener('click', function () { setAllApprovals(false); });
    $('approveAll').addEventListener('click', function () { setAllApprovals(true); });
    $('thinkDefault').addEventListener('change', function (e) { savePiPref('think_default', e.target.value || ''); toast('默认思考强度已保存'); });
    $('applyPiSettings').addEventListener('click', function () { closeSettings(); restartRpc(); toast('正在按新设置重启 Pi…'); });
    $('editAppendPrompt').addEventListener('click', function () { closeSettings(); openConfigEditor('APPEND_SYSTEM.md', '追加提示词', '写在这里的话会追加到 Pi 的系统提示词，对每轮生效。'); });
    $('editAgents').addEventListener('click', function () { closeSettings(); openConfigEditor('AGENTS.md', '全局 AGENTS.md', 'Pi 的用户级长期说明，放在 ~/.pi/agent/AGENTS.md。'); });
    $('openGithub').addEventListener('click', function () { try { bridge.openUrl('https://github.com/sovoyf999/pi-desktop'); } catch (e) {} });
    Array.prototype.forEach.call(document.querySelectorAll('[data-accent]'), function (b) {
      b.addEventListener('click', function () { applyAccent(b.getAttribute('data-accent')); toast('强调色已切换'); });
    });
    $('compactMode').addEventListener('click', function () { applyCompact(!switchOn($('compactMode'))); });
    $('setModelRow').addEventListener('click', function () { closeSettings(); openSheet(); });
    $('usageScrim').addEventListener('click', closeUsage);
    $('usageClose').addEventListener('click', closeUsage);
    $('usageRefresh').addEventListener('click', loadUsage);
    $('bookmarkScrim').addEventListener('click', closeBookmarks);
    $('bookmarkClose').addEventListener('click', function () { closeBookmarks(); });
    $('drawerProjects').addEventListener('click', openProjects);
    $('projectScrim').addEventListener('click', closeProjectSheet);
    $('projectClose').addEventListener('click', function () { closeProjectSheet(); });
    $('drawerSettings').addEventListener('click', openSettings);
    $('settingsScrim').addEventListener('click', closeSettings);
    $('settingsClose').addEventListener('click', closeSettings);
    $('themeLight').addEventListener('click', function () { applyTheme(true); });
    $('themeDark').addEventListener('click', function () { applyTheme(false); });
    $('setProvider').addEventListener('click', function () { closeSettings(); openLogin('key'); });
    $('setNewSession').addEventListener('click', function () { closeSettings(); newSession(); });
    $('fontMinus').addEventListener('click', function () { applyChatFont(currentChatFont() - 1); });
    $('fontPlus').addEventListener('click', function () { applyChatFont(currentChatFont() + 1); });
    var artBtn = $('artifactsBtn');
    if (artBtn) artBtn.addEventListener('click', openArtifacts);
    $('artifactClose').addEventListener('click', closeArtifacts);
    $('artifactScrim').addEventListener('click', closeArtifacts);
    $('drawerRefresh').addEventListener('click', function () {
      closeDrawer();
      if (S.mode === 'terminal') { bridge.action('restart'); }
      else { restartRpc(); setTimeout(reload, 900); }
    });
    $('drawerCopyPath').addEventListener('click', function () {
      var p = $('workspacePath').textContent || '';
      if (bridge && bridge.copyText) bridge.copyText(p);
      toast('路径已复制');
    });

    $('termRestart').addEventListener('click', function () {
      startTerminal(S.termMode || 'pi');
    });
    $('termMode').addEventListener('click', function () {
      if (S.streaming) { toast('先停止当前这一轮，再切模式'); return; }
      if (S.term) { try { S.term.reset(); } catch (e) { } }
      startTerminal((S.termMode || 'pi') === 'shell' ? 'pi' : 'shell');
    });
    $('keys').addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || t.tagName !== 'BUTTON') return;
      var k = t.getAttribute('data-send');
      var a = t.getAttribute('data-act');
      var KEY = { esc: '\x1b', tab: '\t', cc: '\x03', cd: '\x04', cl: '\x0c', left: '\x1b[D', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C' };
      if (k && KEY[k] && bridge) bridge.send(b64encodeUtf8(KEY[k]));
      if (a && bridge) bridge.action(a);
      if (S.term) { try { S.term.focus(); } catch (e) { } }
    });
    $('fontinc').addEventListener('click', function () { setTermFont((S.term ? S.term.options.fontSize : 13) + 1); });
    $('fontdec').addEventListener('click', function () { setTermFont((S.term ? S.term.options.fontSize : 13) - 1); });

    window.addEventListener('resize', function () {
      if (S.mode === 'terminal') setTimeout(fitTerm, 60);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        if (S.mode === 'terminal') setTimeout(fitTerm, 60);
      });
    }
  }

  function setTermFont(n) {
    n = Math.max(9, Math.min(22, n));
    try { localStorage.setItem('pi.fontSize', String(n)); } catch (e) {}
    if (S.term) { S.term.options.fontSize = n; fitTerm(); }
  }

  // ---------------- native callbacks ----------------
  window.piBoot = function (msg) {
    if (!msg) return;
    setStatus('busy', msg);
    if (S.mode === 'chat') addBootNotice(msg);
  };

  window.piFit = function () {
    if (S.mode === 'terminal') fitTerm();
  };

  window.piVoice = function (text, final) {
    var t = String(text || '');
    input.value = voiceBase + (voiceBase && t && !/[\s]$/.test(voiceBase) ? ' ' : '') + t;
    autoGrow();
    updateSendBtn();
    if (final) { stopVoiceUi(); input.focus(); }
  };
  window.piVoiceError = function (msg) {
    stopVoiceUi();
    toast(msg || '语音识别失败');
  };

  window.piImage = function (b64, mime, name) {
    if (!b64) return;
    if (!S.images) S.images = [];
    S.images.push({ data: b64, mimeType: mime || 'image/jpeg', name: name || 'photo.jpg' });
    renderAttachChips();
  };

  window.piFocus = function () {
    if (S.term) { try { S.term.focus(); } catch (e) { } }
  };

  window.piWriteMany = function (arr) {
    if (!S.term || !arr) return;
    for (var i = 0; i < arr.length; i++) {
      try { S.term.write(b64decodeUtf8(arr[i])); } catch (e) { }
    }
  };
  window.piWrite = function (b64) {
    window.piWriteMany([b64]);
  };

  window.piState = function (state, detail) {
    if (state === 'running') {
      S.ttyRunning = true;
    } else if (state === 'exited' || state === 'error') {
      S.ttyRunning = false;
      if (S.mode === 'terminal') {
        addNotice('终端进程已退出' + (detail ? '（' + detail + '）' : ''));
        setStatus('err', '终端已退出');
      }
    }
  };

  // ---- parallel slots: native callbacks are tagged with a slot index ----
  window.piSlotBoot = function (slot, msg) {
    if (!msg) return;
    withSlotContext(slot, function () {
      if (clampSlot(slot) === activeSlot) setStatus('busy', msg);
      if (S.mode === 'chat') addBootNotice(msg);
    });
  };

  window.piSlotState = function (slot, state, detail) {
    slot = clampSlot(slot);
    withSlotContext(slot, function () {
      if (state === 'running') {
        S.rpcRunning = true;
        slots[slot].rpcRunning = true;
        slots[slot].started = true;
        slots[slot].turnState = slots[slot].streaming ? 'busy' : 'idle';
        setSendStop(false);
        setStatus('live', '就绪');
        clearBootNotice();
        reload();
        if (slots[slot].pendingNew) {
          slots[slot].pendingNew = false;
          setTimeout(function () { try { sendCmdTo(slot, 'new_session', {}, null); } catch (e) {} }, 350);
        }
      } else if (state === 'exited') {
        S.rpcRunning = false;
        slots[slot].rpcRunning = false;
        slots[slot].started = false;
        slots[slot].turnState = 'idle';
        setSendStop(false);
        setStatus('err', '聊天进程已退出');
        var er = document.createElement('div');
        er.className = 'card-error';
        er.textContent = 'Pi 聊天进程已退出' + (detail ? '（' + detail + '）' : '') + '\n可以点右上角菜单 → 刷新连接，或打开终端查看。';
        chat.appendChild(er);
        scrollBottom(true);
      } else if (state === 'error') {
        S.rpcRunning = false;
        slots[slot].rpcRunning = false;
        slots[slot].started = false;
        slots[slot].turnState = 'idle';
        setSendStop(false);
        setStatus('err', '启动失败');
        var er2 = document.createElement('div');
        er2.className = 'card-error';
        er2.textContent = 'Pi 聊天启动失败：\n' + (detail || '');
        chat.appendChild(er2);
        scrollBottom(true);
      }
    });
    renderSlotChips();
  };

  window.piSlotLog = function (slot, line) {
    if (!line) return;
    withSlotContext(clampSlot(slot), function () {
      S.stderr.push(line);
      if (S.stderr.length > 60) S.stderr.shift();
      if (/error|Error|ERR|failed|Failed/.test(line)) {
        var last = chat.lastElementChild;
        if (last && last.classList && last.classList.contains('card-error')) {
          last.textContent += '\n' + line;
        }
      }
    });
  };

  // Legacy single-slot entry points (kept for older native builds/modules).
  window.piRpcState = function (state, detail) { window.piSlotState(0, state, detail); };
  window.piRpcLog = function (line) { window.piSlotLog(0, line); };

  window.piAuthLine = piAuthLine;
  window.piAuthState = piAuthState;

  var dlgResolve = null;
  function closeDlg(value) {
    $('dlgScrim').classList.add('hidden');
    $('dlgBox').classList.add('hidden');
    var r = dlgResolve;
    dlgResolve = null;
    if (r) r(value);
  }
  function piAsk(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      if (dlgResolve) closeDlg(null);
      dlgResolve = resolve;
      $('dlgTitle').textContent = opts.title || '提示';
      $('dlgMsg').textContent = opts.message || '';
      $('dlgMsg').classList.toggle('hidden', !opts.message);
      var inp = $('dlgInput');
      inp.classList.toggle('hidden', !opts.input);
      inp.value = opts.value || '';
      $('dlgOk').textContent = opts.ok || '确定';
      $('dlgOk').classList.toggle('danger', !!opts.danger);
      $('dlgScrim').classList.remove('hidden');
      $('dlgBox').classList.remove('hidden');
      if (opts.input) setTimeout(function () { try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }, 80);
    });
  }
  function piConfirm(message, okText, danger) {
    return piAsk({ message: message, ok: okText || '确定', danger: danger }).then(function (v) { return v === true; });
  }
  function piPrompt(message, value, okText) {
    return piAsk({ message: message, input: true, value: value || '', ok: okText || '确定' }).then(function (v) { return v == null ? null : v; });
  }

  window.piBack = function () {
    function open(id) { var el = $(id); return el && !el.classList.contains('hidden'); }
    try { if (window.piCloseGlassEditor && window.piCloseGlassEditor()) return true; } catch (e) {}
    if (open('dlgBox')) { closeDlg(null); return true; }
    // 弹层从上到下，一层一层退，最后才离开应用
    if (open('extuiSheet')) { respondExt({ cancelled: true }); return true; }
    if (open('configSheet')) { closeConfigEditor(); return true; }
    if (open('loginSheet')) { if (S.authActive) cancelAuth(); else closeLogin(); return true; }
    if (open('miuixSettingsRoot')) { closeSettings(); return true; }
    if (open('settingsSheet')) { closeSettings(); return true; }
    if (open('plusSheet')) { closePlus(); return true; }
    if (open('searchSheet')) { closeSearch(); return true; }
    if (open('librarySheet')) { closeLibrary(); return true; }
    if (open('extSheet')) { closeExtensions(); return true; }
    if (open('diagSheet')) { closeDiagnostics(); return true; }
    if (open('thinkSheet')) { closeThinkSheet(); return true; }
    if (open('lineageSheet')) { closeLineage(); return true; }
    if (open('forkSheet')) { closeFork(); return true; }
    if (open('schedSheet')) { closeSchedules(); return true; }
    if (open('bookmarkSheet')) { closeBookmarks(); return true; }
    if (open('usageSheet')) { closeUsage(); return true; }
    if (open('projectSheet')) { closeProjectSheet(); return true; }
    if (open('sessionSheet')) { closeSessions(); return true; }
    if (filesBackAction()) return true;
    if (open('modelSheet')) { closeSheet(); return true; }
    if (open('drawer')) { closeDrawer(); return true; }
    if (open('welcome')) { if (welcomeStep > 0) welcomeGo(welcomeStep - 1); return true; }
    if (S.mode === 'terminal') { showChat(); return true; }
    return false;
  };

  window.piSlotRpc = function (slot, b64) {
    slot = clampSlot(slot);
    var text;
    try { text = b64decodeUtf8(b64); } catch (e) { return; }
    var rec;
    try { rec = JSON.parse(text); } catch (e) {
      withSlotContext(slot, function () { addNotice('无法解析 Pi 输出：' + text.slice(0, 120)); });
      return;
    }
    withSlotContext(slot, function () { handleRecord(rec, slot); });
    renderSlotChips();
  };

  // Legacy entry point: native builds that do not tag the slot fall back to slot 0.
  window.piRpc = function (b64) { window.piSlotRpc(0, b64); };

  // Safe bridge for sibling modules (for example extras.js sending `compact`).
  // It never exposes credentials; it only queues a normal RPC command.
  window.piSendCmd = sendCmd;

  // ---------------- boot ----------------
  wire();
  installNativeDockWatch();
  if (bridge) {
    var ws = '';
    try { ws = bridge.workspacePath(); } catch (e) { }
    if (ws) {
      $('workspacePath').textContent = ws;
      var parts = ws.split('/');
      $('subtitle').textContent = parts[parts.length - 1] || 'workspace';
    }
    var showOnboarding = false;
    try { showOnboarding = !!(bridge.needsOnboarding && bridge.needsOnboarding()); } catch (e) {}
    setStatus('busy', showOnboarding ? '等待设置' : '正在启动 Pi…');
    try {
      if (bridge && bridge.getApproveTools) $('approveTools').textContent = bridge.getApproveTools() ? '开' : '关';
    } catch (e) {}
    applyAccessChip();
    saveSchedules(getSchedules());
    applyTheme(currentThemeMode());
    // make the page transparent only after the native surface has the theme color
    try {
      if (bridge) {
        document.documentElement.classList.add('native-shell');
        document.body.classList.add('native-shell');
        scheduleComposerRect();
      }
    } catch (e) {}
    watchSystemTheme();
    applyGlass(currentGlass(), currentGlassPct());
    applyLookAll();
    applyPredictiveBack(predictiveBackEnabled());
    applySwipeGesture(swipeGestureEnabled());
    installEdgeBack();
    watchSettingsPicker();
    // watchComposerRect(): retired with the native composer layer.
    syncPageBg();
    requestAnimationFrame(function () { setDock('chat', false); });
    setTimeout(lgRefreshAll, 300);
    setTimeout(lgRefreshAll, 1200);
    drawAmbientArt();
    window.addEventListener('resize', function () { setTimeout(drawAmbientArt, 80); lgSchedule(); syncChatPadding(); });
    applyAccent(currentAccent());
    applyChatFont(currentChatFont());
    try { applyCompact(localStorage.getItem(COMPACT_KEY) === '1'); } catch (e) {}
    initSlots();
    syncChatPadding();
    setSendStop(false);
    try { bridge.ready(80, 24); } catch (e) { }
    if (showOnboarding) {
      openWelcome();
    } else {
      startRpc();
      setTimeout(enforceThink, 2600);
    }
  } else {
    setStatus('err', '预览模式：未连接 Android 运行时');
    setSendStop(false);
  }
})();