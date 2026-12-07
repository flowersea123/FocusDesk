import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleDocumentFromText } from '../src/foreground-mac/visible-document.ts';
import {documentInFrame} from '../src/foreground-mac/web-document.ts';

const box = (text,x,y,width,height = 16) => ({text,x,y,width,height});
const recognize = (boxes,app = 'Google Chrome') => visibleDocumentFromText({width:1200,height:820,boxes},app);
const title = 'Measuring Storm Surges Using Distributed Coastal Sensors';
const article = [
  box('Measuring Storm Surges Using Distributed',270,205,590,32),
  box('Coastal Sensors',410,243,251,31),
  box('M. Rivera and J. Martin',400,300,268),
  box('Department of Earth Science',393,322,281),
  box('Abstract',375,393,69,20),
  box('Coastal instruments recorded the highest water level during each storm.',180,435,450),
  box('The inland stations recorded smaller peaks several hours later.',180,457,410),
  box('Most recent conversations with the research assistant.',915,433,270),
];
const toolbar = [box('1 / 18',238,80,48),box('100%',315,80,51)];
const manual = [
  box('家用雨水收集器安装指南',208,143,460,34),
  box('1. 选择集水桶的位置',208,213,280,22),
  box('在坚实且平坦的地面上放置集水桶，可以防止大雨时倾倒。',208,262,531),
  box('让排水管远离房屋地基，以免积水浸入地下空间。',208,288,493),
];

test('a wrapped paper title, abstract prose and independent PDF controls support a reading observation', () => {
  const passages = article.slice(5,7).map(b => b.text);
  for (const app of ['Safari','Firefox','Preview']) {
    assert.deepEqual(recognize([...toolbar,...article],app),{title,section:'Abstract',position:{page:1,total:18},passages});
  }
  assert.deepEqual(recognize([...article,box('4 / 18',200,500,45)]),{title,section:'Abstract',passages});
  assert.deepEqual(recognize([...toolbar,...article,box('Page 5 of 8',240,780,100)]),{title,section:'Abstract',passages});
});

test('a site-independent Chinese manual identifies its title, actual section and visible paragraphs', () => {
  assert.deepEqual(recognize(manual,'Microsoft Edge'),{title:manual[0].text,section:manual[1].text,
    passages:manual.slice(2).map(b => b.text)});
});

test('an unsigned page can verify its headline with another visible rendering, and an article with a byline', () => {
  const headline = 'Replacing a damaged brake cable';
  const content = [box(headline,205,155,452,35),
    box('Inspect the anchor bolt before removing the cable.',205,238,450),
    box('Route the new cable through the guide on the frame.',205,260,440)];
  assert.equal(recognize(content),undefined);
  assert.equal(recognize([box(headline+' | Maintenance notes',170,55,390),...content]).title,headline);
  assert.deepEqual(recognize([...content,box('By Alice Murray',205,210,151)]),
    {title:headline,passages:content.slice(1).map(b=>b.text)});
});

test('a title, an isolated counter, a paragraph or references alone cannot identify the current document', () => {
  for (const boxes of [toolbar,article.slice(0,2),article.slice(4),[...toolbar,...article.slice(4)],
    [...article.slice(0,5),article[5]], [...article,box('References',250,362,100,22)],
    [...article,box('[1] Evans, P. Ocean waves.',200,510,320),box('[2] Li, S. Sea levels.',200,540,280)]]) {
    assert.equal(recognize(boxes),undefined);
  }
});

test('a browser chat quoting a paper, a results list, competing headings, and sensitive evidence are excluded', () => {
  for (const marker of [box('Message ChatGPT',295,760,190),box('Search results',228,128,180,18),
    box('Another Report on Coastal Weather',255,535,520,30),
    box('API key: do-not-collect-this',285,490,270)]) {
    assert.equal(recognize([...article,marker]),undefined,marker.text);
  }
  for (const app of ['Codex','ChatGPT','Slack','Finder','unknown','']) assert.equal(recognize(article,app),undefined);
  assert.equal(visibleDocumentFromText({width:1200,height:820,boxes:article}),undefined);
});

test('sidebars cannot provide body corroboration; clipped or offscreen text cannot complete an article', () => {
  const noArticleBody = article.slice(0,5);
  assert.equal(recognize([...noArticleBody,...article.slice(5,7).map(b => ({...b,x:863,width:295}))]),undefined);
  assert.equal(recognize([...noArticleBody,...article.slice(5,7).map(b => ({...b,y:b.y+390}))]),undefined);
  assert.equal(recognize([...manual.slice(0,2),manual[2],{...manual[2],y:285}]),undefined);
});

test('large OCR boxes in a multi-column contributor block do not replace the wrapped title', () => {
  const image = [
    ...article.slice(0,2),
    box('Alice Murray',225,300,125,32),box('Daniel Fisher',600,300,130,33),
    box('Institute of Earth Science',215,323,190),box('College of Engineering',590,326,200),
    box('alice@example.org',215,351,144),box('daniel@example.org',590,351,146),
    ...article.slice(4),
    box('Page 1 of 18 110%',400,75,200,30),
  ];
  assert.deepEqual(recognize(image),{title,section:'Abstract',position:{page:1,total:18},passages:article.slice(5,7).map(b=>b.text)});
});

test('a byline before a numbered chapter leaves the verified chapter, paragraphs, and viewer position intact', () => {
  const page = [manual[0],box('作者：周清',207,192,130),box('第二章 实验设计',208,313,240,24),
    ...manual.slice(2).map(b=>({...b,y:b.y+122})),box('第3页/共19页',230,76,120)];
  assert.deepEqual(recognize(page),{title:manual[0].text,section:'第二章 实验设计',position:{page:3,total:19},
    passages:manual.slice(2).map(b=>b.text)});
  assert.equal(recognize([...page.slice(0,-1),box('第3页/共19页 表示第三步',230,76,220)]).position,undefined);
  assert.equal(recognize([...page.slice(0,-1),box('第3页/共19页',230,456,120)]).position,undefined);
});

test('a browser conversation with verbatim article formatting is excluded even without a named assistant brand', () => {
  assert.equal(recognize([...article,box('You',292,92,42),box('Assistant',280,161,100)]),undefined);
  assert.equal(recognize([...article,box('Message assistant',240,714,150)]),undefined);
});

const file = box('Coastal Survey.pdf',100,108,170,20);
const pageControls = [box('Page 7 of 21',475,106,120,20),box('120%',720,105,55,20)];
const middle = [box('3. Sampling along the shoreline',270,204,450,26),
  box('The teams documented the condition of each instrument before sampling.',270,276,550),
  box('A second observer recorded all measurements independently.',270,300,442)];

test('a later PDF page retains the visible toolbar filename and attributes a section only when it appears', () => {
  const expected = {title:file.text,position:{page:7,total:21},passages:middle.slice(1).map(b=>b.text)};
  for (const app of ['Safari','Preview']) {
    assert.deepEqual(recognize([file,...pageControls,...middle],app),{...expected,section:middle[0].text});
    assert.deepEqual(recognize([box('Old Reading.pdf',80,22,138),file,...pageControls,...middle.slice(1)],app),expected);
  }
});

test('each toolbar control, a meaningful filename and visible document prose are required in the same frame', () => {
  for (const filename of ['2410.05451.pdf','20261027.pdf','document final 2.pdf','未命名文档.pdf',
    'https://example.org/Coastal Survey.pdf','Read /Coastal Survey.pdf','A private work…pdf']) {
    assert.equal(recognize([{...file,text:filename},...pageControls,...middle]),undefined,filename);
  }
  for (const boxes of [[file,...pageControls],[file,pageControls[0],...middle],[file,pageControls[1],...middle],
    [{...file,y:26},...pageControls,...middle],[...pageControls,...middle,{...file,y:208,x:18}],
    [file,...pageControls,box('Another Survey.pdf',90,165,163),...middle],
    [file,box('Another Survey.pdf',280,108,155),...pageControls,...middle],
    [file,...pageControls,...middle,box('Page 9 of 21',260,784,117)],
    [file,...pageControls,...middle,box('Message assistant',265,750,200)],
    [...middle,...[file,...pageControls].map(b=>({...b,y:592}))]]) {
    assert.equal(recognize(boxes),undefined);
  }
});

test('native document editors require a matching visible file control, prose and a real location',()=>{
  const page = [box('Coastal Survey.docx',450,48,220,20),box('Page 3 of 12',200,786,140),...middle];
  for (const app of ['Microsoft Word','Pages','LibreOffice Writer','WPS Office','TextEdit']) {
    const result=visibleDocumentFromText({width:1200,height:820,boxes:page},app,'Coastal Survey.docx');
    assert.deepEqual(result,{title:'Coastal Survey.docx',position:{page:3,total:12},section:middle[0].text,
      passages:middle.slice(1).map(b=>b.text)});
  }
  assert.deepEqual(visibleDocumentFromText({width:1200,height:820,boxes:[page[0],{...page[1],text:'第3页，共12页'},...middle]},
    'Microsoft Word','Coastal Survey.docx')?.position,{page:3,total:12});
  for (const boxes of [page.slice(1),page.slice(0,2),[...page,box('Another Report.docx',180,130,220)],
    [...page,box('Another Report.docx',850,48,220),box('A different visible document has a paragraph on the right.',850,276,340)],
    [...page,box('API key: synthetic-secret-do-not-save',300,340,370)]]) {
    assert.equal(visibleDocumentFromText({width:1200,height:820,boxes},'Microsoft Word','Coastal Survey.docx'),undefined);
  }
  assert.equal(visibleDocumentFromText({width:1200,height:820,boxes:page},'Finder','Coastal Survey.docx'),undefined);
});

test('normal frame routing retains a shared paper title and only its left prose beside another column or sidebar',()=>{
  const frame={app:'Safari',pageTitle:'Coastal Survey.pdf',pageKey:'shared-paper',image:'unused'};
  const right=[box('A second team followed the inland sampling route.',685,435,350),
    box('Their instruments recorded the same storm at another location.',685,457,370)];
  const expected=article.slice(5,7).map(b=>b.text);
  for(const boxes of [[...toolbar,...article.slice(0,7)],[...toolbar,...article],[...toolbar,...article.slice(0,7),...right]]) {
    const doc=documentInFrame(frame,{width:1200,height:820,boxes});
    assert.equal(doc?.title,title);assert.deepEqual(doc?.passages,expected);
    assert.deepEqual(doc?.position,{page:1,total:18});
  }
  assert.equal(documentInFrame(frame,{width:1200,height:820,boxes:[file,...pageControls,...middle,
    box('Another Survey.pdf',850,108,190),box('Page 7 of 21',950,144,130)]}),undefined);
});
