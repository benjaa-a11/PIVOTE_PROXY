export type ProxyMode = 'proxy' | 'redirect';

export interface Env {
  FIREBASE_PROJECT_ID: string;
  FIREBASE_API_KEY: string;
  FIRESTORE_COLLECTION: string;
  CHANNEL_CACHE_TTL_SECONDS?: string;
  STREAM_CACHE_TTL_SECONDS?: string;
  ADMIN_TOKEN?: string;
  PROXY_SIGNING_SECRET?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  YOUTUBE_COOKIES?: string;
}

export interface ChannelRecord {
  id: string;
  slug: string;
  name: string;
  youtubeUrl: string;
  active: boolean;
  mode: ProxyMode;
  category?: string;
  logoUrl?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface UpsertChannelInput {
  id?: string;
  slug?: string;
  name: string;
  youtubeUrl: string;
  active?: boolean;
  mode?: ProxyMode;
  category?: string;
  logoUrl?: string;
}

export interface ExtractedStream {
  videoId: string;
  hlsManifestUrl: string;
  dashManifestUrl?: string;
  title?: string;
  author?: string;
  isLive: boolean;
  extractor: string;
  extractedAt: number;
  expiresAt: number;
}

export interface ScheduledBroadcast {
  videoId: string;
  title: string;
  scheduledStartTime?: string;
  scheduledTimestamp?: number;
  scheduledText?: string;
  countdownText?: string;
  thumbnailUrl?: string;
  url: string;
}

export interface ChannelStatusResult {
  status: 'live' | 'scheduled' | 'offline';
  isLive: boolean;
  message: string;
  stream?: {
    videoId: string;
    title?: string;
    author?: string;
    extractor: string;
    hlsManifestUrl: string;
  };
  scheduled?: ScheduledBroadcast;
  upcoming: ScheduledBroadcast[];
}

export interface EmbedStatusResult {
  status: 'live' | 'scheduled' | 'offline';
  isLive: boolean;
  message: string;
  videoId?: string;
  title?: string;
  author?: string;
  scheduled?: ScheduledBroadcast;
  upcoming: ScheduledBroadcast[];
}
