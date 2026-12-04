import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import ActivityAttribution from './ActivityAttribution';

const target = {kind:'ai' as const,appName:'ChatGPT',runId:'turn-a'};
const tasks = [{id:'old',title:'学习课件'},{id:'new',title:'整理项目'}];
afterEach(()=>vi.unstubAllGlobals());

it('saves the chosen task ID, explicit unassignment and previous revision for an undo',async ()=>{
  const user=userEvent.setup(), changed=vi.fn();
  const send=vi.fn(async (_url:string,_options:RequestInit)=>new Response('{}'));
  vi.stubGlobal('fetch',send);
  const props={target,tasks,onChange:changed};
  const view=render(<ActivityAttribution {...props} taskId="old"/>);
  await user.click(screen.getByRole('button',{name:"Edit assignment"}));
  await user.selectOptions(screen.getByLabelText("Assign to task"),'new');
  await user.click(screen.getByRole('button',{name:"Save assignment"}));
  const payload=(index:number)=>JSON.parse(send.mock.calls[index][1].body as string);
  expect(payload(0)).toEqual({action:'assign',target,taskId:'new',revision:null});
  view.rerender(<ActivityAttribution {...props} taskId="new" attribution={{revision:'r1',manual:true,canUndo:true}}/>);
  await user.click(screen.getByRole('button',{name:"Edit assignment"}));
  await user.selectOptions(screen.getByLabelText("Assign to task"),'');
  await user.click(screen.getByRole('button',{name:"Save assignment"}));
  expect(payload(1)).toMatchObject({action:'assign',taskId:null,revision:'r1'});
  view.rerender(<ActivityAttribution {...props} taskId={null} attribution={{revision:'r2',manual:true,canUndo:true}}/>);
  expect(screen.getByText("Assignment removed")).toBeVisible();
  await user.click(screen.getByRole('button',{name:"Undo assignment"}));
  expect(payload(2)).toEqual({action:'undo',target,revision:'r2'});
  expect(changed).toHaveBeenCalledTimes(3);
});

it('rejects a stale editor and asks the page to refresh the current owner',async()=>{
  const user=userEvent.setup(), changed=vi.fn();
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:'活动已被修改'}),{status:409})));
  render(<ActivityAttribution target={target} tasks={tasks} onChange={changed}/>);
  await user.click(screen.getByRole('button',{name:"Edit assignment"}));
  await user.click(screen.getByRole('button',{name:"Save assignment"}));
  expect(await screen.findByRole('alert')).toHaveTextContent('活动已被修改');
  expect(changed).toHaveBeenCalledTimes(1);
});
