export async function checkpointRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: 'no-store', ...options });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : '本机服务未能完成请求。');
  return result;
}

export function confirmReadingBookmark(id: string, section: string) {
  return checkpointRequest('/api/v1/checkpoints', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, readingSection: section }) });
}
