import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

/**
 * Offline reading. The worker caches the built frontend only and never touches `/api` — see the
 * warning at the top of public/sw.js for the cross-user leak that rule exists to prevent. Book
 * content is cached separately by the app, per user, in IndexedDB (src/lib/offline.ts).
 *
 * Only the built app registers it: `npm run dev` serves unbundled modules, and a worker left over
 * from testing a production build would shadow them, so dev tears any registration down instead.
 */
if ("serviceWorker" in navigator) {
  if (import.meta.env.PROD) {
    window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => undefined));
  } else {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => regs.forEach((r) => void r.unregister()))
      .catch(() => undefined);
  }
}

createRoot(document.getElementById("root")!).render(<App />);
