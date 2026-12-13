// Typed client for the LexMatches API (same-origin /api; nginx or the Vite dev proxy forwards it).

import { queryClient } from "./queryClient";
import * as offline from "./offline";

const TOKEN_KEY = "lexmatches:token";
/** Last /auth/me response: lets the account line render while the server cannot be reached. */
const USER_KEY = "lexmatches:user";

export interface User {
  id: string;
  email: string;
  created_at: string;
}

export type Status = "pending" | "processing" | "completed" | "failed";

export interface Book {
  id: string;
  title: string;
  original_locale: string;
  target_locale: string;
  source: "pdf" | "text";
  status: Status;
  error: string | null;
  total_pages: number;
  last_read_page: number;
  /** The beginning of the first page (library list only). */
  preview?: string | null;
  created_at: string;
  updated_at: string;
}

export interface WordPair {
  original: string;
  translation: string;
}

export interface TranslatedSentence {
  source: string;
  /** Natural translation of the whole sentence. */
  translation: string;
  /** Paragraph index on the page: sentences with the same value form one paragraph. */
  paragraph: number;
  repaired?: boolean;
}

/**
 * docs/ARCHITECTURE.md "Translation data contract (v2)". Index-aligned arrays, one entry per sentence;
 * null = not translated yet. Legacy v1 (no `version`): lines[i] = pairs of the i-th visual line, no sentences.
 */
export interface TranslationData {
  version?: number;
  lines: (WordPair[] | null)[];
  sentences?: (TranslatedSentence | null)[];
  fullTranslation?: string;
}

export interface PageImage {
  data: string;
  position?: number;
}

export interface Page {
  id: string;
  book_id: string;
  /** Reading-unit index (1-based). Not necessarily the PDF page: see source_page_start. */
  page_number: number;
  /** First/last PDF page this reading unit comes from (newer ingestion); absent = page_number. */
  source_page_start?: number | null;
  source_page_end?: number | null;
  original_text: string;
  blocks: unknown | null;
  translated_data: TranslationData | null;
  images: PageImage[];
  status: Status;
  error: string | null;
  progress: { done: number; total: number };
  created_at: string;
  updated_at: string;
}

export interface SearchResult {
  pageNumber: number;
  snippet: string;
  matchCount: number;
}

export interface Subscription {
  billing_enabled: boolean;
  subscribed: boolean;
  unlimited: boolean;
  freePages: number;
  product_id?: string | null;
  subscription_end?: string | null;
}

export interface ProgressData {
  books: { id: string; title: string; total_pages: number }[];
  sessions: { book_id: string; page_number: number; translation_toggle_clicks: number; words: number }[];
}

export interface TtsClip {
  audio_url: string;
  content_type: string;
  duration: number;
  /** words[i] = [start, end] seconds of the i-th whitespace token of the requested text; null = silent token */
  words: ([number, number] | null)[];
  voice: string;
  provider: string;
  cached: boolean;
}

export interface TtsVoiceStatus {
  language: string;
  provider: string;
  voice: string | null;
  state: "ready" | "loading" | "downloading" | "missing" | "error" | "unavailable";
  progress?: number;
  error?: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const getToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
};

const setToken = (token: string | null) => {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
  // Another user may sign in on this browser: never show the previous user's cached data.
  queryClient.clear();
  // Offline records are keyed by user id and every read filters on it, so one account can never
  // read another's. Signing in also deletes whatever the previous account left behind.
  if (token) void offline.pruneOtherUsers();
};

export const isLoggedIn = () => Boolean(getToken());

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`/api${path}`, { ...init, headers });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") message = body.detail;
      else if (Array.isArray(body?.detail)) message = body.detail.map((d: { msg?: string }) => d.msg).join(", ");
    } catch {
      /* non-JSON error */
    }
    if (res.status === 401 && token) setToken(null);
    throw new ApiError(res.status, message || `Request failed (${res.status})`);
  }
  return res;
}

/**
 * True when the request did not reach the server at all. `fetch` rejects with a TypeError for a
 * dropped connection, a DNS failure or an offline device; an ApiError means the server answered
 * (401, 404, 500) and the cached copy must not stand in for that.
 */
const unreachable = (error: unknown): boolean => !(error instanceof ApiError) && (error instanceof TypeError || !navigator.onLine);

/** Try the server; fall back to the offline copy only when the server could not be reached. */
async function orOffline<T>(live: () => Promise<T>, cached: () => Promise<T | null>): Promise<T> {
  try {
    return await live();
  } catch (error) {
    if (!unreachable(error)) throw error;
    const fallback = await cached();
    if (fallback === null || (Array.isArray(fallback) && fallback.length === 0)) throw error;
    return fallback;
  }
}

const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await request(path, init)).json();
const send = <T>(method: string, path: string, body?: unknown) =>
  json<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

interface AuthResponse {
  token: string;
  user: User;
}

export const api = {
  // auth
  authConfig: () => json<{ signup_open: boolean; turnstile_site_key: string | null }>("/auth/config"),
  async signUp(email: string, password: string, captcha?: string | null) {
    const r = await send<AuthResponse>("POST", "/auth/signup", { email, password, captcha: captcha ?? undefined });
    setToken(r.token);
    return r.user;
  },
  async signIn(email: string, password: string) {
    const r = await send<AuthResponse>("POST", "/auth/login", { email, password });
    setToken(r.token);
    return r.user;
  },
  /** Deliberate sign-out: the books saved on this device go too (a session that merely expired
   *  does not come through here, so the weekly token refresh costs the reader nothing). */
  signOut() {
    setToken(null);
    void offline.clearAll();
    try {
      localStorage.removeItem(USER_KEY);
    } catch {
      /* ignore */
    }
  },
  me: () =>
    orOffline(
      async () => {
        const user = await json<User>("/auth/me");
        try {
          localStorage.setItem(USER_KEY, JSON.stringify(user));
        } catch {
          /* ignore */
        }
        return user;
      },
      async () => {
        try {
          const stored = localStorage.getItem(USER_KEY);
          return stored ? (JSON.parse(stored) as User) : null;
        } catch {
          return null;
        }
      },
    ),

  // books. The reads the reader depends on fall back to the offline copy (src/lib/offline.ts) and,
  // on the way through, refresh it for the books the reader asked to keep.
  listBooks: () =>
    orOffline(
      async () => {
        const books = await json<Book[]>("/books");
        void Promise.all(books.map((b) => offline.refreshBook(b)));
        return books;
      },
      async () => (await offline.savedBooks()).map((s) => s.book),
    ),
  getBook: (id: string) =>
    orOffline(
      async () => {
        const book = await json<Book>(`/books/${id}`);
        void offline.refreshBook(book);
        return book;
      },
      () => offline.cachedBook(id),
    ),
  /** Any supported file (PDF, EPUB, FB2, DOCX, ODT, RTF, Markdown, HTML, TXT); the server sniffs the format. */
  uploadBook(file: File, title: string, originalLocale: string, targetLocale: string) {
    const form = new FormData();
    form.append("title", title);
    form.append("original_locale", originalLocale);
    form.append("target_locale", targetLocale);
    form.append("file", file, file.name || "book");
    return json<Book>("/books", { method: "POST", body: form });
  },
  createTextBook: (title: string, originalLocale: string, targetLocale: string, text: string) =>
    send<Book>("POST", "/books/text", { title, original_locale: originalLocale, target_locale: targetLocale, text }),
  /** A web page: fetched, cleaned (navigation, ads, comments removed) and split into pages by the server. */
  importUrl: (url: string, title: string, originalLocale: string, targetLocale: string) =>
    send<Book>("POST", "/books/import", { url, title: title || null, original_locale: originalLocale, target_locale: targetLocale }),
  updateBook: (id: string, patch: { last_read_page?: number; title?: string; target_locale?: string }) => send<Book>("PATCH", `/books/${id}`, patch),
  deleteBook: (id: string) => request(`/books/${id}`, { method: "DELETE" }),
  async getPdfBlob(id: string) {
    return (await request(`/books/${id}/pdf`)).blob();
  },
  getPages(bookId: string, opts: { numbers?: number[]; status?: Status } = {}) {
    const params = new URLSearchParams();
    if (opts.numbers) params.set("numbers", opts.numbers.join(","));
    if (opts.status) params.set("status", opts.status);
    const qs = params.toString();
    return orOffline(
      async () => {
        const pages = await json<Page[]>(`/books/${bookId}/pages${qs ? `?${qs}` : ""}`);
        void offline.cachePagesIfSaved(bookId, pages);
        return pages;
      },
      () => (opts.numbers ? offline.cachedPages(bookId, opts.numbers) : Promise.resolve(null)),
    );
  },
  /** Page numbers only: used before fetching a whole book page by page (offline download, export). */
  pageNumbers: (bookId: string, status?: Status) =>
    json<number[]>(`/books/${bookId}/page-numbers${status ? `?status=${status}` : ""}`),
  getStats: (bookId: string) =>
    orOffline(
      () => json<{ translated: number; total: number }>(`/books/${bookId}/stats`),
      () => offline.cachedStats(bookId),
    ),
  resetFailed: (bookId: string) => send<{ reset: number }>("POST", `/books/${bookId}/reset-failed`),
  search: (bookId: string, q: string) => json<SearchResult[]>(`/books/${bookId}/search?q=${encodeURIComponent(q)}`),
  async exportHtml(bookId: string, pageNumbers: number[]) {
    const res = await request(`/books/${bookId}/export`, {
      method: "POST",
      body: JSON.stringify({ pageNumbers, format: "html" }),
    });
    return res.text();
  },

  // pages
  getPage: (id: string) => json<Page>(`/pages/${id}`),
  translatePage: (id: string) =>
    send<{ status: Status; started: boolean; done: number; total: number }>("POST", `/pages/${id}/translate`),

  // reading sessions / progress
  saveReadingSession: (body: { book_id: string; page_number: number; translation_toggle_clicks: number; session_date?: string }) =>
    send<{ ok: boolean }>("POST", "/reading-sessions", body),
  getProgress: () => json<ProgressData>("/progress"),

  // tts (used by src/features/audio): clip metadata + word timings, then the audio itself
  ttsPrepare: (language?: string) => send<TtsVoiceStatus>("POST", "/tts/prepare", { language }),
  ttsClip: (text: string, language?: string, bookId?: string) =>
    send<TtsClip>("POST", "/tts", { text, language, book_id: bookId }),
  async ttsAudio(audioUrl: string) {
    return (await request(audioUrl.replace(/^\/api/, ""))).blob();
  },

  // billing
  getSubscription: () => json<Subscription>("/subscription"),
  createCheckout: () => send<{ url: string }>("POST", "/billing/checkout"),
  customerPortal: () => send<{ url: string }>("POST", "/billing/portal"),
};
