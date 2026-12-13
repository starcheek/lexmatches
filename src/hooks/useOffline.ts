import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { Book } from "@/lib/api";
import * as offline from "@/lib/offline";
import { downloadBook, type SyncProgress } from "@/lib/offlineSync";

/** Whether the browser thinks it can reach the network. Optimistic: a captive portal still reads online. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

export interface OfflineBookState {
  /** null until the first read of the store finishes. */
  meta: offline.OfflineBook | null;
  loading: boolean;
  busy: boolean;
  progress: SyncProgress | null;
  supported: boolean;
  download: (opts?: { audio?: boolean }) => Promise<void>;
  remove: () => Promise<void>;
  setAudio: (on: boolean) => Promise<void>;
}

/** Keeping one book on the device: its stored state and the two actions that change it. */
export function useOfflineBook(book: Book | undefined): OfflineBookState {
  const bookId = book?.id;
  const [meta, setMeta] = useState<offline.OfflineBook | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SyncProgress | null>(null);

  const refresh = useCallback(async () => {
    if (!bookId) return;
    setMeta(await offline.savedBook(bookId));
    setLoading(false);
  }, [bookId]);

  useEffect(() => {
    setLoading(true);
    void refresh();
  }, [refresh]);

  const download = useCallback(
    async (opts: { audio?: boolean } = {}) => {
      if (!book || busy) return;
      setBusy(true);
      setProgress({ done: 0, total: 0 });
      try {
        const result = await downloadBook(book, { audio: opts.audio, onProgress: setProgress });
        if (result.pages === 0) {
          await offline.removeBook(book.id);
          toast.info("Translate a page first — only translated pages can be read offline");
        } else {
          toast.success(
            `“${book.title}” is on this device: ${result.pages} page${result.pages > 1 ? "s" : ""}, ${offline.formatBytes(result.bytes)}`,
          );
        }
      } catch (error) {
        await offline.removeBook(book.id).catch(() => undefined);
        toast.error(error instanceof Error ? error.message : "Could not save this book for offline reading");
      } finally {
        setBusy(false);
        setProgress(null);
        void refresh();
      }
    },
    [book, busy, refresh],
  );

  const remove = useCallback(async () => {
    if (!bookId) return;
    setBusy(true);
    try {
      await offline.removeBook(bookId);
      toast.success("Removed from this device");
    } finally {
      setBusy(false);
      void refresh();
    }
  }, [bookId, refresh]);

  // Clips are kept as they are played, not fetched in advance: synthesising a whole book would be
  // minutes of server CPU and hundreds of megabytes for audio the reader may never reach.
  const setAudio = useCallback(
    async (on: boolean) => {
      if (!book) return;
      await offline.putBook(book, { audio: on });
      void refresh();
    },
    [book, refresh],
  );

  return { meta, loading, busy, progress, supported: offline.offlineSupported(), download, remove, setAudio };
}

/** The books this browser holds for the signed-in user (library list badges). */
export function useOfflineBooks(): { ids: Set<string>; refresh: () => void } {
  const [ids, setIds] = useState<Set<string>>(new Set());
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void offline.savedBooks().then((books) => !cancelled && setIds(new Set(books.map((b) => b.bookId))));
    return () => {
      cancelled = true;
    };
  }, [tick]);
  return { ids, refresh: useCallback(() => setTick((n) => n + 1), []) };
}
