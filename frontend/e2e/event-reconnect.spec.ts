import { expect, test, type Request, type WebSocketRoute } from "@playwright/test";

test("disconnect cancels the outstanding events request and reconnect loads the new feed", async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  let markPending!: (request: Request) => void;
  const pendingRequest = new Promise<Request>((resolve) => {
    markPending = resolve;
  });
  let reconnecting = false;
  // Keep the initial scoreboard generation from starting a second feed sync
  // while this test isolates cancellation caused by the socket disconnect.
  let releaseBootstrap!: () => void;
  const bootstrap = new Promise<void>((resolve) => {
    releaseBootstrap = resolve;
  });
  await page.route("**/api/v1/client/{scoreboard,status}/", async (route) => {
    await bootstrap;
    await route.continue();
  });
  await page.routeWebSocket("**/api/v1/events/ws", (connection) => {
    socket = connection;
  });
  await page.route("**/api/v1/client/events/", async (route) => {
    if (!reconnecting) {
      markPending(route.request());
      return;
    }

    await route.fulfill({
      json: [{
        id: "announcement:reconnect",
        kind: "admin_message",
        created_at: "2026-01-01T12:00:00Z",
        title: "Event after reconnect",
        markdown: "The feed is current.",
      }],
    });
  });

  await page.goto("/live?demo=0", {
    waitUntil: "domcontentloaded",
  });
  const pending = await pendingRequest;

  try {
    const canceled = page.waitForEvent("requestfailed", {
      predicate: (request) => request === pending,
      timeout: 7500,
    });
    reconnecting = true;
    await socket!.close({
      code: 4001,
      reason: "Reconnect",
    });
    expect((await canceled).failure()?.errorText).toContain("ERR_ABORTED");
  } finally {
    releaseBootstrap();
  }

  await expect(page.getByText("Event after reconnect", {
    exact: true,
  })).toBeVisible();
});

test("reconnect requests cursor history only when the latest event has changed", async ({ page }) => {
  const announcement = (hour: number, title: string) => ({
    id: `admin_message:019b0000-0000-7000-8000-0000000000${hour}`,
    kind: "admin_message",
    created_at: `2026-01-01T${hour}:00:00Z`,
    title,
    markdown: "Competition update.",
  });
  const earlier = announcement(11, "Doors open");
  const head = announcement(12, "Round started");
  const next = announcement(13, "Next round");
  const duringCatchUp = announcement(14, "Round closed");
  let latest = [head];
  let afterHead: typeof latest = [];
  let socket!: WebSocketRoute;
  const requests: (string | null)[] = [];
  await page.routeWebSocket("**/api/v1/events/ws", (connection) => {
    socket = connection;
  });
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/v1/client/events/") {
      return route.abort();
    }

    const after = url.searchParams.get("after");
    requests.push(after);
    return route.fulfill({
      json: after === null ? latest : afterHead,
    });
  });

  await page.goto("/live?demo=0");
  await expect(page.getByText(head.title)).toBeVisible();
  requests.length = 0;

  // The older row makes hydration observable without moving the head cursor.
  latest = [head, earlier];
  await socket.close();
  await expect(page.getByText(earlier.title)).toBeVisible();

  latest = [next, head, earlier];
  afterHead = [next, duringCatchUp];
  await socket.close();
  await expect(page.getByText(duringCatchUp.title)).toBeVisible();
  await expect(page.getByText(next.title)).toBeVisible();
  expect(requests).toEqual([null, null, head.id]);
});

test("the public feed refreshes over HTTP without a WebSocket connection", async ({ page }) => {
  await page.addInitScript(() => {
    class UnavailableWebSocket extends EventTarget {
      constructor() {
        super();
        queueMicrotask(() => {
          this.dispatchEvent(new Event("error"));
          this.dispatchEvent(new CloseEvent("close"));
        });
      }
    }

    Object.defineProperty(window, "WebSocket", {
      value: UnavailableWebSocket
    });
  });
  let eventRequests = 0;
  await page.route("**/api/v1/client/events/", async (route) => {
    eventRequests += 1;
    await route.fulfill({
      json: [{
        id: "admin_message:0199f7c0-0000-7000-8000-000000000022",
        kind: "admin_message",
        created_at: "2026-01-01T12:00:00Z",
        title: eventRequests === 1 ? "Available over HTTP" : "Received the next HTTP update",
        markdown: "The public feed is updating.",
      }],
    });
  });

  await page.goto("/live?demo=0");
  await expect(page.getByText("Available over HTTP", {
    exact: true,
  })).toBeVisible();
  await expect(page.getByText("Received the next HTTP update", {
    exact: true,
  })).toBeVisible();
});
