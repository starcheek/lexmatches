/**
 * Offline store for book content (IndexedDB).
 *
 * Why this is not a service-worker cache: the retired `sw.js` cached authenticated `/api` GETs by
 * URL, so a second account on the same browser was served the first account's books. Here every
 * record is written by the app under a key that starts with the signed-in user's id, every read
 * filters by that id, and signing out deletes the lot. The service worker holds only the public
 * build output and never touches `/api` (public/sw.js).
 *
 * Nothing here may throw: offline storage is a convenience and a browser can refuse all of it
 * (private window, blocked site data, full disk). Every function degrades to "no cached copy".
 */
import type { Book, Page, TtsClip } from "./api";

const DB_NAME = "lexmatches-offline";
const DB_VERSION = 1;
const BOOKS = "books";
const PAGES = "pages";
const AUDIO = "audio";

export interface OfflineBook {
  key: string; // `${uid}:${bookId}`
  uid: string;
  bookId: string;
  book: Book;
  pages: number; // pages stored
  bytes: number;
  savedAt: number;
  audio: boolean; // audio clips are kept for this book
}

interface StoredPage {
  key: string; // `${uid}:${bookId}:${pageNumber}`
  bookKey: string;
  pageNumber: number;
  page: Page;
  bytes: number;
}

interface StoredAudio {
  key: string; // `${uid}:${lang}:${hash}`
  bookKey: string;
  clip: Omit<TtsClip, "audio_url">;
  blob: Blob;
  bytes: number;
}

export const offlineSupported = () => typeof indexedDB !== "undefined";

/**
 * The signed-in user's id, read from the JWT payload. It is only a namespace for local records —
 * the server still verifies the signature on every request — so an unverified decode is enough.
 */
export function currentUid(): string | null {
  try {
    const token = localStorage.getItem("lexmatches:token");
    const payload = token?.split(".")[1];
    if (!payload) return null;
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const sub = JSON.parse(json)?.sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!offlineSupported()) return Promise.reject(new Error("no indexedDB"));
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BOOKS)) db.createObjectStore(BOOKS, { keyPath: "key" });
        if (!db.objectStoreNames.contains(PAGES)) {
          db.createObjectStore(PAGES, { keyPath: "key" }).createIndex("byBook", "bookKey");
        }
        if (!db.objectStoreNames.contains(AUDIO)) {
          db.createObjectStore(AUDIO, { keyPath: "key" }).createIndex("byBook", "bookKey");
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          dbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("indexedDB blocked"));
    }).catch((e) => {
      dbPromise = null;
      throw e;
    });
  }
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | null): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error("aborted"));
        tx.oncomplete = () => resolve((req?.result ?? undefined) as T);
      }),
  );
}

/** Every call is best-effort: a failure means "not available offline", never a broken screen. */
const safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
  try {
    return await p;
  } catch {
    return fallback;
  }
};

const bookKey = (uid: string, bookId: string) => `${uid}:${bookId}`;
const pageKey = (uid: string, bookId: string, n: number) => `${uid}:${bookId}:${n}`;
const sizeOf = (value: unknown) => {
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
};

/**
 * Key of a stored TTS clip: the exact text and language that produced it. The text goes in whole
 * rather than hashed — a clip is at most a few hundred characters, and a hash collision would play
 * one sentence's audio over another's.
 */
const audioKey = (uid: string, language: string, text: string) => `${uid}:${language}:${text}`;

// ---------------------------------------------------------------- reads

export async function savedBooks(): Promise<OfflineBook[]> {
  const uid = currentUid();
  if (!uid) return [];
  const all = await safe(run<OfflineBook[]>(BOOKS, "readonly", (s) => s.getAll()), []);
  return all.filter((b) => b.uid === uid).sort((a, b) => b.savedAt - a.savedAt);
}

export async function savedBook(bookId: string): Promise<OfflineBook | null> {
  const uid = currentUid();
  if (!uid) return null;
  const row = await safe(run<OfflineBook | undefined>(BOOKS, "readonly", (s) => s.get(bookKey(uid, bookId))), undefined);
  return row && row.uid === uid ? row : null;
}

export async function cachedBook(bookId: string): Promise<Book | null> {
  return (await savedBook(bookId))?.book ?? null;
}

export async function cachedPages(bookId: string, numbers: number[]): Promise<Page[]> {
  const uid = currentUid();
  if (!uid) return [];
  const rows = await safe(
    open().then(
      (db) =>
        new Promise<StoredPage[]>((resolve, reject) => {
          const tx = db.transaction(PAGES, "readonly");
          const store = tx.objectStore(PAGES);
          const out: StoredPage[] = [];
          numbers.forEach((n) => {
            const req = store.get(pageKey(uid, bookId, n));
            req.onsuccess = () => req.result && out.push(req.result as StoredPage);
          });
          tx.oncomplete = () => resolve(out);
          tx.onerror = () => reject(tx.error);
        }),
    ),
    [],
  );
  return rows.map((r) => r.page).sort((a, b) => a.page_number - b.page_number);
}

/** Pages are stored only when they were completed, so this is the offline "n of N" count. */
export async function cachedStats(bookId: string): Promise<{ translated: number; total: number } | null> {
  const meta = await savedBook(bookId);
  return meta ? { translated: meta.pages, total: meta.book.total_pages } : null;
}

// ---------------------------------------------------------------- writes

/**
 * Store pages and report what changed, so the book's totals can be adjusted without rescanning
 * every page it holds (this runs on each page turn and on every poll while a page translates).
 */
export async function putPages(bookId: string, pages: Page[]): Promise<{ added: number; bytes: number }> {
  const uid = currentUid();
  if (!uid || !pages.length) return { added: 0, bytes: 0 };
  const key = bookKey(uid, bookId);
  return safe(
    open().then(
      (db) =>
        new Promise<{ added: number; bytes: number }>((resolve, reject) => {
          const tx = db.transaction(PAGES, "readwrite");
          const store = tx.objectStore(PAGES);
          let added = 0;
          let bytes = 0;
          pages.forEach((page) => {
            const record: StoredPage = {
              key: pageKey(uid, bookId, page.page_number),
              bookKey: key,
              pageNumber: page.page_number,
              page,
              bytes: sizeOf(page),
            };
            const existing = store.get(record.key);
            existing.onsuccess = () => {
              const old = existing.result as StoredPage | undefined;
              if (!old) added += 1;
              bytes += record.bytes - (old?.bytes ?? 0);
              store.put(record);
            };
          });
          tx.oncomplete = () => resolve({ added, bytes });
          tx.onerror = () => reject(tx.error);
        }),
    ),
    { added: 0, bytes: 0 },
  );
}

export async function putBook(book: Book, opts: { audio?: boolean } = {}): Promise<void> {
  const uid = currentUid();
  if (!uid) return;
  const key = bookKey(uid, book.id);
  const existing = await savedBook(book.id);
  const { pages, bytes } = await bookSize(key);
  const record: OfflineBook = {
    key,
    uid,
    bookId: book.id,
    book,
    pages,
    bytes,
    savedAt: Date.now(),
    audio: opts.audio ?? existing?.audio ?? false,
  };
  await safe(run(BOOKS, "readwrite", (s) => s.put(record)), undefined);
}

/**
 * Refresh the stored copy of a book the reader already has offline (never adds a new one). Only the
 * book row is rewritten — the page and audio totals are left as they are, so this stays cheap on the
 * library poll.
 */
export async function refreshBook(book: Book): Promise<void> {
  const existing = await savedBook(book.id);
  if (!existing) return;
  await safe(run(BOOKS, "readwrite", (s) => s.put({ ...existing, book })), undefined);
}

/** Store pages only for books the reader asked to keep offline; everything else is a no-op. */
export async function cachePagesIfSaved(bookId: string, pages: Page[]): Promise<void> {
  const existing = await savedBook(bookId);
  if (!existing) return;
  const keep = pages.filter((p) => p.status === "completed");
  if (!keep.length) return;
  const { added, bytes } = await putPages(bookId, keep);
  if (!added && !bytes) return;
  await safe(
    run(BOOKS, "readwrite", (s) =>
      s.put({ ...existing, pages: existing.pages + added, bytes: Math.max(0, existing.bytes + bytes) }),
    ),
    undefined,
  );
}

async function bookSize(key: string): Promise<{ pages: number; bytes: number }> {
  const count = await safe(
    open().then(
      (db) =>
        new Promise<{ pages: number; bytes: number }>((resolve, reject) => {
          const tx = db.transaction([PAGES, AUDIO], "readonly");
          let pages = 0;
          let bytes = 0;
          for (const store of [PAGES, AUDIO]) {
            const cursorReq = tx.objectStore(store).index("byBook").openCursor(IDBKeyRange.only(key));
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (!cursor) return;
              const value = cursor.value as StoredPage | StoredAudio;
              bytes += value.bytes ?? 0;
              if (store === PAGES) pages += 1;
              cursor.continue();
            };
          }
          tx.oncomplete = () => resolve({ pages, bytes });
          tx.onerror = () => reject(tx.error);
        }),
    ),
    { pages: 0, bytes: 0 },
  );
  return count;
}

// ---------------------------------------------------------------- audio

export async function cachedAudio(language: string, text: string): Promise<{ clip: Omit<TtsClip, "audio_url">; blob: Blob } | null> {
  const uid = currentUid();
  if (!uid) return null;
  const row = await safe(
    run<StoredAudio | undefined>(AUDIO, "readonly", (s) => s.get(audioKey(uid, language, text))),
    undefined,
  );
  return row ? { clip: row.clip, blob: row.blob } : null;
}

/** Called after a clip has been played: a page read once can be read again offline. */
export async function putAudio(bookId: string, language: string, text: string, clip: TtsClip, blob: Blob): Promise<void> {
  const uid = currentUid();
  if (!uid) return;
  const meta = await savedBook(bookId);
  if (!meta?.audio) return; // only for books kept offline with audio switched on
  const { audio_url: _url, ...rest } = clip;
  const record: StoredAudio = {
    key: audioKey(uid, language, text),
    bookKey: bookKey(uid, bookId),
    clip: rest,
    blob,
    bytes: blob.size,
  };
  const existing = await safe(run<StoredAudio | undefined>(AUDIO, "readonly", (s) => s.get(record.key)), undefined);
  await safe(run(AUDIO, "readwrite", (s) => s.put(record)), undefined);
  // Audio is most of what a saved book weighs: keep the figure the reader is shown in step with it.
  const delta = record.bytes - (existing?.bytes ?? 0);
  if (delta) await safe(run(BOOKS, "readwrite", (s) => s.put({ ...meta, bytes: Math.max(0, meta.bytes + delta) })), undefined);
}

// ---------------------------------------------------------------- removal

export async function removeBook(bookId: string): Promise<void> {
  const uid = currentUid();
  if (!uid) return;
  const key = bookKey(uid, bookId);
  await safe(
    open().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction([BOOKS, PAGES, AUDIO], "readwrite");
          tx.objectStore(BOOKS).delete(key);
          for (const store of [PAGES, AUDIO]) {
            const cursorReq = tx.objectStore(store).index("byBook").openCursor(IDBKeyRange.only(key));
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (!cursor) return;
              cursor.delete();
              cursor.continue();
            };
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        }),
    ),
    undefined,
  );
}

/**
 * Drop everything belonging to any other account. Called when someone signs in: reads already
 * filter on the user id, so this is the second lock rather than the first, and it also stops one
 * reader's downloads taking up the next reader's storage budget.
 */
export async function pruneOtherUsers(): Promise<void> {
  const uid = currentUid();
  if (!uid) return;
  const books = await safe(run<OfflineBook[]>(BOOKS, "readonly", (s) => s.getAll()), []);
  const strangers = books.filter((b) => b.uid !== uid);
  if (!strangers.length) return;
  await safe(
    open().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction([BOOKS, PAGES, AUDIO], "readwrite");
          for (const book of strangers) {
            tx.objectStore(BOOKS).delete(book.key);
            for (const store of [PAGES, AUDIO]) {
              const cursorReq = tx.objectStore(store).index("byBook").openCursor(IDBKeyRange.only(book.key));
              cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (!cursor) return;
                cursor.delete();
                cursor.continue();
              };
            }
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        }),
    ),
    undefined,
  );
}

/**
 * Everything, for every user on this browser. Signing out on purpose means "leave nothing here";
 * a session that merely expired does not come through here, so a week-old token does not cost the
 * reader their downloads (pruneOtherUsers covers the case where someone else signs in next).
 */
export async function clearAll(): Promise<void> {
  dbPromise?.then((db) => db.close()).catch(() => undefined);
  dbPromise = null;
  await safe(
    new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve(); // another tab holds it; it is emptied when that tab closes
    }),
    undefined,
  );
}

// ---------------------------------------------------------------- storage budget

export async function usage(): Promise<{ used: number; quota: number; persisted: boolean }> {
  let used = 0;
  let quota = 0;
  try {
    const estimate = await navigator.storage?.estimate?.();
    used = estimate?.usage ?? 0;
    quota = estimate?.quota ?? 0;
  } catch {
    /* unsupported */
  }
  let persisted = false;
  try {
    persisted = (await navigator.storage?.persisted?.()) ?? false;
  } catch {
    /* unsupported */
  }
  return { used, quota, persisted };
}

/**
 * Ask the browser not to evict this origin under storage pressure. Chrome grants it silently to
 * installed or frequently used sites; Safari does not implement it, and applies its own cap on
 * script-writable storage (roughly 7 days without a visit) unless the app is on the Home Screen.
 */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export const formatBytes = (n: number): string => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} kB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
};
