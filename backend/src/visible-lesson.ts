import { isPrivateVisibleText, visibleTopicText } from '../../contracts/visible-topic.ts';
import { isBrowserChromeLabel } from './arxiv-paper.ts';
import type { WindowText } from './foreground-mac/document-reader.ts';
import { visibleDocumentFromText } from './foreground-mac/visible-document.ts';
import type { VisibleDocument } from './foreground-recorder.ts';
import { hasBodyQuote, type ObservationTask } from './reading-attribution.ts';
import { matchVisibleLesson, visibleCourseTopics, supportsStudySubject } from './study-material.ts';

/** OCR uses only bytes of the already clipped image, never the window or desktop. */
export async function readVisibleCrop(image: string, signal: AbortSignal, app?: string): Promise<{lines:string[]; document?:VisibleDocument; layout?:WindowText}> {
  if (process.platform !== 'darwin') return {lines:[]};
  const {recognizeWindowText} = await import('./foreground-mac/document-reader.ts');
  const text = await recognizeWindowText(image,signal,'visible-crop');
  signal.throwIfAborted();
  return text ? cropFromText(text,app) : {lines:[]};
}

export function cropFromText(text:WindowText,app?:string) {
  const layout = unclippedText(text);
  const lines = [...new Set(layout.boxes.map(box => box.text.trim()).filter(
    line => line.length >= 2 && line.length <= 180 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(line)))];
  return {lines,layout,document:visibleDocumentFromText(layout,app)};
}

/** An exposed column may not show the chat header, speaker or chapter number.
 * Keep the actual visible phrases, including when two tasks share the subject. */
export function croppedLesson(lines: string[], tasks: readonly ObservationTask[], targetId?: string) {
  const pending = tasks.filter(task => task.status !== 'done');
  const usable = lines.filter(line => !isPrivateVisibleText(line));
  const owner = matchVisibleLesson(pending,usable,targetId);
  const candidates = owner ? [owner] : pending;
  const related = usable.filter(line => !pending.some(t => t.title === line) &&
    candidates.some(task => supportsStudySubject(task,[line])));
  if (related.length < 2 || !related.some(line => hasBodyQuote(line))) return;
  const topics = visibleCourseTopics(related);
  const title = topics.length >= 2 ? topics.join('、') : related[0];
  const summary = topics.length >= 2 ? '查看学习内容：' + title + '。' :
    '屏幕可见学习内容：「' + related[0] + '」「' + related[1] + '」';
  return {taskId:owner?.id ?? null, summary,
    activityEvidence:{kind:'reading' as const,readingSource:'visible-topic' as const,title},nextStep:'',progress:null,completedParts:[]};
}

export function appearsInCrop(quote: unknown, lines: string[]): quote is string {
  if (typeof quote !== 'string' || quote.trim().length < 4) return false;
  const key = (s:string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const text = key(quote);
  return text.length >= 4 && lines.some(line => key(line).includes(text));
}

type Box = WindowText['boxes'][number];

function unclippedText(text:WindowText):WindowText {
  // Vision can read a partial word at the crop edge without reporting an ellipsis.
  const boxes = text.boxes.filter(b => {
    const margin = Math.max(2,Math.min(6,b.height/4));
    return b.width !== undefined && b.width > 0 && b.x > margin && b.x + b.width < text.width - margin &&
      b.y-b.height/2 > margin && b.y+b.height/2 < text.height-margin;
  });
  return {...text,boxes:boxes.sort((a,b)=>a.y-b.y || a.x-b.x)};
}

const headingText = (text:string) => text.normalize('NFKC').toLowerCase().trim().replace(/[：:]$/u,'').replace(/\s+/gu,' ').trim();
const clippedLabel = /…|\.{3}|^(?:get|grab|pick|choose|buy|book|try|start|select)\s+(?:a|an|the)$/iu;
const utilityLink = /^(?:隐私(?:权)?政策|使用条款|服务条款|privacy policy|terms of (?:use|service))$/iu;

function bodyBelowHeading(heading:Box,layout:WindowText) {
  const {boxes,width,height} = layout;
  // Rows of controls, adjacent tabs and result cards cannot name a body column.
  const peers = boxes.filter(box => box !== heading && Math.abs(box.y-heading.y) < Math.min(box.height,heading.height)*.5);
  if (peers.length >= 2 || (utilityLink.test(heading.text.trim()) && peers.some(box=>utilityLink.test(box.text.trim())))) return [];
  return boxes.filter(box => {
    const down = box.y-heading.y;
    return down > heading.height*.6 && down < Math.min(240,Math.max(height*.16,heading.height*5)) &&
      Math.abs(box.x-heading.x) <= Math.max(heading.height*1.5,width*.10) &&
      box.height <= heading.height*1.12 && !isPrivateVisibleText(box.text) &&
      !boxes.some(other => other.y > heading.y+heading.height && other.y < box.y-box.height*.55 &&
        other.height > heading.height*1.25 && Math.abs(other.x-box.x) < width*.1);
  });
}

const interfaceText = /^(?:settings|preferences|tools|sign in|log in|account|update|advanced|cancel|confirm|continue|back|next|close|menu|加载中|设置|高级|登录|账号|账户|更新|搜索|确定|取消|下一步|返回|关闭|菜单|收藏夹|地址栏)[\s:：.!。…]*$|^(?:click here to|sign in to|press (?:enter|esc) to|点击(?:此处|这里)(?:登录|继续)|按回车(?:以|来)?搜索)/iu;
const menuStrip = /^(?:(?:file|edit|view|selection|history|bookmarks|window|tools|help|go|run|terminal|文件|编辑|显示|视图|历史记录|书签|窗口|工具|帮助|前往|运行|终端)[\s|·,，]*){2,}$/iu;

function interfaceLabel(text:string) {
  return interfaceText.test(text) || menuStrip.test(text) || isBrowserChromeLabel(text);
}

const assistantSpeaker = /^(?:(?:ChatGPT|Codex|Claude|Gemini)\s*(?:said|replied|说|回复)|Assistant\s*[:：]|助手\s*[:：])\s*[:：]?$/iu;
const chatBoundary = /^(?:you said|user\s*[:：]|你说|您说|用户\s*[:：]|ask anything|询问任何问题|发送消息)\s*[:：]?$/iu;

/** Chat history entries are also text arranged in columns. Only a speaker-marked
 * reply with its own heading and prose can establish what was visible in a cropped chat. */
export function croppedChatReply(layout?:WindowText) {
  if (!layout) return;
  const {boxes,width} = layout;
  const speaker = boxes.findLast(box=>assistantSpeaker.test(box.text));
  if (!speaker) return;
  const alongside = (box:Box)=>Math.abs(box.x-speaker.x) <= Math.max(speaker.height*2,width*.055);
  const end = boxes.find(box=>box.y > speaker.y && chatBoundary.test(box.text));
  const content = boxes.filter(box=>box.y > speaker.y && (!end || box.y < end.y) && alongside(box));
  const heading = content[0];
  if (!heading || heading.y-speaker.y > Math.max(85,speaker.height*5) ||
      clippedLabel.test(heading.text) || interfaceLabel(heading.text) || isPrivateVisibleText(heading.text)) return;
  const title = visibleTopicText(heading.text);
  if (!title) return;
  const prose = [...new Set(bodyBelowHeading(heading,{...layout,boxes:content})
    .filter(box=>hasBodyQuote(box.text) && box.height*1.12 <= heading.height).map(box=>box.text.trim()))];
  if (prose.length < 2 || !prose.some(line=>/[.!?。！？][”’」』）)]?$/u.test(line))) return;
  return {topic:title,excerpt:prose.slice(0,2).join(' · ').slice(0,320)};
}

const chineseSection = /^(?:(?:润色|修改|调整|整理|翻译)(?:后)?的?)?(?:中文|汉语)(?:原文|译文|翻译|润色稿|版(?:本)?|草稿|文稿)?$|^chinese(?: (?:original|version|draft|translation))?$/iu;
const englishSection = /^(?:(?:润色|修改|调整|整理|翻译)(?:后)?的?)?(?:英文|英语)(?:原文|译文|翻译|润色稿|版(?:本)?|草稿|文稿)?$|^english(?: (?:original|version|draft|translation))?$/iu;

/** Two complete language sections can identify displayed work without a speaker label.
 * They provide no evidence about who wrote it or whether a reply was sent. */
export function croppedBilingualDraft(layout?:WindowText) {
  if (!layout) return;
  const headings = layout.boxes.filter(box=>chineseSection.test(headingText(box.text)) || englishSection.test(headingText(box.text)));
  if (headings.length !== 2) return;
  const [first,second] = headings;
  if (chineseSection.test(headingText(first.text)) === chineseSection.test(headingText(second.text)) ||
      Math.abs(first.x-second.x) > Math.max(first.height*1.5,layout.width*.04) ||
      layout.boxes.some(box=>box.y>first.y && box.y<second.y && (assistantSpeaker.test(box.text) || chatBoundary.test(box.text)))) return;
  const nextTurn = layout.boxes.find(box=>box.y > second.y && (assistantSpeaker.test(box.text) || chatBoundary.test(box.text)));
  for (const heading of headings) {
    const chinese = chineseSection.test(headingText(heading.text));
    const until = heading === first ? second.y : nextTurn?.y ?? Infinity;
    const body = bodyBelowHeading(heading,layout).filter(box=>box.y < until &&
      (box.width ?? 0) >= Math.min(190,layout.width*.22) && hasBodyQuote(box.text) &&
      (chinese ? (box.text.match(/\p{Script=Han}/gu)?.length ?? 0) >= 8 :
        !/\p{Script=Han}/u.test(box.text) && (box.text.match(/[A-Za-z]+/gu)?.length ?? 0) >= 5));
    if (new Set(body.map(box=>box.text.trim())).size < 2 || !body.some(box=>/[.!?。！？]/u.test(box.text))) return;
  }
  return {title:'中英对照文稿',summary:'查看中英对照文稿，屏幕显示「' + first.text.trim() + '」和「' + second.text.trim() + '」两段正文。'};
}

/** A model may propose what to look for. Only an independently recognized part of this very crop can support it. */
export function corroboratedCropTopic(result:{taskLabel?:string; workLine?:string; bodyQuote?:string; surfaceKind?:string}, lines:string[], layout?:WindowText) {
  const heading = result.taskLabel?.trim();
  if (!heading || clippedLabel.test(heading) || isPrivateVisibleText(heading) || interfaceLabel(heading)) return;
  const key = headingText(heading);
  const headingRow = lines.findIndex(line=>headingText(line) === key);
  if (headingRow < 0) return;
  const quotes = [...new Set([result.workLine,result.bodyQuote].filter((line):line is string =>
    typeof line === 'string' && line.trim().length >= 4 && !interfaceLabel(line)))];
  const bodies = layout ? layout.boxes.filter(box=>headingText(box.text) === key)
    .map(box=>bodyBelowHeading(box,layout).map(body=>body.text.trim())) : [lines.slice(headingRow+1)];
  // A tab can repeat the actual page title. Only its occurrence above the quoted body can qualify.
  const supported = bodies.filter(lines=>quotes.some(quote=>appearsInCrop(quote,lines)));
  if (supported.length !== 1) return;
  const body = supported[0];
  if (utilityLink.test(heading) && (!layout || body.filter(line=>hasBodyQuote(line)).length < 2 ||
    !body.some(line=>hasBodyQuote(line) && /[.!?。！？]$/u.test(line)))) return;
  if (quotes.some(isPrivateVisibleText)) return;
  // Read the corroborating lines in the order they appeared. With a generic heading, a later
  // fragment such as “document issued for entry…” can otherwise displace “Vietnamese visa”.
  const ordered = [...new Set(body.flatMap(line => quotes.filter(quote=>headingText(quote) !== key && appearsInCrop(quote,[line]))))];
  if (!ordered.length) return;
  const reading = ['reading','paper','explanation'].includes(result.surfaceKind ?? '');
  const hasBody = ordered.some(quote=>hasBodyQuote(quote));
  if (!reading && !['other','work','code'].includes(result.surfaceKind ?? '')) return;
  if (!hasBody && (!reading || visibleTopicText(heading))) return;
  const excerpt = ordered.join(' · ').slice(0,320);
  const title = visibleTopicText(heading,excerpt);
  if (!title || interfaceLabel(title)) return;
  return {title,excerpt,canMatchLearning:reading && !!visibleTopicText(heading) && hasBody};
}
