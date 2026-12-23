import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import { OVERFLOW_SAFE_OPTIONS } from "../../lib/monacoSetup";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { inMonaco } from "../db/shortcutTargets";
import type { editor as MonacoEditorNS } from "monaco-editor";
import {
  AlertTriangle,
  Equal,
  ExternalLink,
  Columns2,
  MoreHorizontal,
  Rows2,
  Bookmark,
  BookmarkPlus,
  Braces,
  Check,
  CheckCircle2,
  Copy,
  MessageSquareText,
  Download,
  Eraser,
  FileWarning,
  Filter,
  GitCompareArrows,
  Inbox,
  ListChecks,
  Loader2,
  Route,
  Search,
  Variable,
  WrapText,
  X,
  XCircle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { DEFAULT_TAB_VIEW, useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { useApiStore } from "../../state/apiStore";
import { useThemeStore } from "../../state/themeStore";
import { useT } from "../../state/languageStore";
import { useToastStore } from "../../state/toastStore";
import { renderVisualizerTemplate } from "../../lib/api/visualizer";
import { JsonPathError, pathToJsonPath, queryJsonPath } from "../../lib/api/jsonPath";
import { jsonValueAt, type JsonHit } from "../../lib/api/jsonAt";
import { bodyForAi, exchangeForAi, maskUrl, secretValues } from "../../lib/api/aiPayload";
import { askInWorkspaceChat } from "../../lib/aiPanelNav";
import { askAboutResponse } from "../../lib/askChat";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { newAssertion } from "../../lib/api/assertions";
import { explanationRunning, useApiAiStore } from "../../state/apiAiStore";
import { AiSparkles } from "../common/AiGlyph";
import { ContextMenu } from "../common/ContextMenu";
import { Markdown } from "../common/Markdown";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { AiRunLog } from "../ai/AiRunLog";
import { ChatModelPicker } from "../ai/ChatModelPicker";
import { SaveVariableModal, variableText } from "./SaveVariableModal";
import { CompareResponsesModal } from "./CompareResponsesModal";
import { ResponseTypesModal } from "./ResponseTypesModal";
import { EmptyState } from "../common/EmptyState";
import { SkeletonRows } from "../common/Skeleton";
import { statusColor } from "./methodStyle";
import { ResponseError } from "./ResponseError";
import { saveResponseToFile } from "./saveResponse";
import { SIDE_BY_SIDE_MIN, useResponseLayoutStore } from "./responseLayoutState";
import { countChanges } from "../../lib/api/responseChange";
import { opensAsDocument, responseFileName } from "../../lib/api/responseFile";
import type { TranslationKey } from "../../lib/i18n/translations";
import type {
  ApiResponse,
  ApiResponseTab as ResponseTab,
  KeyValue,
  ResponseTimings,
  SavedExample,
} from "../../types/api";
import { buttonClass, iconButtonClass } from "../common/Button";
import { Select } from "../common/Select";
import { Tooltip } from "../common/Tooltip";

/** Above this, `JSON.parse` + `JSON.stringify` on the UI thread is a visible freeze. */
const PRETTY_LIMIT = 2 * 1024 * 1024;

/** Monaco tokenizes the whole model up front; a 50 MB body would lock the app for seconds. */
const DISPLAY_LIMIT = 5 * 1024 * 1024;

/** From this width on, the header's actions carry their names. */
const ROOMY_WIDTH = 620;

/** The four ways of rendering the same payload — a choice *within* the body, not beside it. */
type BodyView = "pretty" | "raw" | "preview" | "visualize";

/**
 * What the panel is showing.
 *
 * The body's renderings used to sit in the tab strip as peers of headers and cookies, which made
 * nine tabs where six of them were the same thing seen differently — and pushed the metadata off
 * the end of a narrow panel. They collapse into one `body` tab with its own picker, leaving the
 * strip to say what it actually offers: the payload, or something about the response.
 */

const BODY_VIEWS: { id: BodyView; label: TranslationKey }[] = [
  { id: "pretty", label: "api.response.pretty" },
  { id: "raw", label: "api.response.raw" },
  { id: "preview", label: "api.response.preview" },
  { id: "visualize", label: "api.response.visualize" },
];

const TAB_LABELS: Record<ResponseTab, TranslationKey> = {
  body: "api.tab.body",
  events: "api.response.events",
  headers: "api.response.headers",
  cookies: "api.response.cookies",
  tests: "api.response.testResults",
  console: "api.response.console",
  timeline: "api.response.timeline",
};

const TAB_ORDER: ResponseTab[] = ["body", "headers", "cookies", "tests", "console", "timeline"];
/** An event stream's tabs: the events are what it is read for, so they come right after the body. */
const SSE_TAB_ORDER: ResponseTab[] = ["body", "events", "headers", "cookies", "tests", "console", "timeline"];

export function ResponsePanel({ tabId, sideFits }: { tabId: string; sideFits: boolean }) {
  // A saved example shadows the live response while it's open, and gives it back untouched on
  // close — reading one back shouldn't cost you the response you just sent.
  const exampleView = useApiRuntimeStore((s) => s.exampleViews[tabId] ?? null);
  const liveResponse = useApiRuntimeStore((s) => s.responses[tabId] ?? null);
  const response = exampleView?.response ?? liveResponse;
  const sending = useApiRuntimeStore((s) => s.sending[tabId] ?? false);
  const setResponse = useApiRuntimeStore((s) => s.setResponse);
  // Set from Send until something arrives: what is on screen meanwhile is the one before.
  const waitingSince = useApiRuntimeStore((s) => s.sendStartedAt[tabId] ?? null);
  const previous = useApiRuntimeStore((s) => s.previousResponses[tabId] ?? null);
  const closeExample = useApiRuntimeStore((s) => s.closeExample);
  const prettyPrint = useApiStore((s) => s.settings.prettyPrint);
  const maxResponseBytes = useApiStore((s) => s.settings.maxResponseBytes);
  const updateDraft = useApiStore((s) => s.updateDraft);
  const setRequestExamples = useApiStore((s) => s.setRequestExamples);
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

  // Two axes now, and they're independent on purpose: tabbing to Headers and back leaves the body
  // on whichever rendering you were reading it in.
  //
  // The sub-tab is per *request tab*, in the runtime store: one `ResponsePanel` instance serves
  // every open request (`RequestBuilder` is mounted once, without a key), so a local `useState`
  // here meant reading one response's headers switched every other tab to Headers too.
  const storedTab = useApiRuntimeStore((s) => s.tabView[tabId]?.responseTab ?? DEFAULT_TAB_VIEW.responseTab);
  const setTabView = useApiRuntimeStore((s) => s.setTabView);
  const setTab = (next: ResponseTab) => setTabView(tabId, { responseTab: next });
  // `null` means "whatever suits this payload". Only an explicit click on the picker pins a
  // rendering, and only until the next response — see the reset below.
  const [pickedBodyView, setPickedBodyView] = useState<BodyView | null>(null);
  const [copied, markCopied] = useCopyFlag();
  // Per request tab, like the sub-tab: this one panel serves every open request.
  const [filters, setFilters] = useState<Record<string, string>>({});
  const filter = filters[tabId] ?? "";
  const setFilter = (next: string) => setFilters((all) => ({ ...all, [tabId]: next }));
  const [valueMenu, setValueMenu] = useState<{ x: number; y: number; hit: JsonHit } | null>(null);
  const [savingVariable, setSavingVariable] = useState<JsonHit | null>(null);
  const [comparing, setComparing] = useState<"previous" | "pick" | null>(null);
  const [moreMenu, setMoreMenu] = useState<DOMRect | null>(null);
  const [typing, setTyping] = useState(false);
  const explanation = useApiAiStore((s) => s.explanations[tabId]);

  const contentType = response ? headerValue(response.headers, "content-type") : "";
  const binary = response?.body_base64 != null && response.body_base64 !== "";
  const bodyText = response?.body_text ?? "";
  const bodyView = pickedBodyView ?? autoBodyView(contentType, response?.visualizer != null);

  // A new payload picks again from scratch: the rendering that suited a JSON body is the wrong
  // one for the PNG the next request answers with.
  useEffect(() => {
    setPickedBodyView(null);
  }, [response]);

  const pretty = useMemo(() => {
    const language = languageForContentType(contentType);
    if (!prettyPrint || language !== "json") return { text: bodyText, language, skipped: false };
    if (bodyText.length > PRETTY_LIMIT) return { text: bodyText, language, skipped: true };
    return { text: formatJson(bodyText), language, skipped: false };
  }, [bodyText, contentType, prettyPrint]);

  /** Against the one before it, when both answer the same address: `null` when there is nothing to
   *  say — the first response, a failure, a stream, another endpoint. */
  const changes = useMemo(() => {
    if (!liveResponse || !previous || previous === liveResponse) return null;
    if (liveResponse.error || previous.error || liveResponse.stream || previous.stream) return null;
    const address = (sent: ApiResponse["sent"]) => `${sent.method} ${sent.url.split("?")[0]}`;
    if (address(liveResponse.sent) !== address(previous.sent)) return null;
    return countChanges(previous, liveResponse);
  }, [liveResponse, previous]);

  /**
   * ⌘⇧C copies the body, ⌘⇧S saves it to a file and ⌘I asks the assistant to explain the exchange —
   * the three buttons in the header, from the keyboard. The actions are built below the early
   * returns (they need a response), so the handlers read them through a ref that is empty whenever
   * there is no response to act on, and decline then.
   */
  const panelRef = useRef<HTMLDivElement>(null);
  // Beside the request this is a narrow column: the actions keep their icons, and the body's four
  // renderings fold into one menu so the tabs next to them stay readable.
  const [roomy, setRoomy] = useState(true);
  const measureRef = useCallback((node: HTMLDivElement | null) => {
    panelRef.current = node;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setRoomy(entry.contentRect.width >= ROOMY_WIDTH));
    observer.observe(node);
    return () => {
      observer.disconnect();
      panelRef.current = null;
    };
  }, []);
  const keyActions = useRef<{ copy: () => void; save: () => void; explain: (() => void) | null } | null>(null);
  keyActions.current = null;
  useShortcutHandlers(
    {
      "api.copyResponse": () => {
        if (!keyActions.current) return false;
        keyActions.current.copy();
      },
      "api.exportResponse": () => {
        if (!keyActions.current) return false;
        keyActions.current.save();
      },
      // Declined inside a code editor, where ⌘I belongs to the editor.
      "api.explain": (e) => {
        if (!keyActions.current?.explain || inMonaco(e)) return false;
        keyActions.current.explain();
      },
    },
    { root: panelRef },
  );

  if (sending && !response) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-[var(--cf-surface)]">
        {waitingSince !== null && <WaitingBar since={waitingSince} before={null} />}
        <SkeletonRows count={8} className="p-4" />
      </div>
    );
  }

  if (!response) {
    return (
      <div className="relative flex h-full min-h-0 flex-col bg-[var(--cf-surface)]">
        <span className="absolute right-2 top-1.5">
          <LayoutToggle fits={sideFits} />
        </span>
        <EmptyState icon={Inbox} title={t("api.response.empty")} />
      </div>
    );
  }

  const copyBody = () => {
    void navigator.clipboard.writeText(binary ? (response.body_base64 ?? "") : bodyText);
    markCopied();
  };

  const saveToFile = (open = false) => saveResponseToFile(response, open);

  const saveAsExample = () => {
    const tab = useApiStore.getState().openTabs.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    const label = `${response.status} ${response.status_text}`.trim();
    const name = label || t("api.response.exampleName", { n: tab.draft.examples.length + 1 });
    const example: SavedExample = {
      id: newId("example"),
      name,
      status: response.status,
      statusText: response.status_text,
      headers: response.headers.map(([key, value], index) => headerRow(key, value, index)),
      body: bodyText,
    };
    const examples = [...tab.draft.examples, example];
    if (tab.requestId) {
      // Straight to the row, so it shows up under the request in the tree immediately.
      void setRequestExamples(tab.requestId, examples);
      useToastStore.getState().pushToast(t("api.response.exampleSaved", { name }), "success");
    } else {
      // Nothing to hang it off yet: it stays in the draft, and the tree gets it once the user
      // files the request into a collection.
      updateDraft(tabId, { examples });
      useToastStore.getState().pushToast(t("api.response.exampleSavedScratch", { name }), "success");
    }
  };

  const isJson = !binary && languageForContentType(contentType) === "json" && looksLikeJson(bodyText);
  const requestName = () => useApiStore.getState().openTabs.find((candidate) => candidate.id === tabId)?.name || response.sent.url;

  const explain = () => {
    const store = useApiStore.getState();
    const tab = store.openTabs.find((candidate) => candidate.id === tabId);
    const ctx = store.variableContext(tab?.collectionId ?? null);
    const payload = exchangeForAi(response, secretValues([ctx.environment, ctx.collection, ctx.global]), {
      name: tab?.name,
      description: tab?.draft.description,
    });
    void useApiAiStore.getState().explain(tabId, payload, tab?.name || `${response.sent.method} ${response.sent.url}`);
  };

  /** «Preguntar al chat»: what was asked for, how it answered and the start of the body land in the
   *  workspace chat's draft, masked the way the client's own assistant reads an exchange — and
   *  without the headers or the query string, which is where keys travel. */
  const askChat = () => {
    if (!workspaceId) return;
    const store = useApiStore.getState();
    const tab = store.openTabs.find((candidate) => candidate.id === tabId);
    const ctx = store.variableContext(tab?.collectionId ?? null);
    const secrets = secretValues([ctx.environment, ctx.collection, ctx.global]);
    askInWorkspaceChat(
      workspaceId,
      askAboutResponse(t("chat.askApiResponse"), {
        method: response.sent.method,
        url: maskUrl(response.sent.url, secrets),
        status: response.error ? response.error.slice(0, 300) : `${response.status} ${response.status_text}`.trim(),
        body: binary ? "" : bodyForAi(bodyText, secrets),
      }),
    );
  };

  /** «Añadir assert» from a value: equal to it when it is a plain value, present when it is not. */
  const addAssertion = (hit: JsonHit) => {
    const tab = useApiStore.getState().openTabs.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    const plain = hit.value === null || typeof hit.value !== "object";
    const row = {
      ...newAssertion(newId("assert"), "jsonpath"),
      property: pathToJsonPath(hit.path),
      operator: plain ? ("eq" as const) : ("exists" as const),
      expected: plain ? JSON.stringify(hit.value) : "",
    };
    updateDraft(tabId, { assertions: [...(tab.draft.assertions ?? []), row] });
    useToastStore.getState().pushToast(t("api.assert.added", { name: row.property }), "success");
  };

  const truncated = wasTruncated(response, maxResponseBytes);
  const sse = response.stream?.sse === true;
  // Events are remembered per request tab; on a response that isn't an event stream the tab it
  // points at doesn't exist, so the body stands in.
  const tab: ResponseTab = storedTab === "events" && !sse ? "body" : storedTab;

  // Still readable, and plainly not the answer to what was just sent.
  const dimmed = waitingSince !== null && !exampleView ? "opacity-45 transition-opacity duration-150" : "";
  const canOpen = binary && opensAsDocument(responseFileName(response));

  const testsPassed = response.tests.filter((test) => test.passed).length;

  keyActions.current = {
    copy: copyBody,
    save: () => void saveToFile(),
    // The same conditions as the button: only on the live response, and not while one is running.
    explain: !exampleView && !explanationRunning(explanation) ? explain : null,
  };

  return (
    <div ref={measureRef} data-tour="api-response" className="flex h-full min-h-0 flex-col bg-[var(--cf-surface)]">
      {exampleView && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] bg-[var(--cf-accent-soft)] px-3 py-1 text-[11px] text-[var(--cf-accent)]">
          <Bookmark size={12} className="shrink-0" />
          <span className="min-w-0 truncate">
            {t("api.example.viewing", { name: exampleView.name })}
          </span>
          <button
            onClick={() => closeExample(tabId)}
            className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[color-mix(in_oklab,var(--cf-accent)_18%,transparent)]"
          >
            <X size={11} />
            {t("api.example.close")}
          </button>
        </div>
      )}
      <div className={`flex shrink-0 items-center gap-3 border-b border-[var(--cf-border)] px-3 py-1.5 ${dimmed}`}>
        <StatusPill response={response} />
        <div className="flex min-w-0 items-center gap-3 overflow-hidden text-[11px] text-[var(--cf-text-muted)]">
          {/* An example never travelled, so it has no time to report — showing "0 ms" would read
              as a measurement rather than the absence of one. */}
          {!exampleView && (
            <Metric label={t("api.response.time")} value={formatDuration(response.duration_ms)} />
          )}
          <Metric label={t("api.response.size")} value={formatBytes(response.size_bytes)} />
          {response.stream?.live && (
            <span className="flex shrink-0 items-center gap-1.5 text-[var(--cf-success)]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--cf-success)]" />
              {t("api.response.streaming")}
            </span>
          )}
          {response.redirects.length > 0 && (
            <span title={response.redirects.join("\n")}>
              {t("api.response.redirects", { n: response.redirects.length })}
            </span>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <HeaderAction icon={copied ? Check : Copy} label={roomy ? t("api.response.copyShort") : null} title={t("api.response.copy")} onClick={copyBody} active={copied} />
          <HeaderAction icon={Download} label={roomy ? t("api.save") : null} title={t("api.response.save")} onClick={() => void saveToFile()} />
          {/* Reading with a model, capturing and clearing act on the live response; none means anything
              while an example is what's on screen, and the banner's own button is the way out. */}
          {!exampleView && (
            <span className="mx-1">
              <ChatModelPicker
                task="api"
                variant={roomy ? "button" : "split"}
                liveModel={null}
                chatActive={false}
                title={t("api.ai.explainHint")}
                action={{
                  // The orb, not a spinner: a model is reading the exchange.
                  icon: explanationRunning(explanation) ? <ThinkingOrb size="sm" /> : <AiSparkles size={13} />,
                  label: t("api.ai.explain"),
                  onClick: explain,
                  disabled: explanationRunning(explanation),
                }}
              />
            </span>
          )}
          <Tooltip label={t("api.response.more")} side="bottom">
            <button
              type="button"
              aria-label={t("api.response.more")}
              aria-haspopup="menu"
              aria-expanded={moreMenu !== null}
              onClick={(e) => setMoreMenu(e.currentTarget.getBoundingClientRect())}
              className={iconButtonClass({ size: "xs", active: moreMenu !== null })}
            >
              <MoreHorizontal size={14} />
            </button>
          </Tooltip>
          <LayoutToggle fits={sideFits} />
        </div>
      </div>

      {waitingSince !== null && !exampleView && (
        <WaitingBar since={waitingSince} before={response.error ? null : response.duration_ms} />
      )}
      {changes !== null && waitingSince === null && !exampleView && (
        <div className="flex h-7 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3 text-[11.5px] text-[var(--cf-text-muted)]">
          {changes === 0 ? <Equal size={12} className="shrink-0" /> : <GitCompareArrows size={12} className="shrink-0 text-[var(--cf-accent)]" />}
          <span className="min-w-0 truncate">
            {changes === 0 ? t("api.response.same") : t("api.response.changed", { n: changes })}
          </span>
          {changes > 0 && (
            <button type="button" onClick={() => setComparing("previous")} className={buttonClass({ variant: "ghost", size: "sm", className: "h-[22px]" })}>
              {t("api.response.compare")}
            </button>
          )}
        </div>
      )}

      {/* A banner rather than a line inside the body editor, which is where this warning used to
          live. The editor is one of four renderings, and the other three — the binary card, the
          image/HTML preview, the visualizer — showed nothing at all, so a capped PDF read as a
          complete one right next to a Save button that would write half a file. A body that stops
          short has to say so wherever it is being looked at. */}
      {/* A stream stopped, gone idle or cut off keeps what it delivered; this is what says that is
          not all there was. The reason is the backend's own sentence. */}
      {response.interrupted && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-warning)_12%,transparent)] px-3 py-1 text-[11px] text-[var(--cf-text)]">
          <AlertTriangle size={12} className="shrink-0 text-[var(--cf-warning)]" />
          <span className="min-w-0 truncate" title={response.interrupted}>
            {response.interrupted}
          </span>
        </div>
      )}
      {truncated && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-warning)_12%,transparent)] px-3 py-1 text-[11px] text-[var(--cf-text)]">
          <AlertTriangle size={12} className="shrink-0 text-[var(--cf-warning)]" />
          <span className="min-w-0">
            {t("api.response.truncated", { size: formatBytes(response.size_bytes) })}
          </span>
        </div>
      )}

      <div className={`flex min-h-0 flex-1 ${dimmed}`}>
      <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-2">
            {/* The tabs give way to the picker when the panel is narrow: which rendering you're
                reading the body in has to stay reachable, where a tab you can scroll to doesn't. */}
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {(sse ? SSE_TAB_ORDER : TAB_ORDER).map((id) => (
                <ViewTab
                  key={id}
                  label={t(id === "body" && response.error ? "api.response.whatHappened" : TAB_LABELS[id])}
                  active={tab === id}
                  onClick={() => setTab(id)}
                  badge={
                    id === "tests" && response.tests.length > 0
                      ? {
                          text: t("api.response.testsPassed", {
                            passed: testsPassed,
                            total: response.tests.length,
                          }),
                          tone: testsPassed === response.tests.length ? "success" : "danger",
                        }
                      : countBadge(id, response)
                  }
                />
              ))}
            </div>
            {tab === "body" && !response.error && (
              roomy ? (
                <BodyViewPicker value={bodyView} onChange={setPickedBodyView} />
              ) : (
                <div className="w-[112px] shrink-0">
                  <Select
                    size="sm"
                    value={bodyView}
                    onChange={(view) => setPickedBodyView(view as BodyView)}
                    options={BODY_VIEWS.map(({ id, label }) => ({ value: id, label: t(label) }))}
                    ariaLabel={t("api.tab.body")}
                  />
                </div>
              )
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {tab === "body" && response.error && (
              <ResponseError tabId={tabId} response={response} onConsole={() => setTab("console")} />
            )}
            {tab === "body" && !response.error && (
              <>
                {bodyView === "pretty" &&
                  (binary ? (
                    <BinaryBody
                      response={response}
                      onSave={() => void saveToFile()}
                      onOpen={canOpen ? () => void saveToFile(true) : null}
                    />
                  ) : (
                    <BodyEditor
                      path={`inmemory://api-response/${tabId}/pretty`}
                      text={pretty.text}
                      language={pretty.language}
                      defaultWrap
                      notices={
                        pretty.skipped
                          ? [t("api.response.prettySkipped", { size: formatBytes(bodyText.length) })]
                          : []
                      }
                      filter={isJson ? filter : undefined}
                      onFilterChange={isJson ? setFilter : undefined}
                      onValueMenu={isJson ? (hit, x, y) => setValueMenu({ hit, x, y }) : undefined}
                    />
                  ))}

                {bodyView === "raw" &&
                  (binary ? (
                    <BinaryBody
                      response={response}
                      onSave={() => void saveToFile()}
                      onOpen={canOpen ? () => void saveToFile(true) : null}
                    />
                  ) : (
                    <BodyEditor
                      path={`inmemory://api-response/${tabId}/raw`}
                      text={bodyText}
                      language="plaintext"
                      notices={[]}
                    />
                  ))}

                {bodyView === "preview" && (
                  <PreviewView response={response} contentType={contentType} />
                )}
                {bodyView === "visualize" && <VisualizeView response={response} />}
              </>
            )}

            {tab === "events" && <EventsView response={response} />}
            {tab === "headers" && <HeadersView headers={response.headers} />}
            {tab === "cookies" && <CookiesView response={response} />}
            {tab === "tests" && <TestsView response={response} />}
            {tab === "console" && <ConsoleView response={response} />}
            {tab === "timeline" && (
              <TimelineView timings={response.timings} tls={/^https:/i.test(response.sent.url)} />
            )}
          </div>
      </div>
      {explanation && <ExplanationPanel tabId={tabId} />}
      </div>

      {valueMenu && (
        <ContextMenu
          x={valueMenu.x}
          y={valueMenu.y}
          heading={pathToJsonPath(valueMenu.hit.path)}
          onClose={() => setValueMenu(null)}
          items={[
            {
              label: t("api.value.copy"),
              icon: Copy,
              onClick: () => void navigator.clipboard.writeText(variableText(valueMenu.hit.value)),
            },
            {
              label: t("api.value.copyPath"),
              icon: Route,
              onClick: () => void navigator.clipboard.writeText(pathToJsonPath(valueMenu.hit.path)),
            },
            { label: t("api.value.filter"), icon: Filter, onClick: () => setFilter(pathToJsonPath(valueMenu.hit.path)) },
            {
              label: t("api.value.saveVariable"),
              icon: Variable,
              separated: true,
              onClick: () => setSavingVariable(valueMenu.hit),
            },
            { label: t("api.value.addAssert"), icon: ListChecks, onClick: () => addAssertion(valueMenu.hit) },
          ]}
        />
      )}
      {savingVariable && (
        <SaveVariableModal
          tabId={tabId}
          path={savingVariable.path}
          value={savingVariable.value}
          onClose={() => setSavingVariable(null)}
        />
      )}
      {moreMenu && (
        <ContextMenu
          x={moreMenu.right}
          y={moreMenu.bottom}
          anchor={{ top: moreMenu.top, bottom: moreMenu.bottom, left: moreMenu.left, right: moreMenu.right, align: "end" }}
          onClose={() => setMoreMenu(null)}
          items={[
            ...(canOpen ? [{ label: t("api.response.saveAndOpen"), icon: ExternalLink, onClick: () => void saveToFile(true) }] : []),
            ...(!exampleView
              ? [
                  { label: t("api.compare.title"), icon: GitCompareArrows, onClick: () => setComparing("pick") },
                  { label: t("api.response.saveAsExample"), icon: BookmarkPlus, onClick: saveAsExample },
                ]
              : []),
            ...(isJson ? [{ label: t("api.types.title"), icon: Braces, onClick: () => setTyping(true) }] : []),
            ...(workspaceId ? [{ label: t("chat.askAboutThis"), icon: MessageSquareText, onClick: askChat }] : []),
            ...(!exampleView
              ? [{ label: t("api.response.clear"), icon: Eraser, separated: true, onClick: () => setResponse(tabId, null) }]
              : []),
          ]}
        />
      )}
      {comparing && (
        <CompareResponsesModal
          tabId={tabId}
          response={response}
          previous={comparing === "previous" ? previous : null}
          onClose={() => setComparing(null)}
        />
      )}
      {typing && <ResponseTypesModal json={bodyText} requestName={requestName()} onClose={() => setTyping(false)} />}
    </div>
  );
}

/**
 * «Explicar con IA»'s answer, beside the response it is about — a column rather than a drawer: the
 * response pane is short, and the body the answer quotes stays on screen while it is read. While it
 * runs it shows the engine's trace; closing stops a run still going.
 */
function ExplanationPanel({ tabId }: { tabId: string }) {
  const t = useT();
  const explanation = useApiAiStore((s) => s.explanations[tabId]);
  const close = useApiAiStore((s) => s.closeExplanation);
  if (!explanation) return null;
  const running = explanationRunning(explanation);
  return (
    <aside className="flex w-[min(420px,45%)] min-w-[240px] shrink-0 flex-col border-l border-[var(--cf-border)] bg-[var(--cf-surface)]">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] pl-3 pr-1.5">
        {running ? <ThinkingOrb size="sm" /> : <AiSparkles size={12} />}
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-[var(--cf-text)]">{t("api.ai.explainTitle")}</span>
        {explanation.text && (
          <IconButton icon={Copy} title={t("api.ai.copyAnswer")} onClick={() => void navigator.clipboard.writeText(explanation.text ?? "")} />
        )}
        <IconButton icon={X} title={running ? t("api.ai.stop") : t("common.close")} onClick={() => close(tabId)} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {running && (
          <div className="p-2">
            <AiRunLog runId={explanation.runId} running startedAt={explanation.startedAt} />
          </div>
        )}
        {explanation.error && <p className="p-3 text-[12px] text-[var(--cf-danger)]">{explanation.error}</p>}
        {explanation.text && (
          <div className="select-text p-3 text-[12.5px]">
            <Markdown source={explanation.text} />
          </div>
        )}
      </div>
    </aside>
  );
}

function StatusPill({ response }: { response: ApiResponse }) {
  const t = useT();
  const color = response.error ? "var(--cf-danger)" : statusColor(response.status);
  const label = response.error
    ? t("api.response.failed")
    : `${response.status} ${response.status_text}`.trim();
  return (
    <span
      className="shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold"
      style={{
        color,
        borderColor: `color-mix(in oklab, ${color} 40%, transparent)`,
        backgroundColor: `color-mix(in oklab, ${color} 14%, transparent)`,
      }}
    >
      {label}
    </span>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <span className="whitespace-nowrap">
      {label} <span className="font-medium text-[var(--cf-text)]">{value}</span>
    </span>
  );
}

function IconButton({
  icon: Icon,
  title,
  onClick,
  active,
}: {
  icon: LucideIcon;
  title: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-md hover:bg-[var(--cf-hover)] ${
        active ? "text-[var(--cf-success)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
      }`}
    >
      <Icon size={14} />
    </button>
  );
}

function ViewTab({
  label,
  active,
  onClick,
  badge,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  badge: { text: string; tone: "muted" | "success" | "danger" } | null;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2 py-1.5 text-[12px] ${
        active
          ? "border-[var(--cf-accent)] text-[var(--cf-accent)]"
          : "border-transparent text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
      }`}
    >
      {label}
      {badge && (
        <span
          className="rounded-full px-1.5 py-px text-[10.5px] font-medium"
          style={{
            color: badgeColor(badge.tone),
            backgroundColor: `color-mix(in oklab, ${badgeColor(badge.tone)} 14%, transparent)`,
          }}
        >
          {badge.text}
        </span>
      )}
    </button>
  );
}

function badgeColor(tone: "muted" | "success" | "danger"): string {
  if (tone === "success") return "var(--cf-success)";
  if (tone === "danger") return "var(--cf-danger)";
  return "var(--cf-text-muted)";
}

/**
 * The body's renderings, as a segmented control rather than four more tabs.
 *
 * Sits on the tab strip's own row: the response pane is the short one in the builder, and a
 * second row would cost real reading height for four buttons.
 */
function BodyViewPicker({ value, onChange }: { value: BodyView; onChange: (view: BodyView) => void }) {
  const t = useT();
  return (
    <div
      role="tablist"
      className="flex shrink-0 items-center gap-px rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] p-px"
    >
      {BODY_VIEWS.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          // Accent-soft for the selected one, the same pair the tree and the tab strip use for
          // "this is the one you're on" — the earlier grey-on-grey pill had to be hunted for.
          className={`whitespace-nowrap rounded-[5px] px-2 py-[3px] text-[11px] transition-colors ${
            value === id
              ? "bg-[var(--cf-accent-soft)] font-medium text-[var(--cf-accent)]"
              : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          }`}
        >
          {t(label)}
        </button>
      ))}
    </div>
  );
}

function countBadge(
  tab: ResponseTab,
  response: ApiResponse,
): { text: string; tone: "muted" | "success" | "danger" } | null {
  const count =
    tab === "events"
      ? (response.stream?.events.length ?? 0) + (response.stream?.droppedEvents ?? 0)
      : tab === "headers"
      ? response.headers.length
      : tab === "cookies"
        ? response.set_cookies.length
        : tab === "console"
          ? response.consoleLines.length
          : 0;
  return count > 0 ? { text: String(count), tone: "muted" } : null;
}

function BinaryBody({ response, onSave, onOpen }: { response: ApiResponse; onSave: () => void; onOpen: (() => void) | null }) {
  const t = useT();
  // The type is the first thing you want to know about bytes you can't read — "application/pdf"
  // answers "what did I get?" where a byte count alone only answers "how much of it?".
  const mime = mimeOf(headerValue(response.headers, "content-type"));
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 overflow-auto p-8 text-center">
      <FileWarning size={26} className="text-[var(--cf-text-muted)]" />
      <p className="max-w-full break-all font-mono text-[12px] text-[var(--cf-text)]">{responseFileName(response)}</p>
      <p className="text-[12px] text-[var(--cf-text-muted)]">
        {mime && `${mime} · `}
        {t("api.response.binary", { size: formatBytes(response.size_bytes) })}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" onClick={onSave} className={buttonClass({ variant: "secondary", size: "sm" })}>
          <Download size={13} />
          {t("api.response.save")}
        </button>
        {onOpen && (
          <button type="button" onClick={onOpen} className={buttonClass({ variant: "secondary", size: "sm" })}>
            <ExternalLink size={13} />
            {t("api.response.saveAndOpen")}
          </button>
        )}
      </div>
    </div>
  );
}

/** «Esperando respuesta», with the clock running and how long the one before took — the number that
 *  says whether this wait is normal. */
function WaitingBar({ since, before }: { since: number; before: number | null }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="flex h-7 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] bg-[var(--cf-accent-soft)] px-3 text-[11.5px] text-[var(--cf-text)]">
      <Loader2 size={12} className="shrink-0 animate-spin text-[var(--cf-accent)]" />
      <span className="truncate">{t("api.response.waiting")}</span>
      <span className="shrink-0 font-mono tabular-nums">{(Math.max(0, now - since) / 1000).toFixed(1)} s</span>
      {before !== null && (
        <span className="min-w-0 truncate text-[var(--cf-text-muted)]">{t("api.response.previousTook", { time: formatDuration(before) })}</span>
      )}
    </div>
  );
}

/** Response below the request or beside it. The icon is what pressing it gives; without room for two
 *  columns the choice is still kept, and says it is waiting for it. */
function LayoutToggle({ fits }: { fits: boolean }) {
  const t = useT();
  const side = useResponseLayoutStore((s) => s.side);
  const setSide = useResponseLayoutStore((s) => s.setSide);
  const label = side ? t("api.response.layoutBelow") : t("api.response.layoutSide");
  return (
    <Tooltip label={label} description={fits ? undefined : t("api.response.layoutNoRoom", { n: SIDE_BY_SIDE_MIN })} side="bottom">
      <button type="button" onClick={() => setSide(!side)} aria-label={label} className={iconButtonClass({ size: "xs" })}>
        {side ? <Rows2 size={14} /> : <Columns2 size={14} />}
      </button>
    </Tooltip>
  );
}

/** One of the header's named actions. */
function HeaderAction({
  icon: Icon,
  label,
  title,
  onClick,
  active,
}: {
  icon: LucideIcon;
  /** Left out where it does not fit; the tooltip still says it. */
  label: string | null;
  title: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <Tooltip label={title} side="bottom">
      <button
        type="button"
        aria-label={title}
        onClick={onClick}
        className={buttonClass({ variant: "ghost", size: "sm", className: active ? "text-[var(--cf-success)]" : "" })}
      >
        <Icon size={13} />
        {label}
      </button>
    </Tooltip>
  );
}

function BodyEditor({
  path,
  text,
  language,
  notices,
  defaultWrap = false,
  filter,
  onFilterChange,
  onValueMenu,
}: {
  path: string;
  text: string;
  language: string;
  notices: string[];
  defaultWrap?: boolean;
  /** A JSON body's JSONPath filter, when it can have one; `undefined` hides the field. */
  filter?: string;
  onFilterChange?: (next: string) => void;
  /** Right-click on a value of the (unfiltered) JSON: what it is, and where the pointer was. */
  onValueMenu?: (hit: JsonHit, x: number, y: number) => void;
}) {
  const monacoTheme = useThemeStore((s) => s.monacoTheme);
  const t = useT();
  const [wrap, setWrap] = useState(defaultWrap);
  const editorRef = useRef<MonacoEditorNS.IStandaloneCodeEditor | null>(null);

  // The filter's result replaces the text; a malformed path says why instead.
  const filtered = useMemo(() => {
    const query = filter?.trim() ?? "";
    if (query === "") return null;
    try {
      const matches = queryJsonPath(JSON.parse(text), query);
      if (matches.length === 0) return { text: "", notice: t("api.filter.none"), error: false };
      const shownValue = matches.length === 1 ? matches[0] : matches;
      return { text: JSON.stringify(shownValue, null, 2), notice: t("api.filter.matches", { n: matches.length }), error: false };
    } catch (e) {
      return { text, notice: e instanceof JsonPathError ? e.message : t("api.filter.invalid"), error: true };
    }
  }, [filter, text, t]);
  const source = filtered && !filtered.error ? filtered.text : text;

  const capped = source.length > DISPLAY_LIMIT;
  const shown = capped ? source.slice(0, DISPLAY_LIMIT) : source;
  const allNotices = capped
    ? [...notices, t("api.response.truncated", { size: formatBytes(DISPLAY_LIMIT) })]
    : notices;

  // Read through a ref: Monaco keeps the listener registered at mount, and the menu must act on
  // what is on screen now — the filtered text has no paths into the body.
  const menuRef = useRef({ onValueMenu, active: filtered !== null && !filtered.error });
  menuRef.current = { onValueMenu, active: filtered !== null && !filtered.error };

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    editor.onContextMenu((event) => {
      const { onValueMenu: open, active } = menuRef.current;
      const model = editor.getModel();
      const position = event.target.position;
      if (!open || active || !model || !position) return;
      const hit = jsonValueAt(model.getValue(), model.getOffsetAt(position));
      if (!hit) return;
      event.event.preventDefault();
      open(hit, event.event.browserEvent.clientX, event.event.browserEvent.clientY);
    });
  };

  // Monaco owns ⌘F once it has focus; the button is for the mouse-driven path into the same widget.
  const openFind = () => {
    editorRef.current?.focus();
    void editorRef.current?.getAction("actions.find")?.run();
  };

  // ⌘F from anywhere in the request — the URL field, the tabs — opens the same find on the response
  // (`api.findInResponse`). Declined inside a code editor: the request's body editor has a find of
  // its own, and in this one Monaco has already taken the key.
  const viewerRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "api.findInResponse": (e) => {
        if (inMonaco(e) || !editorRef.current) return false;
        openFind();
      },
    },
    { root: viewerRef },
  );

  return (
    <div ref={viewerRef} className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 py-1">
        <button
          type="button"
          onClick={openFind}
          title={t("api.response.search")}
          aria-label={t("api.response.search")}
          className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        >
          <Search size={13} />
        </button>
        <button
          type="button"
          onClick={() => setWrap((current) => !current)}
          title={t("api.response.wrapLines")}
          aria-label={t("api.response.wrapLines")}
          aria-pressed={wrap}
          className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-md hover:bg-[var(--cf-hover)] ${
            wrap ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
          }`}
        >
          <WrapText size={13} />
        </button>
        {onFilterChange && (
          <label className="ml-1 flex min-w-0 max-w-[340px] flex-1 items-center gap-1.5 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1.5 focus-within:border-[var(--cf-accent)]">
            <Filter size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
            <input
              value={filter ?? ""}
              spellCheck={false}
              onChange={(e) => onFilterChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") onFilterChange("");
              }}
              placeholder={t("api.filter.placeholder")}
              aria-label={t("api.filter.label")}
              title={t("api.filter.hint")}
              className="h-[22px] min-w-0 flex-1 bg-transparent font-mono text-[11px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
            />
            {filter && (
              <button type="button" onClick={() => onFilterChange("")} aria-label={t("api.filter.clear")} className="shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]">
                <X size={11} />
              </button>
            )}
          </label>
        )}
        {filtered && (
          <span className={`ml-1 shrink-0 truncate text-[11px] ${filtered.error ? "text-[var(--cf-danger)]" : "text-[var(--cf-text-muted)]"}`} title={filtered.notice}>
            {filtered.notice}
          </span>
        )}
        {allNotices.length > 0 && (
          <span className="ml-1 truncate text-[11px] text-[var(--cf-warning)]" title={allNotices.join(" · ")}>
            {allNotices.join(" · ")}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          height="100%"
          path={filtered && !filtered.error ? `${path}/filtered` : path}
          language={language}
          value={shown}
          theme={monacoTheme}
          onMount={handleMount}
          // See `CodeSnippetPanel`: the library's per-path view-state `Map` is module-level and
          // never pruned, and these paths carry the tab id — one entry per tab, per rendering,
          // forever. A read-only body has no cursor state worth keeping across a remount.
          saveViewState={false}
          options={{
            ...OVERFLOW_SAFE_OPTIONS,
            readOnly: true,
            domReadOnly: true,
            minimap: { enabled: false },
            fontSize: 12,
            automaticLayout: true,
            scrollBeyondLastLine: false,
            renderLineHighlight: "none",
            wordWrap: wrap ? "on" : "off",
            // Every entry in the default menu edits the buffer, which this one refuses.
            contextmenu: false,
            scrollbar: { alwaysConsumeMouseWheel: false },
          }}
        />
      </div>
    </div>
  );
}

function PreviewView({ response, contentType }: { response: ApiResponse; contentType: string }) {
  const t = useT();
  const mime = mimeOf(contentType);

  if (mime.startsWith("image/")) {
    const source =
      response.body_base64 != null && response.body_base64 !== ""
        ? `data:${mime};base64,${response.body_base64}`
        : `data:${mime};charset=utf-8,${encodeURIComponent(response.body_text)}`;
    return (
      <div className="flex h-full items-center justify-center overflow-auto p-4">
        <img src={source} alt={t("api.response.preview")} className="max-h-full max-w-full object-contain" />
      </div>
    );
  }

  if (mime.includes("html") || mime.includes("xhtml")) {
    return (
      <iframe
        title={t("api.response.preview")}
        // No `allow-same-origin` and no `allow-scripts`: this markup came off the network, and an
        // iframe that shared this document's origin could read the app's storage and DOM.
        sandbox=""
        srcDoc={response.body_text}
        // A page written for a browser assumes the UA's light canvas; painting it over the app's
        // dark surface would hide every unstyled element on it.
        style={{ colorScheme: "light", background: "Canvas" }}
        className="h-full w-full border-0"
      />
    );
  }

  return <EmptyState icon={Inbox} title={t("api.response.noPreview")} />;
}

function VisualizeView({ response }: { response: ApiResponse }) {
  const t = useT();
  const themeMode = useThemeStore((s) => s.resolved);
  const visualizer = response.visualizer;

  const srcDoc = useMemo(() => {
    if (!visualizer) return null;
    return visualizerDocument(renderVisualizerTemplate(visualizer.template, visualizer.data));
    // `themeMode` is not read here, but the document embeds the theme's colors — recompute on flip.
  }, [visualizer, themeMode]);

  if (!srcDoc) return <EmptyState icon={Inbox} title={t("api.response.noVisualizer")} />;

  return (
    <iframe
      title={t("api.response.visualize")}
      sandbox=""
      srcDoc={srcDoc}
      className="h-full w-full border-0"
    />
  );
}

/**
 * Wraps script-authored markup in a minimal document. The colors are read off the app's own custom
 * properties rather than hardcoded, since the iframe is a separate document and inherits none of
 * them — a light-theme visualizer on a dark background is the alternative.
 */
function visualizerDocument(body: string): string {
  const styles = getComputedStyle(window.document.documentElement);
  const cssVar = (name: string) => styles.getPropertyValue(name).trim();
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin: 0; padding: 12px; font-family: ${cssVar("--font-sans")}; font-size: 13px; line-height: 1.5;
  color: ${cssVar("--cf-text")}; background: ${cssVar("--cf-bg")}; }
table { border-collapse: collapse; }
th, td { border: 1px solid ${cssVar("--cf-border")}; padding: 4px 8px; text-align: left; }
th { background: ${cssVar("--cf-surface-raised")}; }
a { color: ${cssVar("--cf-accent")}; }
</style></head><body>${body}</body></html>`;
}

function HeadersView({ headers }: { headers: [string, string][] }) {
  const t = useT();
  const [copied, markCopied] = useCopyFlag();

  if (headers.length === 0) return <EmptyState icon={Inbox} title={t("api.response.noHeaders")} />;

  const copyAll = () => {
    void navigator.clipboard.writeText(headers.map(([key, value]) => `${key}: ${value}`).join("\n"));
    markCopied();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 justify-end px-2 py-1">
        <IconButton
          icon={copied ? Check : Copy}
          title={t("api.response.copyHeaders")}
          onClick={copyAll}
          active={copied}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full table-fixed text-[12px]">
          <tbody>
            {headers.map(([key, value], index) => (
              <tr key={`${key}-${index}`} className="border-b border-[var(--cf-border)] align-top">
                <td className="w-1/3 break-words px-3 py-1.5 font-medium text-[var(--cf-text)]">{key}</td>
                <td className="break-words px-3 py-1.5 font-mono text-[11px] text-[var(--cf-text-muted)]">
                  {value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CookiesView({ response }: { response: ApiResponse }) {
  const t = useT();
  if (response.set_cookies.length === 0) {
    return <EmptyState icon={Inbox} title={t("api.response.noCookies")} />;
  }
  return (
    <div className="h-full overflow-auto">
      <table className="w-full text-left text-[12px]">
        <thead className="sticky top-0 bg-[var(--cf-surface)] text-[11px] uppercase tracking-wide text-[var(--cf-text-muted)]">
          <tr className="border-b border-[var(--cf-border)]">
            <th className="px-3 py-1.5 font-medium">{t("api.key")}</th>
            <th className="px-3 py-1.5 font-medium">{t("api.value")}</th>
            <th className="px-3 py-1.5 font-medium">{t("api.response.cookieDomain")}</th>
            <th className="px-3 py-1.5 font-medium">{t("api.response.cookiePath")}</th>
            <th className="px-3 py-1.5 font-medium">{t("api.response.cookieExpires")}</th>
            <th className="px-3 py-1.5 font-medium">{t("api.response.cookieFlags")}</th>
          </tr>
        </thead>
        <tbody>
          {response.set_cookies.map((cookie, index) => (
            <tr key={`${cookie.name}-${index}`} className="border-b border-[var(--cf-border)] align-top">
              <td className="px-3 py-1.5 font-medium text-[var(--cf-text)]">{cookie.name}</td>
              <td className="break-all px-3 py-1.5 font-mono text-[11px] text-[var(--cf-text-muted)]">
                {cookie.value}
              </td>
              <td className="px-3 py-1.5 text-[var(--cf-text-muted)]">{cookie.domain}</td>
              <td className="px-3 py-1.5 text-[var(--cf-text-muted)]">{cookie.path}</td>
              <td className="px-3 py-1.5 text-[var(--cf-text-muted)]">{cookie.expires ?? "—"}</td>
              <td className="px-3 py-1.5 text-[var(--cf-text-muted)]">
                {[cookie.secure ? "Secure" : "", cookie.http_only ? "HttpOnly" : ""]
                  .filter(Boolean)
                  .join(", ") || "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TestsView({ response }: { response: ApiResponse }) {
  const t = useT();
  if (response.tests.length === 0) return <EmptyState icon={Inbox} title={t("api.response.noTests")} />;
  return (
    <div className="h-full overflow-auto py-1">
      {response.tests.map((test, index) => (
        <div
          key={`${test.name}-${index}`}
          className="flex items-start gap-2 border-b border-[var(--cf-border)] px-3 py-1.5 text-[12px]"
        >
          {test.passed ? (
            <CheckCircle2 size={14} className="mt-px shrink-0 text-[var(--cf-success)]" />
          ) : (
            <XCircle size={14} className="mt-px shrink-0 text-[var(--cf-danger)]" />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-[var(--cf-text)]">{test.name}</p>
            {test.error && (
              <p className="mt-0.5 whitespace-pre-wrap font-mono text-[11px] text-[var(--cf-danger)]">
                {test.error}
              </p>
            )}
          </div>
          <span className="shrink-0 text-[11px] text-[var(--cf-text-muted)]">
            {formatDuration(test.duration_ms)}
          </span>
        </div>
      ))}
    </div>
  );
}

const CONSOLE_COLORS: Record<string, string> = {
  log: "var(--cf-text)",
  info: "var(--cf-accent)",
  warn: "var(--cf-warning)",
  error: "var(--cf-danger)",
};

/**
 * An event stream as a list — when each event arrived, its name, its data. Newest last, in the
 * order they came, the way the stream itself reads.
 */
function EventsView({ response }: { response: ApiResponse }) {
  const t = useT();
  const stream = response.stream;
  if (!stream || stream.events.length === 0) {
    return <EmptyState icon={Inbox} title={t("api.response.noEvents")} />;
  }
  return (
    <div className="h-full overflow-auto py-1 font-mono text-[11px]">
      {stream.droppedEvents > 0 && (
        <p className="px-3 py-0.5 text-[var(--cf-text-muted)]">
          {t("api.response.eventsDropped", { n: stream.droppedEvents })}
        </p>
      )}
      {stream.events.map((event, index) => (
        <div
          key={index}
          className="flex gap-2 border-b border-[var(--cf-border)] px-3 py-1 [content-visibility:auto]"
        >
          <span className="shrink-0 text-[var(--cf-text-muted)]">{formatEventClock(event.at)}</span>
          <span className="shrink-0 text-[var(--cf-accent)]" title={event.lastEventId ? `id: ${event.lastEventId}` : undefined}>
            {event.event}
          </span>
          <span className="min-w-0 select-text whitespace-pre-wrap break-all text-[var(--cf-text)]">{event.data}</span>
        </div>
      ))}
    </div>
  );
}

/** Milliseconds matter between events that arrive a few apart. */
function formatEventClock(at: number): string {
  const date = new Date(at);
  return `${date.toLocaleTimeString()}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function ConsoleView({ response }: { response: ApiResponse }) {
  const t = useT();
  if (response.consoleLines.length === 0) {
    return <EmptyState icon={Inbox} title={t("api.response.noConsole")} />;
  }
  return (
    <div className="h-full overflow-auto py-1 font-mono text-[11px]">
      {response.consoleLines.map((line, index) => (
        <div key={index} className="flex gap-2 px-3 py-0.5">
          <span className="shrink-0 text-[var(--cf-text-muted)]">{formatClock(line.at)}</span>
          <span
            className="whitespace-pre-wrap break-all"
            style={{ color: CONSOLE_COLORS[line.level] ?? "var(--cf-text)" }}
          >
            {line.text}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * The phases in wire order, with a monotone accent ramp so the bar reads left-to-right as one
 * request rather than as five unrelated categories.
 */
const TIMING_PHASES: { key: keyof ResponseTimings; labelKey: TranslationKey; color: string }[] = [
  { key: "dns_ms", labelKey: "api.timings.dns", color: "color-mix(in oklab, var(--cf-accent) 30%, var(--cf-surface))" },
  { key: "connect_ms", labelKey: "api.timings.connect", color: "color-mix(in oklab, var(--cf-accent) 50%, var(--cf-surface))" },
  { key: "tls_ms", labelKey: "api.timings.tls", color: "color-mix(in oklab, var(--cf-accent) 70%, var(--cf-surface))" },
  { key: "first_byte_ms", labelKey: "api.timings.firstByte", color: "var(--cf-accent)" },
  { key: "download_ms", labelKey: "api.timings.download", color: "var(--cf-success)" },
];

/** What an unmeasured span looks like: hatched, so it can never be mistaken for a real duration. */
const HATCH =
  "repeating-linear-gradient(45deg, var(--cf-border) 0 4px, color-mix(in oklab, var(--cf-border) 40%, transparent) 4px 8px)";

function TimelineView({ timings, tls }: { timings: ResponseTimings; tls: boolean }) {
  const t = useT();
  // On https the handshake happens inside the connector and is measured as part of the connection
  // (see `api/http.rs`); the rows say so instead of showing TLS as missing.
  const tlsInConnect = tls && timings.tls_ms < 0 && timings.connect_ms >= 0;
  const label = (phase: (typeof TIMING_PHASES)[number]) =>
    tlsInConnect && phase.key === "connect_ms" ? t("api.timings.connectTls") : t(phase.labelKey);

  const measured = TIMING_PHASES.filter((phase) => timings[phase.key] >= 0);
  const sum = measured.reduce((total, phase) => total + timings[phase.key], 0);
  // `total_ms` is the authority on how long the request took; anything the phases don't account
  // for is real time that simply wasn't attributed, and it gets its own hatched span.
  const scale = Math.max(sum, timings.total_ms, 1);
  const remainder = Math.max(0, timings.total_ms - sum);

  return (
    <div className="h-full overflow-auto p-4">
      <div className="flex h-4 w-full overflow-hidden rounded border border-[var(--cf-border)]">
        {measured.map((phase) => (
          <div
            key={phase.key}
            title={`${label(phase)} · ${formatDuration(timings[phase.key])}`}
            style={{ width: `${(timings[phase.key] / scale) * 100}%`, background: phase.color }}
          />
        ))}
        {remainder > 0 && (
          <div
            title={`${t("api.timings.other")} · ${formatDuration(remainder)}`}
            style={{ width: `${(remainder / scale) * 100}%`, background: HATCH }}
          />
        )}
      </div>

      <div className="mt-3 space-y-1">
        {TIMING_PHASES.map((phase) => {
          const value = timings[phase.key];
          const available = value >= 0;
          if (tlsInConnect && phase.key === "tls_ms") {
            return (
              <div key={phase.key} className="flex items-center gap-2 text-[12px]">
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: HATCH }} />
                <span className="flex-1 text-[var(--cf-text-muted)]">{t(phase.labelKey)}</span>
                <span className="italic text-[var(--cf-text-muted)]">{t("api.timings.tlsIncluded")}</span>
              </div>
            );
          }
          return (
            <div key={phase.key} className="flex items-center gap-2 text-[12px]">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-sm"
                style={{ background: available ? phase.color : HATCH }}
              />
              <span className="flex-1 text-[var(--cf-text-muted)]">{label(phase)}</span>
              <span
                className={
                  available ? "font-medium text-[var(--cf-text)]" : "italic text-[var(--cf-text-muted)]"
                }
              >
                {available ? formatDuration(value) : t("api.timings.unavailable")}
              </span>
            </div>
          );
        })}
        {remainder > 0 && (
          <div className="flex items-center gap-2 text-[12px]">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: HATCH }} />
            <span className="flex-1 text-[var(--cf-text-muted)]">{t("api.timings.other")}</span>
            <span className="font-medium text-[var(--cf-text)]">{formatDuration(remainder)}</span>
          </div>
        )}
        <div className="flex items-center gap-2 border-t border-[var(--cf-border)] pt-1 text-[12px]">
          <span className="h-2.5 w-2.5 shrink-0" />
          <span className="flex-1 font-medium text-[var(--cf-text)]">{t("api.timings.total")}</span>
          <span className="font-medium text-[var(--cf-text)]">{formatDuration(timings.total_ms)}</span>
        </div>
      </div>
    </div>
  );
}

/** Flips true for a moment after a copy, so the button can acknowledge without a toast. */
function useCopyFlag(): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const mark = () => {
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return [copied, mark];
}

function headerValue(headers: [string, string][], name: string): string {
  const wanted = name.toLowerCase();
  return headers.find(([key]) => key.toLowerCase() === wanted)?.[1] ?? "";
}

/**
 * Whether this body stopped short of what the server sent.
 *
 * The backend now says so outright: `read_body` sets `truncated` only when it actually left bytes
 * on the wire, which the old test here could not tell apart from two innocent cases — a payload
 * whose length is exactly the cap, and a response read back from history or an example, which was
 * capped by whatever the setting said *then* while this compares against what it says *now*.
 *
 * The size comparison stays as the fallback, because the flag is absent on everything stored
 * before it existed and `undefined` there must not read as "complete". `ApiResponse` mirrors the
 * Rust `HttpResponse`, which has grown the field; the local widening is what lets this land
 * without the shared type having to change in the same breath.
 */
function wasTruncated(response: ApiResponse, maxResponseBytes: number): boolean {
  const flag = (response as ApiResponse & { truncated?: boolean }).truncated;
  if (typeof flag === "boolean") return flag;
  return maxResponseBytes > 0 && response.size_bytes >= maxResponseBytes;
}

function mimeOf(contentType: string): string {
  return contentType.split(";")[0].trim().toLowerCase();
}

/**
 * Which rendering a response opens in, from what the server said it sent.
 *
 * The point is that a PNG shouldn't land you on a screen of mojibake and an HTML page shouldn't
 * land you on its source: the payload already says which of the four views can read it, so the
 * panel picks that one instead of always starting at Pretty.
 *
 * A visualizer wins over everything — a post-response script that called `pm.visualizer.set()`
 * built a view of this exact response on purpose, which is a stronger statement of intent than
 * any header.
 */
function autoBodyView(contentType: string, hasVisualizer: boolean): BodyView {
  if (hasVisualizer) return "visualize";
  const mime = mimeOf(contentType);
  // Only what `PreviewView` can actually render. Sending anything else there would land on
  // "nothing to preview", which is worse than the body view's own account of the payload — a PDF
  // lands on Pretty, where `BinaryBody` names the type and offers to save it.
  if (mime.startsWith("image/") || mime.includes("html") || mime.includes("xhtml")) return "preview";
  return "pretty";
}

function languageForContentType(contentType: string): string {
  const mime = mimeOf(contentType);
  if (mime.includes("json")) return "json";
  if (mime.includes("html") || mime.includes("xhtml")) return "html";
  if (mime.includes("xml")) return "xml";
  if (mime.includes("javascript") || mime.includes("ecmascript")) return "javascript";
  if (mime.includes("css")) return "css";
  return "plaintext";
}

/** Cheap enough for every render: the first character, then a parse only when it could be JSON. */
function looksLikeJson(text: string): boolean {
  const head = text.trimStart()[0];
  if (head !== "{" && head !== "[") return false;
  if (text.length > PRETTY_LIMIT) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Leaves a body that isn't valid JSON exactly as it arrived — the server's bytes are the truth. */
function formatJson(text: string): string {
  if (text.trim() === "") return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString();
}

function headerRow(key: string, value: string, index: number): KeyValue {
  return { id: `${newId("h")}-${index}`, key, value, description: "", enabled: true, type: "text" };
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
