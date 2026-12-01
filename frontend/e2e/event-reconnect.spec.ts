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
