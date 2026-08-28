const $ = (id) => document.getElementById(id);
let tabId = null;
let tabUrl = '';
let timer = null;

function isX(url) {
  try {
    const h = new URL(url).hostname;
    return h === 'x.com' || h === 'twitter.com' || h.endsWith('.x.com') || h.endsWith('.twitter.com');
  } catch (e) {
    return false;
  }
}

function setStatus(text, cls) {
  const el = $('status');
  el.textContent = text;
  el.className = cls || '';
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

async function ensureInjected(tab) {
  try {
    await chrome.tabs.sendMessage(tab.id, { cmd: 'ping' });
    return;
  } catch (e) {
    // not injected yet
  }
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
}

async function getState(tab) {
  return await chrome.tabs.sendMessage(tab.id, { cmd: 'getState' });
}

async function startOn(tab) {
  await ensureInjected(tab);
  await chrome.tabs.sendMessage(tab.id, { cmd: 'start' });
  $('start').disabled = true;
  $('stop').disabled = false;
  setStatus('正在自动滚动加载…（300 条左右通常需要 1-3 分钟，别关这个页面）', '');
  poll(tab);
}

function poll(tab) {
  clearInterval(timer);
  timer = setInterval(async () => {
    let s;
    try {
      s = await getState(tab);
    } catch (e) {
      clearInterval(timer);
      setStatus('连接页面失败（页面可能刷新了），请重试', 'err');
      $('start').disabled = false;
      $('stop').disabled = true;
      return;
    }
    $('n').textContent = s.count;
    const head = s.urls.slice(0, 300).join('\n');
    $('out').value = head + (s.count > 300 ? '\n…（还有 ' + (s.count - 300) + ' 条）' : '');
    if (s.running) {
      setStatus('滚动加载中… 已抓 ' + s.count + ' 条', '');
    } else {
      clearInterval(timer);
      $('start').disabled = false;
      $('stop').disabled = true;
      if (s.count === 0) {
        setStatus('没抓到帖子！请确认：已登录 X、且当前是媒体页（URL 里带 /media）', 'err');
      } else {
        setStatus('完成！共 ' + s.count + ' 条。点「保存到…」选桌面即可。', 'ok');
      }
      $('save').disabled = false;
      $('dl').disabled = false;
      $('copy').disabled = false;
    }
  }, 2000);
}

function baseName(url) {
  const m = (url || '').match(/(?:x|twitter)\.com\/([A-Za-z0-9_]+)\//);
  return (m && m[1]) || 'x_media';
}

async function currentUrls() {
  try {
    const s = await getState({ id: tabId });
    if (s && s.urls && s.urls.length) return s.urls;
  } catch (e) {
    // fall through
  }
  return [];
}

async function start() {
  try {
    const custom = $('url').value.trim();
    if (custom) {
      const m = custom.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]+)/);
      if (!m) throw new Error('URL 里没找到用户名，请检查');
      const targetUrl = 'https://x.com/' + m[1] + '/media';
      const tab = await chrome.tabs.create({ url: targetUrl });
      tabId = tab.id;
      tabUrl = targetUrl;
      await waitLoaded(tab.id);
      await startOn(tab);
    } else {
      const tab = await activeTab();
      if (!tab || !isX(tab.url)) throw new Error('当前标签页不是 x.com 页面，请先到 X 的媒体页再点本插件');
      tabId = tab.id;
      tabUrl = tab.url;
      await startOn(tab);
    }
  } catch (e) {
    setStatus(e.message, 'err');
  }
}

async function waitLoaded(tabId) {
  for (let i = 0; i < 60; i++) {
    const tabs = await chrome.tabs.query({ id: tabId });
    if (tabs[0] && tabs[0].status === 'complete') {
      await new Promise((r) => setTimeout(r, 2000));
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

function textOf(urls) {
  return urls.join('\n') + '\n';
}

async function savePicker() {
  const urls = await currentUrls();
  if (!urls.length) {
    setStatus('还没有抓取结果', 'err');
    return;
  }
  const name = baseName(tabUrl) + '_media_urls.txt';
  try {
    if (window.showSaveFilePicker) {
      const h = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: '文本文件', accept: { 'text/plain': ['.txt'] } }],
      });
      const w = await h.createWritable();
      await w.write(textOf(urls));
      await w.close();
      setStatus('已保存！共 ' + urls.length + ' 条', 'ok');
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  downloadTxt(name, urls);
}

function downloadTxt(name, urls) {
  const blob = new Blob([textOf(urls)], { type: 'text/plain;charset=utf-8' });
  const u = URL.createObjectURL(blob);
  chrome.downloads.download({ url: u, filename: name, saveAs: false });
  setStatus('已下载到浏览器下载文件夹，共 ' + urls.length + ' 条', 'ok');
}

async function copyAll() {
  const urls = await currentUrls();
  if (!urls.length) {
    setStatus('还没有抓取结果', 'err');
    return;
  }
  try {
    await navigator.clipboard.writeText(textOf(urls));
    setStatus('已复制到剪贴板（共 ' + urls.length + ' 条）。把消息发给助手说一声，它会帮你写进桌面 txt。', 'ok');
  } catch (e) {
    downloadTxt(baseName(tabUrl) + '_media_urls.txt', urls);
  }
}

async function init() {
  const tab = await activeTab();
  if (tab && isX(tab.url)) {
    $('url').placeholder = tab.url;
    try {
      await ensureInjected(tab);
      const s = await getState(tab);
      if (s && s.count > 0) {
        tabId = tab.id;
        tabUrl = tab.url;
        $('n').textContent = s.count;
        $('out').value = s.urls.slice(0, 300).join('\n');
        $('save').disabled = false;
        $('dl').disabled = false;
        $('copy').disabled = false;
        setStatus('该页面已有 ' + s.count + ' 条抓取结果，可直接保存', 'ok');
        if (s.running) poll(tab);
      }
    } catch (e) {
      // ignore
    }
  }
}

$('start').onclick = start;
$('stop').onclick = async () => {
  try {
    await chrome.tabs.sendMessage(tabId, { cmd: 'stop' });
    setStatus('已发出停止指令…', '');
  } catch (e) {
    // ignore
  }
};
$('save').onclick = savePicker;
$('dl').onclick = async () => {
  const urls = await currentUrls();
  if (urls.length) downloadTxt(baseName(tabUrl) + '_media_urls.txt', urls);
};
$('copy').onclick = copyAll;

init();
