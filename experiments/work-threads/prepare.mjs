import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildScreenReadModelRequest } from '../../backend/src/screen-observation.ts';
import { buildStorylineModelRequest } from '../../backend/src/storyline-semantics.ts';
import { threadCases, visualCases } from './cases.mjs';

const timestamp = Date.UTC(2026, 0, 12, 2);
export function candidates(items) {
  return items.map((row,i) => ({
    ...row, id:String(i+1), at:new Date(timestamp+(row.second ?? i*180)*1000).toISOString(),
    anchor:row.anchor ?? 'source-'+(i+1),
  }));
}

function xml(value) {
  return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
}

function imageFor(page) {
  const pieces = ['<svg xmlns="http://www.w3.org/2000/svg" width="1050" height="630" viewBox="0 0 1050 630">'];
  const rect = (x,y,w,h,fill,r=0) => pieces.push('<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+fill+'"/>');
  const text = (x,y,value,size=24,bold=false,color='#29313e') => pieces.push('<text x="'+x+'" y="'+y+'" font-family="Arial, PingFang SC, sans-serif" font-size="'+size+'" fill="'+color+'" font-weight="'+(bold?700:400)+'">'+xml(value)+'</text>');
  rect(0,0,1050,630,'#f7f8fb'); rect(0,0,1050,52,'#e4e7ed');
  text(23,34,page.app,19,true);
  if (['tabs','sidebar','search','menu','status'].includes(page.view)) {
    rect(20,71,480,526,'#fff',10); text(44,133,page.heading,27,true);
    page.lines.forEach((line,i)=>{rect(40,166+i*67,428,52,'#f0f2f6',6);text(54,200+i*67,line,20);});
  } else if (page.view==='composer') {
    rect(116,342,815,225,'#fff',15); text(152,405,page.heading,28,true);
    page.lines.forEach((line,i)=>text(152,452+i*40,line,21,false,'#474e59'));
    text(780,540,'Draft',16,false,'#888b99');
  } else if (page.view==='login') {
    rect(323,110,412,452,'#fff',15);text(361,182,page.heading,33,true);
    page.lines.forEach((line,i)=>{rect(356,216+i*83,346,61,'#f1f3f9',6);text(380,252+i*83,line,21);});
  } else {
    const chat = page.view==='chat', slide = page.view==='slide';
    rect(48,73,956,511,slide?'#f4f4fc':'#fff',7);
    if (chat) text(88,125,'Assistant reply',16,true,'#696e90');
    if (page.kind==='paper') text(88,125,'RESEARCH ARTICLE',15,true,'#647187');
    text(88,207,page.heading,36,true);
    if (page.section) text(90,261,page.section,21,true,'#4f5866');
    page.lines.forEach((line,i)=>text(90,318+i*70,(slide?'•  ':'')+line,23));
    if(page.counter)text(880,551,page.counter,18);
    if(chat) {rect(87,482,852,64,'#f2f3f7',15);text(112,523,'Ask a follow-up',17,false,'#737987');}
  }
  pieces.push('</svg>');
  return pieces.join('');
}

function naturalScenarios(path) {
  if (!path) return [];
  return JSON.parse(readFileSync(path,'utf8')).map(item=>{
    const rows=item.input.map(p=>({
      source:p.app,second:p.second, title:p.visible[0] ?? p.static_title ?? '',
      context:p.visible.length ? '可见文字 · '+p.visible.join(' · ') : '仅有未变化的窗口标题，没有当前请求或正文。',
      ...(p.visible.length ? {basis:'visible-content'} : {}),anchor:'natural-visit',
    }));
    // An optional subgroup is descriptive only. Neither one paper nor a page position is established.
    const groups=(item.gold.groups ?? []).map(members=>({members,names:item.gold.allowed ?? []}));
    return {id:item.id,rows,groups,manualOnly:!Object.hasOwn(item.gold,'groups'),provenance:'natural'};
  });
}

// The trial changes only how a proposal is written. It is intentionally kept
// outside the product so the shipping model uses its validated request.
export function threadRequest(rows, membersFirst) {
  const production = buildStorylineModelRequest(rows, 'candidate');
  if (!membersFirst) return production;
  const request = structuredClone(production);
  const instructions = request.messages[0].content.split('\n');
  instructions.splice(-1, 0, '先在 members 填写该组真实存在的记录编号，再为这些记录命名。没有来源支持的提议直接省略；没有可提议的组就返回 {"groups":[]}。');
  request.messages[0].content = instructions.join('\n');
  const limit = rows.length;
  request.response_format.json_schema.schema.properties.groups = {
    type: 'array', maxItems: limit,
    items: {
      type: 'object', additionalProperties: false, required: ['members', 'title'],
      properties: {
        members: {type: 'array', minItems: 1, maxItems: limit, items: {type: 'integer', minimum: 1, maximum: limit}},
        title: {type: 'string', minLength: 3, maxLength: 52},
      },
    },
  };
  return request;
}

export function prepare(out,{natural,heldout,threadsOnly=false,membersFirst=false,heldoutOnly=false}={}) {
  const pixels=join(out,'pixels');
  mkdirSync(pixels,{recursive:true,mode:0o700});
  const req=[],gold=[];
  const independent=heldout ? JSON.parse(readFileSync(heldout,'utf8')).map(s=>({...s,provenance:'held-out'})) : [];
  if (heldoutOnly && !independent.length) throw Error('--heldout-only requires a nonempty --heldout FILE');
  for (const s of (heldoutOnly ? independent : [...threadCases,...naturalScenarios(natural),...independent])) {
    const rows=candidates(s.rows);
    req.push({id:s.id,role:'thread',body:threadRequest(rows,membersFirst)});
    gold.push({id:s.id,role:'thread',provenance:s.provenance ?? 'synthetic',groups:s.groups,manualOnly:s.manualOnly ?? false,rows});
  }
  for (const page of threadsOnly || heldoutOnly ? [] : visualCases) {
    const file=join(pixels,page.id+'.jpg');
    const png=execFileSync(process.env.RSVG_CONVERT ?? 'rsvg-convert',['-f','png'],{input:imageFor(page)});
    const pngPath=join(pixels,page.id+'.png'); writeFileSync(pngPath,png,{mode:0o600});
    execFileSync('/usr/bin/sips',['-s','format','jpeg','-s','formatOptions','88',pngPath,'--out',file],{stdio:'pipe'});
    const image='data:image/jpeg;base64,'+readFileSync(file).toString('base64');
    req.push({id:page.id,role:'vision',body:buildScreenReadModelRequest('candidate',image,!page.full)});
    gold.push({id:page.id,role:'vision',provenance:'rendered-fixture',...page,imageSHA256:createHash('sha256').update(readFileSync(file)).digest('hex')});
  }
  const write=(name,value)=>writeFileSync(join(out,name),value,{mode:0o600,flag:'wx'});
  const bodies=req.map(x=>JSON.stringify(x)).join('\n')+'\n', key=JSON.stringify(gold,null,2)+'\n';
  write('requests.jsonl',bodies);write('gold.json',key);
  const hash=s=>createHash('sha256').update(s).digest('hex');
  write('frozen.json',JSON.stringify({n:req.length,inputs:hash(bodies),gold:hash(key)},null,2)+'\n');
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {positionals,values}=parseArgs({allowPositionals:true,options:{
    natural:{type:'string'},heldout:{type:'string'},'threads-only':{type:'boolean'},
    'members-first':{type:'boolean'},'heldout-only':{type:'boolean'},
  }});
  if(positionals.length!==1) throw Error('Supply a new private output directory, optionally --natural FILE, --heldout FILE, --heldout-only, --threads-only or --members-first.');
  prepare(resolve(positionals[0]),{natural:values.natural,heldout:values.heldout,threadsOnly:values['threads-only'],
    membersFirst:values['members-first'],heldoutOnly:values['heldout-only']});
}
