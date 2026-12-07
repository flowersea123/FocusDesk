import test from 'node:test';
import assert from 'node:assert/strict';
import {recentExcerptSubjects} from '../day-activity.ts';
const at=minute=>new Date(Date.parse('2026-12-06T08:00:00Z')+minute*60000).toISOString();
const range={from:Date.parse(at(0)),to:Date.parse(at(60))};
const row=(id,minute,source,lines,label)=>({id,at:at(minute),source,description:'画面摘录',excerptLines:lines,...(label?{excerptLabel:label}:{})});
const stories=rows=>({unknownCount:0,goals:rows.map(r=>({id:r.id,title:'画面摘录',progress:'',evidenceKind:'screen-text',segments:[{from:r.at,to:r.at,evidence:[r]}]}))});

test('literal source nouns replace opening chatter without a domain word list',()=>{
  const math=row('o:math',25,'Tutor',['从二项分布（总成功次数X）','对p1分别求期望和方差','下一章继续。']);
  const result=recentExcerptSubjects(stories([math]),range);
  assert.deepEqual(result,[{title:'二项分布 / 期望和方差',evidenceIds:['o:math']}]);
  const plants=row('o:plants',30,'Reader',['盐沼植被在岸线附近减缓波浪。','盐沼植被根系固定表层泥沙。'],'本屏可见 · 盐沼植被');
  assert.match(recentExcerptSubjects(stories([plants]),range)[0].title,/盐沼植被/);
  const english=row('o:english',40,'Reader',['Hydraulic fracturing changes the connected pore channels.','Pore pressure determines fluid movement through the rock.'],'本屏可见 · Hydraulic fracturing / Pore pressure');
  const named=recentExcerptSubjects(stories([english]),range)[0];
  assert.equal(named.title,'Hydraulic fracturing / Pore pressure');
  assert.deepEqual(named.evidenceIds,['o:english']);
});

test('assistant promises and a recap of another app cannot become a material sighting',()=>{
  const recap=row('o:recap',55,'ChatGPT',['你在Gemini看样本比例，刚才在核对二项分布。','我会把盐沼植被的那段记录整理好。']);
  const chatter=row('o:chatter',56,'Tutor',['好的，接下来继续。','一句话总结（彻底焊死）。','我们下一章再说。','旧授权仍然可用。']);
  assert.deepEqual(recentExcerptSubjects(stories([recap,chatter]),range,[{title:'样本比例',evidenceIds:[recap.id]}]),[]);
});

test('a recap and its wrapped continuation stay together in the literal and model-assisted home view',()=>{
  const continuation=row('o:recap-lines',31,'ChatGPT',['刚才的回顾确认，您在另一个窗口读这些材料。','山地积雪的变化与融水径流的季节分布有关。']);
  const reading=row('o:observed',33,'Reader',['山地积雪在冬季累积，在夏季补给河流。','山地积雪的融化时间影响下游的用水安排。']);
  const inferred=[{title:'山地积雪',evidenceIds:[continuation.id]}];
  assert.deepEqual(recentExcerptSubjects(stories([continuation]),range,inferred),[]);
  const subjects=recentExcerptSubjects(stories([continuation,reading]),range,inferred);
  assert.ok(subjects.some(s=>s.evidenceIds.includes(reading.id)));
  assert.ok(subjects.every(s=>!s.evidenceIds.includes(continuation.id)));
});

test('model subjects retain complete frame keys and cannot cite unknown, stale, private or future evidence',()=>{
  const frame=row('o:frame@2026-12-06T08:15:00.000Z',15,'Reader',['盐沼植被在岸线附近减缓波浪。','盐沼植被根系固定表层泥沙。']);
  const stale=row('o:old',-1,'Reader',frame.excerptLines),future=row('o:future',61,'Reader',frame.excerptLines);
  const input=stories([frame,stale,future]);
  const selected=recentExcerptSubjects(input,range,[{title:'盐沼植被与岸线泥沙',evidenceIds:[frame.id]}]);
  assert.deepEqual(selected,[{title:'盐沼植被与岸线泥沙',evidenceIds:[frame.id]}]);
  for(const evidenceIds of [[frame.id,'missing'],['o:frame'],[stale.id],[future.id]])
    assert.ok(recentExcerptSubjects(input,range,[{title:'错误模型题名',evidenceIds}]).every(s=>s.title!=='错误模型题名'));
  for(const title of ['someone@example.com','已经完成盐沼植被阅读','Current status','下一章'])
    assert.ok(recentExcerptSubjects(input,range,[{title,evidenceIds:[frame.id]}]).every(s=>s.title!==title));
});

test('selection diversifies qualified objects without merging another source by shared words',()=>{
  const plants=row('o:plants',40,'Reader',['盐沼植被在岸线附近减缓波浪。','盐沼植被根系固定表层泥沙。']);
  const code=row('o:code',50,'Editor',['CaptureBridge connects the native foreground reader.','CaptureBridge validates the incoming window identifier.'],'本屏可见 · CaptureBridge');
  const repeat=row('o:repeat',55,'Tutor',plants.excerptLines);
  const result=recentExcerptSubjects(stories([plants,code,repeat]),range,[
    {title:'盐沼植被与岸线泥沙',evidenceIds:[plants.id]},{title:'盐沼植被与岸线泥沙',evidenceIds:[repeat.id]},
    {title:'CaptureBridge',evidenceIds:[code.id]},
  ]);
  assert.equal(result.length,2);assert.equal(result.filter(s=>s.title==='盐沼植被与岸线泥沙').length,1);
  assert.deepEqual(result.find(s=>s.title==='盐沼植被与岸线泥沙').evidenceIds,[repeat.id]);
  assert.ok(result.some(s=>s.title==='CaptureBridge'));
  assert.deepEqual(recentExcerptSubjects({goals:[],unknownCount:1},range),[]);
});

test('a named component and its setting can share one visible sentence, while tool execution logs stay in details',async()=>{
  const {selectExcerptSubjects}=await import('../day-activity.ts');
  const setting=row('o:setting',30,'Assistant',['Device Bridge 这一条旧权限仍在设置面板中。','允许替换这条权限，但还没有开始操作。']);
  assert.deepEqual(selectExcerptSubjects([setting]),[{title:'Device Bridge / 旧权限',evidenceIds:[setting.id]}]);
  const tools=row('o:tools',40,'Assistant',['Device Bridge and Settings Panel are visible.','集成编辑了多个文件读取文件运行了命令。'],'本屏可见 · Device Bridge');
  assert.deepEqual(selectExcerptSubjects([tools],[{title:'Device Bridge',evidenceIds:[tools.id]}]),[]);
  for(const bad of [{...setting,id:''},{...setting,at:'invalid'},{...setting,origin:'ai-session'},
    {...setting,excerptLines:['The secret is someone@example.com.']},{...setting,excerptLines:undefined}])
    assert.deepEqual(selectExcerptSubjects([bad]),[]);
  const sentence=row('o:sentence',50,'Tutor',['设两组独立样本中分别记录结果。','停留时间显著高于旧版界面。']);
  for(const subject of selectExcerptSubjects([sentence]))assert.doesNotMatch(subject.title,/^设|显著高于|[的中]$/u);
});

test('a newly observed qualified material updates the recent preview without erasing an earlier accepted subject',()=>{
  const earlier=row('o:earlier',10,'Tutor',['Hydraulic fracturing changes the connected pore channels.','Pore pressure determines fluid movement through the rock.'],'本屏可见 · Hydraulic fracturing / Pore pressure');
  const latest=row('o:latest',59,'Tutor',['日均学习时长是否显著高于旧版。','抽样分布依据与期望、方差推导。']);
  const software=row('o:software',40,'Assistant',['Device Bridge 这一条旧权限仍在设置面板中。','允许替换这条权限，但还没有开始操作。']);
  const result=recentExcerptSubjects(stories([earlier,latest,software]),range,[{title:'Hydraulic fracturing / Pore pressure',evidenceIds:[earlier.id]}]);
  assert.equal(result[0].evidenceIds[0],latest.id);assert.match(result[0].title,/日均学习时长/);
  assert.ok(result.some(subject=>subject.evidenceIds.includes(software.id)));
  assert.ok(result.some(subject=>subject.evidenceIds.includes(earlier.id)));
});

test('a short object may recover its literal full noun from the same cited complete sentence, without joining crop fragments',()=>{
  const input=row('o:cropped',50,'Tutor',['1. 题目并未说明单名用户的学习时长服从','的日均学习时长是否显著高于旧版。','【标准解答】','（1）抽样分布依据与期望、方差推导']);
  const result=recentExcerptSubjects(stories([input]),range,[{title:'学习时长',evidenceIds:[input.id]}]);
  assert.deepEqual(result,[{title:'日均学习时长',evidenceIds:[input.id]}]);
  assert.ok(input.excerptLines.includes('的日均学习时长是否显著高于旧版。'));
});


test('a noun qualifier from one frame cannot rename other cited frames with a different qualifier',()=>{
  const daily=row('o:daily',40,'Tutor',['日均学习时长是否高于旧版。','学习时长服从什么分布？']);
  const weekly=row('o:weekly',50,'Tutor',['每周学习时长如何变化。','学习时长还没有测定。']);
  const result=recentExcerptSubjects(stories([daily,weekly]),range,[{title:'学习时长',evidenceIds:[daily.id,weekly.id]}]);
  assert.deepEqual(result,[{title:'学习时长',evidenceIds:[daily.id,weekly.id]}]);
});
