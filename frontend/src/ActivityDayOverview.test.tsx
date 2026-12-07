import {render,screen,within} from '@testing-library/react';
import {expect,it} from 'vitest';
import ActivityDayOverview from './ActivityDayOverview';
import type {ActivityStorylineEvidence,ForegroundCoverage} from '../../contracts/focus-review';

it('shows earlier material with its observed time and matches a projected frame to its exact foreground source',()=>{
  const before='2026-12-06T09:20:00Z',revisited='2026-12-06T10:02:00Z',final='2026-12-06T13:50:00Z',clock=new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',hour:'2-digit',minute:'2-digit'});
  const earlierId='o:page@'+before,lateId='o:page';
  const evidence=new Map<string,ActivityStorylineEvidence>([
    [earlierId,{id:earlierId,at:before,source:'资料阅读器',description:'画面摘录',excerptLines:['河道泥沙沉降试验。']}],
    ['o:again',{id:'o:again',at:revisited,source:'资料阅读器',description:'画面摘录',excerptLines:['新的泥沙沉降试验。']}],
    [lateId,{id:lateId,at:final,source:'资料阅读器',description:'画面摘录',excerptLines:['岩层年代划分。']}],
  ]);
  const coverage:ForegroundCoverage={from:'2026-12-06T09:10:00Z',to:final,foregroundSeconds:600,
    periods:[{from:'2026-12-06T09:10:00Z',to:'2026-12-06T09:24:00Z',seconds:840,kind:'foreground',appName:'资料阅读器',titles:[],
      bodyEvidence:[{id:'page',at:before}]}]};
  render(<ActivityDayOverview goals={[]} shown={8} clock={clock} coverage={coverage} visibleSince={Date.parse('2026-12-06T13:00:00Z')}
    onReveal={()=>{}} onMore={()=>{}} excerptSubjects={[{title:'泥沙沉降试验',evidenceIds:[earlierId]},{title:'泥沙沉降试验',evidenceIds:['o:again']},{title:'岩层年代',evidenceIds:[lateId]}]} excerptEvidence={evidence}/>);
  const earlier=within(screen.getByRole('region',{name:'早些时候的材料'})),span=within(screen.getByRole('region',{name:'前台与记录空缺'}));
  expect(earlier.getByText('泥沙沉降试验')).toBeVisible();
  expect(earlier.getByText('09:20')).toHaveAttribute('dateTime',before);
  expect(earlier.getByText('10:02')).toHaveAttribute('dateTime',revisited);
  expect(earlier.queryByText('岩层年代')).toBeNull();
  expect(span.getByText(/泥沙沉降试验/)).toBeVisible();
  expect(span.queryByText(/岩层年代/)).toBeNull();
});
