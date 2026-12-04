import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { CalendarSnapshot } from '../../contracts/calendar';
import TaskCalendar from './TaskCalendar';

const fixture: CalendarSnapshot = {
  today: '2026-11-16', timezone: 'Asia/Shanghai', revision: 'r1',
  entries: [{ id: 'src-' + 'a'.repeat(43), title: '学生周阅读材料', deviceTitle: 'Read student week brief', source: 'mail',
    sourceTitle: '学生周通知', plannedDate: '2026-11-17', dueDate: '2026-11-27', dueAt: null, status: 'scheduled' }],
};
function mount(day = '') {
  const changed = vi.fn();
  function Wrapper() {
    const [date, setDate] = useState(day);
    return <TaskCalendar active date={date} onDate={setDate} onChange={changed}/>;
  }
  render(<Wrapper/>);
  return changed;
}
afterEach(() => vi.unstubAllGlobals());
it('shows the mail on its planned day, keeps its date-only deadline and supports keyboard navigation', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(fixture)));
  const user = userEvent.setup(); mount();
  const today = await screen.findByRole('button', { name: "November 16, 2026, 0 tasks" });
  expect(today).toHaveAttribute('aria-current', 'date');
  today.focus(); await user.keyboard('{ArrowRight}');
  const agenda = within(screen.getByRole('region', { name: "Day agenda" }));
  expect(agenda.getByText('学生周阅读材料')).toBeVisible();
  expect(agenda.getByText("November 27, 2026")).toBeVisible();
  await user.click(screen.getByRole('button', { name: "Next month" }));
  expect(agenda.getByText('这一天还没有安排。')).toBeVisible();
  expect(screen.getByRole('button', { name: "December 17, 2026, 0 tasks" })).toHaveAttribute('aria-pressed', 'true');
});
it('changes only the planned day and follows the saved entry across months', async () => {
  let current = fixture;
  const fetch = vi.fn(async (_: string, options: RequestInit) => {
    if (options.method === 'PUT') {
      const body = JSON.parse(String(options.body));
      expect(body).toEqual({ revision: 'r1', entry: { id: fixture.entries[0].id, source: 'mail', sourceTitle: '学生周通知',
        title: '学生周阅读材料', deviceTitle: 'Read student week brief', plannedDate: '2026-12-01', dueDate: '2026-11-27', dueAt: null } });
      current = { ...fixture, revision: 'r2', entries: [{ ...body.entry, status: 'scheduled' }] };
    }
    return Response.json(current);
  });
  vi.stubGlobal('fetch', fetch); const user = userEvent.setup(); const changed = mount('2026-11-17');
  await user.click(await screen.findByRole('button', { name: "Reschedule" }));
  fireEvent.change(screen.getByLabelText("New scheduled date"), { target: { value: '2026-12-01' } });
  await user.click(screen.getByRole('button', { name: "Save date" }));
  expect(await screen.findByRole('heading', { name: "December 1, 2026" })).toBeVisible();
  expect(changed).toHaveBeenCalledOnce();
});
it('uses the revision from the start of editing and refreshes after a conflicting change', async () => {
  let current = fixture;
  const fetch = vi.fn(async (_: string, options: RequestInit) => {
    if (options.method === 'DELETE') {
      expect(JSON.parse(String(options.body)).revision).toBe('r1');
      return Response.json({ error: '日历已更新，请重试。' }, { status: 409 });
    }
    return Response.json(current);
  });
  vi.stubGlobal('fetch', fetch); const user = userEvent.setup(); const changed = mount('2026-11-17');
  await user.click(await screen.findByRole('button', { name: "Remove" }));
  current = { ...fixture, revision: 'r2', entries: [{ ...fixture.entries[0], title: '更新的阅读事项' }] };
  fireEvent.focus(window);
  await waitFor(() => expect(screen.getByRole('heading', { name: '更新的阅读事项' })).toBeVisible());
  await user.click(screen.getByRole('button', { name: "Confirm removal" }));
  expect(await screen.findByRole('alert')).toHaveTextContent('日历已更新');
  expect(screen.getByRole('button', { name: "Reschedule" })).toBeVisible();
  expect(changed).not.toHaveBeenCalled();
});

it('creates and renames a manual Chinese entry using the same ID and selected day', async () => {
  let current: CalendarSnapshot = {...fixture,entries:[]};
  const writes: CalendarSnapshot['entries'] = [];
  vi.stubGlobal('fetch', async (_: string, options: RequestInit) => {
    if (options.method === 'PUT') {
      const body = JSON.parse(String(options.body));
      expect(body.revision).toBe(current.revision);
      writes.push(body.entry);
      current = {...current, revision:'after-'+writes.length, entries:[{...body.entry,status:'scheduled'}]};
    }
    return Response.json(current);
  });
  const user = userEvent.setup(); mount('2026-11-18');
  await user.click(await screen.findByRole('button',{name:/Add to-do/}));
  fireEvent.change(screen.getByRole('textbox',{name:"New task name"}),{target:{value:'看论文'}});
  await user.click(screen.getByRole('button',{name:"Save to-do"}));
  await user.click(await screen.findByRole('button',{name:"Rename"}));
  fireEvent.change(screen.getByRole('textbox',{name:"Task name"}),{target:{value:'Read methods'}});
  await user.click(screen.getByRole('button',{name:"Save name"}));
  expect(writes).toHaveLength(2);
  expect(writes[0]).toMatchObject({source:'manual',title:'看论文',deviceTitle:'Kan lun wen',plannedDate:'2026-11-18'});
  expect(writes[1]).toMatchObject({id:writes[0].id,title:'Read methods',deviceTitle:'Read methods',plannedDate:'2026-11-18'});
});

it('keeps the draft on a linked date change and saves to the date shown in the agenda', async () => {
  let writtenDay = '';
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    if (options.method === 'PUT') writtenDay = JSON.parse(String(options.body)).entry.plannedDate;
    return Response.json(fixture);
  });
  const props = { active: true, onDate: vi.fn(), onChange: vi.fn() };
  const calendar = render(<TaskCalendar {...props} date="2026-11-17"/>);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: "Add to-do" }));
  await user.type(screen.getByRole('textbox', { name: "New task name" }), '校对讲稿');
  calendar.rerender(<TaskCalendar {...props} date="2026-12-03"/>);
  expect(screen.getByRole('heading', { name: "December 3, 2026" })).toBeVisible();
  expect(screen.getByRole('textbox', { name: "New task name" })).toHaveValue('校对讲稿');
  await user.click(screen.getByRole('button', { name: "Save to-do" }));
  await waitFor(() => expect(writtenDay).toBe('2026-12-03'));
});

it('returns keyboard focus to the matching action when an entry edit is canceled', async () => {
  vi.stubGlobal('fetch', async () => Response.json(fixture));
  const user = userEvent.setup(); mount('2026-11-17');
  await user.click(await screen.findByRole('button', { name: "Remove" }));
  expect(screen.getByRole('button', { name: "Cancel" })).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.getByRole('button', { name: "Remove" })).toHaveFocus());
});
