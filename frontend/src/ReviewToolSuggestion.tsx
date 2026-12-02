import {useId, useRef, useState} from 'react';
import type {CodexReport} from '../../contracts/codex-report';
import {publicToolChatUrl, recommendedTool, publicToolTerms, type ToolPlatform} from '../../contracts/review-tools';
import type {PacketRow} from './data/review-packet';
import {reviewEvidenceTime} from './data/workspace-clock';
import ToolLookup, {type KeptToolLookup} from './ToolLookup';
import type {ToolLookupResult} from '../../contracts/tool-lookup';

type FileOperation = NonNullable<NonNullable<CodexReport['toolNeed']>['operation']>;

type PlatformHints = {
  userAgent?:string;
  platform?:string;
  maxTouchPoints?:number;
  userAgentData?:{platform?:string; mobile?:boolean};
};

/** iPad can identify as MacIntel; a phone never establishes the desktop OS. */
export function reviewToolPlatform(hints:PlatformHints = navigator):ToolPlatform {
  const agent = hints.userAgent ?? '';
  const platform = hints.userAgentData?.platform || hints.platform || '';
  if (hints.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(agent) ||
      (/Mac/i.test(platform) && (hints.maxTouchPoints ?? 0) > 1)) return 'unknown';
  if (/^mac|macOS/i.test(platform)) return 'mac';
  if (/^win/i.test(platform)) return 'windows';
  if (/linux/i.test(platform)) return 'linux';
  return 'unknown';
}

function ToolSearch({initialQuery,binding,date,localCheck,checkIsOld,onUseAdvice,onKeepLookup,keptLookup,lookupDraft}:{
  initialQuery:string; binding:string; date:string; localCheck?:string; checkIsOld?:boolean; onUseAdvice?:(date:string,text:string)=>void;
  onKeepLookup?:(query:string,result:ToolLookupResult)=>void; keptLookup?:KeptToolLookup; lookupDraft?:string;
}) {
  const [query,setQuery] = useState(()=>keptLookup?.query ?? initialQuery);
  const [draft,setDraft] = useState(lookupDraft ?? '');
  const [draftMessage,setDraftMessage] = useState('');
  const draftPanel = useRef<HTMLDetailsElement>(null);
  const id = useId();
  const validQuery = !!query.trim() && query.length <= 100;
  function search() {
    if (!validQuery) return;
    const url = new URL('https://www.bing.com/search');
    // Only this visible, editable field enters the URL. No report content is appended.
    url.searchParams.set('q',query);
    window.open(url.href,'_blank','noopener,noreferrer');
  }
  return <div className="review-tool-search">
    {lookupDraft && <details ref={draftPanel} className="review-tool-draft"><summary>先看一条本机拟好的问题</summary>
      <p>请先删掉不想公开的文字。</p>
      <label>待确认的问题<textarea value={draft} rows={3} onChange={event=>setDraft(event.target.value)}/></label>
      {draft.length > 100 && <p role="alert">这句话超过 100 字，请先精简后再使用。</p>}
      <button type="button" disabled={!draft.trim() || draft.length > 100} onClick={()=>{
        setQuery(draft);setDraftMessage('已放到搜索框。请在下方另行准备查询。');if(draftPanel.current)draftPanel.current.open=false;
      }}>用这句话作为公开搜索词</button>
      <button type="button" className="review-link" onClick={()=>{
        setDraft(lookupDraft);setDraftMessage('未使用这句拟问，搜索词没有改变。');if(draftPanel.current)draftPanel.current.open=false;
      }}>暂不使用这句话</button>
    </details>}
    {draftMessage && <p role="status">{draftMessage}</p>}
    <label htmlFor={id}>搜索词（只发送这里的文字）</label>
    <div><input id={id} type="search" value={query} maxLength={100} autoComplete="off" onChange={event => {setQuery(event.target.value);setDraftMessage('');}}/>
    </div>
    {query.length > 100 && <p role="alert">检索词超过 100 字，请先精简。文字仍保留在框内，尚未发送。</p>}
    <small>{query.length} / 100 字</small>
    <ToolLookup binding={binding} date={date} query={query} localCheck={localCheck} checkIsOld={checkIsOld} onRestoreQuery={setQuery} onUseAdvice={onUseAdvice} onKeepLookup={onKeepLookup} keptLookup={keptLookup}/>
    <details className="review-tool-backup"><summary>其他查法</summary>
      <button type="button" disabled={!validQuery} onClick={search}>用 Bing 搜索</button>
      <div className="review-tool-codex-search">
      {validQuery ? <a href={publicToolChatUrl(query)} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">在 Codex 新对话查 ↗</a>
        : <span aria-disabled="true">在 Codex 新对话查 ↗</span>}
      <small>这条备选链接只打开新对话，需确认发送，结果在那里看。只有点击 Bing 搜索，才会把框内关键词发送到 Bing。</small>
      </div>
    </details>
  </div>;
}

type ToolSuggestionProps = {
  need:NonNullable<CodexReport['toolNeed']>;
  sources:readonly PacketRow[];
  timezone:string;
  date:string;
  reportKey?:string;
  onUseAdvice?:(date:string,text:string)=>void;
  onKeepLookup?:(query:string,result:ToolLookupResult)=>void;
  keptLookup?:KeptToolLookup;
};

export default function ReviewToolSuggestion(props:ToolSuggestionProps) {
  // A changed report category/operation starts with fresh controls and public search terms.
  return <ToolSuggestionCard key={props.date + ':' + (props.reportKey ?? JSON.stringify(props.sources.map(row=>row.id).sort())) + ':' + props.need.category + ':' + (props.need.operation ?? '') + ':' + (props.need.searchFacets ?? []).join(',')} {...props}/>;
}

function ToolSuggestionCard({need,sources,timezone,date,reportKey,onUseAdvice,onKeepLookup,keptLookup}:ToolSuggestionProps) {
  const [platform,setPlatform] = useState<ToolPlatform>(() => reviewToolPlatform());
  const platformId = useId();
  const operationId = useId();
  const [operation,setOperation] = useState<FileOperation|undefined>(need.operation);
  const operationChanged = need.category === 'batch-file-names' && operation !== need.operation;
  const matched = need.ids.map(id => sources.find(row => row.id === id)).filter((row):row is PacketRow => !!row);
  if (!need.ids.length || matched.length !== need.ids.length) return null;
  const tool = recommendedTool(need.category,platform,operation);
  const query = publicToolTerms(need.category,operation,need.searchFacets);
  const savedLookup = operationChanged ? undefined : keptLookup;
  const searchContext = need.category + ':' + (operation ?? '') + ':' + (need.searchFacets ?? []).join(',');
  const lookupBinding = JSON.stringify([date,reportKey ?? 'legacy',sources.map(row=>row.id).sort()]);
  let unavailable = '内置目录里还没有这项操作的指南。';
  if (need.category === 'batch-file-names') {
    if (!operation) unavailable = '先确认文件名要怎样改，暂不推荐具体工具。';
    else if (platform === 'unknown') unavailable = '请选择要操作的电脑系统，再看对应的方法。';
    else unavailable = '还没有核实到能完成这项具体操作的方法。可以先用下方公开检索查找，不保证能按当前顺序重编，也不预设编号位数。';
  }
  const checkLabel = operationChanged ? '原记录的核对点（操作已改，请先确认是否适用）：' : '这次还要核对：';
  const trialPlan = tool ? tool.name + '：\n' + tool.trial.join('\n') + (need.check ? '\n' + checkLabel + need.check : '') : '';
  const controls = <div className="review-tool-controls">
      <div className="review-tool-platform">
        <label htmlFor={operationId}>文件名要怎样改</label>
        <select id={operationId} value={operation ?? ''} onChange={event => setOperation(event.target.value ? event.target.value as FileOperation : undefined)}>
          <option value="">先确认具体操作</option><option value="add-prefix">统一添加前缀</option>
          <option value="pad-existing-number">给已有编号补零</option>
        </select>
      </div>
      <div className="review-tool-platform">
      <label htmlFor={platformId}>要处理文件的电脑系统</label>
      <select id={platformId} value={platform} onChange={event => setPlatform(event.target.value as ToolPlatform)}>
        <option value="unknown">请选择电脑系统</option><option value="mac">Mac</option>
        <option value="windows">Windows</option><option value="linux">Linux</option>
      </select>
      </div>
</div>;
  return <section className="review-tool-suggestion" aria-label="可试的工具">
    <header><h4>可试的工具</h4>{tool && <strong>{tool.name}</strong>}</header>
    <p className="review-tool-reason">{need.text}</p>
    <details className="review-tool-evidence"><summary>查看这条工具需求的 {matched.length} 条依据</summary>
      <ul>{matched.map(row => <li key={row.id}>
        <small>{reviewEvidenceTime(row, timezone)} · {row.source}</small>
        <p>{row.text}</p>
      </li>)}</ul>
    </details>
    {need.check && <details className="review-tool-check"><summary>{operationChanged ? '原记录的核对点（请重新核对）' : '这次还要核对什么'}</summary>
      <p>{need.check}</p><small>{operationChanged ? '操作已改，这条旧记录仅供对照，请先确认是否适用。' : '这是记录里的核对点，请按实际结果检查。'}</small>
    </details>}
    {need.category === 'batch-file-names' && (operation && platform !== 'unknown'
      ? <details className="review-tool-settings"><summary>调整操作或系统</summary>{controls}</details>
      : controls)}
    {tool ? <div className="review-tool-guide">
      <p>{tool.action} <a href={tool.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">官方功能介绍 ↗</a></p>
      <details className="review-tool-fit"><summary>需要准备什么</summary>
        <p>{tool.setup}</p>{tool.limitation && <p className="review-tool-limit">{tool.limitation}</p>}
      </details>
      <details className="review-tool-trial"><summary>先看两步试法</summary><ol aria-label="工具试用步骤">{tool.trial.map((step,index) => <li key={index}>{step}</li>)}</ol>
      {onUseAdvice && <button type="button" className="review-link" onClick={() => onUseAdvice(date,trialPlan)}>
        把这个试法放进计划</button>}
      </details>
      <small>{tool.publisher} 官方资料 · {tool.checkedOn} 核对</small>
    </div> : !savedLookup && <p>{unavailable}</p>}
    {tool ? <details className="review-tool-more"><summary>自己找找其他工具</summary>
      <ToolSearch key={searchContext} initialQuery={query} binding={lookupBinding} date={date} localCheck={need.check} checkIsOld={operationChanged} onUseAdvice={onUseAdvice} onKeepLookup={onKeepLookup} keptLookup={savedLookup} lookupDraft={need.category==='other' && !need.searchFacets?.length ? need.lookupDraft : undefined}/></details>
      : <ToolSearch key={searchContext} initialQuery={query} binding={lookupBinding} date={date} localCheck={need.check} checkIsOld={operationChanged} onUseAdvice={onUseAdvice} onKeepLookup={onKeepLookup} keptLookup={savedLookup} lookupDraft={need.category==='other' && !need.searchFacets?.length ? need.lookupDraft : undefined}/>}

  </section>;
}
