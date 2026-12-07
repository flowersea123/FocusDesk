import type { ActivityEvidence } from './screen-checkpoint.ts';

/** Introductions to another activity can span more than one OCR line. */
export function isReportedActivity(line:string):boolean {
  return /(?:^|[。！？.!?])\s*(?:接下来|下一步)(?:直接|我|我们|会|将|继续)/u.test(line) || /^(?:我|我们)(?:会|将|接下来|下一步)|^(?:I|we)\s+(?:will|shall|am going to|are going to)\b|^(?:I|we)['’]ll\b/iu.test(line.trim()) ||
    /^(?:你|您|我|我们).{0,8}(?:刚才|之前|刚刚|曾经).{0,28}(?:看|读|学|处理|使用)|(?:你|您)在.{0,24}(?:看|读|学习)|(?:回顾|记录|截图|读屏).{0,10}(?:显示|说明|证明|意味着)|\b(?:you (?:were|have been)|the (?:record|screenshot) shows)\b/iu.test(line);
}

// These headings describe page structure. Keep qualified titles such as “General Relativity”.
const generic = /^(?:general(?: information)?|overview|introduction|background|summary|details?|information|contents?|home|untitled|more|说明|概述|简介|目录|引言|概览|详情|通用|基本信息|更多|首页|未命名)$/iu;
const unsafe = /(?:https?:\/\/|file:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:sk-|gh[pousr]_|bearer\s+)[a-z\d_-]{8,}|\b[a-f\d]{24,}\b|\[(?:已隐藏|邮箱|链接)\]|(?:密码|兑换码|验证码|密钥|password|api[ -]?key)\s*(?:[：:=]|是|为)\s*\S+)/iu;

export function isPrivateVisibleText(value:string):boolean {
  return unsafe.test(value);
}

function topicCandidate(text:string) {
  const stripped = text.replace(/\s+/gu,' ').trim().replace(/^[\s「“"]+|[\s：:。.!?！？」”"]+$/gu,'');
  if (!stripped || generic.test(stripped) || isPrivateVisibleText(stripped) || !/\p{L}/u.test(stripped)) return '';
  return stripped.length > 96 ? stripped.slice(0,95) + '…' : stripped;
}

/** A visible topic is a text sighting. A heading such as “General” needs a substantive quoted line. */
export function visibleTopicText(heading:string, visibleExcerpt = '') {
  const title = topicCandidate(heading);
  if (title) return title;
  for (const line of visibleExcerpt.split(/\s+·\s+|[\r\n]+/u)) {
    // OCR frequently stops in the middle of a sentence, e.g. “... visa is a”.
    const topic = topicCandidate(line.replace(/(?:^|\s+)\b(?:is|are|was|were)\s+(?:a|an|the)\s*$/iu,''));
    if (topic && (/[\p{Script=Han}]{2}/u.test(topic) || topic.length >= 4)) return topic;
  }
  return '';
}

type ScreenEvidence = {activityEvidence?:ActivityEvidence;paper?:unknown;readingDocument?:string};

export function isScreenTextOnly(row:ScreenEvidence) {
  return row.activityEvidence?.readingSource === 'visible-topic' && !row.paper && !row.readingDocument;
}

/** Older observations saved their corroborating text in the summary. Read them without rewriting history. */
export function observedScreenTopic(row:ScreenEvidence & {summary:string}):string|undefined {
  if (!row.activityEvidence || !isScreenTextOnly(row)) return;
  const quoted = /(?:可见文字|画面文字)[：:]\s*(.*)$/u.exec(row.summary)?.[1];
  return visibleTopicText(row.activityEvidence.title,quoted);
}

/** Recover an informative heading for old automated summaries shown on assigned task rows. */
export function screenActivitySummary(row:ScreenEvidence & {summary:string;source?:string}) {
  if (row.source === 'automatic' && row.activityEvidence && isScreenTextOnly(row) && !topicCandidate(row.activityEvidence.title)) {
    const topic = observedScreenTopic(row);
    return topic ? '画面文字 · ' + topic : '仅记录到前台应用';
  }
  return row.summary;
}
