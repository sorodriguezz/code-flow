import { useEffect, useMemo, useState } from "react";
import { Table2 } from "lucide-react";
import { ApiModal, GhostButton, PrimaryButton } from "../api/ApiModal";
import { Segmented } from "../common/Segmented";
import { fieldClass } from "../common/recipes";
import { decodeBinary, extensionFor, hexDump, imageType, toBase64 } from "../../lib/db/binaryValue";
import { checkJson, prettyJson } from "../../lib/db/cellJson";
import { isModClick } from "../../lib/keys";
import { apiSaveBinaryFile } from "../../lib/tauri/apiCommands";
import { confirmAction } from "../../state/confirmStore";
import { useT } from "../../state/languageStore";
import { useToastStore } from "../../state/toastStore";

/**
 * One cell's whole value — and, where the grid can be edited, the place to change it.
 *
 * Exists because a 28px row cannot show a JSON document, a long text column or a stack trace — and
 * truncating one in a grid is how you end up editing what you can't see. Saving stages the change
 * like typing in the cell does; Apply is still what writes it.
 */
export function CellModal({
  modal,
  onClose,
}: {
  modal: { column: string; type?: string; value: string | null; editable: boolean; onSave?: (value: string | null) => void };
  onClose: () => void;
}) {
  const t = useT();
  const pushToast = useToastStore((s) => s.pushToast);
  // Bytes — `\x…`, `0x…`, `X'…'` — are shown for what they are: an image as an image, anything else
  // as a hex dump, and either can be saved as the file it is. Never edited as text.
  const bytes = useMemo(() => (modal.value ? decodeBinary(modal.value) : null), [modal.value]);
  const editable = modal.editable && Boolean(modal.onSave) && !bytes;
  // A `jsonb` column arrives as one line however deep the document is; indenting it is the whole
  // reason to open it here. What is staged is what is in the box, so the indenting is only kept
  // when something else changed — see `unchanged`.
  const formatted = useMemo(() => prettyJson(modal.value), [modal.value]);
  const [draft, setDraft] = useState(formatted ?? modal.value ?? "");
  const image = bytes ? imageType(bytes) : null;
  const imageUrl = useMemo(() => (bytes && image ? URL.createObjectURL(new Blob([bytes], { type: image })) : null), [bytes, image]);
  useEffect(() => () => {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  }, [imageUrl]);
  type View = "formatted" | "raw" | "image" | "hex";
  const [view, setView] = useState<View>(image ? "image" : bytes ? "hex" : "formatted");

  const isNull = modal.value === null;
  const json = checkJson(draft, modal.type, modal.value);
  const unchanged = draft === (formatted ?? modal.value ?? "") && !isNull;
  const shown = editable
    ? draft
    : isNull
      ? "NULL"
      : view === "hex" && bytes
        ? hexDump(bytes)
        : view === "formatted" && formatted
          ? formatted
          : (modal.value ?? "");
  const options: { value: View; label: string }[] = bytes
    ? [
        ...(image ? [{ value: "image" as const, label: t("db.cellImage") }] : []),
        { value: "hex", label: t("db.cellHex") },
        { value: "raw", label: t("db.rawValue") },
      ]
    : formatted && !editable
      ? [
          { value: "formatted", label: t("db.formatJson") },
          { value: "raw", label: t("db.rawValue") },
        ]
      : [];

  const saveBytes = async () => {
    if (!bytes) return;
    const saved = await apiSaveBinaryFile(`${modal.column}.${extensionFor(bytes)}`, toBase64(bytes)).catch(() => null);
    if (saved) pushToast(t("db.exported", { path: saved }), "success");
  };

  const stage = (value: string | null) => {
    modal.onSave?.(value);
    pushToast(t("db.cellStaged"), "success");
    onClose();
  };
  const save = () => {
    if (json === "broken") return;
    if (unchanged) onClose();
    else stage(draft);
  };
  const close = async () => {
    if (editable && !unchanged && draft !== "" && !(await confirmAction(t("db.cellDiscard"), true, t("db.discard")))) return;
    onClose();
  };

  return (
    <ApiModal
      icon={Table2}
      title={modal.column}
      subtitle={[
        modal.type,
        bytes
          ? t("db.bytesN", { n: bytes.length.toLocaleString() })
          : isNull && draft === ""
            ? "NULL"
            : t("db.charactersN", { n: (editable ? draft : (modal.value ?? "")).length.toLocaleString() }),
      ]
        .filter(Boolean)
        .join(" · ")}
      width="max-w-3xl"
      height="h-[78vh]"
      dismissOnBackdrop={!editable}
      onClose={() => void close()}
      toolbar={
        // Only where there is a choice to make: on a plain value the pair would be two buttons that
        // render the same text.
        options.length > 0 ? (
          <Segmented size="sm" layoutId="cf-db-cell-format" value={view} onChange={(next) => setView(next as View)} options={options} />
        ) : undefined
      }
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {editable && json !== null && (
            <GhostButton onClick={() => setDraft(prettyJson(draft) ?? draft)} disabled={json === "broken" || prettyJson(draft) === null}>
              {t("db.cellTidyJson")}
            </GhostButton>
          )}
          {editable && !isNull && <GhostButton onClick={() => stage(null)}>{t("db.cellPutNull")}</GhostButton>}
          {bytes && <GhostButton onClick={() => void saveBytes()}>{t("db.saveAsFile")}</GhostButton>}
          {/* What's on screen, not what was in the cell: having just asked for the indented form,
              being handed the one-liner back would be a surprise. */}
          <GhostButton onClick={() => void navigator.clipboard.writeText(shown)}>{t("db.copy")}</GhostButton>
          <span className="flex-1" />
          <GhostButton onClick={() => void close()}>{editable ? t("common.cancel") : t("common.close")}</GhostButton>
          {editable && (
            <PrimaryButton onClick={save} disabled={json === "broken"}>
              {t("common.save")}
            </PrimaryButton>
          )}
        </div>
      }
    >
      {/* `ApiModal`'s body brings no padding or scroll of its own. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-4">
        {editable ? (
          <>
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && isModClick(e) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  save();
                }
              }}
              aria-label={modal.column}
              aria-invalid={json === "broken"}
              placeholder={isNull ? "NULL" : undefined}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              className={fieldClass({ className: "min-h-0 w-full flex-1 resize-none py-2.5 font-mono !text-[12px] leading-[1.6]" })}
            />
            {json === "broken" && (
              <p role="alert" className="shrink-0 text-[12px] text-[var(--cf-danger)]">
                {t("db.cellBadJson")}
              </p>
            )}
          </>
        ) : view === "image" && imageUrl ? (
          <div className="flex h-full items-center justify-center overflow-auto rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] p-3">
            <img src={imageUrl} alt={modal.column} className="max-h-full max-w-full object-contain" />
          </div>
        ) : (
          <pre
            className={`h-full overflow-auto rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 py-2.5 font-mono text-[12px] leading-[1.6] ${
              view === "hex" ? "whitespace-pre" : "whitespace-pre-wrap break-words"
            } ${isNull ? "italic text-[var(--cf-text-faint)]" : "text-[var(--cf-text)]"}`}
          >
            {shown}
          </pre>
        )}
      </div>
    </ApiModal>
  );
}
