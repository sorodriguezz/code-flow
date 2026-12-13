import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../state/languageStore", () => ({ useT: () => (key: string) => key }));
vi.mock("../../../lib/tauri/commands", () => ({ getSettings: vi.fn(async () => ({})), setSetting: vi.fn(async () => {}) }));
vi.mock("../../../lib/settingsSync", () => ({ watchSettings: () => () => {} }));

import { CountPicture, MiniNotice, MotionPicture, VisualChoice, VisualToggle } from "./NoticeVisuals";
import { NOTICE_PRESETS } from "../../../state/noticeAppearanceStore";

describe("pictured choices", () => {
  it("draws one radio tile per option, the chosen one checked", () => {
    const html = renderToStaticMarkup(
      <VisualChoice
        label="Ancho"
        value="b"
        onChange={() => {}}
        options={[
          { value: "a", label: "A", visual: <i>a</i> },
          { value: "b", label: "B", sub: "por defecto", visual: <i>b</i> },
        ]}
      />,
    );
    expect(html.match(/role="radio"/g)).toHaveLength(2);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("por defecto");
  });

  it("turns a switch into two tiles, off and on", () => {
    const html = renderToStaticMarkup(<VisualToggle label="X" checked onChange={() => {}} off={<i />} on={<i />} offLabel="Sin" onLabel="Con" />);
    expect(html).toContain("Sin");
    expect(html).toMatch(/aria-checked="true"[^>]*>.*Con/s);
  });

  it("draws the real notice, the detail gone in presentation mode", () => {
    const full = renderToStaticMarkup(<MiniNotice pieces={NOTICE_PRESETS.card} />);
    const bare = renderToStaticMarkup(<MiniNotice pieces={NOTICE_PRESETS.card} bare />);
    expect(full).toContain("cf-notice-detail");
    expect(bare).not.toContain("cf-notice-detail");
  });

  it("loops a motion at its speed, and counts by blocks", () => {
    expect(renderToStaticMarkup(<MotionPicture motion="spring" speed="calm" />)).toContain('data-motion="spring"');
    expect(renderToStaticMarkup(<CountPicture count={4} />).match(/cf-vis-block/g)).toHaveLength(4);
  });
});
