import {fireEvent,render,screen,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import DayAssistant from './DayAssistant';

afterEach(()=>vi.unstubAllGlobals());

it('lets a suggestion prepare a question for review without sending local records',async()=>{
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  const panel=screen.getByRole('dialog',{name:'AI 助手'});
  const input=within(panel).getByRole('textbox',{name:'问题'});
  expect(within(panel).getByRole('button',{name:'发送给 GPT'})).toBeDisabled();
  await userEvent.setup().click(within(panel).getByRole('button',{name:'有哪些事情还没有完成？'}));
  expect(input).toHaveValue('有哪些事情还没有完成？');expect(input).toHaveFocus();
  expect(within(panel).getByRole('button',{name:'发送给 GPT'})).toBeEnabled();
  expect(fetch).not.toHaveBeenCalled();
  expect(input).toHaveAccessibleDescription(/交给 GPT/);
});

it('keeps the original evidence and record identity available within a cited answer',async()=>{
  const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({date:'2026-12-01',
    paragraphs:[{text:'已核对运输报价。',sourceIds:['note-1']}],
    sources:[{id:'note-1',localTime:'09:20',source:'手动记录',kind:'confirmed-note',text:'四张运输报价已核对。'}],
  })});vi.stubGlobal('fetch',fetch);
  render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  const input=screen.getByRole('textbox',{name:'问题'});
  fireEvent.change(input,{target:{value:'报价进展如何？'}});
  await userEvent.setup().click(screen.getByRole('button',{name:'发送给 GPT'}));
  expect(await screen.findByText('已核对运输报价。')).toBeVisible();
  await userEvent.setup().click(screen.getByText('1 条依据'));
  expect(screen.getByText('四张运输报价已核对。')).toBeVisible();
  await userEvent.setup().click(screen.getByText('记录编号'));
  expect(screen.getByText('note-1')).toBeVisible();
  const request=JSON.parse(fetch.mock.calls[0][1].body);
  expect(request).toEqual({date:'2026-12-01',question:'报价进展如何？',history:[]});
});
