import type { ChannelRecord, Env, ProxyMode, UpsertChannelInput } from '../types';
import { getGoogleAccessToken } from '../utils/crypto';

type FirestoreValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { nullValue: null };

interface FirestoreDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

interface RunQueryRow {
  document?: FirestoreDocument;
}

function getBaseUrl(env: Env): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents`;
}

async function buildAuthHeaders(env: Env, preferServiceAccount = false): Promise<{
  headers: Record<string, string>;
  querySuffix: string;
}> {
  if (preferServiceAccount && env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const accessToken = await getGoogleAccessToken(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    return {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      querySuffix: '',
    };
  }

  return {
    headers: {
      'Content-Type': 'application/json',
    },
    querySuffix: `?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`,
  };
}

function readString(fields: Record<string, FirestoreValue>, key: string): string | undefined {
  const val = fields[key];
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  return undefined;
}

function readBoolean(fields: Record<string, FirestoreValue>, key: string, fallback: boolean): boolean {
  const val = fields[key];
  if (!val) return fallback;
  if ('booleanValue' in val) return val.booleanValue;
  return fallback;
}

function parseDocument(doc: FirestoreDocument): ChannelRecord | null {
  if (!doc.fields) return null;
  const docId = doc.name.split('/').pop() ?? '';
  const youtubeUrl = readString(doc.fields, 'youtubeUrl') ?? readString(doc.fields, 'url');
  if (!youtubeUrl) return null;

  const rawMode = readString(doc.fields, 'mode');
  const mode: ProxyMode = rawMode === 'redirect' ? 'redirect' : 'proxy';

  return {
    id: docId,
    slug: readString(doc.fields, 'slug') ?? docId,
    name: readString(doc.fields, 'name') ?? docId,
    youtubeUrl,
    active: readBoolean(doc.fields, 'active', true),
    mode,
    category: readString(doc.fields, 'category'),
    logoUrl: readString(doc.fields, 'logoUrl'),
    createdAt: readString(doc.fields, 'createdAt') ?? doc.createTime,
    updatedAt: readString(doc.fields, 'updatedAt') ?? doc.updateTime,
  };
}

export function normalizeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function runFieldQuery(
  env: Env,
  fieldPath: string,
  value: string
): Promise<ChannelRecord | null> {
  const { headers, querySuffix } = await buildAuthHeaders(env, false);
  const url = `${getBaseUrl(env)}:runQuery${querySuffix}`;

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: env.FIRESTORE_COLLECTION }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value: { stringValue: value },
          },
        },
        limit: 1,
      },
    }),
  });

  if (!res.ok) {
    return null;
  }

  const rows = (await res.json()) as RunQueryRow[];
  for (const row of rows) {
    if (row.document) {
      const parsed = parseDocument(row.document);
      if (parsed) return parsed;
    }
  }
  return null;
}

/**
 * Resolves a channel by Firestore document ID first, then falls back to `slug` or `name` query.
 */
export async function getChannelByIdOrSlug(
  env: Env,
  identifier: string
): Promise<ChannelRecord | null> {
  const cleanId = identifier.trim();
  if (!cleanId) return null;

  const { headers, querySuffix } = await buildAuthHeaders(env, false);
  const docUrl = `${getBaseUrl(env)}/${encodeURIComponent(env.FIRESTORE_COLLECTION)}/${encodeURIComponent(cleanId)}${querySuffix}`;

  const res = await fetch(docUrl, { method: 'GET', headers });
  if (res.ok) {
    const doc = (await res.json()) as FirestoreDocument;
    const parsed = parseDocument(doc);
    if (parsed) return parsed;
  }

  const normalized = normalizeSlug(cleanId);
  if (normalized !== cleanId) {
    const normUrl = `${getBaseUrl(env)}/${encodeURIComponent(env.FIRESTORE_COLLECTION)}/${encodeURIComponent(normalized)}${querySuffix}`;
    const normRes = await fetch(normUrl, { method: 'GET', headers });
    if (normRes.ok) {
      const doc = (await normRes.json()) as FirestoreDocument;
      const parsed = parseDocument(doc);
      if (parsed) return parsed;
    }
  }

  const bySlug = await runFieldQuery(env, 'slug', normalized);
  if (bySlug) return bySlug;

  return runFieldQuery(env, 'name', cleanId);
}

export async function listChannels(env: Env): Promise<ChannelRecord[]> {
  const { headers, querySuffix } = await buildAuthHeaders(env, false);
  const separator = querySuffix ? '&' : '?';
  const url = `${getBaseUrl(env)}/${encodeURIComponent(env.FIRESTORE_COLLECTION)}${querySuffix}${separator}pageSize=100`;

  const res = await fetch(url, { method: 'GET', headers });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore listChannels failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { documents?: FirestoreDocument[] };
  if (!data.documents) return [];

  const channels: ChannelRecord[] = [];
  for (const doc of data.documents) {
    const parsed = parseDocument(doc);
    if (parsed) channels.push(parsed);
  }
  return channels;
}

export async function upsertChannel(env: Env, input: UpsertChannelInput): Promise<ChannelRecord> {
  const id = normalizeSlug(input.id || input.slug || input.name);
  if (!id) {
    throw new Error('Channel id, slug, or name is required');
  }

  const slug = normalizeSlug(input.slug || id);
  const nowIso = new Date().toISOString();
  const mode: ProxyMode = input.mode === 'redirect' ? 'redirect' : 'proxy';
  const active = input.active ?? true;

  const fields: Record<string, FirestoreValue> = {
    slug: { stringValue: slug },
    name: { stringValue: input.name.trim() },
    youtubeUrl: { stringValue: input.youtubeUrl.trim() },
    active: { booleanValue: active },
    mode: { stringValue: mode },
    updatedAt: { stringValue: nowIso },
  };

  if (input.category !== undefined) {
    fields.category = { stringValue: input.category.trim() };
  }
  if (input.logoUrl !== undefined) {
    fields.logoUrl = { stringValue: input.logoUrl.trim() };
  }

  const { headers, querySuffix } = await buildAuthHeaders(env, true);
  const docUrl = `${getBaseUrl(env)}/${encodeURIComponent(env.FIRESTORE_COLLECTION)}/${encodeURIComponent(id)}${querySuffix}`;

  const res = await fetch(docUrl, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore upsertChannel failed (${res.status}): ${errText}`);
  }

  const saved = (await res.json()) as FirestoreDocument;
  const parsed = parseDocument(saved);
  if (!parsed) {
    throw new Error('Failed to parse saved Firestore channel document');
  }
  return parsed;
}

export async function deleteChannel(env: Env, identifier: string): Promise<void> {
  const id = normalizeSlug(identifier);
  const { headers, querySuffix } = await buildAuthHeaders(env, true);
  const docUrl = `${getBaseUrl(env)}/${encodeURIComponent(env.FIRESTORE_COLLECTION)}/${encodeURIComponent(id)}${querySuffix}`;

  const res = await fetch(docUrl, {
    method: 'DELETE',
    headers,
  });

  if (!res.ok && res.status !== 404) {
    const errText = await res.text();
    throw new Error(`Firestore deleteChannel failed (${res.status}): ${errText}`);
  }
}
