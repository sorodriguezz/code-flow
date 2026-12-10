import { describe, expect, it, vi } from "vitest";

vi.mock("./tauri/commands", () => ({ getAdoPat: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));
vi.mock("../state/vcsConnectionsStore", () => ({ useVcsConnectionsStore: { getState: () => ({ refresh: vi.fn() }) } }));

import { normalizeAdoOrg } from "./adoConnections";

describe("normalizeAdoOrg", () => {
  it.each([
    "pdr",
    " pdr/ ",
    "https://dev.azure.com/pdr",
    "https://dev.azure.com/pdr/Proyecto/_git/repo",
    "dev.azure.com/pdr",
    "https://pdr@dev.azure.com/pdr/",
    "https://pdr.visualstudio.com",
    "pdr.visualstudio.com",
    "https://pdr.visualstudio.com/Proyecto/_git/repo",
    "https://alguien@pdr.visualstudio.com/",
  ])("reduces %s to the organization's name", (typed) => {
    expect(normalizeAdoOrg(typed)).toBe("pdr");
  });
});
