import { readFile, stat } from "node:fs/promises";
import { expect, type Browser, type BrowserContext, type Page, type Response, type WebSocketRoute } from "@playwright/test";
import type { RealtimeEventOutput } from "../src/shared/api/generated/schemas/realtimeEvent.zod";

export interface AdminCredentials {
  username: string;
  password: string;
}

type InitScoreboardEvent = Extract<RealtimeEventOutput, {
  type: "init_scoreboard"
}>;

export interface RuntimeStatus {
  phase: string;
  practice: boolean;
  reset_pending: boolean;
}

export interface PublicStreamObservation {
  phases: string[];
  connections: number;
  suppressInits: (suppress: boolean) => void;
  suppressUpdates: (suppress: boolean) => void;
  overrideCellScore: (teamId: string, taskId: string, score: number) => number;
  disconnect: () => Promise<void>;
  reconnect: () => void;
}

// These fixtures use Russian locators explicitly, regardless of the app default.
export function russianStorageState(baseURL: string) {
  return {
    cookies: [],
    origins: [{
      origin: new URL(baseURL).origin,
      localStorage: [{
        name: "forcad-language",
        value: "ru",
      }],
    }],
  };
}

export function createE2EContext(browser: Browser): Promise<BrowserContext> {
  const baseURL = process.env.FORCAD_E2E_BASE_URL || "http://nginx:8080";
  return browser.newContext({
    baseURL,
    storageState: russianStorageState(baseURL),
  });
}

interface CSPViolation {
  directive: string;
  blocked: string;
  source: string;
  line: number;
  column: number;
}

export async function observeCSP(page: Page): Promise<CSPViolation[]> {
  const violations: CSPViolation[] = [];
  await page.exposeFunction("forcadRecordCSPViolation", (violation: CSPViolation) => {
    violations.push(violation);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      const report = (window as unknown as {
        forcadRecordCSPViolation: (violation: CSPViolation) => Promise<void>;
      }).forcadRecordCSPViolation;
      let blocked = "other";
      if (["inline", "eval", "wasm-eval"].includes(event.blockedURI)) {
        blocked = event.blockedURI;
      } else if (/^https?:/.test(event.blockedURI)) {
        blocked = new URL(event.blockedURI).origin === location.origin
          ? "same-origin-url" : "other-url";
      }

      let source = "<document-or-unknown>";
      if (event.sourceFile) {
        try {
          const basename = new URL(event.sourceFile, location.href).pathname.split("/").pop() ?? "";
          if (/^[\w.-]{1,100}\.(?:[cm]?js|html)$/.test(basename)) {
            source = basename;
          }
        } catch { /* Never emit unparsed URLs or script contents. */ }
      }

      // No URLs, query strings, script samples or response contents leave the page.
      void report({
        directive: event.effectiveDirective,
        blocked,
        source,
        line: event.lineNumber,
        column: event.columnNumber
      });
    });
  });
  return violations;
}

export function expectDocumentSecurity(response: Response | null): void {
  expect(response).not.toBeNull();
  const policy = response!.headers()["content-security-policy"] ?? "";
  const directives = new Map(policy.split(";").map((directive): [string, string] => {
    const [name, ...values] = directive.trim().split(/\s+/);
    return [name, values.join(" ")];
  }));
  expect(directives.get("script-src")).toBe("'self'");
  expect(directives.get("script-src-attr")).toBe("'none'");
  for (const directive of ["base-uri", "object-src", "frame-src", "frame-ancestors"]) {
    expect(directives.get(directive)).toBe("'none'");
  }
}

export async function readAdminCredentials(): Promise<AdminCredentials> {
  const envFile = process.env.FORCAD_E2E_ADMIN_ENV_FILE;
  if (!envFile) {
    throw new Error("Set FORCAD_E2E_ADMIN_ENV_FILE to the generated admin env file.");
  }

  let contents: string;

  try {
    const file = await stat(envFile);
    if (!file.isFile() || (file.mode & 0o077) !== 0) {
      throw new Error("Admin env file permissions are not private.");
    }

    contents = await readFile(envFile, "utf8");
  } catch {
    throw new Error("Could not read a private generated admin env file.");
  }

  const values = new Map<string, string>();
  for (const line of contents.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separator = line.indexOf("=");
    if (separator < 0) {
      continue;
    }

    values.set(line.slice(0, separator), line.slice(separator + 1));
  }

  const username = values.get("ADMIN_USERNAME");
  const password = values.get("ADMIN_PASSWORD");
  if (!username || !password) {
    throw new Error("The generated admin env file must define both admin credentials.");
  }

  return {
    username,
    password
  };
}

export async function loginAsAdmin(
  page: Page,
  credentials: AdminCredentials,
): Promise<void> {
  await page.goto("/admin/scoreboard");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.getByLabel(/^(?:Username|Логин)$/, {
    exact: true
  }).fill(credentials.username);
  await page.getByLabel(/^(?:Password|Пароль)$/, {
    exact: true
  }).fill(credentials.password);
  await page.getByRole("button", {
    name: /^(?:Sign in|Войти)$/,
    exact: true
  }).click();
  await expect(page).toHaveURL(/\/admin\/scoreboard$/);
  await expect(
    page.getByRole("heading", {
      name: /^(?:Competition management|Управление соревнованием)$/
    }),
  ).toBeVisible();
}

export async function observePublicStream(page: Page): Promise<PublicStreamObservation> {
  let disconnected = false;
  let suppressInit = false;
  let suppressUpdate = false;
  let active: WebSocketRoute[] = [];
  let clientSocket: WebSocketRoute | null = null;
  let latestInitSnapshot: InitScoreboardEvent["payload"]["data"] | null = null;
  const observation: PublicStreamObservation = {
    phases: [],
    connections: 0,
    suppressInits(suppress) {
      suppressInit = suppress;
    },
    suppressUpdates(suppress) {
      suppressUpdate = suppress;
    },
    overrideCellScore(teamId, taskId, score) {
      if (!clientSocket) {
        throw new Error("The public WebSocket is not connected.");
      }

      const snapshot = latestInitSnapshot;
      if (!snapshot || snapshot.runtime.phase !== "running") {
        throw new Error("The running-game scoreboard snapshot is unavailable.");
      }

      let updated = false;
      const teamTasks = snapshot.state.team_tasks.map((teamTask) => {
        if (teamTask.team_id !== teamId || teamTask.task_id !== taskId) {
          return teamTask;
        }

        updated = true;
        return {
          ...teamTask,
          score,
        };
      });
      if (!updated) {
        throw new Error("The target cell is missing from the running-game snapshot.");
      }

      clientSocket.send(JSON.stringify({
        type: "update_scoreboard",
        payload: {
          data: {
            ...snapshot.state,
            team_tasks: teamTasks,
          },
        },
        timestamp: new Date().toISOString(),
      }));
      return snapshot.runtime.generation;
    },
    async disconnect() {
      disconnected = true;
      await Promise.all(active.map((socket) => {
        return socket.close({
          code: 4001,
          reason: "Connection interrupted"
        })
      }));
      active = [];
      clientSocket = null;
    },
    reconnect() {
      disconnected = false;
    },
  };
  await page.routeWebSocket("**/api/v1/events/ws", async (socket) => {
    if (disconnected) {
      await socket.close({
        code: 4001,
        reason: "Connection interrupted"
      });
      return;
    }

    // Chromium's offline mode alone leaves existing sockets open.
    const server = socket.connectToServer();
    active = [socket, server];
    clientSocket = socket;
    observation.connections += 1;
    server.onMessage((payload) => {
      const frame = typeof payload === "string" ? payload : payload.toString("utf8");
      let event: RealtimeEventOutput;

      try {
        event = JSON.parse(frame) as RealtimeEventOutput;
      } catch {
        socket.send(payload);
        return;
      }

      if (suppressUpdate && (event.type === "update_scoreboard" || event.type === "live_scoreboard")) {
        return;
      }

      if (event.type !== "init_scoreboard") {
        socket.send(payload);
        return;
      }

      if (suppressInit) {
        return;
      }

      latestInitSnapshot = event.payload.data;

      socket.send(payload);
      const phase = event.payload.data.runtime.phase;
      if (typeof phase === "string") {
        observation.phases.push(phase);
      }
    });
  });
  return observation;
}

export async function expectNewPhase(
  observation: PublicStreamObservation,
  phase: string,
  previousCount: number,
): Promise<void> {
  await expect.poll(
    () => {
      return observation.phases.filter((observed) => {
        return observed === phase
      }).length
    },
    {
      message: `Expected a new public WebSocket event for phase ${phase}`,
      timeout: 60_000,
    },
  ).toBeGreaterThan(previousCount);
}

export async function currentRuntime(page: Page): Promise<RuntimeStatus> {
  return page.evaluate(async () => {
    const response = await fetch("/api/v1/client/status/", {
      cache: "no-store"
    });
    if (!response.ok) {
      throw new Error("Could not read game runtime status.");
    }

    return (await response.json()) as RuntimeStatus;
  });
}

export async function resetPractice(page: Page): Promise<void> {
  await page.context().setOffline(false);
  await page.goto("/admin/scoreboard");
  await expect(
    page.getByRole("heading", {
      name: /^(?:Competition management|Управление соревнованием)$/
    }),
  ).toBeVisible();

  const runtime = await currentRuntime(page);
  if (runtime.practice && ["running", "paused"].includes(runtime.phase)) {
    await page.getByRole("button", {
      name: /^(?:End practice game|Завершить тестовую игру)$/,
      exact: true,
    }).click();
    await page.getByRole("dialog").getByRole("button", {
      name: /^(?:End practice game|Завершить тестовую игру)$/,
      exact: true,
    }).click();
  }

  await expect.poll(async () => {
    const status = await currentRuntime(page);
    return {
      phase: status.phase,
      practice: status.practice,
      reset_pending: status.reset_pending,
    };
  }, {
    message: "Expected practice cleanup to return the game to waiting",
    timeout: 90_000,
  }).toEqual({
    phase: "waiting",
    practice: false,
    reset_pending: false
  });
}
