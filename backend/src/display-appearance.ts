import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isDisplayMascotId, type DisplayMascotId } from '../../contracts/display-mascots.ts';
import { checkPrivateRequest, privateInput, privateJson } from './checkpoint-http.ts';
import { WriteRequestError } from './write-policy.ts';

export function createDisplayAppearance(dataPath: string) {
  const filename = dataPath + '.display-appearance.json';
  let pending = Promise.resolve();

  async function read(): Promise<DisplayMascotId | null> {
    try {
      const saved: unknown = JSON.parse(await readFile(filename, 'utf8'));
      return isDisplayMascotId(saved) ? saved : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  function write(mascot: DisplayMascotId | null): Promise<void> {
    const action = pending.then(async () => {
      const temporary = filename + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify(mascot) + '\n', { flag: 'wx' });
        await rename(temporary, filename);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
    });
    pending = action.catch(() => {});
    return action;
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      checkPrivateRequest(request);
      if (request.method === 'GET') {
        privateJson(response, 200, { mascot: await read() });
        return;
      }
      if (request.method !== 'PUT') {
        response.setHeader('Allow', 'GET, PUT');
        privateJson(response, 405, { error: '不支持此电子纸外观操作。' });
        return;
      }
      const input = await privateInput(request);
      if (Object.keys(input).length !== 1 || (input.mascot !== null && !isDisplayMascotId(input.mascot))) {
        privateJson(response, 400, { error: '请选择有效的电子纸形象。' });
        return;
      }
      await write(input.mascot);
      privateJson(response, 200, { mascot: input.mascot });
    } catch (error) {
      response.setHeader('Connection', 'close');
      if (error instanceof WriteRequestError) privateJson(response, error.status, { error: error.message });
      else privateJson(response, 503, { error: '无法读取或保存电子纸外观。' });
    }
  }

  return { read, handle };
}
