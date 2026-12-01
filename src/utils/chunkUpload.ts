export async function parseJsonPayload<T>(res: Response): Promise<T> {
  const text = await res.text();
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const looksLikeHtml = text.trimStart().startsWith('<');
    throw new Error(
      looksLikeHtml
        ? 'HTML_PROXY_RESPONSE'
        : `Unexpected server response (${res.status}). Please try again.`,
    );
  }
  const parsed = JSON.parse(text) as T & { error?: string };
  if (!res.ok) {
    throw new Error(parsed.error || `Server returned status ${res.status}. Please try again.`);
  }
  return parsed;
}

export function uploadChunkXhr(
  url: string,
  chunk: Blob,
  onChunkProgress: (loadedBytes: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onChunkProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      const ct = xhr.getResponseHeader('content-type') || '';
      if (xhr.status >= 200 && xhr.status < 300 && ct.includes('application/json')) {
        resolve();
        return;
      }
      if (xhr.responseText.trimStart().startsWith('<')) {
        reject(new Error('HTML_PROXY_RESPONSE'));
        return;
      }
      try {
        const parsed = JSON.parse(xhr.responseText) as { error?: string };
        reject(new Error(parsed.error || `Upload failed (${xhr.status}).`));
      } catch {
        reject(new Error(`Upload failed (${xhr.status}). Please try again.`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Connection interrupted while uploading. Please try again.'));
    };

    xhr.send(chunk);
  });
}

export async function uploadFileChunksWithRetry(params: {
  file: File;
  buildChunkUrl: (offset: number) => string;
  chunkSize?: number;
  onBytesLoaded: (loadedBytes: number) => void;
}): Promise<void> {
  const { file, buildChunkUrl, chunkSize = 4 * 1024 * 1024, onBytesLoaded } = params;
  let offset = 0;

  while (offset < file.size) {
    const end = Math.min(file.size, offset + chunkSize);
    const slice = file.slice(offset, end);
    const url = buildChunkUrl(offset);

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await uploadChunkXhr(url, slice, (loaded) => {
          onBytesLoaded(offset + loaded);
        });
        break;
      } catch (err) {
        if (err instanceof Error && err.message === 'HTML_PROXY_RESPONSE' && attempt < 2) {
          await new Promise((r) => setTimeout(r, 1400));
          continue;
        }
        throw err;
      }
    }
    offset = end;
    onBytesLoaded(offset);
  }
}

export async function postJsonWithProxyRetry<T>(
  url: string,
  payload: Record<string, unknown>,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return await parseJsonPayload<T>(res);
    } catch (err) {
      if (err instanceof Error && err.message === 'HTML_PROXY_RESPONSE' && attempt < 2) {
        await new Promise((r) => setTimeout(r, 1400));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Could not reach studio server. Please try again.');
}
