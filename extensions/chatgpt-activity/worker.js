importScripts('arxiv-tabs.js');

// Only the isolated, top-level ChatGPT content script can use this fixed loopback endpoint.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab || new URL(sender.url).origin !== 'https://chatgpt.com') return;
  if (!message || !['status','running','finished','interrupted','view-status','view-wait','view-ready','view-answer'].includes(message.action)) return;
  async function send() {
    const { port = 8787 } = await chrome.storage.local.get('port');
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const viewing = ['view-wait','view-ready','view-answer'].includes(message.action);
    if (viewing || message.action === 'view-status') {
      const tab = await chrome.tabs.get(sender.tab.id);
      const window = await chrome.windows.get(tab.windowId);
      if (!tab.active || !window.focused || tab.incognito || window.state === 'minimized') return null;
    }
    const body = ['status','view-status'].includes(message.action) ? {action:message.action} : {action:message.action, session:message.session, id:message.id};
    if (viewing) {
      body.title = message.title;
      if (message.action !== 'view-wait') body.ticket = message.ticket;
      if (message.action === 'view-answer') {
        body.topic = message.topic;
        body.excerpt = message.excerpt;
      }
    }
    if (message.action !== 'status' && message.conversationId) {
      body.conversationId = message.conversationId;
      for (const field of ['conversationTurnId', 'conversationTitle', 'userExcerpt', 'assistantExcerpt']) {
        if (typeof message[field] === 'string') body[field] = message[field];
      }
    }
    const response = await fetch('http://127.0.0.1:' + port + '/api/v1/ai-browser', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(message.action === 'view-wait' ? 11000 : 3500),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return viewing ? data : data.session ?? null;
  }
  send().then(reply, () => reply(null));
  return true;
});
