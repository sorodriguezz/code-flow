/**
 * «Generar con IA» on an image node: a picture drawn by OpenAI's or Google's image model, with the
 * person's own API key (kept in the secret store, asked for here the first time). The picture comes
 * back smaller, as the node's `src`, set like any other edit — so it can be undone.
 */
import { useEffect, useState } from "react";
import { ImagePlus, KeyRound, Loader2 } from "lucide-react";
import type { DesignNode } from "../../types/design";
import { useDesignStore } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { designGenerateImage, designImageKeyStatus, designImageSetKey, type DesignImageProvider } from "../../lib/tauri/designCommands";
import { pushErrorToast } from "../../state/toastStore";
import { Button } from "../common/Button";

const PROVIDER_KEY = "cf.design.imageProvider";

export function ImageGenerator({ node }: { node: DesignNode }) {
  const t = useT();
  const current = useDesignStore((s) => s.current);
  const apply = useDesignStore((s) => s.apply);
  const [provider, setProvider] = useState<DesignImageProvider>(() => (localStorage.getItem(PROVIDER_KEY) === "gemini" ? "gemini" : "openai"));
  const [keys, setKeys] = useState<{ openai: boolean; gemini: boolean } | null>(null);
  const [key, setKey] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void designImageKeyStatus().then(setKeys).catch(() => setKeys({ openai: false, gemini: false }));
  }, []);

  const choose = (p: DesignImageProvider) => {
    setProvider(p);
    localStorage.setItem(PROVIDER_KEY, p);
  };

  const saveKey = async () => {
    if (!key.trim()) return;
    try {
      await designImageSetKey(provider, key.trim());
      setKey("");
      setKeys(await designImageKeyStatus());
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const generate = async () => {
    if (!current || busy) return;
    setBusy(true);
    try {
      const src = await designGenerateImage({ id: current.id, node: node.id, prompt, provider });
      await apply([{ op: "update_node", id: node.id, props: { src, ...(node.props?.alt ? {} : prompt.trim() ? { alt: prompt.trim().slice(0, 120) } : {}) } }]);
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setBusy(false);
    }
  };

  const hasKey = keys?.[provider] ?? false;
  return (
    <div className="col-span-2 grid gap-1.5 rounded-md border border-[var(--cf-border)] p-2">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--cf-text)]">
        <ImagePlus size={13} className="text-[var(--cf-accent)]" /> {t("design.imageGenerate")}
        <select
          value={provider}
          onChange={(e) => choose(e.target.value as DesignImageProvider)}
          className="ml-auto h-6 rounded border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1 text-[11px] text-[var(--cf-text)]"
          aria-label={t("design.imageProvider")}
        >
          <option value="openai">OpenAI</option>
          <option value="gemini">Google Gemini</option>
        </select>
      </div>
      {keys && !hasKey ? (
        <>
          <p className="text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("design.imageKeyHelp")}</p>
          <div className="flex gap-1">
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void saveKey()}
              placeholder={provider === "openai" ? "sk-…" : "AIza…"}
              className="h-7 min-w-0 flex-1 rounded border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1.5 text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
              aria-label={t("design.imageKey")}
            />
            <Button size="sm" variant="secondary" disabled={!key.trim()} onClick={() => void saveKey()}>
              <KeyRound size={12} /> {t("design.saveToken")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={2}
            placeholder={node.props?.alt ? String(node.props.alt) : t("design.imagePrompt")}
            className="resize-none rounded border border-[var(--cf-field-border)] bg-[var(--cf-field)] p-1.5 text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
          />
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] text-[var(--cf-text-faint)]">{t("design.imageCost")}</span>
            <Button size="sm" variant="primary" className="ml-auto" disabled={busy || !keys || (!prompt.trim() && !node.props?.alt)} onClick={() => void generate()}>
              {busy ? <Loader2 size={12} className="animate-spin" /> : <ImagePlus size={12} />} {busy ? t("design.imageDrawing") : t("design.imageGenerateAction")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
