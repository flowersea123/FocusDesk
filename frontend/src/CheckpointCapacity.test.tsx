import {render,screen,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {CheckpointCapacity} from './CheckpointCapacity';
afterEach(()=>vi.unstubAllGlobals());
it('explains continued local storage at capacity and keeps explicit previewed manual archiving',async()=>{
 const fetch=vi.fn(async(_url:string,options?:RequestInit)=>({ok:true,json:async()=>options?.method==='POST'?{saved:true}:{key:'fiction',count:1,firstAt:'2026-12-02T09:00:00Z',lastAt:'2026-12-02T09:00:00Z',examples:[{at:'2026-12-02T09:00:00Z',summary:'Fiction old observation'}]}}));vi.stubGlobal('fetch',fetch);
 const changed=vi.fn();render(<CheckpointCapacity capacity={{used:1000,limit:1000,archived:100,overflow:201}} timezone="UTC" onChange={changed}/>);
 expect(screen.getByText(/延续保存 201 条/)).toBeVisible();expect(screen.getByText(/新记录继续分批保存在本机/)).toBeVisible();expect(screen.queryByText(/暂停保存|还可保存 0/)).not.toBeInTheDocument();
 const user=userEvent.setup();await user.click(screen.getByRole('button',{name:'预览可归档记录'}));await screen.findByText(/Fiction old observation/);await user.click(screen.getByRole('button',{name:'归档这 1 条'}));await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
 expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({action:'archive',key:'fiction'});
});
