(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var bridge = window.AndroidBridge || null;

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

  var toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.add('hidden'); }, 2200);
  }

  function setStatus(kind, text) {
    statusDot.className = kind || '';
    statusText.textContent = text || '';
  }

  function setSendStop(stop) {
    S.streaming = !!stop;
    sendBtn.textContent = stop ? '■' : '↑';
    sendBtn.classList.toggle('stop', !!stop);
    sendBtn.disabled = false;
  }

  function nearBottom() {
    return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 120;
  }

  function scrollBottom(force) {
    if (force || nearBottom()) {
      chatScroll.scrollTop = chatScroll.scrollHeight;
    }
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

  // ---------------- rpc commands ----------------
  function sendCmd(type, extra, cb) {
    if (!bridge || !S.rpcRunning) {
      if (cb) cb({ success: false, error: 'not connected' });
      return null;
    }
    var id = 'r' + (S.seq++);
    var obj = { id: id, type: type };
    if (extra) for (var k in extra) obj[k] = extra[k];
    if (cb) S.pending[id] = cb;
    bridge.rpcSend(JSON.stringify(obj));
    return id;
  }

  function startRpc() {
    if (!bridge) {
      setStatus('err', '未连接 Android 运行时');
      return;
    }
    setStatus('busy', '正在启动 Pi…');
    bridge.startRpc();
  }

  function restartRpc() {
    if (!bridge) {
      setStatus('err', '未连接 Android 运行时');
      return;
    }
    S.rpcRunning = false;
    setStatus('busy', '正在启动 Pi…');
    if (bridge.restartRpc) bridge.restartRpc();
    else bridge.startRpc();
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
    empty.classList.add('hidden');
    scrollBottom();
  }

  function clearBootNotice() {
    if (S.bootNotice) {
      S.bootNotice.remove();
      S.bootNotice = null;
    }
  }

  function addMsgActions(el, role, getText) {
    if (!el || el.querySelector('.msg-actions')) return;
    var bar = document.createElement('div');
    bar.className = 'msg-actions';
    var copy = document.createElement('button');
    copy.textContent = '复制';
    copy.addEventListener('click', function () {
      var t = getText();
      try { if (bridge && bridge.copyText) bridge.copyText(t); toast('已复制'); } catch (e) { toast('复制失败'); }
    });
    var bm = document.createElement('button');
    bm.textContent = '☆';
    bm.title = '收藏';
    bm.addEventListener('click', function () {
      var t = getText();
      if (!t) return;
      var r = {};
      try { r = JSON.parse(bridge.addBookmark(role, t, S.sessionFile || '') || '{}'); } catch (e) {}
      if (r.ok) { bm.textContent = '★'; toast('已加入书签'); }
      else toast(r.error || '收藏失败');
    });
    bar.appendChild(copy); bar.appendChild(bm);
    el.appendChild(bar);
  }

  function addUser(text) {
    var el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = '<div class="bubble"></div>';
    el.querySelector('.bubble').textContent = text;
    addMsgActions(el, 'user', function () { return text; });
    chat.appendChild(el);
    empty.classList.add('hidden');
    scrollBottom(true);
    return el;
  }

  function addLoginCard() {
    if ($('loginCard')) return;
    var el = document.createElement('div');
    el.id = 'loginCard';
    el.className = 'login-card';
    el.innerHTML =
      '<div class="lc-title">还没有可用模型</div>' +
      '<div class="lc-sub">可以直接用账号登录，或粘贴一个 API Key。整个过程都在应用内，不需要输入命令。</div>' +
      '<div class="card-cta"><button id="loginGo">账号登录</button><button id="loginRefresh">用 API Key</button><button id="loginCustom">自定义接口</button></div>';
    chat.appendChild(el);
    empty.classList.add('hidden');
    $('loginGo').addEventListener('click', function () { openLogin('oauth'); });
    $('loginRefresh').addEventListener('click', function () { openLogin('key'); });
    $('loginCustom').addEventListener('click', function () { openLogin('custom'); });
    scrollBottom(true);
  }

  function removeLoginCard() {
    var el = $('loginCard');
    if (el) el.remove();
    if (!chat.querySelector('.msg')) empty.classList.remove('hidden');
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
      '<summary><span class="tool-name"></span><span class="tool-arg"></span><span class="tool-state">运行中</span></summary>' +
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
      nameEl: el.querySelector('.tool-name')
    };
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
    var card = ensureToolCard(id, name, args, null);
    if (args) {
      card.argsEl.textContent = pretty(args);
      card.argEl.textContent = toolSummaryArg(name, args);
    }
    if (result !== undefined && result !== null) {
      card.outEl.textContent = toolResultText(result).slice(0, 20000);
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
        parent.appendChild(t);
        textEls[idx] = t;
      } else if (block.type === 'thinking') {
        var det = document.createElement('details');
        det.className = 'thinking';
        det.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
        det.querySelector('.think-body').textContent = block.thinking || '';
        parent.appendChild(det);
      } else if (block.type === 'toolCall') {
        var res = toolResults && toolResults[block.id];
        var card = ensureToolCard(block.id, block.name, block.arguments, parent);
        if (res) {
          card.outEl.textContent = toolResultText(res.content).slice(0, 20000);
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
    empty.classList.add('hidden');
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
      empty.classList.add('hidden');
    } else if (!$('loginCard')) {
      empty.classList.remove('hidden');
    }
    if (S.models.length === 0) addLoginCard();
    scrollBottom(true);
  }

  // ---------------- streaming assistant ----------------
  function startAssistant() {
    var el = document.createElement('div');
    el.className = 'msg bot streaming';
    el.innerHTML = '<div class="who"><span class="dot"></span>Pi</div><div class="body"></div>';
    chat.appendChild(el);
    empty.classList.add('hidden');
    S.current = {
      el: el,
      body: el.querySelector('.body'),
      blocks: {},
      textEls: {},
      thinkEls: {},
      toolEls: {}
    };
    scrollBottom();
    return S.current;
  }

  function ensureCurrent() {
    return S.current || startAssistant();
  }

  function queueTextRender(view, idx, text) {
    var block = view.blocks[idx];
    if (!block) {
      block = view.blocks[idx] = { type: 'text', text: '' };
      var el = document.createElement('div');
      el.className = 'text';
      view.body.appendChild(el);
      view.textEls[idx] = el;
    }
    block.text = text;
    if (!S.renderQueued) {
      S.renderQueued = true;
      requestAnimationFrame(function () {
        S.renderQueued = false;
        if (!S.current) return;
        Object.keys(S.current.blocks).forEach(function (k) {
          var b = S.current.blocks[k];
          if (b.type === 'text' && S.current.textEls[k]) {
            S.current.textEls[k].innerHTML = md(b.text);
          }
        });
        scrollBottom();
      });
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
      if (view.textEls[idx]) view.textEls[idx].innerHTML = md(b3.text);
      scrollBottom();
    } else if (up.type === 'thinking_start') {
      var det = document.createElement('details');
      det.className = 'thinking';
      det.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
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
      if (view.thinkEls[idx]) view.thinkEls[idx].textContent = view.blocks[idx].text;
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
        view.textEls[idx].innerHTML = md(b.text);
      } else if (block.type === 'thinking') {
        if (!view.blocks[idx]) {
          var det = document.createElement('details');
          det.className = 'thinking';
          det.innerHTML = '<summary>思考</summary><div class="think-body"></div>';
          view.body.appendChild(det);
          view.blocks[idx] = { type: 'thinking', text: '' };
          view.thinkEls[idx] = det.querySelector('.think-body');
        }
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
    try { if (bridge && bridge.rpcSend) bridge.rpcSend(JSON.stringify(obj)); } catch (e) {}
  }
  function closeExtUi() {
    $('extuiScrim').classList.add('hidden');
    $('extuiSheet').classList.add('hidden');
  }
  function respondExt(extra) {
    var cur = S.extUi;
    if (!cur) return;
    S.extUi = null;
    closeExtUi();
    var o = { type: 'extension_ui_response', id: cur.id };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
    rpcRaw(o);
  }
  function handleExtensionUi(ev) {
    if (!ev || !ev.method) return;
    if (ev.method === 'notify') { toast(ev.message || ''); return; }
    if (ev.method === 'setStatus' || ev.method === 'setWidget' || ev.method === 'setTitle' || ev.method === 'set_editor_text') return;
    if (S.extUi) respondExt({ cancelled: true });
    if (ev.method === 'input' || ev.method === 'editor') {
      var v = prompt(ev.title || '', ev.prefill || ev.placeholder || '');
      rpcRaw({ type: 'extension_ui_response', id: ev.id, ...(v == null ? { cancelled: true } : { value: v }) });
      return;
    }
    S.extUi = { id: ev.id, method: ev.method };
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
    $('extuiScrim').classList.remove('hidden');
    $('extuiSheet').classList.remove('hidden');
  }

  function handleEvent(ev) {
    switch (ev.type) {
      case 'extension_ui_request':
        handleExtensionUi(ev);
        break;
      case 'agent_start':
        setStatus('busy', '正在干活…');
        setSendStop(true);
        break;
      case 'agent_end':
        if (ev.willRetry) setStatus('busy', '准备重试…');
        break;
      case 'agent_settled':
        setSendStop(false);
        setStatus('live', ev.aborted ? '已停止' : '就绪');
        sendCmd('get_state');
        sendCmd('get_session_stats');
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
        if (ev.name) $('subtitle').textContent = ev.name;
        break;
      case 'extension_error':
        addNotice('扩展出错：' + (ev.error || ''));
        break;
      default:
        break;
    }
  }

  function handleResponse(rec) {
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
          setSendStop(false);
          addLoginCard();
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
        if (d.thinkingLevel) S.thinkingLevel = d.thinkingLevel;
        if (d.model && d.model.id && d.model.id !== 'unknown') setModel(d.model);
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
        empty.classList.remove('hidden');
        setStatus('live', '新会话');
        sendCmd('get_state');
        sendCmd('get_session_stats');
        break;
      case 'set_model':
        if (d && d.id) setModel(d);
        toast('已切换模型');
        break;
      case 'set_thinking_level':
        if (d && d.level) S.thinkingLevel = d.level;
        break;
      case 'prompt':
        if (d && d.disposition === 'handled') {
          setSendStop(false);
          setStatus('live', '就绪');
        }
        break;
      case 'abort':
        toast('已请求停止');
        break;
    }
  }

  function handleRecord(rec) {
    if (!rec || !rec.type) return;
    if (rec.type === 'response') handleResponse(rec);
    else handleEvent(rec);
  }

  function setModel(m) {
    S.model = m;
    var name = (m && (m.name || m.id)) || '未配置模型';
    modelName.textContent = (m && m.provider ? m.provider + ' · ' : '') + name;
    modelBtn.textContent = name;
    try { if (m && m.id) localStorage.setItem('pi.lastModel', m.id); } catch (e) { }
  }

  function renderStats() {
    var el = $('ctxUsage');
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
    if (el) el.textContent = (cu && cu.contextWindow) ? (fmt(cu.tokens) + '/' + fmt(cu.contextWindow) + ' · ' + Math.round(Number(cu.percent) || 0) + '%') : '';
    if (bar) bar.textContent = text;
    if (right) {
      var s = S.stats || {};
      right.textContent = s.cost != null ? ('$' + Number(s.cost || 0).toFixed(4)) : '';
    }
  }

  function updateModelUI() {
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
      fontSize: parseInt(localStorage.getItem('pi.fontSize') || '13', 10),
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
    if (S.streaming) { toast('先停止当前这一轮，再切到终端'); return; }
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
          if (r.success) { setModel(m); closeSheet(); }
          else toast('切换失败：' + (r.error || ''));
        });
      });
      list.appendChild(b);
    });
  }

  function renderThinking() {
    var wrap = $('thinkWrap'), box = $('thinkLevels');
    if (!wrap || !box) return;
    var levels = S.thinkingLevels || [];
    if (!levels.length) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    box.innerHTML = '';
    levels.forEach(function (lv) {
      var b = document.createElement('button');
      b.className = 'think-btn' + (S.thinkingLevel === lv ? ' on' : '');
      b.textContent = lv;
      b.addEventListener('click', function () {
        sendCmd('set_thinking_level', { level: lv }, function (r) {
          if (r.success) { S.thinkingLevel = lv; renderThinking(); toast('思考强度：' + lv); }
          else toast('切换失败：' + (r.error || ''));
        });
      });
      box.appendChild(b);
    });
  }
  function loadThinkingLevels() {
    sendCmd('get_available_thinking_levels', {}, function (r) {
      if (r.success) { S.thinkingLevels = (r.data && r.data.levels) || []; renderThinking(); }
    });
  }
  function openSheet() {
    closeDrawer();
    renderModelList();
    loadThinkingLevels();
    $('sheetScrim').classList.remove('hidden');
    $('modelSheet').classList.remove('hidden');
  }

  function closeSheet() {
    $('sheetScrim').classList.add('hidden');
    $('modelSheet').classList.add('hidden');
  }

  function renderDrawerRecent() {
    var box = $('drawerRecent');
    if (!box) return;
    box.innerHTML = '';
    var arr = [];
    try { if (bridge && bridge.listSessions) arr = JSON.parse(bridge.listSessions() || '[]'); } catch (e) { arr = []; }
    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'drawer-empty';
      empty.textContent = '还没有会话';
      box.appendChild(empty);
    } else {
      arr.slice(0, 6).forEach(function (it) {
        var b = document.createElement('button');
        b.className = 'drawer-recent-item' + (it.path === S.sessionFile ? ' on' : '');
        var n = document.createElement('span');
        n.className = 'dri-name';
        n.textContent = it.name || '未命名会话';
        var m = document.createElement('span');
        m.className = 'dri-time';
        try { m.textContent = new Date(it.time).toLocaleDateString(); } catch (e) { m.textContent = ''; }
        b.appendChild(n); b.appendChild(m);
        b.addEventListener('click', function () { closeDrawer(); switchSession(it.path); });
        box.appendChild(b);
      });
    }
    var sub = $('drawerAcctSub');
    if (sub) sub.textContent = S.model ? (S.model.name || S.model.id) : '未选择模型';
  }
  function openDrawer() {
    renderDrawerRecent();
    $('scrim').classList.remove('hidden');
    $('drawer').classList.remove('hidden');
  }

  function closeDrawer() {
    $('scrim').classList.add('hidden');
    $('drawer').classList.add('hidden');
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

  function applyTheme(mode) {
    var light = mode !== false && mode !== 'dark';
    document.body.classList.toggle('light', light);
    document.body.classList.toggle('dark', !light);
    try { localStorage.setItem(THEME_KEY, light ? 'light' : 'dark'); } catch (e) {}
    try { if (bridge && bridge.setThemeChrome) bridge.setThemeChrome(light); } catch (e) {}
  }
  var ACCENT_KEY = 'pi.accent';
  function currentAccent() {
    try { return localStorage.getItem(ACCENT_KEY) || '#3482ff'; } catch (e) { return '#3482ff'; }
  }
  function applyAccent(color) {
    color = color || '#3482ff';
    document.body.style.setProperty('--accent', color);
    try { localStorage.setItem(ACCENT_KEY, color); } catch (e) {}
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
  function currentThemeLight() {
    var v = null;
    try { v = localStorage.getItem(THEME_KEY); } catch (e) {}
    return v !== 'dark';
  }

  var CHAT_FONT_KEY = 'pi.chatFont';
  function currentChatFont() {
    var n = parseInt(localStorage.getItem(CHAT_FONT_KEY) || '15', 10);
    if (!(n >= 12 && n <= 22)) n = 15;
    return n;
  }
  function applyChatFont(n) {
    n = Math.max(12, Math.min(22, n));
    document.body.style.fontSize = n + 'px';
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
    $('schedScrim').classList.remove('hidden');
    $('schedSheet').classList.remove('hidden');
  }
  function closeSchedules() {
    $('schedScrim').classList.add('hidden');
    $('schedSheet').classList.add('hidden');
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

  var searchTimer = null;
  function renderSearchResults(q) {
    var box = $('searchResults');
    box.innerHTML = '';
    if (!q || q.length < 2) {
      var h = document.createElement('div'); h.className = 'ext-empty'; h.textContent = '输入至少两个字，搜索全部会话正文。'; box.appendChild(h);
      return;
    }
    var arr = [];
    try { arr = JSON.parse(bridge.searchSessions(q) || '[]'); } catch (e) { arr = []; }
    if (!arr.length) {
      var e = document.createElement('div'); e.className = 'ext-empty'; e.textContent = '没有匹配的会话'; box.appendChild(e);
      return;
    }
    arr.forEach(function (r) {
      var b = document.createElement('button');
      b.className = 'search-hit';
      var t = document.createElement('div'); t.className = 'search-snippet'; t.textContent = r.snippet || '';
      var m = document.createElement('div'); m.className = 'search-meta'; m.textContent = r.name || '';
      b.appendChild(t); b.appendChild(m);
      b.addEventListener('click', function () {
        closeSearch();
        if (r.path === S.sessionFile) { jumpToBookmark(r.snippet); return; }
        switchSession(r.path, function () { jumpToBookmark(r.snippet); });
      });
      box.appendChild(b);
    });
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
      b.addEventListener('click', function () { closeLibrary(); openPreview(f.path); });
      box.appendChild(b);
    });
    $('libraryScrim').classList.remove('hidden');
    $('librarySheet').classList.remove('hidden');
  }
  function closeLibrary() {
    $('libraryScrim').classList.add('hidden');
    $('librarySheet').classList.add('hidden');
  }

  function openSearch() {
    closeDrawer();
    $('searchInput').value = '';
    renderSearchResults('');
    $('searchScrim').classList.remove('hidden');
    $('searchSheet').classList.remove('hidden');
    setTimeout(function () { $('searchInput').focus(); }, 50);
  }
  function closeSearch() {
    $('searchScrim').classList.add('hidden');
    $('searchSheet').classList.add('hidden');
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
    sec('常用指令', d.prompts, '~/.pi/agent/prompts 里没有指令');
    $('extScrim').classList.remove('hidden');
    $('extSheet').classList.remove('hidden');
  }
  function closeExtensions() {
    $('extScrim').classList.add('hidden');
    $('extSheet').classList.add('hidden');
  }

  function openLineage() {
    closeDrawer();
    var box = $('lineageList');
    box.innerHTML = '';
    var arr = [];
    try { arr = JSON.parse(bridge.listSessions() || '[]'); } catch (e) { arr = []; }
    if (!arr.length) {
      var e = document.createElement('div');
      e.className = 'sched-empty';
      e.textContent = '还没有会话记录';
      box.appendChild(e);
    } else {
      var groups = {};
      arr.forEach(function (it) {
        var d = '更早';
        try {
          var dt = new Date(it.time);
          var today = new Date(); today.setHours(0,0,0,0);
          var yest = new Date(today.getTime() - 86400000);
          if (dt >= today) d = '今天';
          else if (dt >= yest) d = '昨天';
          else d = (dt.getMonth() + 1) + ' 月 ' + dt.getDate() + ' 日';
        } catch (e2) {}
        (groups[d] = groups[d] || []).push(it);
      });
      Object.keys(groups).forEach(function (g) {
        var h = document.createElement('div');
        h.className = 'lineage-day';
        h.textContent = g + ' · ' + groups[g].length + ' 个会话';
        box.appendChild(h);
        groups[g].forEach(function (it) {
          var b = document.createElement('button');
          b.className = 'lineage-item' + (it.path === S.sessionFile ? ' on' : '');
          var n = document.createElement('span'); n.className = 'lineage-name'; n.textContent = it.name || '未命名会话';
          var m = document.createElement('span'); m.className = 'lineage-time';
          try { m.textContent = new Date(it.time).toLocaleTimeString(); } catch (e2) { m.textContent = ''; }
          b.appendChild(n); b.appendChild(m);
          b.addEventListener('click', function () { closeLineage(); switchSession(it.path); });
          box.appendChild(b);
        });
      });
    }
    $('lineageScrim').classList.remove('hidden');
    $('lineageSheet').classList.remove('hidden');
  }
  function closeLineage() {
    $('lineageScrim').classList.add('hidden');
    $('lineageSheet').classList.add('hidden');
  }

  function closeUsage() {
    $('usageScrim').classList.add('hidden');
    $('usageSheet').classList.add('hidden');
  }
  function renderUsage(d) {
    var box = $('usageBody');
    if (!box) return;
    d = d || {};
    var cu = d.contextUsage || {};
    var rows = [];
    rows.push(['模型', S.model ? (S.model.name || S.model.id) : '未选择']);
    rows.push(['接口', S.model && S.model.provider ? S.model.provider : '—']);
    if (cu.contextWindow) rows.push(['上下文', Math.round(Number(cu.tokens) || 0) + ' / ' + cu.contextWindow + '（' + Math.round(Number(cu.percent) || 0) + '%）']);
    else rows.push(['上下文', '—']);
    var tk = d.tokens || {};
    rows.push(['Tokens', '输入 ' + (tk.input || 0) + ' · 输出 ' + (tk.output || 0) + ' · 缓存读 ' + (tk.cacheRead || 0)]);
    rows.push(['花费', d.cost != null ? '$' + Number(d.cost || 0).toFixed(4) : '—']);
    rows.push(['会话', S.sessionFile ? S.sessionFile.split('/').pop() : '—']);
    box.innerHTML = '';
    rows.forEach(function (r) {
      var el = document.createElement('div');
      el.className = 'usage-row';
      var k = document.createElement('span'); k.textContent = r[0];
      var v = document.createElement('span'); v.className = 'usage-val'; v.textContent = r[1];
      el.appendChild(k); el.appendChild(v); box.appendChild(el);
    });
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
    $('usageScrim').classList.remove('hidden');
    $('usageSheet').classList.remove('hidden');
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

  function closeBookmarks() {
    $('bookmarkScrim').classList.add('hidden');
    $('bookmarkSheet').classList.add('hidden');
  }
  function renderBookmarks() {
    var box = $('bookmarkList');
    if (!box) return;
    box.innerHTML = '';
    var arr = [];
    try { arr = JSON.parse(bridge.listBookmarks() || '[]'); } catch (e) { arr = []; }
    if (!arr.length) {
      var empty = document.createElement('div');
      empty.className = 'bookmark-empty';
      empty.textContent = '还没有书签。消息下面的 ☆ 可以收藏。';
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
      meta.className = 'bookmark-meta';
      try { meta.textContent = (b.role === 'user' ? '你' : 'Pi') + ' · ' + new Date(b.time || 0).toLocaleString(); } catch (e) { meta.textContent = b.role || ''; }
      var acts = document.createElement('div');
      acts.className = 'bookmark-acts';
      var cp = document.createElement('button'); cp.className = 'set-btn'; cp.textContent = '复制';
      cp.addEventListener('click', function () { try { bridge.copyText(b.text || ''); toast('已复制'); } catch (e) {} });
      var del = document.createElement('button'); del.className = 'set-btn'; del.textContent = '删除';
      del.addEventListener('click', function () {
        var r = {};
        try { r = JSON.parse(bridge.deleteBookmark(b.id) || '{}'); } catch (e) {}
        if (r.ok) renderBookmarks(); else toast(r.error || '删除失败');
      });
      acts.appendChild(cp); acts.appendChild(del);
      el.appendChild(text); el.appendChild(meta); el.appendChild(acts);
      box.appendChild(el);
    });
  }
  function openBookmarks() {
    closeDrawer();
    renderBookmarks();
    $('bookmarkScrim').classList.remove('hidden');
    $('bookmarkSheet').classList.remove('hidden');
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
    $('configScrim').classList.remove('hidden');
    $('configSheet').classList.remove('hidden');
  }
  function closeConfigEditor() {
    $('configScrim').classList.add('hidden');
    $('configSheet').classList.add('hidden');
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
    arr.forEach(function (p) {
      var b = document.createElement('button');
      b.className = 'project-item' + (p.current ? ' on' : '');
      b.textContent = p.name || p.path || '项目';
      b.addEventListener('click', function () {
        var r = {};
        try { r = JSON.parse(bridge.selectProject(p.path || '') || '{}'); } catch (e) {}
        if (!r.ok) { toast(r.error || '切换失败'); return; }
        $('projectScrim').classList.add('hidden');
        $('projectSheet').classList.add('hidden');
        toast('已切换到 ' + (p.name || '工作区'));
        restartRpc();
      });
      list.appendChild(b);
    });
    if (!arr.length) list.textContent = '工作区里还没有子文件夹';
    $('projectScrim').classList.remove('hidden');
    $('projectSheet').classList.remove('hidden');
  }

  function openPlus() {
    closeDrawer();
    var v = $('plusModelVal');
    if (v) v.textContent = S.model ? (S.model.name || S.model.id) : '';
    $('plusScrim').classList.remove('hidden');
    $('plusSheet').classList.remove('hidden');
  }
  function closePlus() {
    $('plusScrim').classList.add('hidden');
    $('plusSheet').classList.add('hidden');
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
    try { if (bridge && bridge.setPiPref) bridge.setPiPref(key, value); } catch (e) {}
  }
  function setAllApprovals(on) {
    ['approve_tools', 'approve_bash', 'approve_edit', 'approve_write'].forEach(function (k) { savePiPref(k, on); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pref^="approve_"]'), function (b) { setSwitch(b, on); });
    applyAccessChip();
    toast(on ? '已设为逐项确认' : '已全部放行，重启 Pi 生效');
  }

  function openSettings() {
    closeDrawer();
    $('setModel').textContent = S.model ? (S.model.name || S.model.id) : '未选择';
    try { $('setWorkspace').textContent = bridge && bridge.workspacePath ? bridge.workspacePath() : ''; } catch (e) { $('setWorkspace').textContent = ''; }
    applyTheme(currentThemeLight());
    applyAccent(currentAccent());
    applyChatFont(currentChatFont());
    loadPiSettings();
    saveSchedules(getSchedules());
    $('settingsScrim').classList.add('hidden');
    $('settingsSheet').classList.remove('hidden');
  }
  function closeSettings() {
    $('settingsScrim').classList.add('hidden');
    $('settingsSheet').classList.add('hidden');
  }

  function closeSessions() {
    $('sessionScrim').classList.add('hidden');
    $('sessionSheet').classList.add('hidden');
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
        ren.textContent = '✎';
        ren.title = '重命名';
        ren.addEventListener('click', function () {
          var v = prompt('会话名称', it.name || '');
          if (v == null) return;
          var r = {};
          try { r = JSON.parse(bridge.renameSession(it.path, v) || '{}'); } catch (e) {}
          if (!r.ok) { toast(r.error || '重命名失败'); return; }
          openSessions();
        });
        var share = document.createElement('button');
        share.className = 'session-act';
        share.textContent = '↗';
        share.title = '分享';
        share.addEventListener('click', function () {
          var r = {};
          try { r = JSON.parse(bridge.shareSession(it.path) || '{}'); } catch (e) {}
          if (!r.ok) toast(r.error || '分享失败');
        });
        var del = document.createElement('button');
        del.className = 'session-act danger';
        del.textContent = '🗑';
        del.title = '删除';
        del.addEventListener('click', function () {
          if (!confirm('删除这个会话？删了就找不回来了。')) return;
          var r = {};
          try { r = JSON.parse(bridge.deleteSession(it.path) || '{}'); } catch (e) {}
          if (!r.ok) { toast(r.error || '删除失败'); return; }
          if (it.path === S.sessionFile) { S.sessionFile = ''; newSession(); }
          openSessions();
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
    $('sessionScrim').classList.remove('hidden');
    $('sessionSheet').classList.remove('hidden');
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
      var pre = document.createElement('pre');
      pre.textContent = d.content || '';
      body.appendChild(pre);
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
    body.innerHTML = '';
    var pre = document.createElement('pre');
    pre.textContent = d.content;
    body.appendChild(pre);
    toast('已保存');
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
    $('loginScrim').classList.remove('hidden');
    $('loginSheet').classList.remove('hidden');
    setLoginTab(tab || 'oauth');
    if (S.authActive) {
      $('oauthFlow').classList.remove('hidden');
      updateAuthView();
    } else {
      $('oauthFlow').classList.add('hidden');
    }
  }

  function closeLogin() {
    $('loginScrim').classList.add('hidden');
    $('loginSheet').classList.add('hidden');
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
    if (S.streaming) { toast('先停止当前这一轮再登录'); return; }
    resetAuthFlow();
    S.authActive = true;
    S.authProvider = id;
    S.rpcRunning = false;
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
    var ctx = parseInt($('customCtx').value || '0', 10);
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
  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(168, input.scrollHeight) + 'px';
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
    if (!S.images || !S.images.length) { box.classList.add('hidden'); return; }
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
    addUser(text);
    input.value = '';
    autoGrow();
    setStatus('busy', '已发送');
    setSendStop(true);
    var extra = { message: text };
    if (S.images && S.images.length) {
      extra.images = S.images.map(function (x) { return { type: 'image', data: x.data, mimeType: x.mimeType }; });
    }
    sendCmd('prompt', extra, function (r) {
      if (!r.success) {
        setSendStop(false);
        // handleResponse 已展示错误；这里只恢复状态
      }
    });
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
    if (S.streaming) { toast('先停止当前这一轮'); return; }
    if (!S.rpcRunning) { startRpc(); return; }
    sendCmd('new_session');
    toast('新会话');
  }

  // ---------------- wiring ----------------
  function wire() {
    $('menuBtn').addEventListener('click', openDrawer);
    $('drawerClose').addEventListener('click', closeDrawer);
    $('drawerAcct').addEventListener('click', function () { closeDrawer(); openSettings(); });
    $('drawerAcctMore').addEventListener('click', function (e) { e.stopPropagation(); closeDrawer(); openSettings(); });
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
    $('plusShot').addEventListener('click', function () { closePlus(); toast('截屏需要系统录屏授权，暂时用系统截图后选图片'); });
    $('plusModel').addEventListener('click', function () { closePlus(); openSheet(); });
    $('plusNew').addEventListener('click', function () { closePlus(); newSession(); });
    $('plusCaps').addEventListener('click', function () {
      closePlus();
      var n = S.tools ? S.tools.length : 0;
      addNotice('当前模型：' + (S.model ? (S.model.name || S.model.id) : '未选择') + '\n可用工具：' + n + ' 个' + (n ? '（' + S.tools.map(function (x) { return x.name || x; }).join(', ') + '）' : ''));
    });
    Array.prototype.forEach.call(document.querySelectorAll('#plusSheet [data-cmd]'), function (b) {
      b.addEventListener('click', function () { runPlusCommand(b.getAttribute('data-cmd')); });
    });
    $('attachBtn').addEventListener('click', function () { $('attachInput').click(); });
    $('attachInput').addEventListener('change', function (e) {
      addAttachFiles(e.target.files);
      e.target.value = '';
    });
    sendBtn.addEventListener('click', function () {
      if (S.streaming) abort(); else submit();
    });
    input.addEventListener('input', autoGrow);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        if (S.streaming) abort(); else submit();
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
        input.focus();
      });
    });

    $('drawerNew').addEventListener('click', newSession);
    $('drawerSessions').addEventListener('click', openSessions);
    $('drawerFiles').addEventListener('click', openFiles);
    $('filesBack').addEventListener('click', filesBackAction);
    $('filesNewFile').addEventListener('click', function () {
      var name = prompt('新建文件名', 'untitled.txt');
      if (!name) return;
      var p = S.filesPath ? S.filesPath + '/' + name : name;
      var r = {};
      try { r = JSON.parse(bridge.saveFile(p, '') || '{}'); } catch (e) {}
      if (!r.ok) { toast(r.error || '创建失败'); return; }
      loadFiles(S.filesPath);
    });
    $('filesMkdir').addEventListener('click', function () {
      var name = prompt('新建文件夹名', 'new-folder');
      if (!name) return;
      var p = S.filesPath ? S.filesPath + '/' + name : name;
      var r = {};
      try { r = JSON.parse(bridge.mkdir(p) || '{}'); } catch (e) {}
      if (!r.ok) { toast(r.error || '创建失败'); return; }
      loadFiles(S.filesPath);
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
    $('lineageScrim').addEventListener('click', closeLineage);
    $('lineageClose').addEventListener('click', closeLineage);
    $('drawerLibrary').addEventListener('click', openLibrary);
    $('libraryScrim').addEventListener('click', closeLibrary);
    $('libraryClose').addEventListener('click', closeLibrary);
    $('searchBtn').addEventListener('click', openSearch);
    $('searchScrim').addEventListener('click', closeSearch);
    $('searchClose').addEventListener('click', closeSearch);
    $('searchInput').addEventListener('input', function (e) {
      clearTimeout(searchTimer);
      var q = e.target.value;
      searchTimer = setTimeout(function () { renderSearchResults(q); }, 220);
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
    $('bookmarkClose').addEventListener('click', closeBookmarks);
    $('drawerProjects').addEventListener('click', openProjects);
    $('projectScrim').addEventListener('click', function () { $('projectScrim').classList.add('hidden'); $('projectSheet').classList.add('hidden'); });
    $('projectClose').addEventListener('click', function () { $('projectScrim').classList.add('hidden'); $('projectSheet').classList.add('hidden'); });
    $('drawerSettings').addEventListener('click', openSettings);
    $('settingsScrim').addEventListener('click', closeSettings);
    $('settingsClose').addEventListener('click', closeSettings);
    $('themeLight').addEventListener('click', function () { applyTheme(true); });
    $('themeDark').addEventListener('click', function () { applyTheme(false); });
    $('setProvider').addEventListener('click', function () { closeSettings(); openLogin('key'); });
    $('setNewSession').addEventListener('click', function () { closeSettings(); newSession(); });
    $('fontMinus').addEventListener('click', function () { applyChatFont(currentChatFont() - 1); });
    $('fontPlus').addEventListener('click', function () { applyChatFont(currentChatFont() + 1); });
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
    localStorage.setItem('pi.fontSize', String(n));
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

  window.piWrite = function (b64) {
    if (!S.term) return;
    try { S.term.write(b64decodeUtf8(b64)); } catch (e) { }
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

  window.piRpcState = function (state, detail) {
    if (state === 'running') {
      S.rpcRunning = true;
      setStatus('live', '就绪');
      clearBootNotice();
      reload();
    } else if (state === 'exited') {
      S.rpcRunning = false;
      setSendStop(false);
      setStatus('err', '聊天进程已退出');
      var er = document.createElement('div');
      er.className = 'card-error';
      er.textContent = 'Pi 聊天进程已退出' + (detail ? '（' + detail + '）' : '') + '\n可以点右上角菜单 → 刷新连接，或打开终端查看。';
      chat.appendChild(er);
      scrollBottom(true);
    } else if (state === 'error') {
      S.rpcRunning = false;
      setSendStop(false);
      setStatus('err', '启动失败');
      var er2 = document.createElement('div');
      er2.className = 'card-error';
      er2.textContent = 'Pi 聊天启动失败：\n' + (detail || '');
      chat.appendChild(er2);
      scrollBottom(true);
    }
  };

  window.piRpcLog = function (line) {
    if (!line) return;
    S.stderr.push(line);
    if (S.stderr.length > 60) S.stderr.shift();
    if (/error|Error|ERR|failed|Failed/.test(line)) {
      var last = chat.lastElementChild;
      if (last && last.classList && last.classList.contains('card-error')) {
        last.textContent += '\n' + line;
      }
    }
  };

  window.piAuthLine = piAuthLine;
  window.piAuthState = piAuthState;

  window.piBack = function () {
    function open(id) { var el = $(id); return el && !el.classList.contains('hidden'); }
    // 弹层从上到下，一层一层退，最后才离开应用
    if (open('extuiSheet')) { respondExt({ cancelled: true }); return true; }
    if (open('configSheet')) { closeConfigEditor(); return true; }
    if (open('loginSheet')) { if (S.authActive) cancelAuth(); else closeLogin(); return true; }
    if (open('settingsSheet')) { closeSettings(); return true; }
    if (open('plusSheet')) { closePlus(); return true; }
    if (open('searchSheet')) { closeSearch(); return true; }
    if (open('librarySheet')) { closeLibrary(); return true; }
    if (open('extSheet')) { closeExtensions(); return true; }
    if (open('lineageSheet')) { closeLineage(); return true; }
    if (open('schedSheet')) { closeSchedules(); return true; }
    if (open('bookmarkSheet')) { closeBookmarks(); return true; }
    if (open('usageSheet')) { closeUsage(); return true; }
    if (open('projectSheet')) { $('projectScrim').classList.add('hidden'); $('projectSheet').classList.add('hidden'); return true; }
    if (open('sessionSheet')) { closeSessions(); return true; }
    if (filesBackAction()) return true;
    if (open('modelSheet')) { closeSheet(); return true; }
    if (open('drawer')) { closeDrawer(); return true; }
    if (S.mode === 'terminal') { showChat(); return true; }
    return false;
  };

  window.piRpc = function (b64) {
    var text;
    try { text = b64decodeUtf8(b64); } catch (e) { return; }
    var rec;
    try { rec = JSON.parse(text); } catch (e) {
      window.piRpcLog('bad json: ' + text.slice(0, 200));
      return;
    }
    handleRecord(rec);
  };

  // ---------------- boot ----------------
  wire();
  if (bridge) {
    var ws = '';
    try { ws = bridge.workspacePath(); } catch (e) { }
    if (ws) {
      $('workspacePath').textContent = ws;
      var parts = ws.split('/');
      $('subtitle').textContent = parts[parts.length - 1] || 'workspace';
    }
    setStatus('busy', '正在启动 Pi…');
    try {
      if (bridge && bridge.getApproveTools) $('approveTools').textContent = bridge.getApproveTools() ? '开' : '关';
    } catch (e) {}
    applyAccessChip();
    saveSchedules(getSchedules());
    applyTheme(currentThemeLight());
    applyAccent(currentAccent());
    applyChatFont(currentChatFont());
    try { applyCompact(localStorage.getItem(COMPACT_KEY) === '1'); } catch (e) {}
    try { bridge.ready(80, 24); } catch (e) { }
    startRpc();
  } else {
    setStatus('err', '预览模式：未连接 Android 运行时');
    setSendStop(false);
  }
})();