// Brief follow-ups often name the same entity in the question and the adjacent answers.
// Requiring an explicit, repeated subject also works while local inference is warming up.
interface ChatPoint {
  id: string;
  at: string;
  conversationId?: string;
  topic?: { question: string; reply: string; label: string };
}

const segmenter = new Intl.Segmenter('zh', {granularity:'word'});
const ignored = new Set(('我 你 他 她 它 在 和 及 的 了 是 吗 把 有 中 为 与 并 请 做 还 很 要 又 都 个 一下 一些 一个 这个 那个 刚才 现在 之前 帮我 怎么 如何 可不可以 可以 应该 我们 你们 ' +
  '帮忙 确认 核对 提交 查看 结果 情况 系统 文件 配置 模型 状态 问题 学校 账户 对话 内容 需要 直接 ' +
  '计划 注意 事项 申请 数据 方法 功能 部分 使用 关于 研究 资料 任务 操作 处理 修改 完成 设置 测试 检查 说明 介绍 继续 记录 讨论 ' +
  '更换 更新 替换 办理 填写 整理 要求 核实 核查 ' +
  'the this that what with about please could should would help status check review data file model account user chrome codex chatgpt browser replace update apply request renew').split(' '));
const topicWindow = 20 * 60_000;
const norm = (s:string) => s.normalize('NFKC').toLowerCase().replace(/\[(?:已隐藏|链接|邮箱)\]/gu,' ');

// Include compounds that the Chinese word segmenter splits, such as a noun plus a one-character suffix.
export function storylineSubjectTerms(value:string) {
  const result = new Set<string>();
  let previous = '', singleRun = '';
  for (const token of segmenter.segment(norm(value).slice(0,180))) {
    const word = token.segment;
    if (!token.isWordLike || ignored.has(word) || !/^[\p{L}][\p{L}\p{N}]*$/u.test(word)) { previous = ''; singleRun = ''; continue; }
    singleRun = /^\p{Script=Han}$/u.test(word) ? (singleRun + word).slice(-3) : '';
    if (singleRun.length >= 2) result.add(singleRun);
    if (word.length >= 2 && word.length <= 35) result.add(word);
    if (previous && (previous.length <= 2 || word.length <= 2) &&
        /^[\p{Script=Han}]{3,8}$/u.test(previous + word)) result.add(previous + word);
    previous = word;
  }
  return result;
}

// Derive a goal from what was requested and corroborated across turns. No action here asserts a result.
export function groundedTopicAction(subject:string, turns:{question:string;reply:string}[]) {
  if (!subject || turns.length < 2) return;
  const body = turns.map(t=>[t.question,t.reply].join(' '));
  const requests = turns.map(t=>t.question.split(/[。！？!?；;，,\n]/u));
  const normalizedSubject = norm(subject);
  const hasSubject = (s:string)=>norm(s).includes(normalizedSubject);
  function asks(clauses:string[],action:RegExp) {
    return clauses.some((s,i)=>{
      if (!action.test(s) || /(?:不要|不用|无需|不必|不需要|暂不|别(?:再|帮我|配置|设置|查找|找)|假设|假如|举例|例如|\b(?:if|suppose|imagine|do not|don['’]t|without|example)\b)/iu.test(s)) return false;
      // A short “继续帮我配置” can refer to the name in the immediately preceding clause.
      return hasSubject(s) || i>0 && hasSubject(clauses[i-1]) &&
        /(?:帮我配置|继续配置|设置一下|查一下|找一下|\b(?:set it up|configure it|find it))\s*$/iu.test(s);
    });
  }
  let name = subject;
  if (/^[a-z][a-z0-9]*$/iu.test(subject)) {
    const token = new RegExp('\\b'+subject+'\\b(?: ([a-z][a-z0-9-]{1,30})\\b)?','giu');
    // Use source casing, and expand a two-part product name only when two turns spell it out.
    const names = body.map(text=>new Set([...text.matchAll(token)].map(m=>{
      const word = m[0].split(' ')[0];
      return m[1] && /^[A-Z]/u.test(m[1]) ? word+' '+m[1] : word;
    })));
    const counts = new Map<string,number>();
    for (const options of names) for (const n of options) counts.set(n,(counts.get(n) ?? 0)+1);
    const ranked = [...counts].sort((a,b)=>b[1]-a[1]);
    name = ranked.find(([n,count])=>n.includes(' ') && count>=2)?.[0] ?? ranked[0]?.[0] ?? subject;
  }
  const object = /^[a-z\d]/iu.test(name) ? ' '+name : name;
  const configuration = /配置|设置(?:参数|接口|供应商)|\b(?:configur(?:e|ing|ation)|set up)\b/iu;
  const setupDetail = /接口|参数|客户端|供应商|配置文件|设置页|\b(?:endpoint|client|provider|settings|configuration file)\b/iu;
  if (requests.some((clauses,i)=>asks(clauses,configuration) && body.some((v,j)=>j!==i && hasSubject(v) && setupDetail.test(v)))) {
    const api = body.filter(s=>/接口|\bendpoint\b/iu.test(s)).length>=2;
    return '配置'+object+(api ? ' 的接口' : '');
  }
  const lookup = /找|检索|搜索|查一下|\b(?:find|locate|search|look up)\b/iu;
  const status = /(?:提交|上传|到账|签收|发送|兑换|付款|支付)|\b(?:submit(?:ted)?|upload(?:ed)?|redeem(?:ed)?|payment|received)\b/iu;
  const statusCheck = /(?:了吗|了没|是否|有没有|之前|核对|确认|状态|进度|还没|没有|尚未|仍未|\b(?:has|status|check|confirm|not yet)\b)/iu;
  if (requests.some((clauses,i)=>asks(clauses,lookup) && body.some((v,j)=>i!==j && hasSubject(v) && status.test(v) && statusCheck.test(v)))) {
    const submitting = body.some(v=>/提交|\bsubmit(?:ted)?\b/iu.test(v));
    return '查找'+object+'并核对'+(submitting?'提交状态':'处理进度');
  }
}

export function conversationTopicLinks(rows:readonly ChatPoint[]) {
  const chats = new Map<string,ChatPoint[]>();
  for (const row of rows) {
    if (!row.conversationId || !row.topic) continue;
    const points = chats.get(row.conversationId);
    if (points) points.push(row);
    else chats.set(row.conversationId,[row]);
  }
  const proposals:{title:string; evidenceIds:string[]; support:number; term:string}[] = [];
  for (const chat of chats.values()) {
    if (chat.length < 2) continue;
    const points = chat.map(row => {
      const {question,reply,label} = row.topic!;
      return {row, at:Date.parse(row.at), terms:storylineSubjectTerms(label + ' ' + question),
        body:norm([label,question,reply].join(' '))};
    });
    const named = new Set(points.flatMap(p=>[...p.terms].filter(term=>term.length >= 3)));
    for (const term of named) {
      const stems = [...segmenter.segment(term)].map(s=>s.segment).filter(s=>s.length >= 2 && s !== term && !ignored.has(s));
      const contains = /^[a-z]/i.test(term) ? new RegExp('\\b' + term + '\\b','u') : null;
      const matches = points.filter(p => contains ? contains.test(p.body) : p.body.includes(term));
      for (let i=0; i<matches.length;) {
        const start = i++;
        while (i<matches.length && matches[i].at - matches[start].at <= topicWindow) i++;
        const related = matches.slice(start,i), direct = related.filter(p=>p.terms.has(term) || stems.some(s=>p.terms.has(s)));
        if (direct.length < 2) continue;
        // A turn with its own identified topic needs direct evidence to join.
        // Cold turns can still supply the diagnosis and its short follow-up.
        const supported = related.filter(p=>direct.includes(p) || !p.row.topic!.label);
        const label = direct.map(p=>p.row.topic!.label).reverse().find(s=>s.length<=55 && norm(s).includes(term));
        proposals.push({title:label || '讨论「' + term + '」', evidenceIds:supported.map(p=>p.row.id), support:direct.length,term});
      }
    }
  }
  // Prefer a repeatedly named subject over fragments sharing only a broad phrase. Never propagate by chaining.
  const used = new Set<string>();
  return proposals.sort((a,b)=>b.support-a.support || b.evidenceIds.length-a.evidenceIds.length || b.term.length-a.term.length)
    .filter(group=>{
      if (group.evidenceIds.some(id=>used.has(id))) return false;
      group.evidenceIds.forEach(id=>used.add(id));
      return true;
    }).map(({title,evidenceIds,term})=>({title,evidenceIds,subject:term}));
}
