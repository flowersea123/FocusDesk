import test from 'node:test';
import assert from 'node:assert/strict';
import { corroboratedCropTopic, cropFromText } from '../src/visible-lesson.ts';

const box = (text,x,y,width,height=16) => ({text,x,y,width,height});
const body = 'The figures show how much the routes cost over one week.';
const body2 = 'The daily pass covers both the bus and the tram.';
const support = (heading,rows,quote=body) => {
  const crop = cropFromText({width:800,height:600,boxes:rows},'Google Chrome');
  return corroboratedCropTopic({taskLabel:heading,bodyQuote:quote,surfaceKind:'reading'},crop.lines,crop.layout);
};
const info = [box(body,90,172,488),box(body2,90,195,458)];

test('a complete short heading above corroborating prose survives, including a repeated browser tab', () => {
  for (const heading of ['Fares','票价','PCA','Vitamin A']) {
    assert.equal(support(heading,[box(heading,130,16,57,12),box(heading,90,112,85,28),...info])?.title,heading);
  }
});

test('headings must match an entire visible line and remain away from the crop edges', () => {
  assert.equal(support('SecAlign: Defe',[box('SecAlign: Defending a research system',90,112,420,28),...info]),undefined);
  assert.equal(support('SecAlign: Defe',[box('SecAlign: Defe',90,112,709,28),...info]),undefined);
  assert.equal(support('SecAlign: Defe',[box('SecAlign: Defe…',90,112,210,28),...info]),undefined);
  assert.equal(support('SecAlign: Defe…',[box('SecAlign: Defe…',90,112,210,28),...info]),undefined);
  assert.equal(support('GRAB A',[box('GRAB A',90,112,110,28),...info]),undefined);
  assert.equal(support('Routes',[box('Routes',1,112,110,28),...info]),undefined);
});

test('a sidebar, control row or footer cannot borrow text from a separate part of the page', () => {
  assert.equal(support('Routes',[box('Routes',650,112,85,20),...info]),undefined);
  assert.equal(support('Overview',[box('Overview',90,112,85,20),box('Download',200,112,85),box('Export',315,113,50),...info]),undefined);
  assert.equal(support('Unrelated tab',[box('Unrelated tab',90,60,96,14),box('City travel guide',90,112,280,32),...info]),undefined);
  assert.equal(support('隐私权政策',[...info,box('隐私权政策',90,570,77),box('服务条款',185,570,66)]),undefined);
  assert.equal(support('隐私权政策',[box('隐私权政策',90,112,79,18),box('服务条款',190,112,65),...info]),undefined);
});

test('an actual policy article with a main heading and two lines of prose remains readable', () => {
  const paragraphs = [box('我们会在你同意后保存本次行程使用的语言和显示设置。',90,172,515),
    box('你可以在账户设置中随时查看或更改这些保存选项。',90,195,450)];
  const selected = support('隐私权政策',[box('隐私权政策',90,112,179,30),...paragraphs],paragraphs[0].text);
  assert.equal(selected?.title,'隐私权政策');
});

const diagramRows = [
  box('Earliest Invalid Step identifies local reasoning validity',60,150,370,22),
  box('The first invalid transition is distinct from a final wrong answer.',60,182,390),
  box('PRMBench compares process reward model judgments',60,330,370,22),
  box('Different benchmarks evaluate different kinds of reasoning errors.',60,362,390),
  box('Local reasoning error taxonomy',520,200,210,24),
  box('Process reward evaluation methods',520,340,240,24),
];
const chatRows = [
  box('PRMBench evaluates fine-grained process reward models on reasoning steps.',300,150,540),
  box('Earliest Invalid Step identifies the first incorrect transition in a solution.',300,180,540),
  box('The evaluation compares local errors with validity of the complete reasoning path.',300,210,540),
  box('A structured review separates benchmark observations from future research plans.',300,240,540),
];

test('structured material survives an unnamed IDE crop only with repeated leaves and separate branch topology',async()=>{
  const {croppedStructuredMaterial}=await import('../src/visible-lesson.ts');
  const layout={width:900,height:600,boxes:diagramRows};
  for (const app of ['Antigravity','Antigravity IDE','Preview','Code']) {
    const seen=croppedStructuredMaterial(layout,app);
    assert.ok(seen);
    assert.match(seen.visibleLines.join(' · '),/Earliest Invalid Step.*PRMBench/);
    assert.equal(seen.layout,'structured-material');
    assert.ok(seen.visibleLines.every(line=>diagramRows.some(row=>row.text===line)));
  }
  const named=croppedStructuredMaterial({...layout,boxes:[box('research_map.png',260,40,180),...diagramRows]},'Antigravity');
  assert.equal(named.topic,'Local reasoning error taxonomy');
  const staleTab=croppedStructuredMaterial({...layout,boxes:[box('Offscreen financial dossier.png',260,40,270),...diagramRows]},'Antigravity');
  assert.equal(staleTab.topic,named.topic);
  assert.doesNotMatch(staleTab.topic,/financial|png/);
  assert.equal(croppedStructuredMaterial(layout,'Safari'),undefined);
  assert.equal(croppedStructuredMaterial({...layout,boxes:diagramRows.slice(0,4)},'Antigravity'),undefined);
  assert.equal(croppedStructuredMaterial({...layout,boxes:diagramRows.slice(2)},'Antigravity'),undefined);
  assert.equal(croppedStructuredMaterial({...layout,boxes:diagramRows.map(row=>({...row,x:60}))},'Antigravity'),undefined);
});

test('scrolled native chat prose stays neutral with a real paragraph run or a specific heading and two paragraphs',async()=>{
  const {croppedChatMaterial}=await import('../src/visible-lesson.ts');
  const layout={width:900,height:650,boxes:chatRows};
  const seen=croppedChatMaterial(layout);
  assert.equal(seen.layout,'chat-body');
  assert.equal(seen.topic,'');assert.equal(seen.topicFromBody,true);
  assert.deepEqual(seen.visibleLines,chatRows.map(row=>row.text));
  const headed=croppedChatMaterial({...layout,boxes:[box('Process reward model evaluation',300,105,380,25),...chatRows.slice(0,2)]});
  assert.equal(headed.topic,'Process reward model evaluation');
  assert.equal(croppedChatMaterial({...layout,boxes:chatRows.slice(0,2)}),undefined);
});

test('neutral material excludes sidebar density, controls, composer text, private surfaces, clipped lines and mixed turns',async()=>{
  const {croppedChatMaterial,croppedStructuredMaterial}=await import('../src/visible-lesson.ts');
  const layout={width:900,height:650,boxes:chatRows};
  assert.equal(croppedChatMaterial({...layout,boxes:chatRows.map(row=>({...row,x:20,width:190}))}),undefined);
  assert.equal(croppedChatMaterial({...layout,boxes:chatRows.map(row=>({...row,y:row.y+300}))}),undefined);
  assert.equal(croppedChatMaterial({...layout,boxes:[...chatRows,box('You said:',300,195,100)]}),undefined);
  assert.equal(croppedChatMaterial({...layout,boxes:chatRows.map(row=>({...row,x:1,width:898}))}),undefined);
  for (const marker of ['Incognito','InPrivate','Private Browsing','无痕浏览','API key: secret987654','you@example.test']) {
    assert.equal(croppedChatMaterial({...layout,boxes:[...chatRows,box(marker,20,50,180)]}),undefined);
    assert.equal(croppedStructuredMaterial({...layout,boxes:[...diagramRows,box(marker,20,50,180)]},'Antigravity'),undefined);
  }
  const crop={x:0,y:0,width:240,height:650,windowWidth:1000,windowHeight:650};
  assert.equal(croppedChatMaterial(layout,crop),undefined);
  assert.equal(croppedChatMaterial(layout,{...crop,width:900,height:100}),undefined);
  const contentCrop={x:300,y:100,width:600,height:500,windowWidth:1000,windowHeight:700};
  const bodyOnly={width:600,height:500,boxes:chatRows.map(row=>({...row,x:20,y:row.y-20,width:520}))};
  assert.ok(croppedChatMaterial(bodyOnly,contentCrop));
  assert.equal(croppedChatMaterial(bodyOnly),undefined);
});

test('multiline history previews cannot mimic a reply pane, while a separate main column remains readable',async()=>{
  const {croppedChatMaterial}=await import('../src/visible-lesson.ts');
  const history=[box('Recent conversations',20,51,204,18),box('Yesterday',16,95,68,14),
    box('Tide forecast desk',124,169,206,22),box('The inlet gauge measured a rise.',124,202,238,28),
    box('The field team measured the tide.',124,231,242,22),box('Wind lifted water into the harbor.',124,256,232,20),
    box('The second gauge tracked the rise.',124,284,254,20),box('Last week',16,374,70,12)];
  assert.equal(croppedChatMaterial({width:460,height:670,boxes:history}),undefined);
  const mixed={width:1100,height:670,boxes:[...history,
    box('Process reward model evaluation',500,105,380,25),...chatRows.slice(0,3).map(row=>({...row,x:500}))]};
  assert.equal(croppedChatMaterial(mixed)?.topic,'Process reward model evaluation');
  assert.equal(croppedChatMaterial({width:900,height:650,boxes:[...chatRows,box('Send message',300,290,200)]}),undefined);
});

test('all new neutral material paths abstain on known right and bottom edge-only crops',async()=>{
  const {croppedChatMaterial,croppedStructuredMaterial,croppedArticleMaterial}=await import('../src/visible-lesson.ts');
  const right={x:1600,y:50,width:390,height:650,windowWidth:2000,windowHeight:900};
  const bottom={x:300,y:800,width:900,height:190,windowWidth:1500,windowHeight:1000};
  const chat={width:900,height:650,boxes:chatRows};
  const diagram={width:900,height:600,boxes:diagramRows};
  const article={width:800,height:600,boxes:[box('Coastal measurement methods',90,112,370,28),...info]};
  const model={taskLabel:'Coastal measurement methods',workLine:body,bodyQuote:body2,surfaceKind:'reading'};
  for (const crop of [right,bottom]) {
    assert.equal(croppedChatMaterial(chat,crop),undefined);
    assert.equal(croppedStructuredMaterial(diagram,'Antigravity IDE',crop),undefined);
    assert.equal(croppedArticleMaterial(model,article.boxes.map(row=>row.text),article,'Google Chrome',crop),undefined);
  }
});

test('structured material label selection generalizes to unrelated named entities and spatially separate content',async()=>{
  const {croppedStructuredMaterial}=await import('../src/visible-lesson.ts');
  const rows=diagramRows.map(row=>({...row,text:row.text
    .replace('Earliest Invalid Step','Coastal Tidal Survey').replace('PRMBench','LiDARMapper')
    .replace('reasoning','shoreline').replace('reward model','water level')}));
  const seen=croppedStructuredMaterial({width:900,height:600,boxes:rows},'Antigravity IDE');
  assert.ok(seen);
  assert.match(seen.visibleLines.join(' · '),/Coastal Tidal Survey.*LiDARMapper/);
  assert.doesNotMatch(seen.visibleLines.join(' · '),/Bench|PRM|Earliest/);
});

test('a browser article needs two independent broad body sentences below a larger heading; UI and search stay weak',async()=>{
  const {croppedArticleMaterial}=await import('../src/visible-lesson.ts');
  const heading='Coastal measurement methods';
  const rows=[box(heading,90,112,370,28),...info];
  const model={taskLabel:heading,workLine:body,bodyQuote:body2,surfaceKind:'reading'};
  const inspect=(boxes=rows,edit={})=>croppedArticleMaterial({...model,...edit},boxes.map(row=>row.text),{width:800,height:600,boxes},'Google Chrome');
  assert.deepEqual(inspect()?.visibleLines,[body,body2]);
  assert.equal(inspect(rows,{bodyQuote:'An invented sentence does not become observed evidence.'}),undefined);
  assert.equal(inspect([rows[0],rows[1]]),undefined);
  assert.equal(inspect(rows.map((row,i)=>i?{...row,x:650,width:140}:row)),undefined);
  assert.equal(inspect([rows[0],box('Another result card',90,150,290,28),...info]),undefined);
  for (const control of ['Search results','Sign in to your account','Account settings','Incognito','API key: private123456']) {
    assert.equal(inspect([...rows,box(control,20,50,220)]),undefined);
  }
  assert.equal(inspect(rows,{surfaceKind:'other'}),undefined);
});

const mathConversationRows=[box('Gemini Pro',70,150,170,25),
  box('由定义可知这个变量服从标准正态分布。',160,280,340,32),
  box('下面分别考虑两个独立变量所满足的条件：',130,440,350,30),
  box('条件一（来自 Lemma 4）：W=',190,590,380,30),
  box('独立性条件（来自 Lemma 4）用于后续推导',190,670,430,30),
  box('Y - EY',450,830,100,30),box('s / √m',450,875,100,30),
  box('Supplementary worksheet.pdf',150,1070,290,25),
  box('请解释这里的变量与公式有什么关系',130,1180,410,30),box('问问 Gemini',250,1300,180,28)];

test('same-frame browser chat UI admits multilingual spaced maths without an author or attachment identity',async()=>{
  const {croppedWebConversationMaterial}=await import('../src/visible-lesson.ts');
  const layout={width:657,height:1440,boxes:mathConversationRows};
  const plain=croppedWebConversationMaterial(layout,'Google Chrome');
  assert.ok(plain);
  assert.equal(plain.topic,'');assert.equal(plain.topicFromBody,true);
  assert.match(plain.visibleLines.join(' · '),/标准正态分布/);
  assert.match(plain.visibleLines.join(' · '),/Lemma 4/);
  assert.doesNotMatch(plain.topic+plain.visibleLines.join(' · '),/worksheet|请解释|Gemini|作者/);
  const crop={x:2,y:2,width:413,height:905,windowWidth:882,windowHeight:909};
  assert.deepEqual(croppedWebConversationMaterial(layout,'Google Chrome',crop),plain);
  assert.equal(croppedWebConversationMaterial(layout,'Notes'),undefined);
  assert.equal(croppedWebConversationMaterial({...layout,boxes:mathConversationRows.filter(row=>row.text!=='Gemini Pro')},'Google Chrome'),undefined);
  assert.equal(croppedWebConversationMaterial({...layout,boxes:mathConversationRows.filter(row=>!row.text.includes('Lemma 4') || row.text.includes('条件一')).map(row=>({...row,text:row.text.replace('由定义','由计算')}))},'Google Chrome'),undefined);
  assert.equal(croppedWebConversationMaterial({...layout,boxes:mathConversationRows.filter(row=>!['Y - EY','s / √m'].includes(row.text))},'Google Chrome'),undefined);
  assert.equal(croppedWebConversationMaterial({...layout,boxes:mathConversationRows.map(row=>({...row,x:20,width:190}))},'Google Chrome'),undefined);
});

test('public address controls never veto an article, while credential URLs and clipped sensitive markers do',async()=>{
  const {hasPrivateMaterialText,croppedArticleMaterial}=await import('../src/visible-lesson.ts');
  const rows=[box('Coastal measurement methods',90,112,370,28),...info];
  const model={taskLabel:rows[0].text,workLine:body,bodyQuote:body2,surfaceKind:'reading'};
  const normal={width:800,height:600,boxes:[box('https://reference.example.org/coastal-methods',80,40,420),...rows]};
  const crop=cropFromText(normal,'Chrome');
  assert.equal(crop.privacyBlocked,undefined);
  assert.equal(hasPrivateMaterialText(normal),false);
  assert.deepEqual(croppedArticleMaterial(model,crop.lines,crop.layout,'Chrome')?.visibleLines,[body,body2]);
  for (const text of ['https://reference.example.org/?access_token=test-value','reference.example.org/app?token=test-value',
    'https://reference.example.org/?key=test-value','https://person:password@reference.example.org/',
    'Incognito','API key: fixture-private-value','student@example.test']) {
    const original={width:800,height:600,boxes:[box(text,0,40,799),...rows]};
    const clipped=cropFromText(original,'Chrome');
    assert.equal(clipped.layout.boxes.some(row=>row.text===text),false);
    assert.equal(clipped.privacyBlocked,true,text);
  }
});

test('authenticated conversations admit independently agreed interior clauses across ordinary lesson pages without theorem templates',async()=>{
  const {croppedWebConversationMaterial}=await import('../src/visible-lesson.ts');
  const rows=[box('Gemini Pro',70,150,170,25),
    {...box('这两个向量在平面上彼此正交',130,350,310,30),interior:true},
    {...box('向量长度保持不变而方向发生旋转',130,560,350,30),interior:true},
    {...box('将坐标轴旋转后可以得到新的表示',130,780,360,30),interior:true}];
  const raw={width:657,height:1440,boxes:[...rows,box('https://gemini.google.com/app/example',202,100,453)]};
  const crop=cropFromText(raw,'Google Chrome');
  assert.equal(crop.layout.boxes.some(row=>row.text.startsWith('https://')),false);
  const seen=croppedWebConversationMaterial(crop.layout,'Google Chrome',undefined,crop.rawLayout);
  assert.equal(seen?.topic,'');assert.equal(seen?.topicFromBody,true);
  assert.deepEqual(seen?.visibleLines,rows.slice(1).map(row=>row.text));
  assert.equal(croppedWebConversationMaterial(crop.layout,'Google Chrome'),undefined);
  const labels=rows.map((row,i)=>i?{...row,text:['基础题','解答','请看下面的题目'][i-1]}:row);
  assert.equal(croppedWebConversationMaterial({...crop.layout,boxes:labels},'Google Chrome',undefined,raw),undefined);
  const notAgreed=rows.map(row=>({...row,interior:undefined}));
  assert.equal(croppedWebConversationMaterial({...crop.layout,boxes:notAgreed},'Google Chrome',undefined,raw),undefined);
  const privateRaw={...raw,boxes:[...raw.boxes,box('API key: fixture-secret',0,40,656)]};
  assert.equal(croppedWebConversationMaterial(crop.layout,'Google Chrome',undefined,privateRaw),undefined);
});

test('interior lesson clauses retain original filename-row exclusions and complete prose can corroborate a different page',async()=>{
  const {croppedWebConversationMaterial}=await import('../src/visible-lesson.ts');
  const lesson=[box('Gemini Pro',70,150,170,25),
    {...box('这两个向量在平面上彼此正交',130,350,310,30),interior:true,parentText:'这两个向量在平面上彼此正交.pdf'},
    {...box('向量长度保持不变而方向发生旋转',130,560,350,30),interior:true,parentText:'向量长度保持不变而方向发生旋转-pdf'},
    {...box('将坐标轴旋转后可以得到新的表示',130,780,360,30),interior:true,parentText:'将坐标轴旋转后可以得到新的表示.pdf'}];
  const raw={width:657,height:1440,boxes:[...lesson,box('https://gemini.google.com/app/example',95,70,450)]};
  assert.equal(croppedWebConversationMaterial(raw,'Chrome',undefined,raw),undefined);
  const complete=lesson.map((row,i)=>i?{...row,interior:undefined,parentText:undefined,text:row.text+'。'}:row);
  const full={...raw,boxes:[...complete,raw.boxes.at(-1)]};
  assert.ok(croppedWebConversationMaterial(full,'Chrome',undefined,full));
  const mother=complete.map((row,i)=>i?{...row,text:row.text.replace(/。$/u,'.pdf')}:row);
  const withParents={...raw,boxes:[...lesson.map(row=>({...row,parentText:undefined})),...mother,raw.boxes.at(-1)]};
  assert.equal(croppedWebConversationMaterial(withParents,'Chrome',undefined,withParents),undefined);
});

test('authenticated same-column facts coalesce formal notation and numeric tables without topic-specific vocabulary',async()=>{
  const {coalescedConversationMaterial}=await import('../src/visible-lesson.ts');
  const header=[box('Gemini Pro',70,150,170,25),box('gemini.google.com/app/example',100,70,400)];
  const facts=[box('Rotor period and angular speed',130,350,420,30),box('Measured rotation length',130,420,400,30),
    box('T = 2π √(L/g)',150,510,300,30),box('ω = 2π / T',150,590,300,30)];
  const layout={width:657,height:1440,boxes:[...header,...facts]};
  const seen=coalescedConversationMaterial(layout,'Chrome');
  assert.equal(seen?.topic,'');assert.equal(seen?.topicFromBody,true);
  assert.deepEqual(seen?.visibleLines,facts.map(row=>row.text));
  assert.equal(coalescedConversationMaterial(layout,'Notes'),undefined);
  assert.equal(coalescedConversationMaterial({...layout,boxes:[...header,...facts.slice(0,2)]},'Chrome'),undefined);
  const table=[box('Upper tail probability',130,350,430,30),box('Degrees of freedom',130,420,430,30),
    box('0.025',240,510,100,30),box('0.050',400,510,100,30),box('2.131',240,570,100,30),box('1.753',400,570,100,30)];
  assert.ok(coalescedConversationMaterial({...layout,boxes:[...header,...table]},'Chrome'));
  const files=facts.map(row=>({...row,parentText:row.text+'.pdf'}));
  assert.equal(coalescedConversationMaterial({...layout,boxes:[...header,...files]},'Chrome'),undefined);
  const draft=facts.map(row=>({...row,y:row.y+700}));
  assert.equal(coalescedConversationMaterial({...layout,boxes:[...header,...draft]},'Chrome'),undefined);
});

test('independent short semantic proposals are verified against separate actual source rows without concatenation or invention',async()=>{
  const {coalescedConversationMaterial}=await import('../src/visible-lesson.ts');
  const facts=[box('Rotor period and angular speed',130,350,420,30),box('Measured rotation length',130,420,400,30),
    box('T = 2π √(L/g)',150,510,300,30),box('ω = 2π / T',150,590,300,30)];
  const layout={width:657,height:1440,boxes:[box('Gemini Pro',70,150,170,25),box('gemini.google.com/app/example',100,70,400),...facts]};
  const proposals=[facts[0].text+' · '+facts[1].text,facts[2].text,facts[3].text];
  assert.ok(coalescedConversationMaterial(layout,'Chrome',undefined,undefined,proposals));
  assert.equal(coalescedConversationMaterial(layout,'Chrome',undefined,undefined,['Invented meaning of angular speed','Invented formula = 123']),undefined);
  const wrongColumns=facts.map((row,i)=>i>=2?{...row,x:570,width:60}:row);
  assert.equal(coalescedConversationMaterial({...layout,boxes:[...layout.boxes.slice(0,2),...wrongColumns]},'Chrome'),undefined);
});

test('shared conversation source masking excludes multilingual draft and user regions for every chat reader',async()=>{
  const {guardedConversationContent,croppedChatMaterial,croppedChatReply,croppedBilingualDraft,coalescedConversationMaterial}=await import('../src/visible-lesson.ts');
  const header=[box('Gemini Pro',60,140,160,25),box('gemini.google.com/app/example',85,65,400,20)];
  const prompt=[box('Prepare the mechanical worksheet',110,350,450,28),box('Angular speed = 24 radians',110,450,400,23),
    box('Rotor current = 12 units',110,550,400,23),box('Calculate the remaining energy',110,650,420,24),box('Energy = 0.5 I ω squared',110,750,400,23)];
  for (const label of ['Edit your message','Editing prompt','Draft message','Unsent prompt','Your previous message','User prompt','编辑消息','修改提示词','未发送的消息','你的问题','用户提示词']) {
    const layout={width:850,height:1200,boxes:[...header,box(label,110,240,420,26),...prompt,box('Cancel',110,990,100,22),box('Send message',619,990,180,22)]};
    const filtered=guardedConversationContent(layout,'Chrome');
    assert.ok(filtered?.restricted,label);
    assert.equal(filtered.layout.boxes.length,0,label);
    assert.equal(coalescedConversationMaterial(layout,'Chrome'),undefined,label);
    assert.equal(croppedChatMaterial(layout),undefined,label);
    assert.equal(croppedChatReply(layout),undefined,label);
    assert.equal(croppedBilingualDraft(layout),undefined,label);
  }
});

test('source regions retain an earlier answer and a separately marked later assistant turn, while excluding navigation columns',async()=>{
  const {guardedConversationContent,coalescedConversationMaterial}=await import('../src/visible-lesson.ts');
  const header=[box('Gemini Pro',60,140,160,25),box('gemini.google.com/app/example',85,65,400,20)];
  const answer=[box('Rotor period and angular speed',130,260,420,28),box('Measured rotation length',130,330,400,28),
    box('T = 2π √(L/g)',150,410,300,28),box('ω = 2π / T',150,490,300,28)];
  const layout={width:1000,height:1400,boxes:[...header,...answer,box('编辑消息',130,650,300,28),
    box('Do not save this typed request',130,720,430,28),box('Draft energy = 999 joules',130,790,430,28)]};
  const kept=coalescedConversationMaterial(layout,'Chrome');
  assert.equal(kept?.topic,'');assert.deepEqual(kept?.visibleLines,answer.map(row=>row.text));
  assert.doesNotMatch(JSON.stringify(kept),/typed|999|Draft/);
  const later={...layout,boxes:[...header,box('Your message',130,250,250,28),box('Private user question',130,330,400,28),
    box('Assistant:',130,530,180,25),...answer.map(row=>({...row,y:row.y+330}))]};
  const allowed=guardedConversationContent(later,'Chrome');
  assert.ok(allowed.layout.boxes.some(row=>row.text===answer[0].text));
  assert.equal(allowed.layout.boxes.some(row=>row.text==='Private user question'),false);
  for (const label of ['Your chats','Recently opened tabs','Related materials','我的聊天','浏览历史','相关文件']) {
    const nav={...layout,boxes:[...header,box(label,130,250,320,28),...answer.map(row=>({...row,y:row.y+100}))]};
    assert.equal(coalescedConversationMaterial(nav,'Chrome'),undefined,label);
  }
});

test('tab-manager control families and parallel preview columns are excluded before semantic selection, preserving numeric tables',async()=>{
  const {guardedConversationContent,coalescedConversationMaterial}=await import('../src/visible-lesson.ts');
  const header=[box('Gemini Pro',60,140,160,25),box('gemini.google.com/app/example',85,65,400,20)];
  const left=[box('Angular momentum review',110,350,270,28),box('L = 0.050 H',110,470,250,28),box('C = 0.002 F',110,650,250,28)];
  const right=[box('Independent environmental notes',600,350,320,28),box('Salt = 7 parts',600,470,280,28),box('Time = 23 min',600,650,280,28)];
  const layout={width:1000,height:1400,boxes:[...header,...left,...right]};
  assert.equal(coalescedConversationMaterial(layout,'Chrome'),undefined);
  assert.equal(coalescedConversationMaterial(layout,'Chrome',undefined,layout,right.map(row=>row.text)),undefined);
  for (const [search,action] of [['Search tabs','Switch to this tab'],['Tab search','Activate tab'],['搜索标签页','切换到此标签页']]) {
    const overlay={...layout,boxes:[...header,box(search,90,230,300,28),box(action,90,800,300,28),...left,...right]};
    assert.equal(guardedConversationContent(overlay,'Chrome').layout.boxes.length,0);
  }
  const table={...layout,boxes:[...header,box('Degrees of freedom',130,350,260,28),box('Critical value',500,350,260,28),
    box('0.025',150,510,150,28),box('0.050',520,510,150,28),box('2.131',150,580,150,28),box('1.753',520,580,150,28)]};
  assert.ok(guardedConversationContent(table,'Chrome').layout.boxes.some(row=>row.text==='2.131'));
});

test('an assistant-looking line inside an active editable draft cannot reopen its input region',async()=>{
  const {guardedConversationContent}=await import('../src/visible-lesson.ts');
  const layout={width:850,height:1200,boxes:[box('Gemini Pro',60,140,160,25),box('gemini.google.com/app/example',85,65,400,20),
    box('Edit your prompt',110,240,400,28),box('Assistant:',110,350,200,25),
    box('This quoted role is still inside the unsent draft.',110,440,550,28),box('Cancel',110,990,100,22),box('Update',619,990,180,22)]};
  assert.equal(guardedConversationContent(layout,'Chrome').layout.boxes.length,0);
});

test('a merged nonletter back glyph and independently read address remain classification-only with strict host matching',async()=>{
  const {coalescedConversationMaterial}=await import('../src/visible-lesson.ts');
  const statements=[box('Angular momentum remains constant',130,350,420,28),box('Measured rotation parameter definitions',130,500,420,28),box('L = I × ω',150,680,300,28)];
  const raw={width:657,height:1440,boxes:[box('<Gemini Pro',30,180,240,28),
    {...box('-- gemini.google.com/app/example',203,100,451,25),interfaceOnly:true},...statements]};
  const crop=cropFromText(raw,'Chrome');
  assert.equal(crop.lines.some(line=>line.includes('google.com')),false);
  assert.equal(crop.layout.boxes.some(row=>row.interfaceOnly),false);
  assert.ok(coalescedConversationMaterial(crop.layout,'Chrome',undefined,crop.rawLayout));
  const unverified={...raw,boxes:raw.boxes.map(row=>row.interfaceOnly?{...row,text:'ogemini.google.com/app/example'}:row)};
  const bad=cropFromText(unverified,'Chrome');
  assert.equal(coalescedConversationMaterial(bad.layout,'Chrome',undefined,bad.rawLayout),undefined);
});

test('neutral public prose uses the actual prominent heading and independent complete sentences across apps and scripts',async()=>{
  const {croppedPublicProse}=await import('../src/visible-lesson.ts');
  for(const [title,first,second] of [
    ['风速记录的校准','记录之前需要检查仪器的固定位置。','每组测量结束后重新核对参考刻度。'],
    ['Shoreline measurements','The reference marker remains above the highest water line.','A second observer records the distance from the fixed marker.'],
  ]) {
    const rows=[box('An unfamiliar viewer',20,30,190,18),box(title,90,170,420,34),box(first,90,245,440,24),box(second,90,295,460,25)];
    const seen=croppedPublicProse({width:1000,height:700,boxes:rows});
    assert.deepEqual(seen?.visibleLines,[first,second]);assert.equal(seen.topic,title);
    const spaced=rows.map((row,i)=>i>=2?{...row,y:row.y+90}:row);
    assert.deepEqual(croppedPublicProse({width:1000,height:700,boxes:spaced})?.visibleLines,[first,second]);
    const roi={...rows[1],text:title.slice(1),interior:true,parentText:title};
    assert.equal(croppedPublicProse({width:1000,height:700,boxes:[...rows,roi]})?.topic,title);
    assert.equal(croppedPublicProse({width:1000,height:700,boxes:rows.slice(0,3)}),undefined);
    assert.equal(croppedPublicProse({width:1000,height:700,boxes:[...rows.slice(0,3),{...rows[3],text:first}]}),undefined);
    assert.equal(croppedPublicProse({width:1000,height:700,boxes:rows}, {x:900,y:0,width:100,height:700,windowWidth:1000,windowHeight:700}),undefined);
  }
});

test('neutral typography cannot promote prose from a draft, navigation list, competing project cards or private source',async()=>{
  const {croppedPublicProse}=await import('../src/visible-lesson.ts');
  const rows=[box('Coastal sampling guide',90,170,400,34),
    box('The reference marker remains above the highest water line.',90,245,440,24),
    box('A second observer records the distance from the fixed marker.',90,295,460,25)];
  const layout={width:1000,height:700,boxes:rows};
  for(const label of ['Draft','User:','Recent tabs','Conversation history','Send','API key: abcdefghijk']) {
    assert.equal(croppedPublicProse({...layout,boxes:[box(label,30,55,220,18),...rows]}),undefined,label);
  }
  assert.equal(croppedPublicProse({...layout,boxes:[...rows,box('A different project',90,270,250,26)]}),undefined);
  assert.equal(croppedPublicProse(layout,undefined,{...layout,boxes:[...rows,box('Password: hidden-secret',30,55,200,18)]}),undefined);
  const second=rows.map(row=>({...row,x:row.x+500,width:row.width*.8,text:row.text+' Different.'}));
  assert.equal(croppedPublicProse({width:1500,height:700,boxes:[...rows,...second]}),undefined);
});

test('public prose follows a padded reading column across viewport sizes rather than a fixed viewport gutter',async()=>{
  const {croppedPublicProse}=await import('../src/visible-lesson.ts');
  const lines=['A sheltered marker provides the reference for each measurement.',
    'The second observer checks the distance before recording the result.'];
  for(const width of [700,1000,1600]) for(const inset of [24,48]) {
    const rows=[box('Estuary field measurements',inset,170,360,34),
      ...lines.map((text,i)=>box(text,inset,245+i*50,width*.60,24))];
    const layout={width,height:700,boxes:rows};
    assert.deepEqual(croppedPublicProse(layout)?.visibleLines,lines,`${width}/${inset}`);
    assert.equal(croppedPublicProse({...layout,boxes:rows.map(row=>({...row,x:8}))}),undefined,'edge padding is still required');
    assert.equal(croppedPublicProse({...layout,boxes:rows.slice(0,2)}),undefined,'one sentence is insufficient');
    assert.equal(croppedPublicProse(layout,undefined,{...layout,boxes:[box('Draft',24,80,100),...rows]}),undefined);
  }
});

test('collection entries and personal account notices are UI roles, while articles discussing those subjects remain prose',async()=>{
  const {croppedPublicProse,blockedMaterialSurface}=await import('../src/visible-lesson.ts');
  const layout=(title,lines)=>({width:1000,height:700,boxes:[box(title,80,160,400,34),
    ...lines.map((text,i)=>box(text,80,245+i*80,700,24))]});
  const entries=['The survey describes changes in local soil composition.',
    'The maintenance guide compares several sampling instruments.'];
  for(const role of ['Viewing history','Saved articles','Recently opened documents','最近查看的文档']) {
    const ui=layout(role,entries);assert.equal(blockedMaterialSurface(ui),true,role);
    assert.equal(croppedPublicProse(ui),undefined,role);
  }
  for(const [title,lines] of [
    ['Access status',['Your trial expires at the end of the current period.','Renew your subscription to continue using the account.']],
    ['Capacity settings',['Account usage has exceeded the available allowance.','Manage your plan to enable additional storage.']],
    ['Transfer notice',['Several uploads are paused until the connection is restored.','Reconnect the device before resuming the upload.']],
    ['设备连接',['文档备份已经暂停，正在等待重新连接。','请检查设备的连接设置。']],
  ]) {
    assert.equal(blockedMaterialSurface(layout(title,lines)),true,title);
    assert.equal(croppedPublicProse(layout(title,lines)),undefined,title);
  }
  for(const [title,lines] of [
    ['Reading histories in libraries',['Reading histories describe how people choose books over time.',
      'Researchers compare the catalog entries with independent interviews.']],
    ['Storage quota',['A storage quota defines the maximum capacity assigned to a workspace.',
      'The menu displays these limits without changing the stored documents.']],
    ['Network interruptions',['The network can fail when an intermediate router loses power.',
      'The settings panel records the conditions that preceded each interruption.']],
  ]) {
    const article=layout(title,lines);assert.equal(blockedMaterialSurface(article),false,title);
    assert.deepEqual(croppedPublicProse(article)?.visibleLines,lines,title);
  }
});

test('an embedded credential form is private before values are typed; ordinary explanations of the terms stay readable',async()=>{
  const {hasPrivateMaterialText,croppedPublicProse}=await import('../src/visible-lesson.ts');
  for(const labels of [['Username','New password'],['Account password','Backup code'],['账户密码','恢复码'],
    ['Mobile number','Authentication passcode'],['手机号码','动态验证码']]) {
    const boxes=[box('Protected workspace',120,150,350,34),
      ...labels.map((text,i)=>box(text,140,240+i*80,220,24))];
    const raw={width:1000,height:700,boxes};
    assert.equal(hasPrivateMaterialText(raw),true,labels.join('/'));
    assert.equal(cropFromText(raw,'Unfamiliar Reader').privacyBlocked,true);
  }
  const lines=['A password is one factor used to verify a claimed identity.',
    'Recovery codes provide another method when the usual factor is unavailable.'];
  const article={width:1000,height:700,boxes:[box('Authentication concepts',80,170,400,34),
    ...lines.map((text,i)=>box(text,80,245+i*55,700,24))]};
  assert.equal(hasPrivateMaterialText(article),false);
  assert.deepEqual(croppedPublicProse(article)?.visibleLines,lines);
  assert.equal(hasPrivateMaterialText({...article,boxes:[box('Password',140,240,200,24)]}),false,'a lone term is not a form');
  const fields=[box('Email address',120,260,200,24),box('Security code',500,260,220,24)];
  const grid={width:1000,height:700,boxes:[box('Confirm your identity',120,160,350,34),...fields,box('Verify',600,370,100,24)]};
  assert.equal(hasPrivateMaterialText(grid),true,'an identity action plus adjacent fields and submit control confirms a grid form');
  assert.equal(hasPrivateMaterialText({...grid,boxes:fields}),false,'two terms in separate columns alone do not prove an input form');
});


test('local topic phrases cannot invent a name, turn part of a word into an outcome, or replace source sentences',async()=>{
  const {supportedConversationTopic}=await import('../src/visible-lesson.ts');
  const lines=['Present observations compare coastal winds with harbor pressure.',
    'The harbor pressure changes before the next coastal storm.'];
  const proposal={parts:[{text:'harbor pressure',row:1},{text:'harbor pressure',row:2}],evidence:[1,2]};
  assert.equal(supportedConversationTopic(proposal,lines),'harbor pressure');
  for (const candidate of [
    {...proposal,evidence:[1]}, {...proposal,evidence:[1,1]}, {...proposal,evidence:[1,3]},
    {...proposal,parts:[{text:'sent',row:1}]}, {...proposal,parts:[{text:'Invented Project',row:1}]},
    {...proposal,parts:[{text:lines[0],row:1}]}, {...proposal,parts:[{text:'coastal winds',row:2}]}
  ]) assert.equal(supportedConversationTopic(candidate,lines),undefined,JSON.stringify(candidate));
  assert.equal(supportedConversationTopic({parts:[{text:'Rotor period and angular speed',row:1}],evidence:[1,2]},
    ['Rotor period and angular speed','Measured rotation length']),undefined);
  const chinese=['量子点荧光随环境温度的改变而变化。','量子点荧光可通过多个光谱通道独立测量。'];
  assert.equal(supportedConversationTopic({parts:[{text:'量子点荧光',row:1},{text:'量子点荧光',row:2}],evidence:[1,2]},chinese),'量子点荧光');
  const cut=['认文档中的位置，但没有完整的原始标题。','取正文仍可能在另一处被丢弃。','到区域仍看不到完整的可核对内容。'];
  assert.equal(supportedConversationTopic({parts:[{text:'文档中的位置',row:1},{text:'可核对内容',row:3}],evidence:[1,3]},cut),undefined);
});


test('weak conversation contributors are full independently quotable main-pane sentences, never titles or cut edges',async()=>{
  const {weakConversationSentences}=await import('../src/visible-lesson.ts');
  const text='The harbor pressure changes before the next coastal storm.';
  const layout={width:900,height:650,boxes:[box(text,280,220,530,18)]};
  assert.deepEqual(weakConversationSentences(layout,'Gemini'),[text]);
  for (const row of [box('Harbor pressure',280,220,300,24),box(text,5,220,530,18),
    {...box(text,280,220,530,18),interior:true},box(text,280,520,530,18),box(text.replace(/\.$/u,''),280,220,530,18)])
    assert.equal(weakConversationSentences({...layout,boxes:[row]},'Gemini'),undefined);
  assert.equal(weakConversationSentences({...layout,boxes:[box('Draft',280,150,200),...layout.boxes]},'Gemini'),undefined);
  assert.equal(weakConversationSentences(layout,'Notes'),undefined);
});

test('visit accumulator bounds time and evidence, rejects duplicate frames and requires a recurring concrete subject in every row',async()=>{
  const {createConversationAccumulator,mutuallySupportedTopic}=await import('../src/conversation-accumulator.ts');
  let clock=Date.now();const cache=createConversationAccumulator(()=>clock);
  const visit='12a3b456-1234-4567-89ab-123456789abc';
  const at=()=>new Date(clock).toISOString();
  const first='The harbor pressure changes before the next coastal storm.';
  const second='The harbor pressure rises as a storm moves toward the shore.';
  assert.equal(cache.enter(visit,'Gemini','page',undefined),true);
  assert.equal(cache.append('pixels-A',at(),[first]),undefined);
  clock+=1000;assert.equal(cache.append('pixels-A',at(),[second]),undefined);
  assert.equal(cache.append('pixels-B',at(),[first]),undefined);
  clock+=100;assert.equal(cache.append('pixels-B',at(),[second]),undefined); // OCR drift on already seen pixels is no new frame.
  const pair=cache.append('pixels-C',at(),[second]);assert.equal(pair.frames.length,2);
  const named={sameSubject:true,parts:[{text:'harbor pressure',row:1}],evidence:[1,2]};
  assert.equal(mutuallySupportedTopic(named,pair.excerpts),true);
  assert.equal(mutuallySupportedTopic({...named,sameSubject:false},pair.excerpts),false);
  assert.equal(mutuallySupportedTopic(named,[pair.excerpts[0],{...pair.excerpts[1],text:'Coral colonies shelter small fish near the reef.'}]),false);
  assert.equal(mutuallySupportedTopic({...named,parts:[{text:'results',row:1}]},pair.excerpts.map(row=>({...row,text:'The results describe another unrelated observation.'}))),false);
  cache.consume();clock+=1000;assert.equal(cache.append('pixels-C',at(),[second]),undefined);
  cache.enter('23b4c567-1234-4567-89ab-123456789abc','Gemini','page',undefined);
  assert.equal(cache.append('pixels-D',at(),[second]),undefined);
  clock+=91_000;cache.enter('23b4c567-1234-4567-89ab-123456789abc','Gemini','page',undefined);
  assert.equal(cache.append('pixels-E',at(),[first]),undefined);
  cache.clear();cache.enter(visit,'Gemini','page',undefined);
  assert.equal(cache.append('pixels-F',at(),[second]),undefined);
});


test('a long active visit retains at most three recent frames and four independent excerpts',async()=>{
  const {createConversationAccumulator}=await import('../src/conversation-accumulator.ts');
  let clock=Date.now();const cache=createConversationAccumulator(()=>clock),visit='12a3b456-1234-4567-89ab-123456789abc';
  cache.enter(visit,'Gemini','page',undefined);
  for(let index=0;index<100;index++) {
    clock+=100;const packet=cache.append('different-pixels-'+index,new Date(clock).toISOString(),
      ['The harbor pressure reading was independently recorded at station '+index+'.']);
    if(packet){assert.ok(packet.frames.length<=3);assert.ok(packet.excerpts.length<=4);}
  }
});

test('a unique repeated subject can be labeled offline, while unrelated words and competing subjects remain fragments',async()=>{
  const {recurringConversationTopic,supportedConversationTopic}=await import('../src/visible-lesson.ts');
  const text=['彗尾偏振度反映光散射方向之间的差异。','彗尾偏振度可以通过多个测量角度分别估计。','不同角度的读数需要在同一时刻记录。'];
  assert.equal(recurringConversationTopic(text),'彗尾偏振度');
  assert.equal(supportedConversationTopic({parts:[{text:'彗尾偏振度',row:1},{text:'彗尾偏振度',row:2}],evidence:[1,2]},text),'彗尾偏振度');
  assert.equal(recurringConversationTopic(['截正文缺少完整开始。','取当前位置没有原文标题。','到区域仍不可核对。']),undefined);
  assert.equal(recurringConversationTopic(['The results describe coastal winds.','The results compare harbor pressure.']),undefined);
  assert.equal(recurringConversationTopic(['Coastal winds alter harbor pressure during the storm.','Harbor pressure follows the coastal winds near the shore.']),undefined);
});


test('a larger first sentence is still body evidence, not a visible source heading or a speaker label',async()=>{
  const {croppedChatReply,coalescedConversationMaterial}=await import('../src/visible-lesson.ts');
  const lines=['Sediment flux changes as the river flow increases.',
    'Sediment flux can be measured at the same station each day.',
    'Sediment flux remains sensitive to the amount of recent rainfall.'];
  const layout={width:900,height:650,boxes:[box('Assistant:',280,80,140,18),
    ...lines.map((text,index)=>box(text,280,155+index*55,530,index===0?28:18))]};
  assert.equal(croppedChatReply(layout),undefined);
  const body=coalescedConversationMaterial(layout,'ChatGPT');
  assert.equal(body.topicFromBody,true);assert.deepEqual(body.visibleLines,lines);
});


test('inactive accumulated prose expires without a next frame and its timer cannot keep a process alive',async()=>{
  const {createConversationAccumulator}=await import('../src/conversation-accumulator.ts');
  const {setTimeout:wait}=await import('node:timers/promises');
  const {spawn}=await import('node:child_process');
  const cache=createConversationAccumulator(Date.now,15),visit='12a3b456-1234-4567-89ab-123456789abc';
  cache.enter(visit,'Gemini','page',undefined);
  cache.append('before-stop',new Date().toISOString(),['The harbor pressure changes before a coastal storm.']);
  await wait(30);
  // append does not call enter: only the scheduled callback could have cleared
  // the identity and original prose during an idle/locked interval.
  assert.equal(cache.append('after-stop',new Date().toISOString(),['The harbor pressure rises during the storm.']),undefined);
  const moduleURL=new URL('../src/conversation-accumulator.ts',import.meta.url).href;
  const source=`import {createConversationAccumulator} from ${JSON.stringify(moduleURL)};
    const c=createConversationAccumulator();c.enter('${visit}','Gemini','page',undefined);
    c.append('pixels',new Date().toISOString(),['The harbor pressure changes before a coastal storm.']);`;
  const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','ignore','pipe']});
  let error='';child.stderr.on('data',chunk=>{error+=chunk});
  const timer=setTimeout(()=>child.kill(),1500);
  const code=await new Promise(resolve=>child.once('close',resolve));clearTimeout(timer);
  assert.equal(code,0,error || 'a referenced expiry timer kept the child alive');
});

test('a screen-only object cue is literal, bounded and weaker than a recurring subject',async()=>{
  const {supportedScreenObject,supportedConversationTopic}=await import('../src/visible-lesson.ts');
  const cases=[
    {lines:['The waxy leaf cuticle reduces water loss during dry conditions.','Guard cells close when the air becomes too dry.'],text:'waxy leaf cuticle',row:1},
    {lines:['留白区域让展览入口的指示更容易辨认。','相邻色块之间采用柔和的明度过渡。'],text:'相邻色块',row:2},
    {lines:['The methods section compares sparse attention across long sequences.','Token pruning reduces the number of retained embeddings.'],text:'sparse attention',row:1},
    {lines:['铜箔厚度随轧制压力改变。','退火阶段需要控制气氛组成。'],text:'铜箔厚度',row:1}
  ];
  for (const {lines,text,row} of cases) {
    const cue={text,row,use:'subject-matter'};
    assert.equal(supportedScreenObject(cue,lines),text);
    assert.equal(supportedConversationTopic({parts:[{text,row}],evidence:[1,2]},lines),undefined,'one-screen object does not establish a recurring subject');
    for(const bad of [{...cue,text:'Invented document'}, {...cue,row:0}, {...cue,use:'example-name'}, {...cue,use:'meta-or-interface'}, {...cue,text:lines[row-1]}])
      assert.equal(supportedScreenObject(bad,lines),undefined);
  }
  assert.equal(supportedScreenObject({text:'sparse attent',row:1,use:'subject-matter'},cases[2].lines),undefined);
  assert.equal(supportedScreenObject({text:'Copper sheet',row:1,use:'subject-matter'},['Copper sheet as a placeholder illustrates a font choice.']),undefined);
  assert.equal(supportedScreenObject({text:'文档中的位置',row:1,use:'subject-matter'},['认文档中的位置，但没有完整的原始标题。']),undefined);
});

test('a trusted conversation column keeps readable math beside its prose without reconstructing notation',async()=>{
  const {croppedConversationMathMaterial}=await import('../src/visible-lesson.ts');
  const crop={x:220,y:90,width:1100,height:680,windowWidth:1560,windowHeight:900};
  const lines=['The diagram introduces two independent displacement vectors.',
    'The first construction uses a fixed origin and a rotated axis.',
    'The following relation compares the horizontal components.',
    'The corresponding squared length is shown separately.',
    'a² + b² = c²','E[X−Y]'];
  const layout={width:1100,height:680,boxes:lines.map((text,i)=>box(text,312,120+i*48,i<4?650:240,22))};
  const material=croppedConversationMathMaterial(layout,'Gemini',crop);
  assert.ok(material);assert.ok(material.visibleLines.includes(lines[4]));assert.ok(material.visibleLines.includes(lines[5]));
  assert.equal(material.visibleLines.length,4);assert.equal(material.screenCue,lines[4]);assert.equal(material.topicFromBody,true);
  assert.deepEqual(croppedConversationMathMaterial({...layout,boxes:layout.boxes.slice(-2)},'Gemini',crop),undefined,'symbols without prose are not a material');
  assert.equal(croppedConversationMathMaterial(layout,'Gemini'),undefined,'unmarked geometry cannot prove the displayed answer pane');
  assert.equal(croppedConversationMathMaterial({...layout,boxes:layout.boxes.map(b=>({...b,x:20}))},'Gemini',crop),undefined,'a sidebar is not borrowed');
  assert.equal(croppedConversationMathMaterial(layout,'Visual Studio Code',crop),undefined,'an editor is not a conversation');
  for(const marker of ['输入消息','Draft message','You said:']) {
    assert.equal(croppedConversationMathMaterial({...layout,boxes:[box(marker,312,80,450,22),...layout.boxes]},'Gemini',crop),undefined,marker);
  }
  assert.equal(croppedConversationMathMaterial({...layout,boxes:[box('Copy code',312,270,150,22),...layout.boxes]},'Gemini',crop),undefined,'code assignments are not mathematical evidence');
  for(const expression of ['=','x =','E[X−Y','a² + b² =']) {
    assert.equal(croppedConversationMathMaterial({...layout,boxes:[...layout.boxes.slice(0,4),box(expression,312,360,240,22)]},'Gemini',crop),undefined,expression);
  }
});

test('specific short object names use their source context, while generic spatial words remain unlabelled',async()=>{
  const {supportedScreenObject}=await import('../src/visible-lesson.ts');
  for(const [text,line] of [['折射率','折射率随入射光的波长发生变化。'],['叶绿素','叶绿素吸收的光谱与分子结构有关。'],['镁','镁在潮湿空气中的表面反应比较缓慢。'],['熵','熵表示系统微观状态的不确定程度。']])
    assert.equal(supportedScreenObject({text,row:1,use:'subject-matter'},[line]),text);
  assert.equal(supportedScreenObject({text:'区域',row:1,use:'subject-matter'},['到区域仍看不到完整的可核对内容。']),undefined);
});

test('wrapped main-pane prose is retained as separate weak rows without requiring three OCR boxes or sentence stops',async()=>{
  const {visibleConversationParagraph}=await import('../src/visible-lesson.ts');
  const crop={x:220,y:90,width:1100,height:680,windowWidth:1560,windowHeight:900};
  const texts=['深海沉积物中的微生物群落受到氧浓度和温度的共同影响，',
    '研究人员在相同取样深度比较不同海域中群落组成的变化，'];
  const layout={width:1100,height:680,boxes:texts.map((text,i)=>box(text,312,220+i*36,650,24))};
  assert.deepEqual(visibleConversationParagraph(layout,'Gemini',crop),texts);
  assert.equal(visibleConversationParagraph(layout,'Gemini'),undefined);
  assert.equal(visibleConversationParagraph({...layout,boxes:layout.boxes.map(b=>({...b,x:20}))},'Gemini',crop),undefined);
  assert.equal(visibleConversationParagraph({...layout,boxes:layout.boxes.map(b=>({...b,interior:true}))},'Gemini',crop),undefined);
  assert.equal(visibleConversationParagraph({...layout,boxes:[layout.boxes[0],{...layout.boxes[1],y:400}]},'Gemini',crop),undefined);
  assert.equal(visibleConversationParagraph({...layout,boxes:[layout.boxes[0],{...layout.boxes[1],x:750,width:300}]},'Gemini',crop),undefined);
  for(const label of ['输入消息','Draft message','You said:'])
    assert.equal(visibleConversationParagraph({...layout,boxes:[box(label,312,180,300,24),...layout.boxes]},'Gemini',crop),undefined);
});

const desktopCrop={x:200,y:80,width:1000,height:700,windowWidth:1500,windowHeight:1000};
const desktopLines=['地表土壤在连续的降雨期间逐渐吸收水分。','较大的土壤颗粒之间保留了一些可以流动的空气。'];
const desktopLayout=()=>({width:1000,height:700,boxes:[box('Field observations',260,145,400,32),
  ...desktopLines.map((text,i)=>box(text,260,210+i*32,610,22))]});

test('visible desktop admits central whole source sentences without application or document identity',async()=>{
  const {visibleDesktopMaterial}=await import('../src/visible-lesson.ts');const layout=desktopLayout(),before=JSON.stringify(layout);
  assert.deepEqual(visibleDesktopMaterial(layout,desktopCrop,structuredClone(layout)),desktopLines);
  assert.equal(JSON.stringify(layout),before);
  const english={...layout,boxes:[layout.boxes[0],box('The estuary sediment settles as the current slows near the shoreline.',260,210,610,22),
    box('The marsh plants trap fine particles beneath the exposed roots.',260,242,610,22)]};
  assert.deepEqual(visibleDesktopMaterial(english,desktopCrop,structuredClone(english)),english.boxes.slice(1).map(b=>b.text));
});

test('desktop source rejects absent/side-strip geometry, incomplete lines and disagreeing OCR',async()=>{
  const {visibleDesktopMaterial}=await import('../src/visible-lesson.ts');const layout=desktopLayout();
  assert.equal(visibleDesktopMaterial(layout,undefined,layout),undefined);
  assert.equal(visibleDesktopMaterial(layout,{...desktopCrop,x:-1},layout),undefined);
  assert.equal(visibleDesktopMaterial(layout,{...desktopCrop,windowWidth:4000},layout),undefined);
  assert.equal(visibleDesktopMaterial(layout,desktopCrop),undefined);
  for(const change of [b=>({...b,text:b.text.slice(0,-1)}),b=>({...b,x:b.x+80}),b=>({...b,width:b.width-100}),b=>({...b,interior:true})]) {
    const raw={...layout,boxes:layout.boxes.map((b,i)=>i===1?change(b):b)};
    assert.equal(visibleDesktopMaterial(layout,desktopCrop,raw),undefined);
  }
  const clipped={...layout,boxes:layout.boxes.map((b,i)=>i===1?{...b,x:1}:b)};
  assert.equal(visibleDesktopMaterial(clipped,desktopCrop,clipped),undefined);
  assert.equal(visibleDesktopMaterial({...layout,boxes:layout.boxes.slice(0,2)},desktopCrop,layout),undefined);
});

test('desktop privacy and visible input/history/button roles veto the crop even outside the chosen text',async()=>{
  const {visibleDesktopMaterial}=await import('../src/visible-lesson.ts');const layout=desktopLayout();
  for(const marker of ['someone@example.com','API key: secret987654','Draft','Message input','You said:','History','Cancel','受保护内容','Screen locked']) {
    const raw={...layout,boxes:[...layout.boxes,{...box(marker,1,35,180,16),interfaceOnly:true}]};
    assert.equal(visibleDesktopMaterial(layout,desktopCrop,raw),undefined,marker);
  }
  const credential={...layout,boxes:[...layout.boxes,box('Username',40,150,140),box('Password',40,205,140)]};
  assert.equal(visibleDesktopMaterial(layout,desktopCrop,credential),undefined);
});

test('desktop source keeps four original paragraph rows distinct and rejects competing material columns',async()=>{
  const {visibleDesktopMaterial}=await import('../src/visible-lesson.ts');
  const lines=[...desktopLines,'The river returned to its banks after the storm had passed.','The field team measured the water level before the next rainfall.'];
  const layout={width:1000,height:700,boxes:lines.map((text,i)=>box(text,260,210+i*32,610,22))};
  assert.deepEqual(visibleDesktopMaterial(layout,desktopCrop,structuredClone(layout)),lines);
  const two={...desktopLayout(),boxes:[...desktopLayout().boxes,...desktopLayout().boxes.map(b=>({...b,x:b.x+340,width:260}))]};
  assert.equal(visibleDesktopMaterial(two,desktopCrop,structuredClone(two)),undefined);
});
