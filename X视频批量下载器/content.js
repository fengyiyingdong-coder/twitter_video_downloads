(() => {
  if (window.__xVidDl) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const map = new Map();
  const state = { running: false, articles: [], lastScan: 0 };
  window.__xVidDl = state;

  function articleInfo(a) {
    const link = a.querySelector('a[href*="/status/"]');
    if (!link) return null;
    const m = (link.href || '').match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\/(\d+)/);
    if (!m) return null;
    const handle = m[1];
    const tid = m[2];
    const vcount = a.querySelectorAll('video, [data-testid="videoPlayer"]').length;
    if (!vcount) return null;
    const header = a.querySelector('[data-testid="tweet-header"]');
    if (header && /推广|广告|Promoted|Sponsored/i.test((header.innerText || '').slice(0, 80))) return null;
    if (a.querySelector('[data-testid="promoted"]')) return null;
    const t = a.querySelector('[data-testid="tweetText"]');
    const text = t ? (t.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 70) : '';
    return { url: m[0], handle, tid, vcount, text };
  }

  function scan() {
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const info = articleInfo(a);
      if (info && !map.has(info.tid)) map.set(info.tid, info);
    }
    state.articles = Array.from(map.values());
    state.lastScan = Date.now();
    return state.articles.length;
  }

  function reset() {
    map.clear();
    state.articles = [];
    state.lastScan = 0;
  }

  function scrollTarget() {
    const cands = [document.scrollingElement, document.documentElement].concat(
      Array.from(document.querySelectorAll('.main-column, [data-testid="primaryColumn"], main'))
    );
    for (const el of cands) {
      if (el && el.scrollHeight > el.clientHeight + 50) return el;
    }
    return null;
  }

  async function scrollLoop() {
    if (state.running) return;
    state.running = true;
    scan();
    let stable = 0;
    let lastN = -1;
    for (let i = 0; i < 600 && state.running; i++) {
      const el = scrollTarget();
      const dy = 350 + Math.random() * 450;
      try {
        const target = el || document;
        target.dispatchEvent(new WheelEvent('wheel', {
          deltaY: dy, deltaMode: 0, bubbles: true, cancelable: true,
          clientX: 400, clientY: 300,
        }));
      } catch (e) { /* ignore */ }
      if (el) el.scrollBy(0, dy);
      else window.scrollBy(0, dy);
      await sleep(650 + Math.random() * 650);
      scan();
      const n = state.articles.length;
      if (n === lastN) stable++;
      else { stable = 0; lastN = n; }
      if (stable >= 10) break;
    }
    state.running = false;
    scan();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.cmd) return;
    if (msg.cmd === 'ping') {
      sendResponse({ ok: true });
    } else if (msg.cmd === 'scan') {
      sendResponse({ ok: true, count: scan() });
    } else if (msg.cmd === 'reset') {
      reset();
      sendResponse({ ok: true });
    } else if (msg.cmd === 'startScroll') {
      scrollLoop();
      sendResponse({ ok: true });
    } else if (msg.cmd === 'stopScroll') {
      state.running = false;
      sendResponse({ ok: true });
    } else if (msg.cmd === 'getState') {
      sendResponse({
        running: state.running,
        count: state.articles.length,
        articles: state.articles,
        lastScan: state.lastScan,
      });
    }
  });
})();
