import fs from 'fs';
import path from 'path';
import type { MontageClipCandidate, StockProvider } from '../src/types/editor.ts';
import { inspectMedia } from './mediaPipeline.ts';
import {
  fetchAndCachePixabayMontageClips,
  isPixabayConfigured,
} from './pixabayClient.ts';

const MAX_CLIP_BYTES = 35 * 1024 * 1024;
const API_TIMEOUT_MS = 14000;
const DOWNLOAD_TIMEOUT_MS = 28000;

export function getCoverrApiKey(): string | null {
  const key = process.env.COVERR_API_KEY?.trim();
  return key && key.length > 4 && key !== 'MY_COVERR_API_KEY' ? key : null;
}

export function isCoverrConfigured(): boolean {
  return Boolean(getCoverrApiKey());
}

function sanitizeClipSuffix(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').slice(0, 44) || 'clip';
}

function sanitizeLuceneWords(query: string): string {
  const words = query
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 5);
  return words.length > 0 ? words.join(' AND ') : 'nature OR motion';
}

async function downloadBoundedMp4ToDisk(
  url: string,
  destPath: string,
  headers?: Record<string, string>,
): Promise<void> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading stock clip`);
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_CLIP_BYTES) {
    throw new Error(`Clip exceeds ${(MAX_CLIP_BYTES / (1024 * 1024)).toFixed(0)} MB cap`);
  }

  const tmpPath = `${destPath}.part`;
  try {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_CLIP_BYTES) {
            await reader.cancel().catch(() => {});
            throw new Error(`Clip stream exceeded ${(MAX_CLIP_BYTES / (1024 * 1024)).toFixed(0)} MB cap`);
          }
          chunks.push(Buffer.from(value));
        }
      }
      const buf = Buffer.concat(chunks);
      if (buf.byteLength < 8192) {
        throw new Error('Downloaded clip was empty or invalid');
      }
      fs.writeFileSync(tmpPath, buf);
    } else {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > MAX_CLIP_BYTES || ab.byteLength < 8192) {
        throw new Error('Downloaded clip size out of bounds');
      }
      fs.writeFileSync(tmpPath, Buffer.from(ab));
    }
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}

/* ============================================================================
 * 1. COVERR VIDEO API (https://api.coverr.co/docs/)
 * ========================================================================== */

interface CoverrHit {
  id: string;
  title?: string;
  description?: string;
  is_vertical?: boolean;
  tags?: string[];
  duration?: number;
  max_width?: number;
  max_height?: number;
  urls?: {
    mp4?: string;
    mp4_preview?: string;
    mp4_download?: string;
  };
}

interface CoverrResponse {
  hits?: CoverrHit[];
}

async function fetchCoverrMontageClips(params: {
  jobId: string;
  stockDir: string;
  queries: Array<{ query: string; niche?: string }>;
  preferredOrientation: 'vertical' | 'horizontal' | 'all';
  maxClips: number;
  existingClipIds: Set<string>;
}): Promise<MontageClipCandidate[]> {
  const apiKey = getCoverrApiKey();
  if (!apiKey) {
    throw new Error('COVERR_API_KEY is not configured in Settings > Secrets.');
  }

  const { jobId, stockDir, queries, preferredOrientation, maxClips, existingClipIds } = params;
  fs.mkdirSync(stockDir, { recursive: true });

  const picked: Array<{ hit: CoverrHit; url: string; query: string; niche: string }> = [];
  const seenLocal = new Set<string>(existingClipIds);

  for (const qItem of queries) {
    if (picked.length >= maxClips) break;
    const cleanQ = qItem.query.trim().slice(0, 80) || 'cinematic motion';
    const qs = new URLSearchParams({
      query: cleanQ,
      urls: 'true',
      page: '0',
      page_size: '12',
    });

    try {
      let res = await fetch(`https://api.coverr.co/videos?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) {
        const qsWithKey = new URLSearchParams({
          query: cleanQ,
          urls: 'true',
          page: '0',
          page_size: '12',
          api_key: apiKey,
        });
        res = await fetch(`https://api.coverr.co/videos?${qsWithKey.toString()}`, {
          signal: AbortSignal.timeout(API_TIMEOUT_MS),
        });
      }

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        if (res.status === 401 || res.status === 403) {
          throw new Error(`Coverr API key rejected (${res.status}): ${bodyText.slice(0, 120)}`);
        }
        if (res.status === 429) {
          throw new Error('Coverr rate limit reached. Please retry in a few moments.');
        }
        continue;
      }

      const data = (await res.json()) as CoverrResponse;
      let hits = Array.isArray(data.hits) ? data.hits : [];
      if (preferredOrientation === 'vertical') {
        hits = [...hits].sort((a, b) => Number(Boolean(b.is_vertical)) - Number(Boolean(a.is_vertical)));
      } else if (preferredOrientation === 'horizontal') {
        hits = [...hits].sort((a, b) => Number(Boolean(a.is_vertical)) - Number(Boolean(b.is_vertical)));
      }

      for (const hit of hits) {
        if (!hit.id) continue;
        const clipId = `cv_${sanitizeClipSuffix(hit.id)}`;
        if (seenLocal.has(clipId)) continue;
        const videoUrl = hit.urls?.mp4 || hit.urls?.mp4_preview || hit.urls?.mp4_download;
        if (!videoUrl) continue;
        if (typeof hit.duration === 'number' && hit.duration < 1.5) continue;
        seenLocal.add(clipId);
        picked.push({
          hit,
          url: videoUrl,
          query: cleanQ,
          niche: qItem.niche || cleanQ,
        });
        if (picked.length >= maxClips) break;
      }
    } catch (err) {
      if (err instanceof Error && /Coverr API key|rate limit/i.test(err.message)) {
        throw err;
      }
      console.warn('[coverr] search warning:', err instanceof Error ? err.message : err);
    }
  }

  const results: MontageClipCandidate[] = [];
  const CONCURRENCY = 3;
  for (let i = 0; i < picked.length; i += CONCURRENCY) {
    const batch = picked.slice(i, i + CONCURRENCY);
    const cached = await Promise.all(
      batch.map(async (item) => {
        const clipId = `cv_${sanitizeClipSuffix(item.hit.id)}`;
        const localFilename = `${clipId}.mp4`;
        const destPath = path.join(stockDir, localFilename);
        try {
          if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
            await downloadBoundedMp4ToDisk(item.url, destPath);
          }
          let durationSec = Number(item.hit.duration) || 0;
          let width = Number(item.hit.max_width) || 0;
          let height = Number(item.hit.max_height) || 0;
          if (durationSec < 1.5 || width <= 0 || height <= 0) {
            const info = await inspectMedia(destPath);
            durationSec = info.durationSec;
            width = info.width;
            height = info.height;
          }
          if (durationSec < 1.5) {
            fs.rmSync(destPath, { force: true });
            return null;
          }
          const tagsList = Array.isArray(item.hit.tags) && item.hit.tags.length > 0
            ? item.hit.tags.slice(0, 6).join(', ')
            : item.hit.title || item.query;

          return {
            id: clipId,
            provider: 'coverr',
            externalId: item.hit.id,
            query: item.query,
            tags: tagsList,
            pageUrl: `https://coverr.co/videos/${encodeURIComponent(item.hit.id)}`,
            durationSec: Math.round(durationSec * 10) / 10,
            width: width || 1280,
            height: height || 720,
            previewUrl: `/api/jobs/${jobId}/stock/${clipId}`,
            localFilename,
            matchedNiche: item.niche,
          } satisfies MontageClipCandidate;
        } catch {
          if (fs.existsSync(destPath)) fs.rmSync(destPath, { force: true });
          return null;
        }
      }),
    );
    for (const c of cached) {
      if (c) results.push(c);
    }
  }

  return results;
}

/* ============================================================================
 * 2. NASA IMAGE & VIDEO LIBRARY API (Keyless Public Domain)
 * ========================================================================== */

interface NasaSearchResponse {
  collection?: {
    items?: Array<{
      data?: Array<{
        nasa_id?: string;
        title?: string;
        description?: string;
        keywords?: string[];
      }>;
    }>;
  };
}

interface NasaAssetResponse {
  collection?: {
    items?: Array<{ href?: string }>;
  };
}

function getOrderedNasaMp4Urls(hrefs: string[]): string[] {
  const mp4s = hrefs.filter((u) => /\.mp4(\?.*)?$/i.test(u));
  if (mp4s.length === 0) return [];
  const preferredOrder = ['~medium.mp4', '~small.mp4', '~mobile.mp4', '~preview.mp4'];
  const ordered: string[] = [];
  for (const suffix of preferredOrder) {
    const match = mp4s.find((u) => u.toLowerCase().includes(suffix));
    if (match && !ordered.includes(match)) ordered.push(match);
  }
  const nonOrig = mp4s.find((u) => !u.toLowerCase().includes('~orig.mp4') && !ordered.includes(u));
  if (nonOrig) ordered.push(nonOrig);
  return ordered.length > 0 ? ordered : [mp4s[0]];
}

async function fetchNasaMontageClips(params: {
  jobId: string;
  stockDir: string;
  queries: Array<{ query: string; niche?: string }>;
  maxClips: number;
  existingClipIds: Set<string>;
}): Promise<MontageClipCandidate[]> {
  const { jobId, stockDir, queries, maxClips, existingClipIds } = params;
  fs.mkdirSync(stockDir, { recursive: true });

  const candidates: Array<{
    nasaId: string;
    title: string;
    tags: string;
    query: string;
    niche: string;
  }> = [];
  const seenLocal = new Set<string>(existingClipIds);

  for (const qItem of queries) {
    if (candidates.length >= maxClips * 2) break;
    const cleanQ = qItem.query.trim().slice(0, 80) || 'space earth orbit';
    try {
      const qs = new URLSearchParams({
        q: cleanQ,
        media_type: 'video',
        page_size: '8',
      });
      const res = await fetch(`https://images-api.nasa.gov/search?${qs.toString()}`, {
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as NasaSearchResponse;
      const items = data.collection?.items || [];
      for (const item of items) {
        const meta = item.data?.[0];
        const nasaId = meta?.nasa_id;
        if (!nasaId) continue;
        const clipId = `ns_${sanitizeClipSuffix(nasaId)}`;
        if (seenLocal.has(clipId)) continue;
        seenLocal.add(clipId);
        const kw = Array.isArray(meta?.keywords) ? meta.keywords.slice(0, 5).join(', ') : '';
        candidates.push({
          nasaId,
          title: (meta?.title || cleanQ).slice(0, 80),
          tags: kw || meta?.title || cleanQ,
          query: cleanQ,
          niche: qItem.niche || 'Space / NASA',
        });
        if (candidates.length >= maxClips * 2) break;
      }
    } catch (err) {
      console.warn('[nasa] search warning:', err instanceof Error ? err.message : err);
    }
  }

  const results: MontageClipCandidate[] = [];
  const CONCURRENCY = 3;
  for (let i = 0; i < candidates.length && results.length < maxClips; i += CONCURRENCY) {
    const batch = candidates.slice(i, i + CONCURRENCY);
    const cached = await Promise.all(
      batch.map(async (item): Promise<MontageClipCandidate | null> => {
        const clipId = `ns_${sanitizeClipSuffix(item.nasaId)}`;
        const localFilename = `${clipId}.mp4`;
        const destPath = path.join(stockDir, localFilename);

        try {
          if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
            const manifestRes = await fetch(
              `https://images-api.nasa.gov/asset/${encodeURIComponent(item.nasaId)}`,
              { signal: AbortSignal.timeout(API_TIMEOUT_MS) },
            );
            if (!manifestRes.ok) return null;
            const manifest = (await manifestRes.json()) as NasaAssetResponse;
            const hrefs = (manifest.collection?.items || [])
              .map((x) => x.href)
              .filter((u): u is string => typeof u === 'string');
            const mp4Urls = getOrderedNasaMp4Urls(hrefs);
            if (mp4Urls.length === 0) return null;

            let downloaded = false;
            for (const candidateUrl of mp4Urls) {
              const secureUrl = candidateUrl.replace(/^http:\/\//i, 'https://');
              try {
                await downloadBoundedMp4ToDisk(secureUrl, destPath);
                downloaded = true;
                break;
              } catch (dlErr) {
                if (dlErr instanceof Error && /exceed/i.test(dlErr.message)) {
                  continue;
                }
                throw dlErr;
              }
            }
            if (!downloaded) return null;
          }

          const info = await inspectMedia(destPath);
          if (info.durationSec < 1.5) {
            fs.rmSync(destPath, { force: true });
            return null;
          }

          return {
            id: clipId,
            provider: 'nasa',
            externalId: item.nasaId,
            query: item.query,
            tags: item.tags,
            pageUrl: `https://images.nasa.gov/details/${encodeURIComponent(item.nasaId)}`,
            durationSec: Math.round(info.durationSec * 10) / 10,
            width: info.width || 1280,
            height: info.height || 720,
            previewUrl: `/api/jobs/${jobId}/stock/${clipId}`,
            localFilename,
            matchedNiche: item.niche,
          };
        } catch {
          if (fs.existsSync(destPath)) fs.rmSync(destPath, { force: true });
          return null;
        }
      }),
    );
    for (const c of cached) {
      if (c && results.length < maxClips) results.push(c);
    }
  }

  return results;
}

/* ============================================================================
 * 3. INTERNET ARCHIVE API (Public Domain / CC0 MP4 Only, Keyless)
 * ========================================================================== */

interface ArchiveSearchResponse {
  response?: {
    docs?: Array<{
      identifier?: string;
      title?: string;
      licenseurl?: string;
    }>;
  };
}

interface ArchiveMetadataResponse {
  is_dark?: boolean;
  files?: Array<{
    name?: string;
    format?: string;
    size?: string | number;
  }>;
}

function pickBestArchiveMp4File(
  files: NonNullable<ArchiveMetadataResponse['files']>,
): string | null {
  const mp4Candidates = files
    .map((f) => ({
      name: f.name || '',
      format: (f.format || '').toLowerCase(),
      size: Number(f.size) || 0,
    }))
    .filter(
      (f) =>
        f.name.toLowerCase().endsWith('.mp4') &&
        !f.name.startsWith('__') &&
        f.size >= 50_000 &&
        f.size <= MAX_CLIP_BYTES,
    );

  if (mp4Candidates.length === 0) return null;

  // Prefer web-friendly H.264 / MPEG4 derivatives in the 2 MB - 25 MB range
  mp4Candidates.sort((a, b) => {
    const aSweet = a.size >= 1_500_000 && a.size <= 25_000_000 ? 1 : 0;
    const bSweet = b.size >= 1_500_000 && b.size <= 25_000_000 ? 1 : 0;
    if (aSweet !== bSweet) return bSweet - aSweet;
    const aMp4 = /mpeg4|h\.264/.test(a.format) ? 1 : 0;
    const bMp4 = /mpeg4|h\.264/.test(b.format) ? 1 : 0;
    if (aMp4 !== bMp4) return bMp4 - aMp4;
    return a.size - b.size;
  });

  return mp4Candidates[0].name;
}

async function fetchInternetArchiveMontageClips(params: {
  jobId: string;
  stockDir: string;
  queries: Array<{ query: string; niche?: string }>;
  maxClips: number;
  existingClipIds: Set<string>;
}): Promise<MontageClipCandidate[]> {
  const { jobId, stockDir, queries, maxClips, existingClipIds } = params;
  fs.mkdirSync(stockDir, { recursive: true });

  const candidates: Array<{
    identifier: string;
    title: string;
    query: string;
    niche: string;
  }> = [];
  const seenLocal = new Set<string>(existingClipIds);

  for (const qItem of queries) {
    if (candidates.length >= maxClips * 2) break;
    const cleanQ = qItem.query.trim().slice(0, 80) || 'vintage film';
    const luceneTerms = sanitizeLuceneWords(cleanQ);
    const pdLicenses = [
      'licenseurl:"http://creativecommons.org/publicdomain/mark/1.0/"',
      'licenseurl:"https://creativecommons.org/publicdomain/mark/1.0/"',
      'licenseurl:"http://creativecommons.org/publicdomain/zero/1.0/"',
      'licenseurl:"https://creativecommons.org/publicdomain/zero/1.0/"',
      'licenseurl:"http://creativecommons.org/licenses/publicdomain/"',
      'licenseurl:"https://creativecommons.org/licenses/publicdomain/"',
    ].join(' OR ');
    const fullQuery = `(${luceneTerms}) AND mediatype:movies AND (${pdLicenses}) AND (format:MP4 OR format:"MPEG4" OR format:"h.264") AND item_size:[100000 TO 150000000]`;

    try {
      const qs = new URLSearchParams({
        q: fullQuery,
        'fl[]': 'identifier',
        rows: '10',
        page: '1',
        output: 'json',
      });
      qs.append('fl[]', 'title');
      qs.append('fl[]', 'licenseurl');
      qs.append('sort[]', 'downloads desc');

      const res = await fetch(`https://archive.org/advancedsearch.php?${qs.toString()}`, {
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as ArchiveSearchResponse;
      const docs = data.response?.docs || [];
      for (const doc of docs) {
        const id = doc.identifier;
        if (!id) continue;
        const clipId = `ia_${sanitizeClipSuffix(id)}`;
        if (seenLocal.has(clipId)) continue;
        seenLocal.add(clipId);
        candidates.push({
          identifier: id,
          title: String(doc.title || id).slice(0, 80),
          query: cleanQ,
          niche: qItem.niche || 'Public Domain Archive',
        });
        if (candidates.length >= maxClips * 2) break;
      }
    } catch {
      // Skip slow/failed search page and try remaining queries
    }
  }

  const results: MontageClipCandidate[] = [];
  const CONCURRENCY = 3;
  for (let i = 0; i < candidates.length && results.length < maxClips; i += CONCURRENCY) {
    const batch = candidates.slice(i, i + CONCURRENCY);
    const cached = await Promise.all(
      batch.map(async (item): Promise<MontageClipCandidate | null> => {
        const clipId = `ia_${sanitizeClipSuffix(item.identifier)}`;
        const localFilename = `${clipId}.mp4`;
        const destPath = path.join(stockDir, localFilename);

        try {
          if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
            const metaRes = await fetch(
              `https://archive.org/metadata/${encodeURIComponent(item.identifier)}`,
              { signal: AbortSignal.timeout(API_TIMEOUT_MS) },
            );
            if (!metaRes.ok) return null;
            const meta = (await metaRes.json()) as ArchiveMetadataResponse;
            if (meta.is_dark) return null;
            const fileName = pickBestArchiveMp4File(meta.files || []);
            if (!fileName) return null;

            const encodedFile = fileName
              .split('/')
              .map((seg) => encodeURIComponent(seg))
              .join('/');
            const dlUrl = `https://archive.org/download/${encodeURIComponent(item.identifier)}/${encodedFile}`;
            await downloadBoundedMp4ToDisk(dlUrl, destPath);
          }

          const info = await inspectMedia(destPath);
          if (info.durationSec < 1.5) {
            fs.rmSync(destPath, { force: true });
            return null;
          }

          return {
            id: clipId,
            provider: 'internet_archive',
            externalId: item.identifier,
            query: item.query,
            tags: `${item.title}, Public Domain`,
            pageUrl: `https://archive.org/details/${encodeURIComponent(item.identifier)}`,
            durationSec: Math.round(info.durationSec * 10) / 10,
            width: info.width || 1280,
            height: info.height || 720,
            previewUrl: `/api/jobs/${jobId}/stock/${clipId}`,
            localFilename,
            matchedNiche: item.niche,
          };
        } catch {
          if (fs.existsSync(destPath)) fs.rmSync(destPath, { force: true });
          return null;
        }
      }),
    );
    for (const c of cached) {
      if (c && results.length < maxClips) results.push(c);
    }
  }

  return results;
}

/* ============================================================================
 * 4. UNIFIED MULTI-SOURCE ORCHESTRATOR
 * ========================================================================== */

function interleaveGroups<T>(groups: T[][], limit: number): T[] {
  const out: T[] = [];
  let cursor = 0;
  while (out.length < limit) {
    let addedAny = false;
    for (const g of groups) {
      if (cursor < g.length) {
        out.push(g[cursor]);
        addedAny = true;
        if (out.length >= limit) break;
      }
    }
    if (!addedAny) break;
    cursor += 1;
  }
  return out;
}

export async function fetchAndCacheMultiSourceMontageClips(params: {
  jobId: string;
  stockDir: string;
  queries: Array<{ query: string; videoType?: 'all' | 'film' | 'animation'; niche?: string }>;
  preferredOrientation: 'vertical' | 'horizontal' | 'all';
  sourceFilter?: 'all' | StockProvider;
  useExactQueriesOnly?: boolean;
  maxClips?: number;
  existingClips?: MontageClipCandidate[];
}): Promise<MontageClipCandidate[]> {
  const {
    jobId,
    stockDir,
    queries,
    preferredOrientation,
    sourceFilter = 'all',
    useExactQueriesOnly = false,
    maxClips = 10,
    existingClips = [],
  } = params;

  const existingClipIds = new Set<string>(existingClips.map((c) => c.id));
  const existingPixabayIds = new Set<number>(
    existingClips
      .map((c) => c.pixabayId)
      .filter((id): id is number => typeof id === 'number' && Number.isFinite(id)),
  );

  const normalizedQueries = queries.map((q) => ({
    query: q.query,
    videoType: q.videoType || ('all' as const),
    niche: q.niche || q.query,
  }));

  if (sourceFilter === 'pixabay') {
    return fetchAndCachePixabayMontageClips({
      jobId,
      stockDir,
      queries: normalizedQueries,
      preferredOrientation,
      maxClips,
      existingIds: existingPixabayIds,
    });
  }

  if (sourceFilter === 'coverr') {
    return fetchCoverrMontageClips({
      jobId,
      stockDir,
      queries: normalizedQueries,
      preferredOrientation,
      maxClips,
      existingClipIds,
    });
  }

  if (sourceFilter === 'nasa') {
    return fetchNasaMontageClips({
      jobId,
      stockDir,
      queries: normalizedQueries,
      maxClips,
      existingClipIds,
    });
  }

  if (sourceFilter === 'internet_archive') {
    return fetchInternetArchiveMontageClips({
      jobId,
      stockDir,
      queries: normalizedQueries,
      maxClips,
      existingClipIds,
    });
  }

  // 'all' sources: run every available provider in parallel and interleave diverse results
  const tasks: Array<Promise<MontageClipCandidate[]>> = [];

  if (isPixabayConfigured()) {
    tasks.push(
      fetchAndCachePixabayMontageClips({
        jobId,
        stockDir,
        queries: normalizedQueries,
        preferredOrientation,
        maxClips: Math.max(4, Math.ceil(maxClips * 0.5)),
        existingIds: existingPixabayIds,
      }).catch((err) => {
        console.warn('[multi-stock] pixabay skipped:', err instanceof Error ? err.message : err);
        return [];
      }),
    );
  }

  if (isCoverrConfigured()) {
    tasks.push(
      fetchCoverrMontageClips({
        jobId,
        stockDir,
        queries: normalizedQueries,
        preferredOrientation,
        maxClips: Math.max(3, Math.ceil(maxClips * 0.4)),
        existingClipIds,
      }).catch((err) => {
        console.warn('[multi-stock] coverr skipped:', err instanceof Error ? err.message : err);
        return [];
      }),
    );
  }

  // Always include keyless NASA + Internet Archive (Public Domain / CC0) for visual variety
  const nasaQueries =
    useExactQueriesOnly ||
    normalizedQueries.some((q) =>
      /space|planet|star|cosmos|rocket|earth|galaxy|moon|sci-fi|neon|future|night|sky/i.test(
        `${q.query} ${q.niche}`,
      ),
    )
      ? normalizedQueries
      : [{ query: 'earth space stars', niche: 'Space / NASA' }];

  tasks.push(
    fetchNasaMontageClips({
      jobId,
      stockDir,
      queries: nasaQueries,
      maxClips: isPixabayConfigured() || isCoverrConfigured() ? 2 : Math.ceil(maxClips * 0.5),
      existingClipIds,
    }).catch((err) => {
      console.warn('[multi-stock] nasa skipped:', err instanceof Error ? err.message : err);
      return [];
    }),
  );

  const archiveQueries =
    useExactQueriesOnly ||
    normalizedQueries.some((q) =>
      /history|film|retro|vintage|classic|city|documentary|archive|motivation/i.test(
        `${q.query} ${q.niche}`,
      ),
    )
      ? normalizedQueries
      : [normalizedQueries[0] || { query: 'city night motion', niche: 'Public Domain Archive' }];

  tasks.push(
    fetchInternetArchiveMontageClips({
      jobId,
      stockDir,
      queries: archiveQueries,
      maxClips: isPixabayConfigured() || isCoverrConfigured() ? 2 : Math.ceil(maxClips * 0.5),
      existingClipIds,
    }).catch((err) => {
      console.warn('[multi-stock] internet archive skipped:', err instanceof Error ? err.message : err);
      return [];
    }),
  );

  const settled = await Promise.all(tasks);
  return interleaveGroups(settled, maxClips);
}
