import { describe, expect, it } from 'vitest';
import { activityContents, latestTopics, usefulPageTitle } from './activity-content';
import type { TimelineTrack } from './ActivityTimeline';

describe('evidence in the activity overview', () => {
  it('distinguishes screen topics that happened to share an archived generic heading', () => {
    const topics=['Vietnamese visa is a','Vietnamese visa is a','Student registration'];
    const row:TimelineTrack = {id:'front',name:'Google Chrome',kind:'app',seconds:0,entries:topics.map((topic,i) => {
      const summary='查看学习内容 · General:。可见文字：'+topic;
      return {id:String(i),kind:'observation',start:i*1000,end:i*1000,detail:summary,seconds:0,source:'自动记录',
        observation:{id:String(i),at:new Date(i*1000).toISOString(),summary,activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'General:'}}};
    })};
    expect(latestTopics(activityContents([row],new Map())).map(item=>item.title)).toEqual(['画面文字 · Student registration','画面文字 · Vietnamese visa']);
  });

  it('keeps distinct sections, actions and resumed material while collapsing adjacent identical samples', () => {
    const steps = [
      {kind:'reading' as const,title:'Practice',section:'Regression'},
      {kind:'reading' as const,title:'Practice',section:'Regression'},
      {kind:'reading' as const,title:'Practice',section:'Errors'},
      {kind:'reading' as const,title:'Practice',section:'Regression'},
      {kind:'work' as const,title:'Practice',answeredItems:['Q3']},
      {kind:'work' as const,title:'Practice',completedItems:['Q3']},
      {kind:'reading' as const,title:'Reading coefficients',readingSource:'ai-reply' as const}
    ];
    const row:TimelineTrack = {id:'front',name:'Google Chrome',kind:'app',seconds:0,entries:steps.map((activityEvidence,i) => ({
      id:String(i),kind:'observation',start:i*1000,end:i*1000,detail:'visible',seconds:0,source:'自动记录',
      observation:{id:String(i),at:new Date(i*1000).toISOString(),taskId:'work',summary:'visible',activityEvidence}
    }))};
    const items=latestTopics(activityContents([row],new Map([['work','Practice']])));
    expect(items).toHaveLength(6);
    expect(items.map(item=>item.title).slice(0,3)).toEqual(['查看 AI 讲解 · Reading coefficients','《Practice》 · 带完成标记 Q3','《Practice》 · 可见作答 Q3']);
    expect(items.filter(item=>item.title.includes('Regression'))).toHaveLength(2);
    expect(usefulPageTitle('Codex 未命名对话','Google Chrome')).toBe('');
    expect(usefulPageTitle('GPU scheduling','Codex')).toBe('GPU scheduling');
  });
});

it('keeps separate pending turns searchable without using prompts or responses as summaries', () => {
  const turns=['Why does this lens focus light?','How does diffraction work?'].map((question,i)=>({
    id:String(i),from:i*2000,to:i*2000+1000,state:'finished' as const,taskId:'optics',userExcerpt:question,assistantExcerpt:'An explanation.'
  }));
  const row:TimelineTrack={id:'chat',name:'Codex',kind:'ai',seconds:2,entries:[],conversation:{
    key:'chat:optics',appName:'Codex',title:'Optics',sourceTitle:'Optics',linked:true,turns,windows:[],activeSeconds:2,state:'finished',from:0,to:3000
  }};
  const items=latestTopics(activityContents([row],new Map([['optics','Study optics']])));
  expect(items).toHaveLength(2);
  expect(items.map(i=>i.title)).toEqual(['对话「Optics」','对话「Optics」']);
  expect(items.every(i=>i.detail==='本轮待总结')).toBe(true);
  expect(items[0].keywords).toContain(turns[1].userExcerpt);
});
