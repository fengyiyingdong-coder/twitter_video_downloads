(() => {
  if (window.__xMediaGrabber) return;
  const state = { running: false, done: false, count: 0, urls: [] };
  window.__xMediaGrabber = state;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function collect() {
    const seen = new Set(state.urls);
    const found = [];
    for (const a of document.querySelectorAll('a[href*="/status/"]')) {
      const m = (a.href || '').match(/^https:\/\/(?:x|twitter)\.com\/[A-Za-z0-9_]+\/status\/\d+/);
      if (m && !seen.has(m[0])) {
        seen.add(m[0]);
        found.push(m[0]);
      }
    }
    state.urls.push(...found);
    state.count = state.urls.length;
  }

  async function run() {
    if (state.running) return;
    state.running = true;
    state.done = false;
    state.urls = [];
    collect();
    let stable = 0;
    let lastCount = -1;
    for (let i = 0; i < 500 && state.running; i++) {
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(1500);
      collect();
      if (state.count === lastCount) stable++;
      else stable = 0;
      lastCount = state.count;
      if (stable >= 8) break;
    }
    state.running = false;
    state.done = true;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.cmd) return;
    if (msg.cmd === 'ping') {
      sendResponse({ ok: true });
    } else if (msg.cmd === 'start') {
      run();
      sendResponse({ ok: true });
    } else if (msg.cmd === 'stop') {
      state.running = false;
      sendResponse({ ok: true });
    } else if (msg.cmd === 'getState') {
      sendResponse({
        running: state.running,
        done: state.done,
        count: state.count,
        urls: state.urls,
      });
    }
  });
})();
