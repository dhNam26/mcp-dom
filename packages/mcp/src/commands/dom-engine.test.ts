import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

import type { DomCommand } from "@browsermcp/protocol";

import { createCommandEngine } from "@/commands/engine";
import type {
  BackendTab,
  BrowserBackend,
  BrowserSummary,
  SessionIO,
} from "@/contracts";

function createDomStubBackend() {
  const events = new EventEmitter();
  const tabList: BackendTab[] = [];
  let nextTabId = 10;
  const domCalls: { tabId: number; command: DomCommand }[] = [];

  const backend: BrowserBackend = {
    connected: true,
    paused: false,
    unavailableReason: () => null,
    browsers: (): BrowserSummary[] => [
      {
        id: "b1",
        label: "Chrome",
        connected: true,
        pairing: "paired",
        paused: false,
        connectedAt: 1,
        usable: true,
        default: true,
        tabs: tabList.length,
      },
    ],
    tabs: () => [...tabList],
    findTab: async (tabId) => tabList.find((t) => t.tabId === tabId),
    tabClosed: (tabId) => !tabList.some((t) => t.tabId === tabId),
    createTab: async ({ url, app }) => {
      const tabId = nextTabId++;
      tabList.push({
        tabId,
        windowId: 1,
        browser: "b1",
        url: url ?? "about:blank",
        title: url ? "Loaded Page" : "",
        active: false,
        pinned: false,
        appId: app.id,
        attached: false,
      });
      return tabId;
    },
    closeTab: async (tabId) => {
      const idx = tabList.findIndex((t) => t.tabId === tabId);
      if (idx >= 0) tabList.splice(idx, 1);
    },
    usesDom: () => true,
    dom: vi.fn(async (tabId: number, command: DomCommand) => {
      domCalls.push({ tabId, command });
      if (command.name === "goto") {
        const tab = tabList.find((t) => t.tabId === tabId);
        if (tab) {
          tab.url = command.args[0]!;
          tab.title = "Navigated Page";
        }
        return "";
      }
      if (command.name === "get" && command.args[0] === "text") {
        return "Hello from DOM mode";
      }
      if (command.name === "snapshot") {
        return 'e1 button "Submit"';
      }
      return "";
    }),
    activateTab: async () => {},
    groupTab: async () => {},
    noteActivity: () => {},
    page: async () => {
      throw new Error("Playwright page should not be claimed in DOM mode");
    },
    cdpSession: async () => {
      throw new Error("CDP session should not be claimed in DOM mode");
    },
    isClaimed: () => false,
    release: async () => {},
    on: (event, listener) => {
      events.on(event, listener);
      return () => void events.off(event, listener);
    },
  };

  return { backend, domCalls, tabList };
}

const dummyIO: SessionIO = {
  readFile: async () => {
    throw new Error("not used");
  },
  writeFile: async () => {
    throw new Error("not used");
  },
};

describe("Engine in DOM mode", () => {
  it("routes navigation, actions, and reads through backend.dom without claiming Playwright", async () => {
    const { backend, domCalls } = createDomStubBackend();
    const engine = createCommandEngine({ backend });
    const sessionId = "s1";
    engine.openSession({
      id: sessionId,
      app: { id: "codex-mcp-client", name: "Codex" },
      capabilities: [],
      io: dummyIO,
    });

    const sleepRes = await engine.callTool(sessionId, "browser", {
      commands: "wait 5",
    });
    expect(sleepRes.isError).toBeUndefined();
    expect(domCalls).toHaveLength(0);

    const flow = await engine.callTool(sessionId, "browser", {
      commands: `goto example.com/form
fill getByLabel('Name') "Jane"
click getByRole('button', { name: 'Submit' })
snapshot -i
get text body`,
    });
    expect(flow.isError).toBeUndefined();
    const text = flow.content
      .filter((c): c is { type: "text"; text: string } => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    expect(text).toContain('e1 button "Submit"');
    expect(text).toContain("Hello from DOM mode");
    expect(text).toContain('Page: https://example.com/form — "Loaded Page"');
    expect(domCalls.map((c) => c.command.name)).toEqual([
      "fill",
      "click",
      "snapshot",
      "get",
    ]);

    const tabListRes = await engine.callTool(sessionId, "browser", {
      commands: "tab list",
    });
    expect(tabListRes.isError).toBeUndefined();
    expect(
      tabListRes.content[0]?.type === "text" && tabListRes.content[0].text,
    ).toContain("https://example.com/form");

    await engine.closeSession(sessionId);
  });
});
