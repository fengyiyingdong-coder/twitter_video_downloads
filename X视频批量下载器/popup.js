const $ = (id) => document.getElementById(id);

function isX(url) {
  try {
    const h = new URL(url).hostname;
    return h === 'x.com' || h === 'twitter.com' || h.endsWith('.x.com') || h.endsWith('.twitter.com');
  } catch (e) {
    return false;
  }
}

function banner(text, cls) {
  const el = $('banner');
  el.textContent = text;
  el.className = cls || '';
}

function netLed(ok) {
  $('netLed').className = 'led ' + (ok ? 'ok' : ok === false ? 'bad' : '');
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const t = tabs[0];
  if (t && isX(t.url)) return t;
  const xtabs = await chrome.tabs.query({});
  for (const x of xtabs) {
    if (isX(x.url) && x.url.indexOf('/status/') === -1) return x;
  }
  const xtabs2 = await chrome.tabs.query({});
  for (const x of xtabs2) {
    if (isX(x.url)) return x;
  }
  return t;
}

async function ensureInjected(tab) {
  try {
    await chrome.tabs.sendMessage(tab.id, { cmd: 'ping' });
    return;
  } catch (e) { /* not injected */ }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
}

async function cmsg(tab, cmd, extra) {
  return await chrome.tabs.sendMessage(tab.id, Object.assign({ cmd }, extra || {}));
}

function renderList(articles) {
  const box = $('list');
  $('n').textContent = articles.length;
  if (!articles.length) {
    box.innerHTML = '<div class="empty">还没扫到视频帖子（可能还没加载出来, 或该页没有视频）</div>';
    return;
  }
  let html = '';
  for (const a of articles) {
    const idx = articles.indexOf(a) + 1;
    html += `<div class="item">
      <span class="no">${idx}</span>
      <span class="body">
        <span class="who">@${a.handle}</span>
        ${a.vcount > 1 ? `<span class="vc">${a.vcount} 个视频</span>` : ''}
        <div class="txt">${a.text || '(无文字)'}</div>
      </span>
    </div>`;
  }
  box.innerHTML = html;
}

let scrollTimer = null;

function setScrollUi(running) {
  $('btnScroll').textContent = running ? '停止滚动' : '开始滚动加载';
}

async function doScan(reset) {
  const tab = await activeTab();
  if (!tab || !isX(tab.url)) {
    banner('当前标签页不是 x.com 页面, 请先打开推特时间线/媒体页', 'err');
    return;
  }
  await ensureInjected(tab);
  if (reset) await cmsg(tab, 'reset');
  const r = await cmsg(tab, 'scan');
  let s;
  try { s = await cmsg(tab, 'getState'); } catch (e) { s = null; }
  renderList(s ? s.articles : []);
  if (r.count > 0) banner('已扫到 ' + r.count + ' 个视频帖子', 'ok');
}

async function toggleScroll() {
  const tab = await activeTab();
  if (!tab || !isX(tab.url)) {
    banner('当前标签页不是 x.com 页面', 'err');
    return;
  }
  await ensureInjected(tab);
  let s;
  try { s = await cmsg(tab, 'getState'); } catch (e) { s = { running: false }; }
  if (s.running) {
    await cmsg(tab, 'stopScroll');
    setScrollUi(false);
    clearInterval(scrollTimer);
    const r = await cmsg(tab, 'scan');
    let s2;
    try { s2 = await cmsg(tab, 'getState'); } catch (e) { s2 = null; }
    renderList(s2 ? s2.articles : []);
    banner('已停止滚动, 共 ' + r.count + ' 个视频帖子', 'ok');
    return;
  }
  await cmsg(tab, 'startScroll');
  setScrollUi(true);
  banner('正在模拟滚动加载…（到没新帖为止, 通常需要 1-3 分钟）', 'warn');
  clearInterval(scrollTimer);
  scrollTimer = setInterval(async () => {
    try {
      const st = await cmsg(tab, 'getState');
      renderList(st.articles);
      if (!st.running) {
        clearInterval(scrollTimer);
        setScrollUi(false);
        const r = await cmsg(tab, 'scan');
        let s2;
        try { s2 = await cmsg(tab, 'getState'); } catch (e) { s2 = null; }
        renderList(s2 ? s2.articles : []);
        banner('滚动结束, 共 ' + r.count + ' 个视频帖子', 'ok');
      }
    } catch (e) {
      clearInterval(scrollTimer);
      setScrollUi(false);
    }
  }, 3000);
}

function fmtBytes(n) {
  if (!n && n !== 0) return '';
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

function fmtSpeed(s) {
  if (!s) return '';
  if (s >= 1048576) return (s / 1048576).toFixed(2) + ' MB/s';
  if (s >= 1024) return (s / 1024).toFixed(0) + ' KB/s';
  return s + ' B/s';
}

const ST_TEXT = {
  pending: '等待中',
  resolving: '解析直链…',
  downloading: '下载中',
  done: '完成',
  fail: '失败',
  skipped: '已跳过',
};

function renderQueue(st) {
  const box = $('queue');
  if (!st.queue.length) {
    box.innerHTML = '<div class="empty">还没有任务</div>';
    $('qstate').textContent = '';
    return;
  }
  let html = '';
  let sum = { done: 0, fail: 0, skipped: 0, active: 0 };
  for (const it of st.queue) {
    let cls = it.status;
    if (it.status === 'done') sum.done++;
    else if (it.status === 'fail') sum.fail++;
    else if (it.status === 'skipped') sum.skipped++;
    else sum.active++;
    const frac = it.total ? Math.min(100, (it.bytes / it.total) * 100) : 0;
    const info = it.status === 'downloading'
      ? `${fmtBytes(it.bytes)}${it.total ? ' / ' + fmtBytes(it.total) : ''}  ${fmtSpeed(it.speed)}`
      : (it.status === 'fail' ? (it.err || '').slice(0, 90) : '');
    html += `<div class="q">
      <div class="line1">
        <span>#${it.n} @${it.handle} ${it.file ? '(' + it.file + ')' : ''}</span>
        <span class="st ${cls}">${ST_TEXT[it.status] || it.status} ${info}</span>
      </div>
      ${it.status === 'downloading' ? `<div class="pbar"><div style="width:${it.total ? frac.toFixed(1) : 0}%"></div></div>` : ''}
    </div>`;
  }
  box.innerHTML = html;
  $('qstate').textContent = st.busy ? '运行中' : '空闲';
  $('sum').textContent = `完成 ${sum.done}    失败 ${sum.fail}    跳过 ${sum.skipped}    进行中 ${sum.active}`;
  $('btnGo').disabled = st.busy;
  $('btnStop').disabled = !st.busy;
  if (st.netDown) {
    banner('⚠ 网络连不上！请打开 Clash Verge（E:\\实用工具\\vpn\\clash\\Clash Verge）换一个节点, 然后重新点「开始下载」', 'err');
  }
}

let pollTimer = null;

function startPoll() {
  clearInterval(pollTimer);
  const tick = async () => {
    let st;
    try {
      st = await chrome.runtime.sendMessage({ cmd: 'getState' });
    } catch (e) {
      return;
    }
    renderQueue(st);
    const allDone = !st.busy && st.queue.length > 0 &&
      st.queue.every((x) => ['done', 'fail', 'skipped'].includes(x.status));
    if (allDone) {
      clearInterval(pollTimer);
      const ok = st.queue.filter((x) => x.status === 'done').length;
      const fail = st.queue.filter((x) => x.status === 'fail').length;
      banner(`结束: 成功 ${ok} 个, 失败 ${fail} 个（失败的重新点「开始下载」会自动续传重试）`, fail ? 'warn' : 'ok');
    }
  };
  tick();
  pollTimer = setInterval(tick, 900);
}

async function testNet() {
  netLed(null);
  try {
    const r = await chrome.runtime.sendMessage({ cmd: 'testNet' });
    netLed(r.ok);
    if (r.ok) banner(`网络正常（${r.ms} ms, HTTP ${r.status}）`, 'ok');
    else {
      banner('网络连不上！请打开 Clash Verge（E:\\实用工具\\vpn\\clash\\Clash Verge）换一个节点, 再点「测试」', 'err');
    }
  } catch (e) {
    netLed(false);
    banner('网络测试失败: ' + e.message, 'err');
  }
}

async function startDownload() {
  const start = parseInt($('inStart').value, 10) || 1;
  const sub = $('inSub').value.trim();
  const quality = parseInt($('selQ').value, 10) || 0;
  const saveAs = $('ckAsk').checked;
  const tab = await activeTab();
  if (!tab || !isX(tab.url)) {
    banner('当前标签页不是 x.com 页面', 'err');
    return;
  }
  await ensureInjected(tab);
  let st;
  try { st = await cmsg(tab, 'getState'); } catch (e) { st = null; }
  if (!st || !st.articles.length) {
    banner('还没扫到视频帖子, 先点「刷新」', 'err');
    return;
  }
  if (start > st.articles.length) {
    banner(`序号 ${start} 超出范围（页面共 ${st.articles.length} 个视频帖子）`, 'err');
    return;
  }
  const res = await chrome.runtime.sendMessage({
    cmd: 'startDownload',
    articles: st.articles,
    startIndex: start,
    subfolder: sub,
    quality,
    saveAs,
  });
  if (!res.ok) {
    banner(res.err, 'err');
    return;
  }
  banner(`开始下载第 ${start} ~ ${st.articles.length} 号视频帖子（共 ${res.count} 个）…`, 'ok');
  startPoll();
}

$('btnScan').onclick = () => doScan(false);
$('btnReset').onclick = () => doScan(true);
$('btnScroll').onclick = toggleScroll;
$('btnGo').onclick = startDownload;
$('btnStop').onclick = async () => {
  await chrome.runtime.sendMessage({ cmd: 'stopDownload' });
  banner('已发出停止指令, 当前下载完成后会停下', 'warn');
};
$('btnClear').onclick = async () => {
  await chrome.runtime.sendMessage({ cmd: 'clearQueue' });
  renderQueue({ queue: [], busy: false, netDown: false });
  $('sum').textContent = '';
};
$('btnNet').onclick = testNet;

(async function init() {
  const tab = await activeTab();
  if (tab && isX(tab.url)) {
    try {
      await ensureInjected(tab);
      let s = await cmsg(tab, 'getState');
      renderList(s.articles);
      if (s.running) {
        setScrollUi(true);
        banner('页面正在滚动加载中…', 'warn');
        toggleScrollPoller(tab);
      }
    } catch (e) { /* ignore */ }
  }
  const st = await chrome.runtime.sendMessage({ cmd: 'getState' }).catch(() => null);
  if (st) {
    renderQueue(st);
    if (st.busy) startPoll();
    if (st.netDown) banner('上次网络失败, 请检查 Clash Verge 节点', 'err');
  }
  testNet();
})();

function toggleScrollPoller(tab) {
  clearInterval(scrollTimer);
  scrollTimer = setInterval(async () => {
    try {
      const st = await cmsg(tab, 'getState');
      renderList(st.articles);
      if (!st.running) {
        clearInterval(scrollTimer);
        setScrollUi(false);
        banner('滚动结束, 共 ' + st.count + ' 个视频帖子', 'ok');
      }
    } catch (e) {
      clearInterval(scrollTimer);
    }
  }, 3000);
}
