import { expect, test, type Page } from "@playwright/test";
import { removeSampleBooks } from "./sample";

// Offline reading: the service worker caches the build, the app caches book content per user in
// IndexedDB. The first test is a security test — see the warning at the top of public/sw.js.

const PASTED = `Le chat dort sur le tapis. Il fait très chaud aujourd'hui.

Le soleil brille et les oiseaux chantent dans le jardin. C'est une belle journée.`;

async function signUp(page: Page, tag: string): Promise<string> {
  const email = `e2e-${tag}-${Date.now()}@example.com`;
  await page.goto("/auth");
  await page.getByRole("tab", { name: "Sign Up" }).click();
  await page.locator("#signup-email").fill(email);
  await page.locator("#signup-password").fill("e2e-password-123");
  await page.getByRole("button", { name: "Create Account" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await removeSampleBooks(page);
  return email;
}

/** Every URL this browser has in a Cache Storage bucket. */
const cachedUrls = (page: Page) =>
  page.evaluate(async () => {
    const out: string[] = [];
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      for (const request of await cache.keys()) out.push(request.url);
    }
    return out;
  });

async function waitForServiceWorker(page: Page) {
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 30_000 });
}

async function pasteBook(page: Page, title: string) {
  await page.getByRole("button", { name: /Paste Text/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#text-title").fill(title);
  await dialog.locator("#pasted-text").fill(PASTED);
  await dialog.getByRole("button", { name: "Add text" }).click();
  await expect(page).toHaveURL(/\/read\//, { timeout: 60_000 });
  // The reader's help opens the first time this browser opens a book; dismiss it.
  const intro = page.getByTestId("reader-help");
  if (await intro.isVisible().catch(() => false)) {
    await intro.getByRole("button", { name: "Got it" }).click();
    await expect(intro).toBeHidden();
  }
}

test("the service worker never caches an API response", async ({ page }) => {
  await signUp(page, "sw-scope");
  await waitForServiceWorker(page);
  await pasteBook(page, "Offline scope (e2e)");
  await page.getByRole("button", { name: "Translate page" }).click();
  await page.waitForTimeout(3000); // let the reader poll /api a few times
  await page.goto("/dashboard");
  await page.waitForTimeout(1000);

  const urls = await cachedUrls(page);
  const api = urls.filter((u) => new URL(u).pathname.startsWith("/api"));
  // If this fails, a fetch handler in public/sw.js started answering authenticated requests and two
  // accounts on one browser can see each other's books. Fix the worker, do not relax the test.
  expect(api, `API responses must never be cached, found: ${api.join(", ")}`).toEqual([]);
  expect(urls.some((u) => new URL(u).pathname.startsWith("/assets/"))).toBe(true);
});

test("a saved book can be read with the network down", async ({ page, context }) => {
  await signUp(page, "offline");
  await waitForServiceWorker(page);
  await pasteBook(page, "Offline book (e2e)");

  // Translate the first page so there is something to save (only completed pages are stored).
  await page.getByRole("button", { name: /Translate page/ }).click();
  await expect(page.locator(".chunk").first()).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId("translation-progress")).toBeHidden({ timeout: 180_000 });

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByTestId("offline-toggle").click();
  await expect(page.getByTestId("offline-toggle")).toContainText(/Available offline/, { timeout: 60_000 });
  await page.keyboard.press("Escape");

  const url = page.url();
  await context.setOffline(true);
  await page.goto(url);

  await expect(page.getByTestId("offline-badge")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("article.reading-text")).toContainText("Le chat dort", { timeout: 30_000 });
  await expect(page.locator(".chunk").first()).toBeVisible();

  // The library also opens, from the stored copy, without signing the reader out.
  await page.goto("/dashboard");
  await expect(page.getByTestId("book-card")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("book-offline-badge")).toBeVisible();

  await context.setOffline(false);
});

test("a book that was not saved says so offline instead of hanging", async ({ page, context }) => {
  await signUp(page, "offline-missing");
  await waitForServiceWorker(page);
  await pasteBook(page, "Not saved (e2e)");
  const url = page.url();

  await context.setOffline(true);
  await page.goto(url);
  await expect(page.getByTestId("offline-badge")).toBeVisible({ timeout: 30_000 });
  await context.setOffline(false);
});
