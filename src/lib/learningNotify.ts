import { onAiLearning } from "./tauri/events";
import { notify } from "../state/notificationStore";
import type { TranslationKey } from "./i18n/translations";
import { activeWorkspaceId, errorDetail, settingsButton, settingsOnScreen } from "./notifyGaps";

/**
 * How a fine-tuning job ended — the environment's install, a training run, an adapter's evaluation —
 * filed whether or not Settings › Aprendizaje is open. The pane has its own listener for its live
 * lines, and it used to be the only one: a run of an hour that ended with the pane closed said
 * nothing at all. Main window only (`startBackgroundNotices`), so each end is filed once.
 */

const TITLES: Record<"env" | "train" | "eval", { done: TranslationKey; failed: TranslationKey }> = {
  env: { done: "notifications.gaps.learningEnvDone", failed: "notifications.gaps.learningEnvFailed" },
  train: { done: "notifications.gaps.trainingDone", failed: "notifications.gaps.trainingFailed" },
  eval: { done: "notifications.gaps.adapterEvalDone", failed: "notifications.gaps.adapterEvalFailed" },
};

let started = false;

export function startLearningNotify(): void {
  if (started) return;
  started = true;
  void onAiLearning((event) => {
    if (event.kind === "dataset" || (event.state !== "done" && event.state !== "failed")) return;
    const ok = event.state === "done";
    notify({
      source: "models",
      workspaceId: activeWorkspaceId(),
      titleKey: TITLES[event.kind][ok ? "done" : "failed"],
      detail: !ok && event.line ? errorDetail(event.line) : undefined,
      status: ok ? "success" : "error",
      key: `learning:${event.kind}:${event.id}`,
      actions: [settingsButton("claude", "learning")],
      seenHere: ok && settingsOnScreen(),
    });
  }).catch(() => {});
}
