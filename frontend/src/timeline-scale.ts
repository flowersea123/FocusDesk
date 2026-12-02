// Measured in CSS pixels on the current ruler. Zooming can bring a short interval back into view.
export const minimumBarWidth = 12;

export function formatActivityDuration(seconds: number) {
  if (seconds > 0 && seconds < 1) return '不足 1 秒';
  const whole = Math.floor(Math.round(seconds * 1000) / 1000);
  const h = Math.floor(whole / 3600), m = Math.floor(whole / 60) % 60, s = h ? 0 : whole % 60;
  return [h ? h + ' 小时' : '', m ? m + ' 分' : '', s || (!h && !m) ? s + ' 秒' : ''].filter(Boolean).join(' ');
}

export function intervalPixels(from:number, to:number, start:number, end:number, width:number) {
  const visible = Math.max(0, Math.min(to,end) - Math.max(from,start));
  return width * visible / (end - start);
}
