import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { QueuedChatMessage } from "../../state/chatQueueStore";
import { QueuedMessages, type ComposerQueue } from "./QueuedMessages";

vi.mock("../../state/languageStore", () => ({
  useT: () => (key: string) => key,
}));
vi.mock("../../state/themeStore", () => ({
  useThemeStore: Object.assign(() => ({}), { getState: () => ({}), subscribe: () => () => undefined }),
}));

const IMAGE_NAME = "captura.png";
const QUEUED_TEXT = "mira [[1]] por favor";
const RAW_MARKER = "[[1]]";
const NAMED_TITLE = `title="mira [${IMAGE_NAME}] por favor"`;
const QUEUED_ITEM: QueuedChatMessage = {
  id: "q1",
  text: QUEUED_TEXT,
  queuedAt: 1,
  attachments: [{ id: "a1", name: IMAGE_NAME, path: `/tmp/${IMAGE_NAME}`, bytes: 10, isImage: true }],
};

function queueOf(items: QueuedChatMessage[]): ComposerQueue {
  return { items, held: null, busy: true, onRemove: vi.fn(), onEdit: vi.fn(() => null), onResume: vi.fn() };
}

describe("QueuedMessages", () => {
  it("draws a queued message's attachment marker as its number, as a sent one is", () => {
    const markup = renderToStaticMarkup(<QueuedMessages queue={queueOf([QUEUED_ITEM])} />);

    expect(markup).not.toContain(RAW_MARKER);
    expect(markup).toContain(NAMED_TITLE);
  });
});
