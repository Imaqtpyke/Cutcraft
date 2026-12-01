import fs from 'fs';
import path from 'path';
import type { MontageClipCandidate } from '../src/types/editor.ts';

interface PixabayVideoVariant {
  url: string;
  width: number;
  height: number;
  size: number;
}

interface PixabayVideoHit {
  id: number;
  pageURL: string;
  type: string;
  tags: string;
  duration: number;
  videos: {
    large?: PixabayVideoVariant;
    medium?: PixabayVideoVariant;
    small?: PixabayVideoVariant;
    tiny?: PixabayVideoVariant;
  };
}

interface PixabayVideoResponse {
  total?: number;
  totalHits?: number;
  hits?: PixabayVideoHit[];
}

export function getPixabayApiKey(): string | null {
  const key = process.env.PIXABAY_API_KEY?.trim();
  return key && key.length > 4 && key !== 'MY_PIXABAY_API_KEY' ? key : null;
}

export function isPixabayConfigured(): boolean {
  return Boolean(getPixabayApiKey());
}

function pickBestVariant(hit: PixabayVideoHit): PixabayVideoVariant | null {
  const candidates = [
    hit.videos?.medium,
    hit.videos?.small,
    hit.videos?.large,
    hit.videos?.tiny,
  ].filter((v): v is PixabayVideoVariant => Boolean(v && v.url));

  if (candidates.length === 0) return null;
  // Prefer <= 25 MB files for snappy downloads and fast FFmpeg assembly
  const compact = candidates.find((c) => !c.size || c.size <= 25 * 1024 * 1024);
  return compact || candidates[0];
}

export async function searchPixabayVideosRaw(params: {
  query: string;
  videoType?: 'all' | 'film' | 'animation';
  orientation?: 'all' | 'horizontal' | 'vertical';
  perPage?: number;
}): Promise<PixabayVideoHit[]> {
  const apiKey = getPixabayApiKey();
  if (!apiKey) {
    throw new Error('PIXABAY_API_KEY is not configured in Settings > Secrets.');
  }

  const { query, videoType = 'all', orientation = 'all', perPage = 12 } = params;
  const cleanQuery = query.trim().slice(0, 95) || 'cinematic motion';

  const runFetch = async (orient: string, vType: string): Promise<PixabayVideoHit[]> => {
    const qs = new URLSearchParams({
      key: apiKey,
      q: cleanQuery,
      video_type: vType,
      orientation: orient,
      safesearch: 'true',
      per_page: String(Math.max(3, Math.min(30, perPage))),
    });
    const res = await fetch(`https://pixabay.com/api/videos/?${qs.toString()}`);
    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new Error(`Pixabay API key rejected (${res.status}): ${bodyText.slice(0, 140)}`);
      }
      if (res.status === 429) {
        throw new Error('Pixabay rate limit reached. Please retry in a few moments.');
      }
      throw new Error(`Pixabay search failed (${res.status}).`);
    }
    const data = (await res.json()) as PixabayVideoResponse;
    return Array.isArray(data.hits) ? data.hits : [];
  };

  let hits = await runFetch(orientation, videoType);
  if (hits.length < 3 && orientation !== 'all') {
    const broader = await runFetch('all', videoType);
    const seen = new Set(hits.map((h) => h.id));
    for (const h of broader) {
      if (!seen.has(h.id)) {
        hits.push(h);
        seen.add(h.id);
      }
    }
  }
  if (hits.length < 2 && videoType !== 'all') {
    const anyType = await runFetch('all', 'all');
    const seen = new Set(hits.map((h) => h.id));
    for (const h of anyType) {
      if (!seen.has(h.id)) {
        hits.push(h);
        seen.add(h.id);
      }
    }
  }

  return hits;
}

async function downloadFileToDisk(url: string, destPath: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download Pixabay clip (${res.status})`);
  }
  const ab = await res.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(ab));
}

export async function fetchAndCachePixabayMontageClips(params: {
  jobId: string;
  stockDir: string;
  queries: Array<{ query: string; videoType: 'all' | 'film' | 'animation'; niche?: string }>;
  preferredOrientation: 'vertical' | 'horizontal' | 'all';
  maxClips?: number;
  existingIds?: Set<number>;
}): Promise<MontageClipCandidate[]> {
  const {
    jobId,
    stockDir,
    queries,
    preferredOrientation,
    maxClips = 9,
    existingIds = new Set<number>(),
  } = params;
  fs.mkdirSync(stockDir, { recursive: true });

  const collected: Array<{
    hit: PixabayVideoHit;
    variant: PixabayVideoVariant;
    query: string;
    niche: string;
  }> = [];
  const seenIds = new Set<number>(existingIds);

  for (const item of queries) {
    if (collected.length >= maxClips) break;
    try {
      const hits = await searchPixabayVideosRaw({
        query: item.query,
        videoType: item.videoType || 'all',
        orientation: preferredOrientation,
        perPage: 10,
      });
      for (const hit of hits) {
        if (seenIds.has(hit.id)) continue;
        if ((hit.duration || 0) < 2) continue;
        const variant = pickBestVariant(hit);
        if (!variant) continue;
        seenIds.add(hit.id);
        collected.push({
          hit,
          variant,
          query: item.query,
          niche: item.niche || item.query,
        });
        if (collected.length >= maxClips) break;
      }
    } catch (err) {
      // Re-throw fatal auth errors immediately; tolerate per-query emptiness
      if (err instanceof Error && /Pixabay API key|rate limit/i.test(err.message)) {
        throw err;
      }
      console.warn(`[pixabay] query "${item.query}" warning:`, err instanceof Error ? err.message : err);
    }
  }

  // Download clips locally in small concurrent batches (per Pixabay no-hotlink guidelines)
  const results: MontageClipCandidate[] = [];
  const CONCURRENCY = 3;
  for (let i = 0; i < collected.length; i += CONCURRENCY) {
    const batch = collected.slice(i, i + CONCURRENCY);
    const downloaded = await Promise.all(
      batch.map(async (item) => {
        const clipId = `px_${item.hit.id}`;
        const localFilename = `${clipId}.mp4`;
        const destPath = path.join(stockDir, localFilename);
        try {
          if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
            await downloadFileToDisk(item.variant.url, destPath);
          }
          return {
            id: clipId,
            provider: 'pixabay',
            pixabayId: item.hit.id,
            externalId: String(item.hit.id),
            query: item.query,
            tags: item.hit.tags || item.query,
            pageUrl: item.hit.pageURL,
            durationSec: Math.max(2, Number(item.hit.duration) || 8),
            width: item.variant.width || 1280,
            height: item.variant.height || 720,
            previewUrl: `/api/jobs/${jobId}/stock/${clipId}`,
            localFilename,
            matchedNiche: item.niche,
          } satisfies MontageClipCandidate;
        } catch (dlErr) {
          console.warn(`[pixabay] failed caching clip ${item.hit.id}:`, dlErr instanceof Error ? dlErr.message : dlErr);
          return null;
        }
      }),
    );
    for (const c of downloaded) {
      if (c) results.push(c);
    }
  }

  return results;
}
