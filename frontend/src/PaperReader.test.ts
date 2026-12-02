import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageFromHash, paperLocation, watchVisiblePage } from './paper-location';

describe('public paper location', () => {
  it('accepts versioned arXiv links, historic IDs, and the requested PDF page', () => {
    expect(paperLocation('https://arxiv.org/pdf/1706.03762v7.pdf#page=3')).toEqual({ id:'1706.03762v7', page:3 });
    expect(paperLocation('arXiv:hep-th/9901001')).toEqual({ id:'hep-th/9901001', page:1 });
    expect(paperLocation('https://arxiv.org/abs/1810.04805')).toEqual({ id:'1810.04805', page:1 });
    expect(pageFromHash('#page=-5')).toBe(1);
    expect(paperLocation('https://elsewhere.example/pdf/1706.03762')).toBeUndefined();
  });
});

describe('visits from a rendered reader page', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it('records only a stable foreground page, retries paused recording, and cancels stale pages', async () => {
    vi.useFakeTimers();
    let focused = false, shown: number | undefined;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const report = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const watch = watchVisiblePage(() => shown, report);
    try {
      shown = 1;
      watch.check();
      await vi.advanceTimersByTimeAsync(2000);
      expect(report).not.toHaveBeenCalled();
      focused = true;
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(800);
      shown = 2;
      watch.check();
      await vi.advanceTimersByTimeAsync(1600);
      expect(report.mock.calls.map(x => x[0])).toEqual([2]);
      focused = false;
      window.dispatchEvent(new Event('blur'));
      await vi.advanceTimersByTimeAsync(8000);
      expect(report).toHaveBeenCalledTimes(1);
      focused = true;
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(1500);
      watch.check();
      await vi.advanceTimersByTimeAsync(8000);
      expect(report.mock.calls.map(x => x[0])).toEqual([2,2]);
      shown = 3;
      watch.check();
      await vi.advanceTimersByTimeAsync(1500);
      expect(report.mock.calls.map(x => x[0])).toEqual([2,2,3]);
    } finally { watch.stop(); }
  });
});
