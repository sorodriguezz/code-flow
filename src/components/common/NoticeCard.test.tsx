import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { motionFrames, NoticeCard, noticeWidth, SwipeBox } from "./NoticeCard";
import { NOTICE_PRESETS } from "../../state/noticeAppearanceStore";

describe("motionFrames", () => {
  it("always comes from the edge its stack hangs from", () => {
    expect(motionFrames("slide", "normal", "bottom", "center", false).hidden).toMatchObject({ y: 28 });
    expect(motionFrames("slide", "normal", "top", "center", false).hidden).toMatchObject({ y: -28 });
  });

  it("comes in from the side of the screen it sits on, or from its edge when centred", () => {
    expect(motionFrames("side", "normal", "bottom", "left", false).hidden).toMatchObject({ x: -90 });
    expect(motionFrames("side", "normal", "bottom", "right", false).hidden).toMatchObject({ x: 90 });
    expect(motionFrames("side", "normal", "top", "center", false).hidden).toMatchObject({ y: -28 });
  });

  it("unfolds from the edge outward", () => {
    expect(motionFrames("unfold", "normal", "bottom", "right", false).hidden).toMatchObject({ clipPath: "inset(100% 0% 0% 0%)" });
    expect(motionFrames("unfold", "normal", "top", "right", false).hidden).toMatchObject({ clipPath: "inset(0% 0% 100% 0%)" });
  });

  it("stretches or shortens with the speed, and leaves faster than it came", () => {
    const calm = motionFrames("slide", "calm", "bottom", "center", false);
    const fast = motionFrames("slide", "fast", "bottom", "center", false);
    expect(calm.enter.duration).toBeGreaterThan(fast.enter.duration as number);
    expect(calm.leave.duration).toBeLessThan(calm.enter.duration as number);
  });

  it("turns any motion into a plain fade under «Reducir movimiento», but keeps «Sin animación» instant", () => {
    const reduced = motionFrames("spring", "normal", "bottom", "right", true);
    expect(reduced.hidden).toEqual({ opacity: 0 });
    expect(reduced.enter).not.toMatchObject({ type: "spring" });
    expect(motionFrames("none", "normal", "bottom", "right", true).enter).toEqual({ duration: 0 });
  });
});

describe("NoticeCard", () => {
  const html = (props: Partial<Parameters<typeof NoticeCard>[0]> = {}) =>
    renderToStaticMarkup(
      <NoticeCard kind="card" pieces={NOTICE_PRESETS.card} tone="success" title="Pipeline terminó" closeLabel="Cerrar" onDismiss={() => {}} {...props} />,
    );

  it("always carries its × and writes every piece as an attribute the stylesheet reads", () => {
    const out = html({ pieces: { ...NOTICE_PRESETS.card, surface: "glass", accent: "glow", radius: "pill", titleTone: true, close: "hover" } });
    expect(out).toContain('aria-label="Cerrar"');
    expect(out).toContain('data-kind="card"');
    expect(out).toContain('data-tone="success"');
    expect(out).toContain('data-surface="glass"');
    expect(out).toContain('data-accent="glow"');
    expect(out).toContain('data-radius="pill"');
    expect(out).toContain('data-title="tone"');
    expect(out).toContain('data-close="hover"');
  });

  it("announces an urgent notice as an alert", () => {
    expect(html({ urgent: true })).toContain('role="alert"');
    expect(html()).toContain('role="status"');
  });

  it("leaves out the detail, the time or the icon when those pieces say so", () => {
    const hidden = html({ pieces: { ...NOTICE_PRESETS.card, detail: false, time: false, icon: "none" }, body: "build-and-test · main", meta: "Pipelines", when: "10:42" });
    expect(hidden).not.toContain("build-and-test");
    expect(hidden).not.toContain("10:42");
    expect(hidden).not.toContain("cf-notice-icon");
    expect(hidden).toContain("Pipelines");
    const shown = html({ body: "build-and-test · main", when: "10:42" });
    expect(shown).toContain("build-and-test");
    expect(shown).toContain("10:42");
  });

  it("knows how wide each shape is for the edges that peek out in «Mazo»", () => {
    expect(noticeWidth(NOTICE_PRESETS.classic, "card", 350)).toBe(350);
    expect(noticeWidth({ ...NOTICE_PRESETS.card, width: "wide" }, "card", 350)).toBe(400);
    expect(noticeWidth(NOTICE_PRESETS.card, "toast", 350)).toBe(260);
  });

  it("gives the keyboard a way in when the card goes somewhere, without nesting buttons", () => {
    const out = html({ onActivate: () => {}, activateLabel: "Ir" });
    expect(out).toContain('class="cf-notice-title cf-notice-title-btn" title="Ir"');
    expect(out).toContain('data-activatable="true"');
  });

  it("draws the timer line only when asked, for the time the notice has", () => {
    expect(html()).not.toContain("cf-notice-progress");
    expect(html({ progress: { duration: 6000, paused: false, cycle: "0" } })).toContain("animation-duration:6000ms");
    expect(html({ progress: { duration: 6000, paused: true, cycle: "0" } })).toContain("animation-play-state:paused");
    // An error kept until closed has no time to run out.
    expect(html({ progress: { duration: Infinity, paused: false, cycle: "0" } })).not.toContain("cf-notice-progress");
  });
});

describe("SwipeBox", () => {
  it("is a plain box while swiping is off, so text can still be selected", () => {
    expect(renderToStaticMarkup(<SwipeBox>hola</SwipeBox>)).toBe("hola");
    expect(renderToStaticMarkup(<SwipeBox onSwipe={() => {}}>hola</SwipeBox>)).toContain('data-swipe="true"');
  });
});
