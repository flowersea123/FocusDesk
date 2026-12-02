import { validArxivId, validReadingPosition, type ReadingPosition } from '../../contracts/screen-checkpoint.ts';
import { MAX_TASKS } from '../../contracts/daily-overview.ts';

export type ObservationTask = { id: string; title: string; status?: string };
type Candidate = ObservationTask & { observedLine?: string; observedReading?: true };
export type PageText = { taskLabel: string; readingPage?: string; sectionHeading?: string; bodyQuote?: string;
  surfaceKind?: string; workLine?: string; codeDeclarations?: string[]; pageCounter?: string; subject?: string; verifiedSource?: string; verifiedPassages?: string[] };
type Match = { task: number; taskPhrase: string; quote: string };
export type CompareWork = (tasks: readonly ObservationTask[], visibleLines: string[], reference?: {title:string;source?:string}) => Promise<unknown>;
export type TranslateReading = (lines: string[], language: 'Chinese' | 'English', taskSubjects?: boolean) => Promise<string[]>;
export type CheckReadingPassages = (tasks: readonly ObservationTask[], passages: string[], title: string, challenge: boolean) => Promise<unknown>;

export const normalize = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function readingPositionFrom(page: PageText): ReadingPosition | undefined {
  if (typeof page.pageCounter !== 'string' || page.pageCounter.length > 64 ||
      (page.readingPage !== 'body' && page.readingPage !== 'contents' && page.surfaceKind !== 'paper' && page.surfaceKind !== 'reading')) return;
  // Only a complete viewer counter qualifies. Section numbers, page ranges, zoom
  // and bare page numbers cannot provide a denominator.
  const text = normalize(page.pageCounter);
  const parts = /^(?:(?:page|slide)\s+)?(\d{1,6})\s*(?:\/|\bof\b)\s*(\d{1,6})(?:\s+pages)?$/u.exec(text) ??
    /^幻灯片\s*(\d{1,6})\s*(?:\/|[，,]\s*共)\s*(\d{1,6})\s*(?:张|页)?$/u.exec(text) ??
    /^(?:第\s*)?(\d{1,6})\s*页?\s*(?:\/\s*(?:共\s*)?|[，,]\s*共\s*|共\s*)(\d{1,6})\s*页$/u.exec(text);
  if (!parts) return;
  const position = { page: Number(parts[1]), total: Number(parts[2]) };
  return validReadingPosition(position) ? position : undefined;
}

export function hasBodyQuote(quote: unknown, maxLength = 240): quote is string {
  return typeof quote === 'string' && quote.trim().length >= 12 && quote.length <= maxLength &&
    !/[\p{Cc}\p{Zl}\p{Zp}]|[.…]{3,}/u.test(quote) &&
    (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{4}/u.test(quote) || (quote.match(/\p{L}+/gu) ?? []).length >= 5);
}

const academicMarker = /\b(?:arxiv|doi|research article|journal of|et al\.|abstract|in this (?:study|paper|experiment)|(?:our|this|the) (?:study|experiment|findings|participants)|(?:we|our study) (?:propose|present|investigate|evaluate|recruit|introduce|compare|demonstrate|show|train|measure)\w*|participants were|control condition|p\s*[<=>]\s*0\.\d+)\b|\[\d+(?:\s*[,–-]\s*\d+)*\]|摘要|本文(?:提出|研究|探讨|采用)|本研究|实验(?:结果|设计|组)|受试者|对照组/iu;
const tutorialTitle = /\b(?:tutorial|walkthrough|step.by.step|developer guide|getting started|how to)\b|教程|入门指南|操作指南/iu;
const navigationTitle = /^(?:search results\b|search for\b|search(?:\s*[:：-]|$)|documentation home\b|(?:table of )?contents(?:\s*[:：-]|$)|(?:搜索结果|搜索|目录|首页)(?:\s*[:：-]|$))/iu;
const workAction = /^(?:write|draft|create|code|implement|build|test|debug|fix|design|install|configure|refactor|publish|submit|develop|deploy|send|delete|buy|book)\b|^(?:撰写|编写|写|完成|实现|制作|测试|调试|修复|设计|安装|配置|重构|发布|提交|开发|部署|发送|删除|购买|预订)/iu;
const studyAction = /^(?:learn|study|understand|research|investigate)\s+|^(?:学习|复习|预习|温习|了解|理解|弄清|研究)\s*\S/iu;
export function readingMaterialBody(page: PageText): boolean {
  if (page.surfaceKind !== 'reading' || page.readingPage !== 'body' || !page.taskLabel.trim() ||
      navigationTitle.test(page.taskLabel.trim()) || !hasBodyQuote(page.bodyQuote) || !hasBodyQuote(page.workLine)) return false;
  const quote = normalize(page.bodyQuote);
  return quote !== normalize(page.taskLabel) &&
    (typeof page.sectionHeading !== 'string' || quote !== normalize(page.sectionHeading));
}
function researchBody(page: PageText): boolean {
  if (!page.taskLabel || page.surfaceKind !== 'paper' || page.readingPage !== 'body' || !hasBodyQuote(page.bodyQuote) ||
      tutorialTitle.test(page.taskLabel) || navigationTitle.test(page.taskLabel.trim())) return false;
  const text = [page.workLine, page.bodyQuote].join(' ');
  return academicMarker.test(text) && !/\b(?:in this tutorial|this tutorial (?:shows|explains)|follow these steps|step.by.step guide)\b|本教程|跟着以下步骤/iu.test(text);
}

function titleWords(value: string): string {
  return normalize(value).replace(/\.pdf$/u, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// A named reading task constrains the document. A task with only a reading action
// and a paper noun can apply to any strongly evidenced academic article.
function readingTarget(title: string) {
  const clean = normalize(title).replace(/[《》<>"“”‘’]/gu, '').trim();
  const action = /^(?:read(?:ing)?|review|study|consult)\s+(.+)$|^(?:阅读|精读|研读|查阅|浏览|读|看)\s*(.+)$/u.exec(clean);
  if (!action) return;
  // A second deliverable may follow a generic reading action in a compound task.
  const clauses = (action[1] ?? action[2]).split(/[,，;；、]/u);
  const extraDeliverable = /^(?:整理|梳理|总结|制作|绘制|写|做|输出|prepare\b|summari[sz]e\b|make\b|create\b)/iu;
  const readingClause = clauses.length > 1 && extraDeliverable.test(clauses[1].trim()) ? clauses[0] : (action[1] ?? action[2]);
  const object = readingClause.replace(/^(?:a|an|the|one|this|my)\s+|^(?:一篇|这篇|一份)/u, '').trim();
  const paper = '(?:(?:(?:research|academic|scientific|journal|conference)\\s+)*(?:papers?|articles?)|(?:学术|研究|科研)?(?:论文|文献))';
  if (new RegExp('^' + paper + '$', 'u').test(object)) return { generic: true, name: '' };
  const name = object.replace(new RegExp('^' + paper + '(?:\\s*[:：—-]\\s*|\\s+)|(?:\\s+|(?=[论文学术]))' + paper + '$', 'u'), '');
  const id = name.replace(/^arxiv\s*:\s*/u,'');
  return { generic: false, name: titleWords(validArxivId(id) ? id : name) };
}

function documentNamesMatch(name: string, document: string): boolean {
  const full = titleWords(document);
  if (!name || !full) return false;
  if (name === full) return true;
  // Single abbreviated names must be whole words ("BERT" cannot match "RoBERTa").
  if (/[\p{Script=Han}]/u.test(name)) return name.length >= 3 && full.includes(name);
  return name.length >= 3 && (' ' + full + ' ').includes(' ' + name + ' ');
}

type PaperIdentity = {id:string; title?:string};

const readIntent = /\b(?:read(?:ing)?|review|study|consult)\b|阅读|精读|研读|查阅|浏览|读|看/iu;
const excludedReading = /\b(?:skip|exclude|avoid|except|instead of|not|never|don't|do not)\b|不(?:必|要|用|需(?:要)?|再|想|打算|准备)?(?:去)?(?:阅读|精读|研读|查阅|浏览|读|看)|跳过|排除|而非|而不是/iu;
const referenceEnd = /^(?:$|[》」”"’)】]|(?:第\s*[\d一二三四五六七八九十]+\s*[页章节]|论文|笔记|读后感)|(?:chapter|section|page|paper|notes?)\b|[\s,，;；:：—–-]*(?:并|然后|之后|再|精读|研读|阅读|读完|读懂|整理|梳理|总结|\b(?:read|study|review|summarize|and then)\b))/iu;

function explicitPaperReference(task:string, paper:PaperIdentity) {
  const text = normalize(task);
  const title = normalize(paper.title ?? '');
  const instruction = title ? text.replace(title,' ') : text;
  if (!readIntent.test(instruction) || excludedReading.test(instruction)) return false;
  const ids = (text.match(/(?<![a-z0-9])(?:\d{4}\.\d{4,5}|[a-z][a-z.-]{1,30}\/\d{7})(?:v[1-9]\d*)?(?![a-z0-9])/gu) ?? []).filter(validArxivId);
  if (ids.length) {
    // Explicit revisions and other paper IDs constrain the task even when titles overlap.
    return ids.every(id => id === paper.id.toLowerCase() || id === paper.id.toLowerCase().replace(/v\d+$/u,''));
  }
  if (!title || /…|\.{3}/u.test(title)) return false;
  const start = text.indexOf(title);
  if (start < 0) return false;
  const before = text.slice(0,start).trimEnd(), after = text.slice(start + title.length).trimStart();
  const quoted = /[《「“"‘]$/u.test(before);
  if (quoted) return /^[》」”"’]/u.test(after);
  const boundary = !before || /[：:（(【\[—–-]$/u.test(before) ||
    (/\p{Script=Han}$/u.test(before) && /^[a-z0-9]/iu.test(title)) ||
    /(?:阅读|精读|研读|查阅|浏览|读|看|\b(?:read(?:ing)?|review|study|consult))\s*(?:(?:这篇|论文|文章|文献|the|paper|article)\s*)*$/iu.test(before);
  if (/[a-z0-9]$/iu.test(title) && /^[a-z0-9]/iu.test(text.slice(start + title.length))) return false;
  return boundary && referenceEnd.test(after);
}

/** Window titles provide a browsing clue only. Multiple matching tasks leave it unassigned. */
export function paperVisitOwner(document: string | PaperIdentity, tasks: readonly ObservationTask[], preferredId?: string): ObservationTask | undefined {
  const matches = paperVisitCandidates(document,tasks);
  return matches.length === 1 ? matches[0] : matches.find(task => task.id === preferredId);
}

export function paperVisitCandidates(document: string | PaperIdentity, tasks: readonly ObservationTask[]) {
  if (typeof document !== 'string') {
    const exact = tasks.filter(task => explicitPaperReference(task.title,document));
    if (exact.length) return exact;
  }
  const label = typeof document === 'string' ? document : [document.title,document.id].filter(Boolean).join(' ');
  const named = namedReadingTasks(label,tasks);
  return named.length ? named : tasks.filter(isGenericPaperTask);
}

export function isGenericPaperTask(task:ObservationTask) { return Boolean(readingTarget(task.title)?.generic); }

function namedReadingTasks(document: string, tasks: readonly ObservationTask[], source?: string) {
  return tasks.filter(task => {
    const target = readingTarget(task.title);
    return !!target && !target.generic && (documentNamesMatch(target.name,document) ||
      (!!source && !documentNamesMatch(target.name,source) && documentNamesMatch(target.name,source + ' ' + document)));
  });
}

function qualifiedSectionTasks(page: PageText, tasks: readonly ObservationTask[], source: string | undefined) {
  const section = typeof page.sectionHeading === 'string' ? page.sectionHeading.trim() : '';
  if (!section || section.length > 64 || navigationTitle.test(section) || normalize(section) === normalize(page.taskLabel)) return [];
  // A section such as "Cancellation" is not a document identity on its own.
  // Require the task name to include the source or article as well as the section.
  const unqualified = new Set(namedReadingTasks(section,tasks).map(task => task.id));
  return [source, page.taskLabel].flatMap(label => label ? namedReadingTasks(section,tasks,label)
    .filter(task => !unqualified.has(task.id)) : []);
}

/** The supplied title must identify the opened document, rather than a sidebar link or search result. */
export function namedReadingOwner(document: string, tasks: readonly ObservationTask[], { source, preferredId }: {
  source?: string; preferredId?: string;
} = {}): ObservationTask | undefined {
  const matches = namedReadingTasks(document,tasks.filter(task => task.status !== 'done'),source);
  return matches.length === 1 ? matches[0] : matches.find(task => task.id === preferredId);
}

const codeKind: Record<string,string> = { '类':'class', '函数':'function', '接口':'interface', '结构体':'struct', '枚举':'enum' };
function codingTarget(title: string) {
  const target = normalize(title).replace(/[`'"]/gu, '').replace(/(?:^|\s)(?:python|typescript|javascript|java|rust|golang|swift|c\+\+|c#)(?=\s|$)/gu, ' ');
  const match = /^(?:create|make|build|define|implement|write|add)\s+(?:(?:a|an|the|new)\s+)*(?:([\w$]+)\s+)?(class|function|interface|struct|enum)(?:\s+(?:(?:named|called)\s+)?([\w$]+))?$/u.exec(target.trim()) ??
    /^(?:创建|新建|定义|实现|编写|写|添加)\s*(?:一个|个)?\s*([\w$]+)?\s*(类|函数|接口|结构体|枚举)\s*([\w$]+)?$/u.exec(target.trim());
  if (!match) return;
  return { kind: codeKind[match[2]] ?? match[2], name: match[1] ?? match[3] };
}

function declarationsOnPage(page: PageText) {
  if (page.surfaceKind !== 'code') return [];
  const lines = new Set([page.workLine, ...(Array.isArray(page.codeDeclarations) ? page.codeDeclarations.slice(0,6) : [])]);
  return [...lines].flatMap(line => {
    if (typeof line !== 'string' || line.length > 200 || /\p{Cc}/u.test(line)) return [];
    const match = /^\s*(?:(?:export|default|public|private|protected|abstract|final|async|sealed|static|open|pub)\s+)*(class|function|def|func|fn|interface|struct|enum)\s+([\p{L}_$][\p{L}\p{N}_$]*)(?=[\s(<:{;]|$)/iu.exec(line);
    return match ? [{ kind: /^(?:def|func|fn)$/u.test(match[1]) ? 'function' : match[1].toLowerCase(), name: normalize(match[2]), line: line.trim() }] : [];
  });
}

export function visibleWorkFor(task: Candidate, page: PageText): string {
  if (task.observedLine) return task.observedLine;
  const target = codingTarget(task.title);
  const matched = declarationsOnPage(page).find(symbol => symbol.kind === target?.kind && (!target.name || symbol.name === target.name));
  return matched?.line ?? (typeof page.workLine === 'string' ? page.workLine.trim().slice(0,180) : '');
}

const genericWords = new Set('make create write work start finish complete read reading review check update add fix draft edit prepare build project task document file page data notes plan with from about and the for this new my study learn understand how what when why docs documentation reference guide org com dev www'.split(' '));
function subjectWords(value: string): Set<string> {
  const words = new Set<string>();
  for (const [word] of normalize(value).matchAll(/[a-z0-9]+|\p{Script=Han}+/gu)) {
    if (/\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) words.add(word.slice(i-1,i+1));
    } else if (word.length >= 2 && /[a-z]/u.test(word) && !genericWords.has(word)) words.add(word);
  }
  return words;
}

// Reading can directly advance a research/preparation task, but seeing a manual
// or code sample does not establish that the user implemented or submitted it.
const researchAction = /^(?:(?:prepare|research|investigate|compare|analy[sz]e|summari[sz]e|synthesi[sz]e|outline)\b|(?:gather|collect)\s+(?:sources|evidence|research)\b|准备|调研|调查|比较|分析|整理|梳理|总结|归纳|汇总|搜集资料|收集资料)/iu;

function languageOf(text: string): 'Chinese' | 'English' {
  return /\p{Script=Han}{2}/u.test(text) ? 'Chinese' : 'English';
}

function translatedSubjectsMatch(phrase: string, translation: string) {
  const words = subjectWords(translation);
  return [...subjectWords(phrase)].filter(word => words.has(word)).length >= 2;
}

const explicitMaterial = /[《“"]|\barxiv\s*:|\.(?:pdf|pptx?|docx?)\b/iu;

const commonAnchors = new Set(('a an as at be is are was were has have had it its their they that then these those '+
  'to of in on by or if can into which where who using use used uses between specific different '+
  'effect effects impact relationship role methods method including through change changes studies '+
  'investigate compare research analyze analyse outline summarize summarise notes evidence details '+
  '方法 作用 影响 如何 怎么 关于 为何 为什么 分析 梳理 整理 比较 总结 归纳 调研 研究 学习 理解 汇报 证据 关系 过程').split(' '));

function readingAnchors(text: string) {
  // Fold common inflections so “fails” and “failure”, for example, can attest
  // the same term. Preserve API identifiers and meaningful near-neighbor words.
  return new Set([...subjectWords(text)].filter(word => !commonAnchors.has(word)).map(word =>
    word.replace(/i(?:es|ed)$/u,'y').replace(/(?<=[a-z]{4})(?:ures?|ing|ed)$/u,'').replace(/(?<=[a-z]{3})s$/u,''))
    .filter(word=>!genericWords.has(word) && !commonAnchors.has(word)));
}

async function anchoredReadingTasks(tasks: ObservationTask[], passages: string[], page: PageText, translate?: TranslateReading) {
  const language = languageOf(passages.join(' '));
  const titles = [...new Set(tasks.map(t=>t.title))];
  const foreign = titles.filter(t=>languageOf(t)!==language);
  const translated = foreign.length && translate ? await translate(foreign,language,true) : [];
  const subjects = new Map(titles.map(title=>{
    const index=foreign.indexOf(title);
    return [title,readingAnchors(index<0 ? title : translated.length===foreign.length ? translated[index] : '')] as const;
  }));
  const source = readingAnchors(page.verifiedSource || page.subject || '');
  const visible = passages.map(readingAnchors);
  const all = new Set(visible.flatMap(words=>[...words]));
  const anchors = new Map<string,Set<string>>();
  for (const [title,words] of subjects) {
    const embeddedNames = language==='English' && languageOf(title)==='Chinese' ? readingAnchors(title) : new Set<string>();
    const specific = [...words].filter(w=>!source.has(w) && !embeddedNames.has(w) &&
      ![...subjects].some(([other,terms])=>normalize(other)!==normalize(title) && terms.has(w)));
    const attested = specific.filter(w=>all.has(w));
    if (attested.length && attested.length >= Math.min(2,specific.length)) anchors.set(title,new Set(attested));
  }
  return anchors;
}

// Sources supply verified article text. Screen capture uses same-frame main-pane OCR; the first-party
// reader can match the article identity against its public abstract without claiming its text was read.
// The second judgment sees a reordered task list and the cited text alone.
export async function matchVerifiedPassages(tasks: ObservationTask[], page: PageText, check?: CheckReadingPassages, translate?: TranslateReading): Promise<Candidate[]> {
  if (!check || !Array.isArray(page.verifiedPassages) || page.readingPage !== 'body' ||
      !['reading','paper'].includes(page.surfaceKind ?? '') || navigationTitle.test(page.taskLabel.trim())) return [];
  const titles = [page.taskLabel,page.sectionHeading ?? ''].map(titleWords);
  const passages = [...new Set(page.verifiedPassages.slice(0,8).filter(s => hasBodyQuote(s,420) &&
    /[.!?。！？][”"’')\]]*$/u.test(s.trim()) && !titles.includes(titleWords(s))))];
  const compatible = tasks.filter(t => (studyAction.test(t.title.trim()) || researchAction.test(t.title.trim())) &&
    !explicitMaterial.test(t.title) && !readingTarget(t.title)?.generic && !codingTarget(t.title));
  if (passages.length < 2 || !compatible.length || compatible.length > MAX_TASKS) return [];
  const anchors = await anchoredReadingTasks(compatible,passages,page,translate);
  const eligible = compatible.filter(t=>anchors.has(t.title));
  if (!eligible.length) return [];
  const evidence = (result: unknown, options: ObservationTask[], lines: string[]) => {
    const chosen = new Map<string,string>();
    if (!Array.isArray(result) || result.length > options.length) return chosen;
    for (const item of result) {
      if (!Number.isInteger(item?.task) || !Number.isInteger(item?.passage)) continue;
      const task = options[item.task-1], line = lines[item.passage-1];
      if (task && line && [...readingAnchors(line)].some(w=>anchors.get(task.title)?.has(w))) chosen.set(normalize(task.title),line);
    }
    return chosen;
  };
  const found = evidence(await check(eligible,passages,page.taskLabel,false),eligible,passages);
  if (!found.size) return [];
  const cited = [...new Set(found.values())].reverse(), alternatives = [...eligible].reverse();
  const audited = evidence(await check(alternatives,cited,page.taskLabel,true),alternatives,cited);
  // If the verifier also supports a different topic, the model has not settled
  // the comparison. Never auto-select the first task from incomplete agreement.
  if (found.size !== audited.size || [...found].some(([title,line]) => audited.get(title) !== line)) return [];
  return eligible.filter(t => found.has(normalize(t.title))).map(t => ({
    ...t, observedLine:found.get(normalize(t.title)), observedReading:true,
  }));
}

async function otherWork(tasks: ObservationTask[], page: PageText, compare: CompareWork, translate?: TranslateReading): Promise<Candidate[]> {
  // The language model compares blind transcriptions, never task-conditioned image guesses.
  // A copied subject must occur on both sides; generic UI words alone cannot connect a task.
  const reading = readingMaterialBody(page) || researchBody(page);
  if (!['work', 'code', 'other'].includes(page.surfaceKind ?? '') && !reading) return [];
  if (typeof page.workLine !== 'string' ||
      page.workLine.trim().length < 4 || page.workLine.length > 240 || /\p{Cc}/u.test(page.workLine)) return [];
  const text = reading ? [page.workLine,page.bodyQuote] : [page.taskLabel,page.workLine,page.sectionHeading,page.bodyQuote];
  const headings = [page.taskLabel,page.sectionHeading].filter((heading): heading is string => typeof heading === 'string').map(titleWords);
  const rawLines = [...new Set(text.filter((s): s is string =>
    typeof s === 'string' && !!s.trim() && s.length <= 240 && !/\p{Cc}/u.test(s) &&
    (!reading || !headings.includes(titleWords(s)))))];
  const lines = rawLines.map(normalize);
  const onScreen = subjectWords(lines.join(' '));
  const source = reading && page.verifiedSource ? subjectWords(page.verifiedSource) : undefined;
  const entities = source?.size ? [page.taskLabel,page.sectionHeading ?? '',...rawLines].join(' ')
    .match(/[A-Za-z]\w*\.[A-Za-z]\w*|\b[A-Za-z]+[A-Z][a-z]\w*\b/gu)?.map(titleWords) ?? [] : [];
  const uncertainSurface = page.surfaceKind === 'other' || reading;
  // For an unidentified application, also demand two distinct subject words and two
  // independently visible lines. A single incidental or browser-tab title is too broad.
  if (uncertainSurface && (lines.length < (source?.size ? 1 : 2) || navigationTitle.test(page.taskLabel.trim()) ||
      (page.surfaceKind === 'other' && tutorialTitle.test(page.taskLabel)))) return [];
  const eligible = tasks.filter(task => {
    const target = readingTarget(task.title);
    // An explicitly named file/quoted title is an identity constraint. At this
    // stage the opened document already failed the exact/named identity checks.
    const specificDocument = reading && target && explicitMaterial.test(task.title);
    return !target?.generic && !specificDocument && !codingTarget(task.title) &&
      (!reading || target || studyAction.test(task.title.trim()) || researchAction.test(task.title.trim()));
  });
  const lexical = eligible.filter(task => {
    const taskWords = [...subjectWords(task.title)];
    const shared = taskWords.filter(word => onScreen.has(word));
    if (source?.size) {
      const entity = entities.some(name => documentNamesMatch(name,task.title));
      return (taskWords.some(word => source.has(word)) || entity) &&
        (shared.some(word => !source.has(word)) || entity);
    }
    return shared.length >= (uncertainSurface ? 2 : 1) &&
      (!uncertainSurface || lines.filter(line => shared.some(word => subjectWords(line).has(word))).length >= 2);
  });
  // Translate only the open article's prose, without exposing task names. A
  // later, independent comparison must still ground a choice in the original.
  const translations = new Map<string,string>();
  const originalLanguage = languageOf(rawLines.join(' '));
  const crossLanguage = reading && translate ? eligible.filter(task =>
    !lexical.includes(task) && languageOf(task.title) !== originalLanguage) : [];
  if (translate && crossLanguage.length) {
    const translated = await translate(rawLines, originalLanguage === 'English' ? 'Chinese' : 'English');
    if (translated.length === lines.length) {
      lines.forEach((line,i) => {
        if (hasBodyQuote(rawLines[i]) && translated[i]) translations.set(line,translated[i]);
      });
    }
  }
  const related = [...lexical, ...crossLanguage.filter(task =>
    [...translations.values()].some(text => translatedSubjectsMatch(task.title,text)))];
  if (!related.length) return [];
  // When matching across scripts, do not ask the small model to pick between
  // an attested passage and an unrelated introductory sentence on the same page.
  const evidenceLines = lexical.length ? rawLines : rawLines.filter(line =>
    related.some(task => translatedSubjectsMatch(task.title,translations.get(normalize(line)) ?? '')));
  const result = await compare(related,evidenceLines,reading ? {title:page.taskLabel,source:page.verifiedSource} : undefined);
  if (!Array.isArray(result) || result.length > related.length) return [];
  const evidence = new Map<string,string>();
  for (const match of result as Match[]) {
    const task = related[match?.task - 1];
    if (!Number.isInteger(match?.task) || !task || typeof match.taskPhrase !== 'string' || typeof match.quote !== 'string') continue;
    const phrase = normalize(match.taskPhrase), quote = normalize(match.quote);
    if (!phrase || quote.length < 3 || !normalize(task.title).includes(phrase) || !lines.some(line => line.includes(quote))) continue;
    if (reading && (!hasBodyQuote(quote) || headings.some(heading => heading.includes(titleWords(quote))))) continue;
    const quoted = subjectWords(quote);
    const direct = [...subjectWords(phrase)].some(word => quoted.has(word));
    if (lexical.includes(task) ? !direct : !translatedSubjectsMatch(phrase,translations.get(quote) ?? '')) continue;
    // Indistinguishable task titles remain ambiguous, even if a model picked the first row.
    for (const same of related) if (normalize(same.title) === normalize(task.title)) evidence.set(same.id, match.quote.trim());
  }
  return related.filter(t => evidence.has(t.id)).map(t => ({ ...t, observedLine: evidence.get(t.id) }));
}

export async function attributedTask(page: PageText, input: readonly ObservationTask[], owners: readonly string[],
  targetId: string | undefined, getFocus: () => Promise<string | null>, compare: CompareWork, translate?: TranslateReading,
  checkPassages?: CheckReadingPassages): Promise<Candidate | undefined> {
  async function resolve(candidates: Candidate[]) {
    if (candidates.length <= 1) return candidates[0];
    const selected = candidates.find(t => t.id === targetId);
    if (selected) return selected;
    const focused = await getFocus();
    return candidates.find(t => t.id === focused);
  }
  const tasks = input.filter(t => t.status !== 'done');
  const paper = researchBody(page), material = readingMaterialBody(page);
  const workSurface = !page.surfaceKind || page.surfaceKind === 'work' || page.surfaceKind === 'code';
  const exact = tasks.filter(t => owners.includes(t.id) ||
    (page.taskLabel.trim() && normalize(t.title) === normalize(page.taskLabel) &&
      (workSurface || ((paper || material) && !workAction.test(t.title.trim())) ||
        // A working checklist may be labeled as a paper by the first pass.
        (!paper && page.surfaceKind === 'paper' && !navigationTitle.test(page.taskLabel.trim()) && !readingTarget(t.title)))));
  if (exact.length) return resolve(exact);
  if (paper || material) {
    const source = typeof page.subject === 'string' ? page.subject : undefined;
    const named = [...new Set([
      ...namedReadingTasks(page.taskLabel,tasks,source),
      ...(material ? qualifiedSectionTasks(page,tasks,source) : []),
    ])];
    const candidates = named.length ? named : paper ? tasks.filter(t => readingTarget(t.title)?.generic) : [];
    if (candidates.length) {
      const match = await resolve(candidates);
      return match && {...match, observedReading:true};
    }
  }
  const declarations = declarationsOnPage(page);
  if (declarations.length) {
    const named: ObservationTask[] = [], generic: ObservationTask[] = [];
    for (const task of tasks) {
      const target = codingTarget(task.title);
      if (!target || !declarations.some(symbol => symbol.kind === target.kind && (!target.name || symbol.name === target.name))) continue;
      (target.name ? named : generic).push(task);
    }
    if (named.length || generic.length) return resolve(named.length ? named : generic);
  }
  const primary = await otherWork(tasks, page, compare, translate);
  if (primary.length) {
    const match = await resolve(primary);
    return match && (material || paper) ? {...match,observedReading:true} : match;
  }
  return resolve(await matchVerifiedPassages(tasks,page,checkPassages,translate));
}
