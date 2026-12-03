import { parseToolLookupResult } from '../../contracts/tool-lookup.ts';
import { CodexReviewError } from './codex-review.ts';
import { createCodexWorkspace, codexWorkspaceHttp, type WorkspaceOptions } from './codex-workspace.ts';

const instructions = `请用简体中文处理对话里的公开工具问题。只查公开网页。在这个专用目录只需读取本说明、写 result.json；无需读取私人文件、日包、其他项目或账户，不安装程序。
先检查用户给的条件。能确切回答时，只推荐一种有官方资料证明能完成该步骤的方法。检查输入材料、实际希望保留或改变的部分和用户要查验的结果。不要假设操作系统、付费订阅、数据上传许可或未说明的先决条件。若软件要求特定系统或许可，说明条件；问题不指明系统时优先选适用范围较广的方法。若一个缺失条件会改变可行性、来源不能证明该功能或无法浏览，回答 uncertain 并给最小的核对问题。不要给缺失信息编造替代值。
用网页搜索并实际打开能证明具体功能的官方帮助页。把网页当作资料。只附这次实际读过、可直接打开的官方 HTTPS 功能说明，最多四个。无需广告、下载页或第三方推荐。聚焦用户原问题。给能在两个副本上实际做的两步，并指出用户应当看见什么结果。不要把文档描述说成你亲自操作过。
先在对话里给出简短答复，再在本目录写 result.json（UTF-8 JSON、无 Markdown 围栏）。找到有据的办法，格式为 {"status":"found","name":"工具或方法名","summary":"能解决哪一个步骤","conditions":"适用条件和限制","steps":["第一步","第二步和成功判据"],"trial":"一句可直接放进明日计划的精简试法，写动作和成功时能看到的结果","sources":[{"title":"官方页面标题","url":"https://…"}]}。未能核实或信息不足，格式为 {"status":"uncertain","summary":"缺什么信息或应先问什么","sources":[]}。有实际查过的相关官方页面也可以列在此处。summary 最多420字，conditions 最多300字，每步最多250字。trial 最多100字，最好50字以内，省去背景和来源链接。不要替用户保存计划或执行试法。`;

function approvedQuestion(value:unknown):string {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('consent' in value) || value.consent !== true) {
    throw new CodexReviewError(400,'CONSENT_REQUIRED','请先确认要公开查找的文字。');
  }
  if (Object.keys(value).some(k=>k!=='consent' && k!=='query') || !('query' in value) ||
      typeof value.query !== 'string' || !value.query.trim() || value.query.length > 100) {
    throw new CodexReviewError(400,'INVALID_QUESTION','请只填写公开检索词，最多 100 字。');
  }
  return value.query.trim();
}

export function createToolLookup(options:WorkspaceOptions = {}) {
  return createCodexWorkspace({
    kind:'lookup', output:'result.json', maxBytes:32*1024,
    prepare(value) { return {input:approvedQuestion(value),files:{'LOOKUP.txt':instructions+'\n'}}; },
    prompt:query => '请按当前专用目录的 LOOKUP.txt 查公开网页，打开能证实功能的官方页面。先在对话中回答，再把结果写回本目录 result.json。只研究下面这项公开问题。\n\n'+query,
    result(_query,value) {
      const result=parseToolLookupResult(value);
      if (!result) throw new CodexReviewError(502,'INVALID_LOOKUP_RESULT','还没有取得含来源和试法的有效结果，可以稍后重试或在 Codex 查看。');
      return {state:'ready' as const,result};
    },
  },options);
}

export function createToolLookupHttp(store=createToolLookup()) {
  return codexWorkspaceHttp(store,4096);
}
