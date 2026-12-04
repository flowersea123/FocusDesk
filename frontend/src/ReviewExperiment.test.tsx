import {afterEach, expect, it, vi} from 'vitest';
import {act, fireEvent, render, screen, within} from '@testing-library/react';
import type {FocusReview} from '../../contracts/focus-review';
import {ReviewExperimentEditor} from './ReviewExperiment';

const date = '2026-11-30';
const draftKey = 'focusdesk.review.experiment-drafts';
function review():FocusReview {
  return {date,today:date,timezone:'Asia/Shanghai',trackingSince:date+'T00:00:00Z',partial:false,totalSeconds:0,
    sessions:[],observations:[],summary:'虚构测试',suggestion:null,previousExperimentDate:null,
    experiment:{date,plan:'已存的个人尝试',outcome:'原来的个人感受',revision:'saved-v1'}};
}
afterEach(()=>{sessionStorage.clear();vi.unstubAllGlobals();});

it('offers deletion only for a saved plan, confirms all removals and cancels without losing edits or sending a request',()=> {
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  const model=review();const view=render(<ReviewExperimentEditor review={{...model,experiment:null}} refresh={vi.fn()} intent={null}/>);
  expect(screen.queryByRole('button',{name:"Delete saved plan"})).toBeNull();
  fireEvent.change(screen.getByLabelText("Next experiment"),{target:{value:'只有未存草稿'}});
  expect(screen.queryByRole('button',{name:"Delete saved plan"})).toBeNull();
  view.unmount();sessionStorage.clear();
  render(<ReviewExperimentEditor review={model} refresh={vi.fn()} intent={null}/>);
  fireEvent.change(screen.getByLabelText("Next experiment"),{target:{value:'正在输入的计划'}});
  fireEvent.change(screen.getByLabelText(/Review outcome/),{target:{value:'正在输入的感受'}});
  fireEvent.click(screen.getByRole('button',{name:"Delete saved plan"}));
  const confirmation=screen.getByRole('region',{name:"Confirm deletion"});
  expect(within(confirmation).getByText(/已存的个人尝试/)).toBeVisible();
  expect(within(confirmation).getByText(/原来的个人感受/)).toBeVisible();
  expect(within(confirmation).getByText(/本标签页未保存的草稿都会移除/)).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:"Cancel deletion"}));
  expect(screen.getByLabelText("Next experiment")).toHaveValue('正在输入的计划');
  expect(screen.getByLabelText(/Review outcome/)).toHaveValue('正在输入的感受');
  expect(fetcher).not.toHaveBeenCalled();
});

it('deletes with the saved revision only after confirmation and removes only this date’s draft on success',async()=> {
  const model=review();const refresh=vi.fn();
  const otherDay='2026-11-29';
  sessionStorage.setItem(draftKey,JSON.stringify([[otherDay,{plan:'其他日期的草稿',outcome:'',revision:'none'}]]));
  let finish!:(response:Response)=>void;
  const fetcher=vi.fn(()=>new Promise<Response>(resolve=>finish=resolve));vi.stubGlobal('fetch',fetcher);
  const view=render(<ReviewExperimentEditor review={model} refresh={refresh} intent={null}/>);
  fireEvent.change(screen.getByLabelText("Next experiment"),{target:{value:'当前草稿'}});
  fireEvent.click(screen.getByRole('button',{name:"Delete saved plan"}));
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:"Delete plan and result"}));
  fireEvent.click(screen.getByRole('button',{name:"Deleting…"}));
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url,options]=fetcher.mock.calls[0] as unknown as [string,RequestInit];
  expect(url).toBe('/api/v1/focus-review/experiment');expect(options.method).toBe('DELETE');
  expect(JSON.parse(String(options.body))).toEqual({date,revision:'saved-v1'});
  expect(sessionStorage.getItem(draftKey)).toContain('当前草稿');
  await act(async()=>finish(Response.json({saved:true})));
  expect(refresh).toHaveBeenCalledTimes(1);
  const saved=JSON.parse(sessionStorage.getItem(draftKey)!);expect(saved.map(([day]:[string,unknown])=>day)).toEqual([otherDay]);
  view.rerender(<ReviewExperimentEditor review={{...model,experiment:null}} refresh={refresh} intent={null}/>);
  expect(screen.getByLabelText("Next experiment")).toHaveValue('');expect(screen.getByLabelText(/Review outcome/)).toHaveValue('');
  expect(screen.queryByRole('button',{name:"Delete saved plan"})).toBeNull();
});

it.each([409,503])('retains all in-progress text after DELETE %s and requires conflicts to be reviewed',async status=> {
  const model=review();const refresh=vi.fn();
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:status===409?'计划已变更，请重新核对。':'暂时无法删除，请重试。'},{status})));
  const view=render(<ReviewExperimentEditor review={model} refresh={refresh} intent={null}/>);
  fireEvent.change(screen.getByLabelText("Next experiment"),{target:{value:'我的未存计划'}});
  fireEvent.change(screen.getByLabelText(/Review outcome/),{target:{value:'我的未存结果'}});
  fireEvent.click(screen.getByRole('button',{name:"Delete saved plan"}));fireEvent.click(screen.getByRole('button',{name:"Delete plan and result"}));
  expect(await screen.findByRole('alert')).toHaveTextContent(status===409?'计划已变更':'暂时无法删除');
  expect(screen.getByLabelText("Next experiment")).toHaveValue('我的未存计划');
  expect(screen.getByLabelText(/Review outcome/)).toHaveValue('我的未存结果');
  expect(sessionStorage.getItem(draftKey)).toContain('我的未存计划');
  if(status===409) {
    expect(refresh).toHaveBeenCalledTimes(1);
    view.rerender(<ReviewExperimentEditor review={{...model,experiment:{...model.experiment!,plan:'其他窗口的版本',revision:'saved-v2'}}} refresh={refresh} intent={null}/>);
    expect(screen.getByRole('button',{name:"Delete saved plan"})).toBeDisabled();
    expect(screen.getByText(/请先核对上方版本冲突/)).toBeVisible();
  }
});

it('stops confirmation if the saved revision changes before the user confirms',()=> {
  const model=review();const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  const view=render(<ReviewExperimentEditor review={model} refresh={vi.fn()} intent={null}/>);
  fireEvent.click(screen.getByRole('button',{name:"Delete saved plan"}));
  view.rerender(<ReviewExperimentEditor review={{...model,experiment:{...model.experiment!,plan:'刚更新的计划',revision:'saved-v2'}}} refresh={vi.fn()} intent={null}/>);
  expect(screen.getByRole('button',{name:"Delete plan and result"})).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('请取消删除，先核对最新内容');
  fireEvent.click(screen.getByRole('button',{name:"Cancel deletion"}));expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:"Delete saved plan"}));
  expect(screen.getByRole('button',{name:"Delete plan and result"})).toBeEnabled();
});
