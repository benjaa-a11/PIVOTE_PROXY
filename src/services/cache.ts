function getDefaultCache(): Cache | null {
  if (typeof caches !== 'undefined' && 'default' in caches) {
    return (caches as unknown as { default: Cache }).default;
  }
  return null;
}

export async function getCachedJson<T>(cacheKeyUrl: string): Promise<T | null> {
  const cache = getDefaultCache();
  if (!cache) return null;

  const match = await cache.match(new Request(cacheKeyUrl, { method: 'GET' }));
  if (!match) return null;

  try {
    return (await match.json()) as T;
  } catch {
    return null;
  }
}

export function putCachedJson(
  ctx: ExecutionContext,
  cacheKeyUrl: string,
  data: unknown,
  ttlSeconds: number
): void {
  const cache = getDefaultCache();
  if (!cache || ttlSeconds <= 0) return;

  const response = new Response(JSON.stringify(data), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${ttlSeconds}`,
    },
  });

  ctx.waitUntil(cache.put(new Request(cacheKeyUrl, { method: 'GET' }), response));
}

export function deleteCached(ctx: ExecutionContext, cacheKeyUrl: string): void {
  const cache = getDefaultCache();
  if (!cache) return;
  ctx.waitUntil(cache.delete(new Request(cacheKeyUrl, { method: 'GET' })));
}
