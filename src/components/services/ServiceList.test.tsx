import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ServiceRow, ServiceRuntime } from "../../types/services";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock("../../state/languageStore", () => ({ useT: () => (key: string) => key }));
vi.mock("../../state/themeStore", () => ({
  useThemeStore: Object.assign(() => ({}), { getState: () => ({}), subscribe: () => () => undefined }),
}));

const { ServiceRowItem } = await import("./ServiceList");

const PORT = 5173;
const MORE_ACTIONS_LABEL = "services.moreActions";
const SERVICE: ServiceRow = {
  id: "s1",
  workspace_id: "w1",
  group_id: null,
  name: "web",
  kind: "shell",
  project_id: null,
  cwd: "/tmp",
  command: "pnpm dev",
  env: "{}",
  ports: "[]",
  ready_kind: "none",
  ready_value: "",
  depends_on: "[]",
  autorestart: false,
  color: "",
  sort_order: 0,
  created_at: "",
  updated_at: "",
  detected_ports: "[]",
  env_files: "[]",
};
const RUNNING: ServiceRuntime = {
  id: "s1",
  workspaceId: "w1",
  name: "web",
  status: "ready",
  alive: true,
  sessionId: null,
  pid: 1,
  startedAt: 1,
  readyAt: 1,
  exitCode: null,
  error: null,
  detail: null,
  blockedBy: null,
  restarts: 0,
  ports: [PORT],
  knownPorts: [],
};

describe("a service's row", () => {
  it("opens its actions before the port, so the port stays where the pointer found it", () => {
    const markup = renderToStaticMarkup(
      <ServiceRowItem service={SERVICE} runtime={RUNNING} selected={false} onSelect={() => undefined} onEdit={() => undefined} />,
    );

    const actionsAt = markup.indexOf(MORE_ACTIONS_LABEL);
    const portAt = markup.indexOf(String(PORT));

    expect(actionsAt).toBeGreaterThan(-1);
    expect(portAt).toBeGreaterThan(actionsAt);
  });
});
