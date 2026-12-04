/**
 * The prototype in a window of its own — to keep beside the editor while designing, or to put on a
 * second screen and show someone. It holds one design (`design-prototype:<id>` is the window's app
 * ref) and follows it: every edit, undo or accepted proposal in any window redraws it.
 */
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { PenTool } from "lucide-react";
import { useDesignStore } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { designGet } from "../../lib/tauri/designCommands";
import { EmptyState } from "../common/EmptyState";
import { PrototypePlayer } from "./PrototypePlayer";

const PREFIX = "design-prototype:";

export const prototypeWindowRef = (designId: string) => `${PREFIX}${designId}`;

/** The design a prototype window's app ref names, or `null` when it is not one. */
export function prototypeDesignOf(refId: string): string | null {
  return refId.startsWith(PREFIX) && refId.length > PREFIX.length ? refId.slice(PREFIX.length) : null;
}

export function PrototypeWindow({ designId }: { designId: string }) {
  const t = useT();
  const current = useDesignStore((s) => s.current);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let alive = true;
    designGet(designId)
      .then((row) => {
        if (!alive) return;
        useDesignStore.setState({ current: row, activeScreen: null, mode: "prototype", preview: null });
      })
      .catch(() => alive && setMissing(true));
    const off = listen<{ designId: string }>("design:edited", (e) => {
      if (e.payload.designId !== designId) return;
      designGet(designId)
        .then((row) => alive && useDesignStore.getState().replace(row))
        .catch(() => alive && setMissing(true));
    });
    return () => {
      alive = false;
      void off.then((f) => f());
    };
  }, [designId]);

  if (missing) return <EmptyState icon={PenTool} title={t("design.prototypeMissing")} />;
  if (!current || current.id !== designId) return null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PrototypePlayer />
    </div>
  );
}
