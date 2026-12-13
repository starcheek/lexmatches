/**
 * Taking a book offline: fetch every translated page in batches, store it (src/lib/offline.ts) and
 * ask the service worker for the rest of the build so the reader also *starts* without a network.
 *
 * Only completed pages are stored. Translating is a server job, so a page that has never been
 * translated cannot become readable offline; the reader is told that rather than shown an empty page.
 */
import { api, type Book } from "./api";
import * as offline from "./offline";

const BATCH = 10; // pages per request: a whole book in one response can be tens of megabytes

export interface SyncProgress {
  done: number;
  total: number;
}

/** Ask the worker to cache the lazily loaded chunks (pdf viewer, charts) too. Resolves either way. */
export function cacheAppShell(timeoutMs = 20000): Promise<boolean> {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      clearTimeout(timer);
      resolve(ok);
    };
    const onMessage = (event: MessageEvent) => event.data?.type === "SHELL_CACHED" && done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    navigator.serviceWorker.addEventListener("message", onMessage);
    worker.postMessage({ type: "CACHE_SHELL" });
  });
}

/**
 * Download a book for offline reading. Safe to run again: pages already stored are refetched and
 * overwritten, so a second run also picks up pages translated since the first.
 */
export async function downloadBook(
  book: Book,
  opts: { audio?: boolean; signal?: AbortSignal; onProgress?: (p: SyncProgress) => void } = {},
): Promise<{ pages: number; bytes: number }> {
  const { signal, onProgress } = opts;
  // Mark it saved first: api.getPages caches what it fetches for books that are already marked.
  await offline.putBook(book, { audio: opts.audio });
  void offline.requestPersistence();

  const numbers = await api.pageNumbers(book.id, "completed");
  let done = 0;
  onProgress?.({ done, total: numbers.length });

  for (let i = 0; i < numbers.length; i += BATCH) {
    if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
    const slice = numbers.slice(i, i + BATCH);
    const pages = await api.getPages(book.id, { numbers: slice });
    await offline.putPages(
      book.id,
      pages.filter((page) => page.status === "completed"),
    );
    done += slice.length;
    onProgress?.({ done, total: numbers.length });
  }

  await offline.putBook(book, { audio: opts.audio }); // recounts pages and bytes
  await cacheAppShell();
  const meta = await offline.savedBook(book.id);
  return { pages: meta?.pages ?? 0, bytes: meta?.bytes ?? 0 };
}

export const removeDownload = offline.removeBook;
