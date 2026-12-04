import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISPLAY_PALETTE, rasterizeDisplaySnapshot, type DisplaySnapshot } from '../../contracts/display-snapshot';
import DeviceSimulator from './DeviceSimulator';

const first: DisplaySnapshot = { schema_version: 'display-1', layout_version: 'goal-1', revision: 'first', width: 400, height: 300,
  commands: [[0, 0, 0, 5, 5, 2], [1, 20, 60, 10, 0, 'First task']] };
const second: DisplaySnapshot = { ...first, revision: 'second', commands: [[1, 20, 60, 10, 0, 'Second task']] };
let putImageData: ReturnType<typeof vi.fn>;
let drawImage: ReturnType<typeof vi.fn>;
const advance = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-13T09:00:00Z'));
  putImageData = vi.fn();
  drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData, drawImage,
  } as unknown as CanvasRenderingContext2D);
});
afterEach(() => vi.useRealTimers());

describe('device simulator screen', () => {
  it('paints the exact shared raster once, then skips unchanged revisions', async () => {
    const read = vi.fn().mockResolvedValue(first);
    render(<DeviceSimulator readSnapshot={read} />); await advance();
    expect(screen.getByRole('img', { name: /display simulator/ })).toHaveAttribute('data-displayed-revision', 'first');
    const pixels = rasterizeDisplaySnapshot(first);
    const rgba = putImageData.mock.calls[0][0].data as Uint8ClampedArray;
    const expected = Buffer.alloc(pixels.length * 4);
    pixels.forEach((pixel, i) => expected.set([...DISPLAY_PALETTE[pixel], 255], i * 4));
    expect(Buffer.from(rgba).equals(expected)).toBe(true);
    await advance(1000);
    expect(read).toHaveBeenCalledTimes(2); expect(putImageData).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Revision unchanged');
  });

  it('retains the last painted version when the next read fails', async () => {
    const read = vi.fn().mockResolvedValueOnce(first).mockRejectedValue(new Error('显示数据未通过设备校验'));
    render(<DeviceSimulator readSnapshot={read} />); await advance(); await advance(1000);
    expect(screen.getByRole('alert')).toHaveTextContent('保留上次已绘制画面');
    expect(screen.getByRole('img', { name: /display simulator/ })).toHaveAttribute('data-displayed-revision', 'first');
    expect(putImageData).toHaveBeenCalledTimes(1);
    expect(document.getElementById('simulator-transcript')).toHaveTextContent('First task');
  });

  it('shows a waiting version and respects device refresh protection, including manual reads', async () => {
    const read = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second);
    render(<DeviceSimulator readSnapshot={read} />); await advance();
    fireEvent.click(screen.getByRole('button', { name: "Device timing" })); await advance();
    expect(screen.getByRole('status')).toHaveTextContent('refresh pending');
    expect(screen.getByText('second', { selector: 'code' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: "Read now" })); await advance();
    expect(putImageData).toHaveBeenCalledTimes(1);
    await advance(30_000); expect(putImageData).toHaveBeenCalledTimes(1);
    await advance(30_000); expect(putImageData).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('img', { name: /display simulator/ })).toHaveAttribute('data-displayed-revision', 'second');
  });

  it('pauses requests when disconnected and fetches the latest frame on reconnect', async () => {
    const read = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second);
    render(<DeviceSimulator readSnapshot={read} />); await advance();
    fireEvent.click(screen.getByRole('button', { name: "Simulate offline" }));
    await advance(60_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: "Read now" })).toBeDisabled();
    expect(screen.getByRole('img', { name: /display simulator/ })).toHaveAttribute('data-displayed-revision', 'first');
    fireEvent.click(screen.getByRole('button', { name: "Reconnect" })); await advance();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('img', { name: /display simulator/ })).toHaveAttribute('data-displayed-revision', 'second');
  });

  it('ignores a response arriving after simulated disconnection', async () => {
    let resolve!: (snapshot: DisplaySnapshot) => void;
    const read = vi.fn().mockImplementationOnce(() => new Promise<DisplaySnapshot>(done => { resolve = done; })).mockResolvedValue(second);
    render(<DeviceSimulator readSnapshot={read} />); await advance();
    fireEvent.click(screen.getByRole('button', { name: "Simulate offline" }));
    await act(async () => { resolve(first); });
    expect(putImageData).not.toHaveBeenCalled();
    expect(read.mock.calls[0][0].aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: "Reconnect" })); await advance();
    expect(putImageData).toHaveBeenCalledTimes(1);
  });

  it('previews both bitmaps locally and includes the selected shape in the PNG export', async () => {
    const overview = { ...first, revision: 'goal-1:tasks4:overview' };
    const pinned = { ...second, revision: 'project:pinned' };
    const reader = vi.fn().mockResolvedValueOnce(overview).mockResolvedValue(pinned);
    const png = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,test');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { container } = render(<DeviceSimulator readSnapshot={reader} />);
    await advance();

    const picker = screen.getByRole('combobox', { name: "Appearance preview" });
    expect(picker).toHaveDisplayValue("Device default");
    expect(container.querySelector('.simulator-mascot')).not.toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'whale' } });
    expect(container.querySelector('.simulator-mascot')).toHaveAttribute('width', '85');
    expect(document.getElementById('simulator-transcript')).toHaveTextContent("Big Fish");
    fireEvent.change(picker, { target: { value: 'whale-portrait' } });
    expect(container.querySelector('.simulator-mascot')).toHaveAttribute('width', '53');
    expect(document.getElementById('simulator-transcript')).toHaveTextContent("Big Fish 2");
    fireEvent.change(picker, { target: { value: 'thinking' } });
    fireEvent.click(screen.getByRole('button', { name: '2×' }));
    const image = container.querySelector<HTMLImageElement>('.simulator-mascot')!;
    expect(image).toHaveAttribute('width', '122');
    expect(image).toHaveStyle({ right: '210px', top: '22px' });
    expect(putImageData).toHaveBeenCalledTimes(1);

    Object.defineProperty(image, 'decode', { value: vi.fn().mockResolvedValue(undefined) });
    fireEvent.click(screen.getByRole('button', { name: "Export PNG" }));
    await advance();
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(drawImage).toHaveBeenLastCalledWith(image, 234, 11);
    expect(png).toHaveBeenCalledWith('image/png');

    await advance(1000);
    expect(picker).toBeDisabled();
    expect(container.querySelector('.simulator-mascot')).not.toBeInTheDocument();
  });

  it('scales only CSS and exports the original 400 by 300 PNG', async () => {
    const png = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,test');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<DeviceSimulator readSnapshot={vi.fn().mockResolvedValue(first)} />); await advance();
    fireEvent.click(screen.getByRole('button', { name: '2×' }));
    const canvas = screen.getByRole('img', { name: /display simulator/ });
    expect(canvas).toHaveAttribute('width', '400'); expect(canvas).toHaveAttribute('height', '300');
    expect(canvas).toHaveStyle({ width: '800px', height: '600px' });
    fireEvent.click(screen.getByRole('button', { name: "Export PNG" }));
    expect(png).toHaveBeenCalledWith('image/png'); expect(click).toHaveBeenCalledOnce();
    expect(screen.getByText(/不是电子纸真机的在线状态或同步回执/)).toBeVisible();
  });
});
