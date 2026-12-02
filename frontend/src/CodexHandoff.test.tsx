import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,waitFor} from '@testing-library/react';
import CodexHandoff from './CodexHandoff';
import type {DayPacket} from './data/review-packet';
import {MAX_CODEX_HANDOFF_BODY_BYTES,MAX_CODEX_HANDOFF_RECORDS} from '../../contracts/codex-handoff-limits';

function packet(count:number,text='合成内容'):DayPacket {
  return {version:1,reviewRequest:'合成复盘',scope:{available:count,selected:count},days:[{id:'synthetic-day',date:'2026-12-01',timezone:'UTC',coverage:{partial:true},
    records:Array.from({length:count},(_,i)=>({id:'synthetic-'+i,at:'2026-12-01T10:00:00Z',kind:'manual',source:'synthetic',text}))}]};
}
const props={date:'2026-12-01',onReady:vi.fn(()=>true),onPending:vi.fn()};
beforeEach(()=>sessionStorage.clear());afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

it('counts UTF-8 bytes of the actual consent envelope and never posts a Chinese packet over 512 KiB',()=>{
  const value=packet(10,'中'.repeat(18_000));const body=JSON.stringify({consent:true,packet:value});
  const bytes=new TextEncoder().encode(body).byteLength;
  expect(body.length).toBeLessThan(MAX_CODEX_HANDOFF_BODY_BYTES);expect(bytes).toBeGreaterThan(MAX_CODEX_HANDOFF_BODY_BYTES);
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);render(<CodexHandoff {...props} packet={value}/>);
  expect(screen.getByRole('button',{name:'为所选 10 条准备 Codex 对话'})).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('所选材料约 '+Math.ceil(bytes/1024)+' KB，单次最多 512 KB');
  expect(screen.getByRole('alert').textContent).not.toMatch(/UTF-8|请求正文|字节/);
  expect(fetcher).not.toHaveBeenCalled();
});

it('allows exactly 1000 records and reuses the measured body when the user explicitly prepares a handoff',async()=>{
  const value=packet(MAX_CODEX_HANDOFF_RECORDS);const expected=JSON.stringify({consent:true,packet:value});
  const fetcher=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json({error:'合成调用停止'},{status:503}));vi.stubGlobal('fetch',fetcher);
  render(<CodexHandoff {...props} packet={value}/>);expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'为所选 1000 条准备 Codex 对话'}));
  await screen.findByRole('alert');expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]?.body).toBe(expected);
});

it('blocks one byte above the UTF-8 cap and permits exactly the cap, including the envelope overhead',async()=>{
  const base=packet(30,'');const overhead=new TextEncoder().encode(JSON.stringify({consent:true,packet:base})).byteLength;
  const textBytes=MAX_CODEX_HANDOFF_BODY_BYTES-overhead;
  const exact=packet(30,'x'.repeat(Math.floor(textBytes/30)));
  exact.days[0].records[0].text+='x'.repeat(textBytes%30);
  const tooLarge=structuredClone(exact);tooLarge.days[0].records[0].text+='x';
  const fetcher=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json({error:'合成调用停止'},{status:503}));vi.stubGlobal('fetch',fetcher);
  const view=render(<CodexHandoff {...props} packet={tooLarge}/>);
  expect(screen.getByRole('button',{name:'为所选 30 条准备 Codex 对话'})).toBeDisabled();expect(fetcher).not.toHaveBeenCalled();
  view.rerender(<CodexHandoff {...props} packet={exact}/>);
  expect(screen.getByRole('button',{name:'为所选 30 条准备 Codex 对话'})).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'为所选 30 条准备 Codex 对话'}));
  await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));
  expect(new TextEncoder().encode(String(fetcher.mock.calls[0][1]?.body)).byteLength).toBe(MAX_CODEX_HANDOFF_BODY_BYTES);
});
