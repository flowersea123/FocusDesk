import type { CodexReport, ReviewClaim } from '../../../contracts/codex-report';
import { parseKeptToolLookup, type KeptToolLookup } from '../../../contracts/tool-lookup';
import type { PacketRow } from './review-packet';
import { reviewEvidenceTime } from './workspace-clock';

export interface DayReportForReading {
  date: string;
  timezone: string;
  count: number;
  available?: number;
  report: CodexReport;
  cited: readonly PacketRow[];
  lookup?: KeptToolLookup;
}

const pageStyle = `
  * { box-sizing: border-box; }
  html { color-scheme: light; background: #faf9f6; color: #242333; }
  body { margin: 0 auto; max-width: 48rem; padding: clamp(1.25rem, 5vw, 3.5rem); font: 1rem/1.7 system-ui, sans-serif; overflow-wrap: anywhere; }
  header { border-bottom: 2px solid #332c46; padding-bottom: 1.1rem; }
  header small, .meta, .sources { color: #575263; }
  h1, h2 { line-height: 1.3; text-wrap: balance; }
  h1 { font-size: clamp(1.75rem, 5vw, 2.5rem); margin: .3rem 0; }
  h2 { font-size: 1.23rem; margin: 1.6rem 0 .6rem; }
  p { margin: .35rem 0; white-space: pre-wrap; }
  .claim { margin: .7rem 0; }
  .sources, .meta { font-size: .88rem; }
  .sources a { display: inline-block; color: #514075; margin-inline-end: .6rem; }
  .evidence { margin: 0; padding-left: 1.8rem; }
  .evidence li { padding: .65rem .3rem; border-top: 1px solid #dad6df; scroll-margin-top: .5rem; }
  .evidence li:target { background: #efeaf6; }
  @media print { html { background: white; } body { padding: 0; max-width: none; } h2 { break-after: avoid; } }
`;

// Quote escaped text may also be used inside double-quoted link attributes.
function escapeText(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"','&quot;');
}

export function reportScope({ count, available }: Pick<DayReportForReading, 'count' | 'available'>) {
  return typeof available === 'number' && Number.isSafeInteger(available) && available >= count
    ? '当天可选 ' + available + ' 条，复盘使用 ' + count + ' 条'
    : '所选材料 ' + count + ' 条';
}

export function offlineDayReport(day: DayReportForReading): string {
  const { date, timezone, report, cited } = day;
  const claims = [...report.facts, report.advice, report.limits, report.toolNeed];
  const used = new Set(claims.flatMap(claim => claim?.ids ?? []));
  const numbers = new Map<string, number>();
  const rows: PacketRow[] = [];
  for (const row of cited) {
    if (!used.has(row.id) || numbers.has(row.id)) continue;
    rows.push(row);
    numbers.set(row.id, rows.length);
  }

  function showClaim(claim: ReviewClaim) {
    const links = claim.ids.flatMap(id => {
      const n = numbers.get(id);
      return n ? ['<a href="#e' + n + '">依据 ' + n + '</a>'] : [];
    }).join('');
    return '<div class="claim"><p>' + escapeText(claim.text) + '</p>' +
      (links && '<div class="sources">' + links + '</div>') + '</div>';
  }

  function section(title: string, content: string) {
    return content ? '<section><h2>' + title + '</h2>' + content + '</section>' : '';
  }

  const need = report.toolNeed;
  const tool = need ? showClaim(need) + (need.check ? '<p>下次核对　' + escapeText(need.check) + '</p>' : '') : '';
  let lookupSection = '';
  const kept = need && parseKeptToolLookup(day.lookup);
  if (kept) {
    const result=kept.result;
    lookupSection='<p class="meta">公开查找的问题　'+escapeText(kept.query)+'</p>';
    if (result.status==='found') lookupSection+='<h3>'+escapeText(result.name)+'</h3>';
    lookupSection+='<p>'+escapeText(result.summary)+'</p>';
    if (result.status==='found') lookupSection+='<p>'+escapeText(result.conditions)+'</p><ol>' +
      result.steps.map(step=>'<li>'+escapeText(step)+'</li>').join('')+'</ol>';
    // The link is passive; reading the file never requests the cited website.
    if (result.sources.length) lookupSection+='<h3>查询来源</h3><ul>'+result.sources.map(source=>
      '<li><a rel="noopener noreferrer" referrerpolicy="no-referrer" target="_blank" href="'+escapeText(source.url)+'">'+escapeText(source.title)+'</a></li>').join('')+'</ul>';
  }
  const evidence = rows.map((row, index) =>
    '<li id="e' + (index + 1) + '"><div class="meta">' + escapeText(reviewEvidenceTime(row, timezone)) +
    ' · ' + escapeText(row.source) + '</div><p>' + escapeText(row.text) + '</p></li>').join('');
  const title = escapeText(date) + ' 的 GPT 日总结';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · FocusDesk</title><style>${pageStyle}</style></head>
<body><main><header><small>FocusDesk</small><h1>${title}</h1><p class="meta">${escapeText(reportScope(day))} · 引用 ${rows.length} 条 · ${escapeText(timezone)}</p></header>
${section('今天推进了什么', report.facts.map(showClaim).join(''))}
${section('下次可以试试', report.advice ? showClaim(report.advice) : '')}
${section('还不能确认', report.limits ? showClaim(report.limits) : '')}
${section('哪一步值得找个工具', tool)}
${section('保存的工具查询', lookupSection)}
${section('引用原文', evidence ? '<ol class="evidence">' + evidence + '</ol>' : '')}
</main></body></html>`;
}
