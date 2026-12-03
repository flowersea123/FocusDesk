// Source the paragraph that is actually on the screen. Do not pull an old
// answer from an off-screen message or a different tab when no turn is running.
(() => {
  const id = crypto.randomUUID();
  const route = () => /^\/(?:g\/[^/]+\/)?c\/[\w-]+\/?$/.test(location.pathname);
  const foreground = () => route() && document.visibilityState === 'visible' && document.hasFocus();
  const snapshot = () => {
    const ignored = 'details,button,textarea,input,nav,aside,[hidden],[inert],[aria-hidden="true"],.sr-only,[data-message-channel="analysis"],[data-message-channel="commentary"],[data-testid*="tool-" i],[data-testid*="thought" i],[data-testid*="reason" i]';
    const visibleText = (element, max) => {
      const walker = document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
      const fragments = [];
      let size = 0;
      for (let node, visited=0; (node=walker.nextNode()) && visited++<60 && size<max;) {
        if (!node.textContent.trim() || node.parentElement.closest(ignored) || !node.parentElement.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
        const range=document.createRange();
        range.selectNodeContents(node);
        const rects=Array.from(range.getClientRects()).filter(r=>r.width>0 && r.height>0);
        if (!rects.length || !rects.every(r => {
          if (r.top<0 || r.bottom>innerHeight || r.left<0 || r.right>innerWidth) return false;
          const top = document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
          return top && element.contains(top) && !top.closest(ignored);
        })) continue;
        const chunk=node.textContent.slice(0,max-size);
        fragments.push(chunk); size+=chunk.length;
      }
      return fragments.join('').replace(/https?:\/\/\S+/gu,'链接').replace(/[\p{C}\s]+/gu,' ').trim().slice(0,max);
    };
    const blocks = [];
    for (const ratio of [.25,.38,.52,.65,.78]) {
      for (const x of [.52,.65,.4,.78]) {
        const hit=document.elementFromPoint(innerWidth*x,innerHeight*ratio);
        const answer=hit?.closest('[data-message-author-role="assistant"] .markdown,[data-message-author-role="assistant"] [data-testid="final-answer"]');
        if (!answer || hit.closest(ignored) || blocks.some(item=>item===answer)) continue;
        blocks.push(answer);
      }
    }
    for (const answer of blocks) {
      const passages=[], headings=[];
      for (const item of answer.querySelectorAll('h1,h2,h3,h4,p,li')) {
        if (item.closest(ignored)) continue;
        const box=item.getBoundingClientRect();
        if (box.bottom<=0 || box.top>=innerHeight || box.right<=0 || box.left>=innerWidth) continue;
        const heading=/^H\d$/.test(item.tagName);
        const value=visibleText(item,heading ? 100 : 150);
        if (!value || (!heading && value.length<8)) continue;
        (heading ? headings : passages).push({value,y:box.top});
        if (passages.length===2) break;
      }
      if (!passages.length) continue;
      const topic=headings.filter(h=>h.y<=passages[0].y).at(-1)?.value || passages[0].value.slice(0,90);
      return {topic,excerpt:passages.map(p=>p.value).join(' · ')};
    }
  };
  let pending=false;
  const send=body=>chrome.runtime.sendMessage(body).catch(()=>null);
  async function poll() {
    if (pending || !foreground()) return;
    pending=true;
    try {
      const session=await send({action:'view-status'});
      if (!session || !foreground()) return;
      const path=location.pathname, title=document.title.trim().slice(0,160);
      if (!title) return;
      const {ticket}=await send({action:'view-wait',id,session,title}) || {};
      const samePage = () => foreground() && location.pathname===path && document.title.trim().slice(0,160)===title;
      if (!ticket || !samePage()) return;
      const ready=await send({action:'view-ready',session,id,title,ticket});
      if (!ready?.accepted || !samePage()) return;
      const view=snapshot();
      if (view && foreground()) await send({action:'view-answer',session,id,title,ticket,...view});
    } finally { pending=false; }
  }
  document.addEventListener('visibilitychange',poll);
  window.addEventListener('focus',poll);
  setInterval(poll,1800);
  poll();
})();
