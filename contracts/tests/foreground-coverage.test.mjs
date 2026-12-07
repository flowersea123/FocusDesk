import test from 'node:test';
import assert from 'node:assert/strict';
import {dayForegroundCoverage,clipForegroundCoverage,unionActivityIntervals,subtractActivityIntervals} from '../day-activity.ts';
const at=minute=>new Date(Date.parse('2026-12-06T01:00:00Z')+minute*60000).toISOString();
const span=(appName,from,to)=>({appName,from:at(from),to:at(to),seconds:(to-from)*60});
const review=fields=>({date:'2026-12-06',timezone:'UTC',appSessions:[],observations:[],...fields});

test('ported interval union/difference preserve real holes, invalid inputs and overlapping coverage',()=>{
  assert.deepEqual(unionActivityIntervals([{from:20,to:30},{from:0,to:10},{from:10,to:15},{from:NaN,to:3},{from:4,to:2}]),[{from:0,to:15},{from:20,to:30}]);
  assert.deepEqual(subtractActivityIntervals([{from:0,to:100}],[{from:30,to:50},{from:10,to:20},{from:15,to:18}]),[{from:0,to:10},{from:20,to:30},{from:50,to:100}]);
});
test('one witnessed hour with no body remains one app period and useful title sightings stay weak',()=>{
  const rows=[{id:'caption',at:at(12),source:'automatic',appName:'Gemini',detailSource:'window-title',pageTitle:'Estuary sampling protocol'},
    {id:'other',at:at(13),source:'automatic',appName:'Other',detailSource:'window-title',pageTitle:'Unrelated title'},
    {id:'private',at:at(14),source:'automatic',appName:'Gemini',detailSource:'window-title',pageTitle:'someone@example.com'},
    {id:'generic',at:at(15),source:'automatic',appName:'Gemini',detailSource:'window-title',pageTitle:'Gemini'}];
  const result=dayForegroundCoverage(review({appSessions:[span('Gemini',0,20),span('Gemini',20,60),span('Gemini',10,30)],observations:rows}));
  assert.equal(result.foregroundSeconds,3600);assert.equal(result.periods.length,1);assert.equal(result.from,at(0));assert.equal(result.to,at(60));
  assert.equal(result.periods[0].kind,'foreground');assert.deepEqual(result.periods[0].bodyEvidence,[]);
  assert.deepEqual(result.periods[0].titles,[{id:'caption',at:at(12),title:'Estuary sampling protocol'}]);
  assert.doesNotMatch(JSON.stringify(result),/topic|task|someone@example|Unrelated/);
});
test('lock, a conflicting app, a genuine hole and a return visit cannot be bridged or attributed',()=>{
  const result=dayForegroundCoverage(review({appSessions:[span('Gemini',0,60),span('Editor',25,30),span('Gemini',80,90)],
    captureGaps:[{from:at(10),to:at(15),seconds:300,reason:'screen-locked'}]}));
  assert.equal(result.from,at(0));assert.equal(result.to,at(90));
  assert.deepEqual(result.periods.map(row=>[row.kind,row.from,row.to,row.reason]),[
    ['foreground',at(0),at(10),undefined],['capture-gap',at(10),at(15),'screen-locked'],
    ['foreground',at(15),at(25),undefined],['unobserved',at(25),at(30),'conflicting-apps'],
    ['foreground',at(30),at(60),undefined],['unobserved',at(60),at(80),undefined],['foreground',at(80),at(90),undefined]]);
  assert.equal(result.foregroundSeconds,3600); // 50 + 10 witnessed Gemini minutes.
});
test('content remains a source instant and last-hour clipping never carries an older title or body forward',()=>{
  const row={id:'body',at:at(10),source:'automatic',appName:'Gemini',activityEvidence:{kind:'reading',readingSource:'visible-content',titleSource:'fragment-label',
    title:'可见答复片段',visibleLines:['The estuary sediment settles as the current slows.']}};
  const result=dayForegroundCoverage(review({appSessions:[span('Gemini',0,120)],observations:[row]}));
  assert.deepEqual(result.periods[0].bodyEvidence,[{id:'body',at:at(10)}]);
  const recent=clipForegroundCoverage(result,{from:Date.parse(at(60)),to:Date.parse(at(120))});
  assert.equal(recent.foregroundSeconds,3600);assert.deepEqual(recent.periods[0].bodyEvidence,[]);
  assert.equal(clipForegroundCoverage(result,{from:Date.parse(at(130)),to:Date.parse(at(140))}),undefined);
});
test('coverage clips to the selected day, never fills to midnight and does not modify source records',()=>{
  const input=review({appSessions:[span('Gemini',-90,-30),span('Gemini',60,65)]}),before=JSON.stringify(input);
  const result=dayForegroundCoverage(input);
  assert.equal(result.from,'2026-12-06T00:00:00.000Z');assert.equal(result.to,at(65));assert.equal(JSON.stringify(input),before);
  assert.equal(dayForegroundCoverage(review({observations:[{id:'point',at:at(30),source:'automatic',appName:'Gemini'}]})),undefined);
});

test('switch-time evidence belongs to one half-open span, with ordered and unordered inputs equivalent',()=>{
  const body=(id,appName,minute)=>({id,appName,at:at(minute),source:'automatic',activityEvidence:{kind:'reading',readingSource:'visible-content',titleSource:'fragment-label',
    title:'画面摘录',visibleLines:['The estuary sediment settles as the current slows.']}});
  const sessions=[span('Gemini',0,10),span('Editor',10,20),span('Gemini',20,30)];
  const observations=[body('prior','Gemini',9),body('old-at-switch','Gemini',10),body('new-at-switch','Editor',10),body('return','Gemini',20)];
  const result=dayForegroundCoverage(review({appSessions:sessions,observations}));
  assert.deepEqual(result,dayForegroundCoverage(review({appSessions:[...sessions].reverse(),observations:[...observations].reverse()})));
  assert.deepEqual(result.periods.map(p=>p.bodyEvidence.map(e=>e.id)),[['prior'],['new-at-switch'],['return']]);
  assert.deepEqual(clipForegroundCoverage(result,{from:Date.parse(at(0)),to:Date.parse(at(20))}).periods.flatMap(p=>p.bodyEvidence).map(p=>p.id),['prior','new-at-switch']);
});

test('a long day attaches many unsorted source points without rescanning every observation per period',t=>{
  const sessions=Array.from({length:1200},(_,i)=>span(i%2?'Editor':'Gemini',i/3,(i+1)/3));
  const observations=Array.from({length:9600},(_,i)=>({id:'point-'+i,at:at(i/24),source:'automatic',appName:Math.floor(i/8)%2?'Editor':'Gemini',
    detailSource:'window-title',pageTitle:'Estuary sampling protocol'}));
  let visits=0;
  const counted=rows=>new Proxy(rows,{get(target,key,receiver){
    if(key===Symbol.iterator)return function*(){for(const row of target){visits++;yield row;}};
    return Reflect.get(target,key,receiver);
  }});
  const started=performance.now(),ordered=dayForegroundCoverage(review({appSessions:sessions,observations:counted(observations)}));
  const shuffled=dayForegroundCoverage(review({appSessions:[...sessions].reverse(),observations:counted([...observations].reverse())}));
  const elapsed=performance.now()-started;
  assert.deepEqual(shuffled,ordered);assert.equal(ordered.periods.length,1200);
  assert.equal(ordered.periods.reduce((n,p)=>n+p.titles.length,0),9600);
  assert.equal(visits,19200,'each long-day projection must traverse the source evidence only once');
  t.diagnostic(JSON.stringify({periods:1200,sourcePoints:9600,twoProjectionsMs:Math.round(elapsed)}));
});

test('display-only duplicate excerpts preserve novel later text, source clocks and measured interruptions',async()=>{
  const {dayScreenExcerptReading}=await import('../day-activity.ts');
  const lines=['Sediment layers were measured beside the river.','Field transects were marked along the estuary.'];
  const other=['Later measurements tracked the shoreline after rainfall.','The final samples were stored beneath the field shelter.'];
  const row=(id,minute,excerptLines,extra={})=>({id,at:at(minute),source:'Gemini',description:'原文',excerptLines,excerptRepeatKey:'eligible-source',...extra});
  const a=row('a',1,lines),b=row('b',2,[...lines,...other]),c=row('c',3,other),d=row('d',21,lines),manual=row('manual',4,lines,{excerptRepeatKey:undefined});
  const stories={unknownCount:0,goals:[a,b,c,d,manual].map(e=>({id:e.id,title:'Gemini 画面摘录',progress:'',evidenceKind:'screen-text',segments:[{from:e.at,to:e.at,evidence:[e]}]}))};
  const coverage=dayForegroundCoverage(review({appSessions:[span('Gemini',0,10),span('微信',10,20),span('Gemini',20,30)]}));
  const before=JSON.stringify(stories),result=dayScreenExcerptReading(stories,coverage);
  assert.equal(result.length,4);const repeated=result.find(r=>r.evidence.id==='a');assert.deepEqual(repeated.copies,[b]);
  assert.deepEqual(repeated.evidence.excerptLines,lines);assert.deepEqual(repeated.copies[0].excerptLines,[...lines,...other]);
  assert.equal(JSON.stringify(stories),before);assert.equal(dayScreenExcerptReading(stories).length,5);
});
