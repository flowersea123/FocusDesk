import { DayModelError, prepareDayModelRequest, validateDayModelAnswer } from './day-assistant-model.ts';
import type { DayModel } from './day-assistant-model.ts';

export type ApiDayModelConfig = {
  provider: 'openai-compatible' | 'gemini' | 'anthropic';
  /** OpenAI: full API base, usually https://host/v1. Gemini/Anthropic: origin only. */
  baseUrl: string;
  model: string;
  apiKey?: string;
};
const TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const invalidConfig = () => new DayModelError(400, '模型连接配置无效，请检查服务类型、地址和模型名称。');
const invalidResponse = () => new DayModelError(502, '模型未返回完整有效的文本回答，请重试。');

function endpointFor(config: ApiDayModelConfig): string {
  if (!config || !['openai-compatible', 'gemini', 'anthropic'].includes(config.provider)
      || typeof config.baseUrl !== 'string' || typeof config.model !== 'string' || !config.model.trim() || config.model.length > 250
      || /[\r\n\x00-\x1f\x7f]/.test(config.model)
      || (config.apiKey !== undefined && (typeof config.apiKey !== 'string' || config.apiKey.length > 8192 || /[\r\n\x00-\x1f\x7f]/.test(config.apiKey)))) throw invalidConfig();
  let base: URL;
  try { base = new URL(config.baseUrl); } catch { throw invalidConfig(); }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw invalidConfig();
  if (config.provider === 'openai-compatible') {
    base.pathname = `${base.pathname.replace(/\/+$/, '')}/chat/completions`;
  } else {
    if (base.pathname !== '/') throw invalidConfig();
    base.pathname = config.provider === 'gemini'
      ? `/v1beta/models/${encodeURIComponent(config.model.trim().replace(/^models\//, ''))}:generateContent`
      : '/v1/messages';
  }
  return base.href;
}

async function readResponse(response: Response): Promise<unknown> {
  const length = Number(response.headers.get('content-length'));
  if (length > MAX_RESPONSE_BYTES) { void response.body?.cancel().catch(() => {}); throw invalidResponse(); }
  const reader = response.body?.getReader();
  if (!reader) throw invalidResponse();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw invalidResponse();
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { void reader.cancel().catch(() => {}); throw invalidResponse(); }
  finally { reader.releaseLock(); }
}

function outputText(provider: ApiDayModelConfig['provider'], data: unknown): string {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalidResponse();
  const body = data as Record<string, any>;
  if (body.error) throw invalidResponse();
  let text: unknown;
  if (provider === 'openai-compatible') {
    const choice = body.choices?.[0];
    if (!choice || (choice.finish_reason && choice.finish_reason !== 'stop') || choice.message?.tool_calls?.length
        || choice.message?.function_call || choice.message?.refusal) throw invalidResponse();
    text = choice.message?.content;
  } else if (provider === 'gemini') {
    const candidate = body.candidates?.[0];
    if (!candidate || body.promptFeedback?.blockReason || (candidate.finishReason && candidate.finishReason !== 'STOP')
        || !Array.isArray(candidate.content?.parts) || candidate.content.parts.some((part: any) => !part || typeof part.text !== 'string')) throw invalidResponse();
    text = candidate.content.parts.filter((part: any) => part.thought !== true).map((part: any) => part.text).join('');
  } else {
    if ((body.stop_reason && body.stop_reason !== 'end_turn' && body.stop_reason !== 'stop_sequence') || !Array.isArray(body.content)
        || body.content.some((part: any) => !part || !['text', 'thinking', 'redacted_thinking'].includes(part.type)
          || (part.type === 'text' && typeof part.text !== 'string'))) throw invalidResponse();
    text = body.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('');
  }
  if (typeof text !== 'string' || !text.trim()) throw invalidResponse();
  // Some text-only gateways wrap their JSON in one Markdown fence. Never extract
  // a JSON substring from arbitrary diagnostics, reasoning, or other output.
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return fenced ? fenced[1] : trimmed;
}

/** One request to the configured endpoint. No redirects, tools, retries or fallback. */
export function createApiDayModel(config: ApiDayModelConfig, fetcher: typeof fetch = fetch): DayModel {
  const endpoint = endpointFor(config);
  // Snapshot settings, so an in-flight request cannot change targets or identity.
  const { provider, apiKey } = config;
  const model = config.model.trim();
  return async input => {
    const request = prepareDayModelRequest(input);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    let body: Record<string, unknown>;
    if (provider === 'gemini') {
      if (apiKey) headers['x-goog-api-key'] = apiKey;
      body = { systemInstruction: { parts: [{ text: request.instructions }] }, contents: [{ role: 'user', parts: [{ text: request.prompt }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16_384 } };
    } else if (provider === 'anthropic') {
      if (apiKey) headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
      body = { model, max_tokens: 16_384, system: request.instructions, messages: [{ role: 'user', content: request.prompt }], stream: false };
    } else {
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      // Prompt + local validation also works with gateways without JSON schema support.
      body = { model, messages: [{ role: 'system', content: request.instructions }, { role: 'user', content: request.prompt }], stream: false };
    }
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: () => void = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => { controller.abort(); reject(new DayModelError(499, '本次回答已取消。')); };
      input.signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new DayModelError(504, '模型回答超时，请稍后重试。')); }, TIMEOUT_MS);
      timer.unref();
      if (input.signal?.aborted) abort();
    });
    const work = async () => {
      let response: Response;
      try { response = await fetcher(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal, redirect: 'error', credentials: 'omit' }); }
      catch { throw new DayModelError(503, '无法连接已配置的模型服务，请检查地址和网络。'); }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) throw new DayModelError(503, '模型服务拒绝认证，请检查已配置的 API 密钥和权限。');
        if (response.status === 429) throw new DayModelError(503, '模型服务暂时限流或额度不足，请稍后重试。');
        if (response.status === 408 || response.status === 504) throw new DayModelError(504, '模型服务回答超时，请稍后重试。');
        throw new DayModelError(502, '已配置的模型服务未能完成回答，请检查服务配置后重试。');
      }
      const data = await readResponse(response);
      const text = outputText(provider, data);
      if (apiKey && text.includes(apiKey)) throw invalidResponse();
      return validateDayModelAnswer(text, request.ids);
    };
    try { return await Promise.race([interrupted, work()]); }
    catch (error) {
      if (timedOut) throw new DayModelError(504, '模型回答超时，请稍后重试。');
      if (input.signal?.aborted) throw new DayModelError(499, '本次回答已取消。');
      if (error instanceof DayModelError) throw error;
      throw invalidResponse();
    } finally { if (timer) clearTimeout(timer); input.signal?.removeEventListener('abort', abort); controller.abort(); }
  };
}
