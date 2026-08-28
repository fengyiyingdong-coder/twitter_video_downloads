const QUEUE_KEY = 'xvid_queue_v1';
let queue = [];
let busy = false;
let stopFlag = false;
let netDown = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function persist() {
  try {
    chrome.storage.local.set({ [QUEUE_KEY]: { queue, netDown } });
  } catch (e) { /* ignore */ }
}

function restore() {
  try {
    chrome.storage.local.get(QUEUE_KEY, (res) => {
      const d = res && res[QUEUE_KEY];
      if (!d) return;
      queue = d.queue || [];
      netDown = !!d.netDown;
      for (const it of queue) {
        if (it.status !== 'downloading' || !it.downloadId) continue;
        chrome.downloads.search({ id: it.downloadId }, (items) => {
          const m = items && items[0];
          if (!m) { it.status = 'fail'; it.err = '下载状态丢失'; }
          else if (m.state === 'complete') { it.status = 'done'; }
          else if (m.state === 'canceled') { it.status = 'skipped'; }
          else { it.status = 'fail'; it.err = m.error || '中断'; }
          persist();
        });
      }
    });
  } catch (e) { /* ignore */ }
}
restore();

async function fetchT(url, ms, opts) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    return await fetch(url, Object.assign({ signal: c.signal }, opts || {}));
  } finally {
    clearTimeout(t);
  }
}

function bestOf(list, getQ, target) {
  let pool = list;
  if (target) {
    const ok = list.filter((x) => getQ(x) <= target);
    if (ok.length) pool = ok;
  }
  pool = pool.slice().sort((a, b) => getQ(b) - getQ(a));
  return pool[0] || list[0];
}

async function resolveFxtwitter(it, target) {
  const r = await fetchT(`https://api.fxtwitter.com/${it.handle}/status/${it.tid}`, 20000);
  if (!r.ok) throw new Error('fxtwitter HTTP ' + r.status);
  const j = await r.json();
  const vids = (j && j.tweet && j.tweet.media && j.tweet.media.videos) || [];
  if (!vids.length) throw new Error('fxtwitter: 无视频');
  let pool = vids;
  if (target) {
    const ok = vids.filter((v) => (v.height || 0) <= target);
    if (ok.length) pool = ok;
  }
  const videos = pool.map((v) => ({ url: v.url, height: v.height || 0 }));
  if (!videos.length) throw new Error('fxtwitter: 无视频');
  return { videos, source: 'fxtwitter' };
}

async function resolveSyndication(it, target) {
  const token = ((Number(it.tid) / 1e15) * Math.PI) | 0;
  const r = await fetchT(
    `https://cdn.syndication.twimg.com/tweet-result?id=${it.tid}&token=${token}&lang=zh-cn`,
    20000
  );
  if (!r.ok) throw new Error('syndication HTTP ' + r.status);
  const j = await r.json();
  if (j && j.__typename === 'TweetTombstone') throw new Error('syndication: 推文不存在');
  const videos = [];
  for (const md of (j && j.mediaDetails) || []) {
    let best = null;
    for (const v of ((md && md.video_info) && md.video_info.variants) || []) {
      if (v.content_type === 'video/mp4' && (!best || (v.bitrate || 0) > (best.bitrate || 0))) best = v;
    }
    if (best) videos.push({ url: best.url, height: 0 });
  }
  if (!videos.length) throw new Error('syndication: 无视频');
  return { videos, source: 'syndication' };
}

async function resolveSavetwitter(it, target) {
  const body = 'q=' + encodeURIComponent(`https://x.com/${it.handle}/status/${it.tid}`) + '&lang=zh-cn&cftoken=';
  const r = await fetchT('https://savetwitter.net/api/ajaxSearch', 30000, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Origin': 'https://savetwitter.net',
      'Referer': 'https://savetwitter.net/',
    },
    body,
  });
  if (!r.ok) throw new Error('savetwitter HTTP ' + r.status);
  const text = await r.text();
  let html = text;
  try {
    const j = JSON.parse(text);
    if (j && j.data) html = j.data;
  } catch (e) { /* not json */ }
  if (/statusCode.{0,8}404/.test(html)) throw new Error('savetwitter: 无视频');
  const re = /href="(https:\/\/dl\.snapcdn\.app\/get\?token=[^"]+)"[^>]*>[\s\S]*?\((\d+)p\)/g;
  const links = [];
  let m;
  while ((m = re.exec(html)) !== null) links.push({ url: m[1].replace('&amp;', '&'), q: parseInt(m[2], 10) });
  if (!links.length) throw new Error('savetwitter: 解析失败');
  const v = bestOf(links, (x) => x.q, target);
  return { videos: [{ url: v.url, height: v.q }], source: 'savetwitter' };
}

async function resolveAll(it, target) {
  const errs = [];
  const fns = [
    () => resolveFxtwitter(it, target),
    () => resolveSyndication(it, target),
    () => resolveSavetwitter(it, target),
  ];
  for (const fn of fns) {
    if (stopFlag) throw new Error('已停止');
    try {
      return await fn();
    } catch (e) {
      errs.push((e && e.message) || String(e));
    }
  }
  throw new Error(errs.join(' | ').slice(0, 240));
}

function buildName(it, v, vno, nvids) {
  const nn = String(it.n).padStart(2, '0');
  let base = `${nn}_${it.handle}_${it.tid}`;
  if (v.height) base += `_${v.height}p`;
  if (nvids > 1) base += `_${vno}`;
  return base + '.mp4';
}

function watchDownload(id, it) {
  return new Promise((resolve) => {
    let lastB = 0;
    let lastT = Date.now();
    const timer = setInterval(() => {
      chrome.downloads.search({ id }, (items) => {
        const m = items && items[0];
        if (!m) {
          clearInterval(timer);
          resolve('missing');
          return;
        }
        if (m.state === 'in_progress' || m.state === 'expiring') {
          if (typeof m.bytesCompleted === 'number') {
            const now = Date.now();
            const dt = (now - lastT) / 1000;
            if (dt > 0.05 && m.bytesCompleted >= lastB) {
              it.speed = Math.round((m.bytesCompleted - lastB) / dt);
            }
            lastB = m.bytesCompleted;
            lastT = now;
            it.bytes = m.bytesCompleted;
            it.total = m.totalBytes || 0;
          }
          return;
        }
        clearInterval(timer);
        if (m.state === 'complete') resolve('complete');
        else if (m.state === 'canceled') resolve('stopped');
        else resolve('interrupted:' + (m.error || ''));
      });
    }, 800);
  });
}

async function downloadOne(it) {
  let res = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (stopFlag) { it.status = 'skipped'; persist(); return; }
    it.status = 'resolving';
    persist();
    try {
      res = await resolveAll(it, it.target || 0);
      break;
    } catch (e) {
      if (attempt === 2) {
        it.status = 'fail';
        it.err = (e && e.message) || String(e);
        if (/Failed to fetch|fetch failed|abort|timeout|network|ERR_/i.test(it.err)) netDown = true;
        persist();
        return;
      }
      await sleep(3000);
    }
  }
  const vids = res.videos;
  const dir = it.subfolder || '';
  for (let vi = 0; vi < vids.length; vi++) {
    const v = vids[vi];
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      if (stopFlag) { it.status = 'skipped'; persist(); return; }
      it.status = 'downloading';
      it.bytes = 0;
      it.total = 0;
      it.speed = 0;
      persist();
      const fname = buildName(it, v, vi + 1, vids.length);
      it.file = fname;
      let id;
      try {
        id = await new Promise((resolve, reject) => {
          chrome.downloads.download({
            url: v.url,
            filename: dir ? dir + '/' + fname : fname,
            saveAs: !!it.saveAs,
            conflictAction: attempt === 0 ? 'uniquify' : 'overwrite',
          }, (d) => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(d);
          });
        });
      } catch (e) {
        if (attempt === 2) { it.status = 'fail'; it.err = e.message; persist(); return; }
        await sleep(3000);
        continue;
      }
      it.downloadId = id;
      persist();
      const outcome = await watchDownload(id, it);
      if (outcome === 'complete') {
        ok = true;
      } else if (outcome === 'stopped') {
        it.status = 'skipped';
        persist();
        return;
      } else if (attempt === 2) {
        it.status = 'fail';
        it.err = outcome;
        persist();
        return;
      } else {
        await sleep(2000);
      }
    }
  }
  it.status = 'done';
  it.speed = 0;
  persist();
}

async function runQueue() {
  if (busy) return;
  busy = true;
  try {
    for (const it of queue) {
      if (stopFlag) {
        if (it.status === 'pending') it.status = 'skipped';
        continue;
      }
      if (it.status !== 'pending' && it.status !== 'fail') continue;
      it.status = 'pending';
      await downloadOne(it);
    }
  } finally {
    busy = false;
    persist();
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.cmd) return;

  if (msg.cmd === 'ping') {
    sendResponse({ ok: true });
    return;
  }

  if (msg.cmd === 'testNet') {
    (async () => {
      const t0 = Date.now();
      try {
        const r = await fetchT('https://api.fxtwitter.com/SpaceX', 15000);
        sendResponse({ ok: !!r.ok, ms: Date.now() - t0, status: r.status });
      } catch (e) {
        netDown = true;
        persist();
        sendResponse({ ok: false, ms: Date.now() - t0, err: (e && e.message) || String(e) });
      }
    })();
    return true;
  }

  if (msg.cmd === 'startDownload') {
    const arts = msg.articles || [];
    const start = Math.max(1, parseInt(msg.startIndex, 10) || 1);
    const sub = (msg.subfolder || '').trim().replace(/[\\/:*?"<>|]/g, '_');
    const target = parseInt(msg.quality, 10) || 0;
    const saveAs = !!msg.saveAs;
    const sel = arts.slice(start - 1);
    if (!sel.length) {
      sendResponse({ ok: false, err: `序号 ${start} 超出范围（页面共 ${arts.length} 个视频帖子）` });
      return;
    }
    const items = sel.map((a, i) => ({
      n: start - 1 + i + 1,
      handle: a.handle,
      tid: a.tid,
      url: a.url,
      vcount: a.vcount || 1,
      status: 'pending',
      target,
      subfolder: sub,
      saveAs,
      bytes: 0,
      total: 0,
      speed: 0,
    }));
    queue = items;
    netDown = false;
    stopFlag = false;
    persist();
    runQueue();
    sendResponse({ ok: true, count: items.length });
    return;
  }

  if (msg.cmd === 'stopDownload') {
    stopFlag = true;
    sendResponse({ ok: true });
    return;
  }

  if (msg.cmd === 'clearQueue') {
    queue = [];
    netDown = false;
    persist();
    sendResponse({ ok: true });
    return;
  }

  if (msg.cmd === 'getState') {
    sendResponse({ queue, busy, netDown, stop: stopFlag });
    return;
  }
});
