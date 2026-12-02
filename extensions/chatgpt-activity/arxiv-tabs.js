// The optional arXiv host grant exposes public PDF addresses only to this workflow.
// No script is injected into an article or Chrome's built-in PDF viewer.
const routing = new Set();
function publicPaper(address) {
  if (!address) return;
  const url = new URL(address);
  if (url.origin !== 'https://arxiv.org' || url.username || url.password) return;
  const hash = new URLSearchParams(url.hash.slice(1));
  if (hash.get('focusdesk') === 'off') return;
  const id = /^\/pdf\/(\d{4}\.\d{4,5}(?:v[1-9]\d*)?|[a-z][a-z0-9.-]*\/\d{7}(?:v[1-9]\d*)?)(?:\.pdf)?\/?$/i.exec(url.pathname)?.[1];
  if (id) return { id, page: hash.get('page') };
}

async function routeVisiblePaper(tabId) {
  if (tabId < 0 || routing.has(tabId)) return;
  routing.add(tabId);
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.incognito || !tab.active) return;
    const paper = publicPaper(tab.url);
    if (!paper) return;
    const { paperReader, port = 8787 } = await chrome.storage.local.get(['paperReader','port']);
    if (!paperReader || !Number.isInteger(port) || port < 1 || port > 65535) return;
    const key = 'paperTab-' + tabId;
    // Going back from our reader should leave the original arXiv tab usable.
    const location = paper.id + '/' + (paper.page || '');
    if ((await chrome.storage.session.get(key))[key] === location) return;
    const hub = new URL('http://127.0.0.1:' + port);
    const response = await fetch(new URL('/api/v1/ai-browser',hub), {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({action:'view-status'}),
      cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(1800),
    });
    if (!response.ok || !(await response.json()).session) return;
    const current = await chrome.tabs.get(tabId);
    const window = await chrome.windows.get(current.windowId);
    if (!current.active || current.incognito || current.url !== tab.url || !window.focused || window.state === 'minimized') return;
    hub.searchParams.set('paper', paper.id);
    if (/^[1-9]\d{0,4}$/.test(paper.page || '')) hub.hash = 'page=' + paper.page;
    await chrome.storage.session.set({[key]:location});
    try { await chrome.tabs.update(tabId, {url:hub.href}); }
    catch { await chrome.storage.session.remove(key); }
  } catch { /* An offline Hub, a closed tab or a revoked grant leaves the original PDF open. */ }
  finally { routing.delete(tabId); }
}
chrome.tabs.onUpdated.addListener((id, changes, tab) => {
  if (!changes.url && changes.status !== 'complete') return;
  const url = changes.url || tab.url;
  if (publicPaper(url)) {
    if (tab.active) void routeVisiblePaper(id);
    return;
  }
  // Keep the Back exception while inside our reader, then forget it when
  // this tab leaves the article. No intervening address is stored.
  if (!url || !/^http:\/\/127\.0\.0\.1(?::\d+)?\/\?paper=/u.test(url)) {
    void chrome.storage.session.remove('paperTab-' + id);
  }
});
chrome.tabs.onActivated.addListener(({tabId}) => { void routeVisiblePaper(tabId); });
chrome.windows.onFocusChanged.addListener(async id => {
  if (id === chrome.windows.WINDOW_ID_NONE) return;
  try {
    const [tab] = await chrome.tabs.query({windowId:id, active:true});
    if (tab?.id !== undefined && publicPaper(tab.url)) await routeVisiblePaper(tab.id);
  } catch { /* The window can close between events. */ }
});
chrome.tabs.onRemoved.addListener(id => { void chrome.storage.session.remove('paperTab-' + id); });
