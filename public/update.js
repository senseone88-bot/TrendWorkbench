/* public/update.js：一鍵更新（檢查 → 下載 → SHA-256 驗證 → 靜默安裝 → 自動重啟）
   比照 KCODE 智圖的「設定 → 更新」流程，做成工具列上的浮動按鈕——
   主介面是預先建置的 React bundle，改不動，所以這一層完全獨立在 DOM 上。 */
(function () {
  'use strict';
  if (window.__twUpdateLoaded) return;
  window.__twUpdateLoaded = true;

  var state = { info: null, timer: 0, polling: false, busy: false, done: false };

  function api(path, options) {
    var opts = options || {};
    var headers = { Accept: 'application/json', 'x-mcode-update': '1' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
      return r.text().then(function (text) {
        var data = {};
        if (text) { try { data = JSON.parse(text); } catch (e) { if (r.ok) throw new Error('伺服器回應格式無效'); } }
        if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
        return data;
      });
    });
  }

  function $(id) { return document.getElementById(id); }

  function fmtBytes(n) {
    if (!n || n <= 0) return '—';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function shortHash(h) {
    var s = String(h || '');
    return s ? s.slice(0, 12) + '…' : '—';
  }

  // ── 按鈕與面板 ────────────────────────────────────────────
  function mountButton(dock) {
    if ($('tw-update-btn')) return;
    var btn = document.createElement('button');
    btn.id = 'tw-update-btn';
    btn.type = 'button';
    btn.className = 'twe-dock-btn';
    btn.title = '檢查更新';
    btn.textContent = '⟳ 更新';
    btn.addEventListener('click', function () { togglePanel(); });
    dock.appendChild(btn);
  }

  function ensureDock() {
    var dock = $('tw-enhance-dock');
    if (dock) { mountButton(dock); return; }
    // 增強層的 dock 還沒建立（理論上不會發生）→ 自己放一個獨立的浮動按鈕。
    var own = $('tw-update-dock');
    if (!own) {
      own = document.createElement('div');
      own.id = 'tw-update-dock';
      own.className = 'tw-update-dock';
      document.body.appendChild(own);
    }
    mountButton(own);
  }

  function ensurePanel() {
    var panel = $('tw-update-panel');
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'tw-update-panel';
    panel.className = 'tw-update-panel';
    panel.hidden = true;
    panel.innerHTML = [
      '<div class="tw-update-head"><strong>更新</strong><button type="button" class="tw-update-close" aria-label="關閉">×</button></div>',
      '<div class="tw-update-row"><span>目前版本</span><b id="tw-update-current">—</b></div>',
      '<div class="tw-update-row"><span>最新版本</span><b id="tw-update-latest">—</b></div>',
      '<div class="tw-update-msg" id="tw-update-msg">尚未檢查。</div>',
      '<div class="tw-update-progress" id="tw-update-progress" hidden><div class="tw-update-bar" id="tw-update-bar"></div></div>',
      '<div class="tw-update-hash" id="tw-update-hash"></div>',
      '<div class="tw-update-actions"><button type="button" class="tw-update-btn" id="tw-update-check">檢查更新</button><button type="button" class="tw-update-btn tw-update-primary" id="tw-update-apply" disabled>下載並升級</button></div>'
    ].join('');
    document.body.appendChild(panel);
    panel.querySelector('.tw-update-close').addEventListener('click', function () { panel.hidden = true; });
    $('tw-update-check').addEventListener('click', function () { runCheck(true); });
    $('tw-update-apply').addEventListener('click', function () { runApply(); });
    return panel;
  }

  function togglePanel() {
    var panel = ensurePanel();
    panel.hidden = !panel.hidden;
    if (!panel.hidden && !state.info) runCheck(true);
  }

  // ── 畫面更新 ──────────────────────────────────────────────
  function paint(info) {
    var cur = $('tw-update-current');
    var lat = $('tw-update-latest');
    var msg = $('tw-update-msg');
    var hash = $('tw-update-hash');
    var apply = $('tw-update-apply');
    if (!cur) return;
    cur.textContent = info && info.currentVersion ? ('v' + info.currentVersion) : '—';
    lat.textContent = info && info.latestVersion ? ('v' + info.latestVersion) : '—';
    if (info && info.available) {
      msg.textContent = info.message || ('發現新版本 v' + info.latestVersion + '。');
      msg.className = 'tw-update-msg tw-update-msg-new';
      if (info.hashAvailable) {
        apply.disabled = false;
        apply.textContent = '下載並升級';
      } else {
        apply.disabled = true;
        apply.textContent = '需手動下載';
      }
      hash.textContent = info.sha256 ? ('SHA-256 ' + shortHash(info.sha256) + '（' + fmtBytes(info.fileSizeBytes) + '）') : '';
      var btn = $('tw-update-btn');
      if (btn) btn.classList.add('tw-update-has-new');
    } else {
      msg.textContent = (info && info.message) || '尚未檢查。';
      msg.className = 'tw-update-msg';
      apply.disabled = true;
      hash.textContent = '';
      var b2 = $('tw-update-btn');
      if (b2) b2.classList.remove('tw-update-has-new');
    }
  }

  // ── 檢查 ──────────────────────────────────────────────────
  function runCheck(loud) {
    if (state.busy) return Promise.resolve(null);
    state.busy = true;
    return api('/api/update/check').then(function (info) {
      state.info = info;
      paint(info);
      state.busy = false;
      return info;
    }).catch(function (e) {
      state.busy = false;
      var msg = $('tw-update-msg');
      if (msg && loud) {
        msg.textContent = '無法檢查更新：' + ((e && e.message) || '網路錯誤');
        msg.className = 'tw-update-msg tw-update-msg-err';
      }
      return null;
    });
  }

  // ── 下載 → 驗證 → 安裝 ───────────────────────────────────
  function runApply() {
    if (state.busy) return;
    state.busy = true;
    var msg = $('tw-update-msg');
    var apply = $('tw-update-apply');
    apply.disabled = true;
    msg.textContent = '正在準備下載…';
    api('/api/update/download', { method: 'POST', body: {} }).then(function () {
      msg.textContent = '正在下載安裝檔…';
      pollStatus();
    }).catch(function (e) {
      state.busy = false;
      apply.disabled = false;
      msg.textContent = '無法下載：' + ((e && e.message) || '網路錯誤');
      msg.className = 'tw-update-msg tw-update-msg-err';
    });
  }

  function pollStatus() {
    if (state.polling) return;
    state.polling = true;
    state.timer = setInterval(function () {
      api('/api/update/status').then(function (s) {
        var bar = $('tw-update-bar');
        var wrap = $('tw-update-progress');
        if (bar && wrap) {
          wrap.hidden = false;
          bar.style.width = (s.percent || 0) + '%';
        }
        var msg = $('tw-update-msg');
        if (msg) msg.textContent = s.message || ('正在下載…' + (s.percent || 0) + '%');
        if (s.status === 'ready') {
          clearInterval(state.timer);
          state.polling = false;
          startInstall();
        } else if (s.status === 'error') {
          clearInterval(state.timer);
          state.polling = false;
          state.busy = false;
          var apply = $('tw-update-apply');
          if (apply) apply.disabled = false;
          if (msg) { msg.textContent = s.error || '下載失敗。'; msg.className = 'tw-update-msg tw-update-msg-err'; }
        }
      }).catch(function () { /* 服務可能正在結束安裝，忽略 */ });
    }, 600);
  }

  function startInstall() {
    var msg = $('tw-update-msg');
    if (msg) { msg.textContent = '下載完成且已通過 SHA-256 驗證，正在安裝…'; msg.className = 'tw-update-msg'; }
    api('/api/update/install', { method: 'POST', body: {} }).then(function () {
      if (msg) msg.textContent = '即將關閉程式並安裝，完成後會自動重新開啟…';
    }).catch(function (e) {
      state.busy = false;
      if (msg) { msg.textContent = '無法開始安裝：' + ((e && e.message) || '未知錯誤'); msg.className = 'tw-update-msg tw-update-msg-err'; }
    });
  }

  // ── 上次更新的結果（安裝完成後重新開啟時顯示） ───────────────
  function showResult() {
    api('/api/update/result').then(function (r) {
      if (!r || !r.available) return;
      var panel = ensurePanel();
      panel.hidden = false;
      var msg = $('tw-update-msg');
      if (msg) {
        msg.textContent = r.message || '已完成更新。';
        msg.className = 'tw-update-msg' + (r.result && r.result.ok ? ' tw-update-msg-ok' : ' tw-update-msg-err');
      }
    }).catch(function () {});
  }

  // ── 啟動 ──────────────────────────────────────────────────
  function boot() {
    ensureDock();
    ensurePanel();
    showResult();
    // 背景檢查：不打擾使用者，只在有新版本時讓按鈕亮紅點。
    setTimeout(function () { runCheck(false); }, 2500);
    setInterval(function () { runCheck(false); }, 6 * 60 * 60 * 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
