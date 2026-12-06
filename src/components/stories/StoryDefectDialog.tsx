import { useEffect, useState } from "react";
import { Bug, Copy } from "lucide-react";
import { ApiModal, GhostButton, PrimaryButton } from "../api/ApiModal";
import { Note } from "../api/settingsChrome";
import { Select } from "../common/Select";
import { fieldClass } from "../common/recipes";
import { boardLabelKey } from "../../lib/boardLabel";
import { writeClipboardText } from "../../lib/clipboard";
import { defectDraft, defectTypeValue, pickDefectType } from "../../lib/stories/testCases";
import { boardListItemTypes } from "../../lib/tauri/commands";
import { useT } from "../../state/languageStore";
import { providerOf, useStoriesStore } from "../../state/storiesStore";
import { useStoryTestsStore } from "../../state/storyTestsStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import type { BoardItemType, StoryDraft } from "../../types/domain";
import type { StoryTestCase } from "../../types/storyTests";

/** Boards where a "type" is an optional label, and none is a plain issue. */
const LABELLED = ["github", "gitlab", "linear"];

/**
 * «Reportar defecto»: the defect of a failed case, written from what is already known — the story,
 * the criterion, the steps, what failed and on which commit — for the person to read and correct
 * before it becomes a ticket on the set's board.
 *
 * With no board chosen there is nothing to create it on: the dialog says so and the text can be
 * copied, so the report is not lost for want of a connection.
 */
export function StoryDefectDialog({
  batchId,
  story,
  testCase,
  criterion,
  repoName,
  onClose,
}: {
  batchId: string;
  story: StoryDraft;
  testCase: StoryTestCase;
  /** The criterion as it reads now. */
  criterion: string;
  repoName: string;
  onClose: () => void;
}) {
  const t = useT();
  const batch = useStoriesStore((s) => s.batches.find((b) => b.id === batchId) ?? null);
  // Written once, when the dialog opens: what the person then edits is theirs.
  const [draft] = useState(() =>
    defectDraft(t, {
      storyTitle: story.title,
      narrative: story.narrative,
      storyKey: story.work_item_id > 0 ? story.work_item_key || `#${story.work_item_id}` : "",
      storyUrl: story.work_item_url,
      criterion,
      testCase,
      repoName,
      when: testCase.resultAt ? new Date(testCase.resultAt).toLocaleString() : "",
    }),
  );
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState(draft.body);
  const [types, setTypes] = useState<BoardItemType[]>([]);
  const [typesFailed, setTypesFailed] = useState(false);
  const [type, setType] = useState(batch?.work_item_type ?? "");
  const [busy, setBusy] = useState(false);

  const provider = batch ? providerOf(batch) : "azure";
  const org = batch?.ado_org.trim() ?? "";
  const project = batch?.ado_project.trim() ?? "";
  const connected = org !== "" && project !== "";
  const labelled = LABELLED.includes(provider);
  const board = t(boardLabelKey(batch?.board_provider));
  const fallback = batch?.work_item_type ?? "";

  // The board's own types, to report it as what the board calls a bug when it has such a thing.
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    boardListItemTypes(provider, org, project)
      .then((found) => {
        if (!alive) return;
        const usable = found.filter((item) => !item.subtask);
        setTypes(usable);
        setType(pickDefectType(usable, provider, labelled ? "" : fallback));
      })
      .catch(() => {
        if (alive) setTypesFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [connected, provider, org, project, labelled, fallback]);

  const copy = () =>
    void writeClipboardText(`${title.trim()}\n\n${body.trim()}`)
      .then(() => pushSuccessToast(t("stories.tests.defectDialog.copied")))
      .catch((e: unknown) => pushErrorToast(String(e)));

  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await useStoryTestsStore.getState().reportDefect(batchId, story.id, testCase.id, title, body, type.trim() === "" ? null : type);
      if (ok) {
        const key = useStoryTestsStore.getState().byStory[story.id]?.cases.find((c) => c.id === testCase.id)?.defectKey ?? "";
        pushSuccessToast(t("stories.tests.defectDialog.created", { key }));
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const options = [
    ...(labelled ? [{ value: "", label: t("stories.tests.defectDialog.typeNone") }] : []),
    ...types.map((item) => ({ value: defectTypeValue(item, provider), label: item.name })),
  ];
  // A type the list does not have (the one the stories publish as, when the list could not be
  // read) is still what would be sent: it is shown rather than silently replaced.
  if (type !== "" && !options.some((option) => option.value === type)) options.push({ value: type, label: type });

  return (
    <ApiModal
      icon={Bug}
      title={t("stories.tests.defectDialog.title")}
      subtitle={connected ? `${board} · ${project}` : undefined}
      width="max-w-2xl"
      busy={busy}
      dismissOnBackdrop={false}
      onClose={onClose}
      footer={
        <>
          <GhostButton onClick={copy} title={t("stories.tests.defectDialog.copyHint")}>
            <Copy size={12} />
            {t("stories.tests.defectDialog.copy")}
          </GhostButton>
          <span className="flex-1" />
          <GhostButton onClick={onClose} disabled={busy}>
            {t("stories.tests.cancel")}
          </GhostButton>
          {connected && (
            <PrimaryButton onClick={() => void create()} disabled={busy || title.trim() === "" || (!labelled && type.trim() === "")}>
              {t("stories.tests.defectDialog.create", { board })}
            </PrimaryButton>
          )}
        </>
      }
    >
      <div className="min-h-0 flex-1 space-y-2.5 overflow-auto p-3">
        {!connected && <Note tone="warning">{t("stories.tests.defectDialog.noBoard")}</Note>}
        {connected && typesFailed && <Note tone="warning">{t("stories.tests.defectDialog.typesFailed")}</Note>}

        <div>
          <label htmlFor="story-defect-title" className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">
            {t("stories.tests.defectDialog.fieldTitle")}
          </label>
          <input id="story-defect-title" value={title} onChange={(e) => setTitle(e.target.value)} className={fieldClass({ className: "w-full" })} />
        </div>

        {connected && options.length > 0 && (
          <div>
            <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("stories.tests.defectDialog.fieldType")}</span>
            <Select size="field" value={type} ariaLabel={t("stories.tests.defectDialog.fieldType")} onChange={setType} options={options} />
          </div>
        )}

        <div>
          <label htmlFor="story-defect-body" className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">
            {t("stories.tests.defectDialog.fieldBody")}
          </label>
          <textarea
            id="story-defect-body"
            value={body}
            rows={16}
            onChange={(e) => setBody(e.target.value)}
            className="w-full resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 py-1.5 font-mono text-[11px] leading-relaxed outline-none focus:border-[var(--cf-accent)]"
          />
          <p className="mt-1 text-[11px] text-[var(--cf-text-muted)]">{t(connected ? "stories.tests.defectDialog.linkHint" : "stories.tests.defectDialog.copyOnlyHint")}</p>
        </div>
      </div>
    </ApiModal>
  );
}
