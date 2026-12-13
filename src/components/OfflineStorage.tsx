import { useCallback, useEffect, useState } from "react";
import { HardDrive, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import * as offline from "@/lib/offline";

/** What this browser is holding for offline reading, and the one button that empties it. */
export function OfflineStorage() {
  const [books, setBooks] = useState<offline.OfflineBook[]>([]);
  const [space, setSpace] = useState<{ used: number; quota: number; persisted: boolean } | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const [saved, usage] = await Promise.all([offline.savedBooks(), offline.usage()]);
    setBooks(saved);
    setSpace(usage);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!offline.offlineSupported()) return null;

  const total = books.reduce((sum, b) => sum + b.bytes, 0);

  const removeOne = async (book: offline.OfflineBook) => {
    await offline.removeBook(book.bookId);
    toast.success(`“${book.book.title}” removed from this device`);
    void refresh();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Offline reading</CardTitle>
        <CardDescription>
          Books you keep on this device, readable with no connection. Open a book and use “Make available offline” in
          its ⋮ menu to add one. Only translated pages are saved — translating always needs a connection.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading" />
        ) : books.length === 0 ? (
          <p className="text-sm text-muted-foreground">No books are saved on this device.</p>
        ) : (
          <ul className="divide-y rounded-md border" data-testid="offline-book-list">
            {books.map((b) => (
              <li key={b.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium">{b.book.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {b.pages} page{b.pages === 1 ? "" : "s"} · {offline.formatBytes(b.bytes)}
                    {b.audio && " · audio kept"}
                  </p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => void removeOne(b)} aria-label={`Remove ${b.book.title}`}>
                  <Trash2 /> Remove
                </Button>
              </li>
            ))}
          </ul>
        )}

        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <HardDrive className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {offline.formatBytes(total)} in {books.length} book{books.length === 1 ? "" : "s"}
            {space && space.quota > 0 && ` · this site may use about ${offline.formatBytes(space.quota)} here`}
            {space && !space.persisted && (
              <>
                {" "}
                · the browser may clear this when the device runs low on space. Installing the app (“Add to Home
                Screen”, or “Install” in the address bar) makes it much less likely.
              </>
            )}
          </span>
        </p>
      </CardContent>
    </Card>
  );
}
