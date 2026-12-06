import { describe, expect, it } from "vitest";
import { APPS, appKey } from "./railApps";
import { CUSTOM_PROFILE, WORK_PROFILES, WORK_PROFILE_IDS, arrange, arrangeProfile, matchProfile } from "./workProfiles";
import { translations } from "./i18n/translations";

const keys = APPS.map(appKey);

describe("work profiles", () => {
  it("names only apps the rail has, each once", () => {
    for (const profile of WORK_PROFILES) {
      const named = [...profile.order, ...profile.hidden];
      for (const key of named) expect(keys, `${profile.id}: ${key}`).toContain(key);
      expect(new Set(named).size, `${profile.id} names an app twice`).toBe(named.length);
    }
  });

  it("has one profile per id, each with a name and a line that says what it is for", () => {
    expect(WORK_PROFILES.map((profile) => profile.id)).toEqual([...WORK_PROFILE_IDS]);
    for (const profile of WORK_PROFILES) {
      expect(translations.en[profile.labelKey]).toBeTruthy();
      expect(translations.en[profile.hintKey]).toBeTruthy();
    }
  });

  it("never leaves an app out: what a profile does not name is shown, after what it does", () => {
    for (const profile of WORK_PROFILES) {
      const rail = arrangeProfile(profile);
      expect([...rail.visible, ...rail.hidden].sort()).toEqual([...keys].sort());
      expect(rail.visible.length, `${profile.id} hides everything`).toBeGreaterThan(3);
      // Chat and the toolbox are for everybody; a profile that put them away would be a surprise.
      expect(rail.visible).toContain("chat");
      expect(rail.visible).toContain("toolbox");
    }
  });

  it("shows every app in the declared order for the default profile", () => {
    expect(arrangeProfile(WORK_PROFILES[0])).toEqual({ visible: keys, hidden: [] });
  });

  it("reads the profile off the rail, and calls a rail touched by hand custom", () => {
    expect(matchProfile([], [])).toBe("fullstack");
    for (const profile of WORK_PROFILES) {
      const rail = arrangeProfile(profile);
      expect(matchProfile([...rail.visible, ...rail.hidden], rail.hidden), profile.id).toBe(profile.id);
    }
    const backend = arrangeProfile(WORK_PROFILES[1]);
    // One more app put away, or two swapped: no longer that profile.
    expect(matchProfile(backend.visible, [...backend.hidden, "notes"])).toBe(CUSTOM_PROFILE);
    const swapped = backend.visible.slice();
    [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    expect(matchProfile([...swapped, ...backend.hidden], backend.hidden)).toBe(CUSTOM_PROFILE);
    // The order the put-away apps are stored in is not part of the profile.
    expect(matchProfile([...backend.visible, ...backend.hidden.slice().reverse()], backend.hidden)).toBe("backend");
  });

  it("drops keys that name no app, from the order and from what is put away", () => {
    expect(arrange(["ghost", "notes"], ["gone", "vault"])).toEqual({
      visible: ["notes", ...keys.filter((key) => key !== "notes" && key !== "vault")],
      hidden: ["vault"],
    });
  });
});
