import { isScreenTextOnly } from '../../contracts/visible-topic.ts';
import type { ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';
import { namedReadingOwner, normalize, type ObservationTask } from './reading-attribution.ts';

/** Keep the location and only the selected supporting excerpt in the saved text. */
export function readingSummary(title: string, location: string, line?: string) {
  const observed = '正在查看《' + title + '》' + location + '。';
  const source = line?.trim();
  if (!source || observed.includes(source)) return observed;
  const budget = Math.min(180,400-observed.length-8);
  if (budget < 16) return observed;
  let excerpt = source;
  if (excerpt.length > budget) {
    const prefix = excerpt.slice(0,budget-1).replace(/[\uD800-\uDBFF]$/u,'');
    const space = prefix.lastIndexOf(' ');
    excerpt = (space > prefix.length*.8 ? prefix.slice(0,space) : prefix).trimEnd() + '…';
  }
  return observed + '正文提到“' + excerpt + '”。';
}

/** A foreground document name can survive a failed image analysis. A filename
 * in Finder, a chat attachment list or a browser search is weaker evidence. */
export function materialWindowTitle(pageTitle?: string, appName?: string): string | undefined {
  if (!pageTitle || !appName) return;
  if (!/chrome|chromium|safari|firefox|edge|brave|browser|浏览器|预览|preview|acrobat|pdf|powerpoint|keynote|wps|impress|libreoffice|evince|okular|zathura|skim/iu.test(appName)) return;
  const title = pageTitle.trim().replace(/\s+[-–—|]\s+(?:(?:google|microsoft)\s+)?(?:chrome|edge|firefox|safari|powerpoint|preview|wps(?: office)?|keynote)$/iu, '').trim();
  if (title.length > 180 || /[\p{Cc}<>]|https?:\/\//iu.test(title)) return;
  if (/\.(?:pdf|pptx?|ppsx?|odp|key)$/iu.test(title)) return title;
  const webSlides = /^(.+?)\s+[-–—|]\s+(?:Google Slides|Google 幻灯片)$/iu.exec(title);
  const nativeSlides = /^(?:(?:Microsoft )?PowerPoint|Keynote|WPS 演示|LibreOffice Impress)$/iu.test(appName);
  const deck = webSlides?.[1]?.trim() ?? (nativeSlides ? title : '');
  if (!deck || /^(?:powerpoint|keynote|home|settings|open|presentation|untitled(?: presentation)?|演示文稿|未命名(?:演示文稿)?|设置|打开)(?:\s*\d+)?$/iu.test(deck)) return;
  return deck;
}

function studySubject(title: string): string | undefined {
  const text = normalize(title);
  // Tool preferences describe how the user studies a course, not the course's name.
  const zh = /^(?:(?:使用|利用|借助|通过|用|跟着|跟|和)\s*[^，。！？；]{1,28}?\s*)?(?:学习|复习|预习|研读|温习)\s*(.+)$/u.exec(text);
  const en = /^(?:study(?:ing)?|learn(?:ing)?|revise|review)\s+(.+)$/u.exec(text);
  const subject = (zh?.[1] || en?.[1] || '').replace(/\s+(?:with|using|via)\s+(?:chatgpt|gpt|codex|slides?|ppt)\b.*$/u,'')
    .replace(/[《》“”"]/gu,'').trim();
  return subject.length >= 2 && !/^(?:课件|课程|论文|幻灯片|作业|文档|阅读|pptx?|pdf|slides?|paper|homework|the lecture|chapter \d+)$/iu.test(subject) ? subject : undefined;
}

const statisticsCourse = /^(?:(?:应用|数理|概率论与数理)?统计(?:学)?|(?:applied |mathematical |introductory )?statistics)$/iu;
const statisticsNames = /\b(?:applied statistics|mathematical statistics|statistical inference)\b|应用统计|数理统计|统计推断/iu;
// Specific course concepts also bridge bilingual material whose filename names
// only a chapter. A lone "mean", "sample", "estimate" or "statistics" is too broad.
const statisticsTopic = /\b(?:parameter estimation|point estimat(?:ion|or)|interval estimation|confidence intervals?|hypothesis test(?:s|ing)?|sampling (?:bias|distribution|frame)|sample (?:mean|variance|size)|standard error|degrees of freedom|student['’]s\s*t(?:[ -]distribution)?|unbiased estimator|method of moments|maximum likelihood estimat(?:ion|or)|analysis of variance)\b|参数估计|点估计|区间估计|置信区间|假设检验|抽样.{0,12}(?:偏差|偏倚|分布|偏低|偏高|代表性)|样本.{0,6}?(?:均值|方差|代表性)|样本量|自由度|标准误(?:差)?|无偏估计|矩估计|极大似然估计|方差分析/iu;

const chapterLabel = /\b(?:chapter|ch\.?)\s+(\d{1,3}|[a-z]+)\b|第\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})\s*章/giu;

/** Prefer terms actually visible on the screen over quoting noisy OCR formulas. */
export function visibleCourseTopics(lines: readonly string[]): string[] {
  const topics = new Set<string>();
  const pattern = new RegExp(statisticsTopic.source,'giu');
  for (const line of lines) for (const match of line.matchAll(pattern)) topics.add(match[0]);
  const all = [...topics];
  const chinese = all.filter(term => /\p{Script=Han}/u.test(term));
  return (chinese.length >= 2 ? chinese : all).slice(0,4);
}
const numberedFile = /(?:^|[《“"\s])\s*(\d{1,3})\s*[._–-]\s*\p{L}[^《》“”"、，,；;\n]{2,160}?\.(?:pdf|pptx?|ppsx?|odp|key)\b/giu;
const englishChapters = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
const chineseDigits = '零一二三四五六七八九';

function chapterNumber(label: string) {
  if (/^\d{1,3}$/u.test(label)) return Number(label) || undefined;
  const english = englishChapters.indexOf(label.toLowerCase());
  if (english > 0) return english;
  const chinese = label.replaceAll('两', '二');
  const digit = chineseDigits.indexOf(chinese);
  if (digit > 0) return digit;
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(chinese);
  if (tens) return (tens[1] ? chineseDigits.indexOf(tens[1]) : 1) * 10 + (tens[2] ? chineseDigits.indexOf(tens[2]) : 0);
}

function studyScope(title: string): {subject: string; chapter?: number} | undefined {
  const namedSubject = studySubject(title) ?? (statisticsCourse.test(normalize(title)) ? normalize(title) : undefined);
  if (!namedSubject) return;
  const labels = [...namedSubject.matchAll(chapterLabel)].filter(m => chapterNumber(m[1] ?? m[2]));
  if (labels.length !== 1) return {subject: namedSubject};
  const label = labels[0];
  const subject = namedSubject.replace(label[0], ' ').replace(/[\s:：·—-]+$/u, '').trim();
  return subject ? {subject, chapter:chapterNumber(label[1] ?? label[2])} : undefined;
}

function chapterMentions(texts: readonly string[]) {
  const chapters = new Set<number>();
  for (const text of texts) {
    for (const label of text.matchAll(chapterLabel)) {
      const number = chapterNumber(label[1] ?? label[2]);
      if (number) chapters.add(number);
    }
    for (const file of text.matchAll(numberedFile)) if (Number(file[1])) chapters.add(Number(file[1]));
  }
  return chapters;
}

/** An explicit shift to another chapter cannot inherit a session's earlier owner. */
export function compatibleStudyChapter(task: ObservationTask, evidence: readonly string[]) {
  const chapter = studyScope(task.title)?.chapter;
  if (!chapter) return true;
  return [...chapterMentions(evidence)].every(number => number === chapter);
}

export function isStudyTask(task: ObservationTask): boolean {
  return Boolean(studyScope(task.title));
}

function containsSubject(text: string, subject: string) {
  const words = (s: string) => normalize(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const phrase = words(subject), content = words(text);
  if (!phrase) return false;
  if (/\p{Script=Han}/u.test(phrase)) return content.includes(phrase);
  return (' ' + content + ' ').includes(' ' + phrase + ' ');
}

function subjectSupported(subject:string,texts:readonly string[]) {
  return texts.some(text => containsSubject(text, subject)) ||
    (statisticsCourse.test(subject) && texts.some(text => statisticsNames.test(text) || statisticsTopic.test(text)));
}

/** Course evidence can continue an already-scoped lesson when no new chapter is stated. */
export function supportsStudySubject(task: ObservationTask, evidence: readonly string[]) {
  const subject = studyScope(task.title)?.subject;
  return !!subject && subjectSupported(subject,evidence);
}

/** Only an explicit chapter label or a numbered course file supports a chapter-specific task. */
export function studyTaskCandidates(tasks: readonly ObservationTask[], evidenceTexts: readonly string[]): ObservationTask[] {
  const texts = evidenceTexts.filter(text => typeof text === 'string' && text.trim()).map(normalize);
  const chapters = chapterMentions(texts);
  const matches = tasks.flatMap(task => {
    if (task.status === 'done') return [];
    const scope = studyScope(task.title);
    if (!scope || (scope.chapter && (chapters.size !== 1 || !chapters.has(scope.chapter)))) return [];
    return subjectSupported(scope.subject,texts) ? [{task, scoped:!!scope.chapter}] : [];
  });
  return (matches.some(match => match.scoped) ? matches.filter(match => match.scoped) : matches).map(match => match.task);
}

/** The caller establishes whether the quoted evidence comes from study. */
export function matchStudyTask(tasks: readonly ObservationTask[], evidenceTexts: readonly string[]): ObservationTask | undefined {
  const matches = studyTaskCandidates(tasks,evidenceTexts);
  return matches.length === 1 ? matches[0] : undefined;
}

export function matchDocumentTask(tasks: readonly ObservationTask[], doc: {title:string; source?:string; section?:string}) {
  return namedReadingOwner(doc.title,tasks,{source:doc.source}) ?? matchStudyTask(tasks,[doc.title,doc.section ?? '']);
}

/** A selected chapter can receive a course activity even when the visible text
 * doesn't say which chapter it is. Competing chapters need explicit evidence. */
export function matchVisibleLesson(tasks: readonly ObservationTask[], lines: readonly string[], targetId?: string) {
  const exact = matchStudyTask(tasks, lines);
  if (exact || !targetId || chapterMentions(lines).size) return exact;
  const candidates = tasks.filter(t => t.status !== 'done' && supportsStudySubject(t, lines));
  const selected = candidates.length === 1 && candidates[0].id === targetId ? candidates[0] : undefined;
  return selected && new Set(lines.filter(line => supportsStudySubject(selected,[line])).map(normalize)).size >= 2
    ? selected : undefined;
}

/** The general text matcher must not resolve competing chapters from course vocabulary alone. */
export function hasRequiredChapter(task: ObservationTask, lines: readonly string[]): boolean {
  const chapter = studyScope(task.title)?.chapter;
  if (!chapter) return true;
  const mentioned = chapterMentions(lines);
  return mentioned.size === 1 && mentioned.has(chapter);
}

/** Read-time projection for observations captured by earlier versions. Never
 * reassign manually selected tasks or infer a completion from a document title. */
export function attributedStudyRecords(records: readonly ScreenCheckpoint[], tasks: readonly ObservationTask[]): ScreenCheckpoint[] {
  return records.map(row => {
    if (row.taskId || row.source !== 'automatic' || row.paper || isScreenTextOnly(row) || row.activityEvidence?.readingSource === 'visible-content') return row;
    const document = materialWindowTitle(row.pageTitle, row.appName);
    const evidence = row.activityEvidence;
    if (!evidence && (!document || row.detailSource !== 'window-title')) return row;
    const owner = matchStudyTask(tasks, [document, evidence?.title, evidence?.subject, evidence?.section]
      .filter((text): text is string => !!text));
    if (!owner) return row;
    if (evidence) {
      const section = evidence.kind === 'reading' ? evidence.section : undefined;
      return {...row, taskId:owner.id, ...(section || evidence.position ? {readingDocument:evidence.title} : {}),
        ...(section ? {readingSection:section} : {}), ...(evidence.position ? {readingPosition:evidence.position} : {}),
        ...(evidence.completedItems?.length ? {completedParts:evidence.completedItems} : {})};
    }
    return {...row, taskId:owner.id, summary:'打开《' + document + '》。'};
  });
}
