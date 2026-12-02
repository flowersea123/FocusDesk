import { expect, it } from 'vitest';
import { offlineDayReport, type DayReportForReading } from './offline-day-report';

const date = '2026-12-01';
const observed = (id: string, text: string) => ({
  id, text, at: date + 'T00:15:00Z', kind: 'note', source: '记录 <观察>',
});

it('keeps a cited experiment feedback date without assigning it a clock time in the offline report', () => {
  const note = {...observed('feedback', '末条仍有错位'), kind:'experiment-outcome', at:date};
  const html = offlineDayReport({date, count:1, timezone:'America/Los_Angeles', cited:[note],
    report:{facts:[{text:'复查填了结果。', ids:['feedback']}], advice:null, limits:null}});
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelector('.evidence .meta')?.textContent).toContain(date+'（未记时刻）');
});

it('exports only the cited originals, readable with local links and inert literal field names', () => {
  const data: DayReportForReading = {
    date, count: 3, timezone: 'Asia/Shanghai',
    report: {
      facts: [{ text:'读到 <方法>。', ids:['a'] }],
      advice: { text:'比较第二版的结果。', ids:['a','b'] },
      limits: { text:'仍在等复信。', ids:[] },
      toolNeed: { category:'other', text:'两次手工核对结果。', check:'核对 <field> & 日期。', ids:['b'] },
    },
    cited: [observed('a', '位置 <page>\n图 3 & 表 1'), observed('b','两份 <table> 的字段。'),
      observed('a', '重复来源不应展示'), observed('unused', '未引用的私有记录')],
  };
  const html = offlineDayReport(data);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.title).toContain(date);
  expect(doc.body.textContent).toContain('所选材料 3 条 · 引用 2 条');
  expect(doc.body.textContent).toContain('08:15');
  expect(doc.body.textContent).toContain('位置 <page>\n图 3 & 表 1');
  expect(doc.body.textContent).toContain('核对 <field> & 日期。');
  expect(doc.body.textContent).not.toMatch(/未引用的私有记录|重复来源/);
  expect(doc.querySelectorAll('.evidence li')).toHaveLength(2);
  const links = [...doc.querySelectorAll('a')].map(a => a.getAttribute('href')!);
  expect(links).toEqual(['#e1', '#e1', '#e2', '#e2']);
  expect(links.every(link => doc.querySelector(link))).toBe(true);
  expect(doc.querySelector('page, field, table, script, form, iframe, link, [src]')).toBeNull();
  expect(doc.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain("default-src 'none'");
  expect(offlineDayReport({...data, available:737})).toContain('当天可选 737 条，复盘使用 3 条 · 引用 2 条');
  expect(offlineDayReport({...data, available:1})).toContain('所选材料 3 条 · 引用 2 条');
});

it('can carry a valid report that only explains a gap and has no cited rows', () => {
  const html = offlineDayReport({date, count:1, timezone:'UTC', cited:[],
    report:{facts:[], advice:null, limits:{text:'交付状态仍待确认。',ids:[]}}});
  const doc = new DOMParser().parseFromString(html,'text/html');
  expect(doc.querySelectorAll('h2')).toHaveLength(1);
  expect(doc.body.textContent).toContain('交付状态仍待确认。');
  expect(doc.body.textContent).toContain('引用 0 条');
});

it('keeps the public question, steps and passive source link with the explicitly kept result',()=>{
  const source='https://help.libreoffice.org/latest/en-US/text/shared/00/00000208.html';
  const day:DayReportForReading={date,count:1,timezone:'UTC',cited:[observed('a','Local original')],
    report:{facts:[{text:'比对已导入的编号。',ids:['a']}],advice:null,limits:null,toolNeed:{category:'other',text:'导入时需要核对。',ids:['a']}},
    lookup:{query:'按列导入 CSV',result:{status:'found',name:'文本列',summary:'保留原值',conditions:'需要原始表格',
      steps:['设置编号列','核对求和'],sources:[{title:'手册 <原文>',url:source}]}}};
  const doc=new DOMParser().parseFromString(offlineDayReport(day),'text/html');
  expect(doc.body.textContent).toContain('按列导入 CSV');expect(doc.body.textContent).toContain('核对求和');
  expect(doc.querySelector('a[target="_blank"]')?.textContent).toBe('手册 <原文>');
  expect(doc.querySelector('a[target="_blank"]')?.getAttribute('href')).toBe(source);
  expect(doc.querySelector('[src],script,iframe')).toBeNull();
  expect(offlineDayReport({...day,lookup:undefined})).not.toContain(source);
});
