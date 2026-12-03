import { useEffect, useState } from 'react';
import { calendarDay } from '../../../contracts/calendar';

export function useWorkspaceDay(timezone?: string): string | undefined {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (!timezone) return;
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      setClock(now);
      timer = window.setTimeout(update, 60_000 - now % 60_000);
    };
    update();
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [timezone]);
  return timezone ? calendarDay(clock, timezone) : undefined;
}

/** The workspace uses one timezone at a time. Keep only the most recent formatter for each display style. */
const clocks: { timezone?: string; format: Intl.DateTimeFormat }[] = [];
export function workspaceClock(timezone?: string, withDate = false): Intl.DateTimeFormat {
  const index = withDate ? 1 : 0;
  const cached = clocks[index];
  if (cached && cached.timezone === timezone) return cached.format;
  const format = new Intl.DateTimeFormat('zh-CN', {
    ...(withDate ? {month:'numeric', day:'numeric'} as const : {}),
    hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:timezone,
  });
  clocks[index] = {timezone, format};
  return format;
}

/** Experiment feedback records a civil date. Display exactly the precision the user saved. */
export function reviewEvidenceTime(row: {at:string; id:string; kind:string}, timezone: string, at = row.at) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(at)) return workspaceClock(timezone).format(new Date(at));
  const planDate = row.kind === 'experiment-plan' && /^\/experiments\/(\d{4}-\d{2}-\d{2})\/plan$/.exec(row.id)?.[1];
  if (planDate && planDate !== at) return planDate + ' 的计划（' + at + ' 复查）';
  return at + '（未记时刻）';
}
