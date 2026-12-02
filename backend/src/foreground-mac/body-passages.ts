import type { WindowText } from './document-reader.ts';

type TextBox = WindowText['boxes'][number];
const sentences = new Intl.Segmenter(undefined,{granularity:'sentence'});
const footer = /^(?:sub[jil]ects?|comments?|cite as|journal reference|related doi|submission history|references|acknowledg(?:e)?ments?|related articles?|bibliographic tools|copyright|see also|脚注|参考文献|版权)(?:$|[\s:：])/iu;
const nonProse = /^(?:https?:|www\.|\[?v\d+\]|class\s+[\w.]+|(?:async\s+)?def\s+|async with\s+|print\(|[\w.]+\s*=[^=]|(?:return|import)\s+|written by|posted by|published on|last updated|authors?\s*[:：]|added in version|changed in version|next topic|previous topic|try it|on this page|contents|example\s*[:：]|目录|示例\s*[:：])/iu;

/** Only whole, visible sentences from one main text column. Never fill a cut
 * paragraph with words from another region, frame or page. */
export function bodyPassages(window: WindowText, heading: TextBox, abstract = false): string[] {
  const {width,height} = window;
  const boxes = window.boxes.filter(b => b.y > heading.y + heading.height*.7 &&
    b.y + b.height*.5 < height && b.x >= heading.x-26 && b.x < heading.x + width*(abstract ? .12 : .15))
    .sort((a,b) => a.y-b.y || a.x-b.x);
  const found = new Set<string>();
  let group: string[] = [], prev: TextBox | undefined;
  const flush = () => {
    for (const {segment} of sentences.segment(group.join(' '))) {
      const text = segment.trim();
      if (text.length < 16 || text.length > 420 || !/[.!?。！？]["”)）’»]?$/u.test(text) ||
          (!/\p{Script=Han}{5}/u.test(text) && (text.match(/\p{L}+/gu) ?? []).length < 5) ||
          /(?:https?:\/\/|\S+@\S+|\.{3}|…|[\p{Cc}\p{Zl}\p{Zp}])/u.test(text) || nonProse.test(text)) continue;
      found.add(text);
    }
    group = [];
    prev = undefined;
  };
  for (const b of boxes) {
    const text = b.text.trim();
    if (footer.test(text)) break;
    // The arXiv abstract is inset from the title and authors. The author line,
    // submission history and metadata labels all start at the outer margin.
    if ((abstract && b.x < heading.x + width*.008) || !text || b.height < 8 ||
        b.height > heading.height*1.02 || nonProse.test(text) || /^By [A-Z]/u.test(text) || text.endsWith(':') ||
        (!/[\p{L}\p{N}]/u.test(text)) || /^(?:>>>|\$\s)/u.test(text)) {
      flush();
      continue;
    }
    if (prev && (Math.abs(b.x-prev.x) > width*.045 || b.y-prev.y > prev.height*1.9 || b.y-prev.y < prev.height*.50)) flush();
    group.push(text);
    prev = b;
  }
  flush();
  const entries = [...found];
  // Bound a verbose page without systematically excluding evidence near its end.
  const selected = entries.length <= 8 ? entries : Array.from({length:8},(_,i) => entries[Math.round(i*(entries.length-1)/7)]);
  return selected;
}
