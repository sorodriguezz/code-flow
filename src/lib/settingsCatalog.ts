/**
 * Every destination inside the Settings window, in one list.
 *
 * There are fifteen sections and twenty-odd panes behind them, and until this file existed that
 * map was written down four separate times: the nav in `SettingsView`, the `TABS` array inside each
 * section that has a sub-rail, and the `SETTINGS_ITEMS` list in the command palette. They drifted,
 * exactly as duplicated lists do — the palette was missing Terminal, Remote and Backup, and no
 * search could have been written against any of them because none of them knew about the sub-tabs.
 *
 * So: one catalog, three readers.
 *
 * 1. `SettingsView` draws its nav from `SETTINGS_SECTIONS`.
 * 2. Each section with a sub-rail reads its own tabs back out of here (`tabsFor`), so the labels
 *    and icons in the rail and in the search results are the same objects.
 * 3. The command palette and the settings search both call `searchSettings`, so a pane is
 *    reachable by name from either without being listed a second time.
 *
 * **Adding a pane is one entry here.** That is the whole point of the file.
 */

import {
  AlignLeft,
  BarChart3,
  Monitor,
  AudioLines,
  AudioWaveform,
  Bell,
  Blocks,
  BookOpen,
  Bot,
  Braces,
  BrainCircuit,
  Briefcase,
  ChartColumn,
  Code2,
  Cloud,
  Compass,
  Cpu,
  Mic,
  Database,
  DatabaseBackup,
  Download,
  FileCode2,
  FolderGit2,
  Gauge,
  GitBranch,
  Globe,
  Workflow,
  NotebookPen,
  GitPullRequest,
  Speaker,
  Phone,
  Speech,
  Layers,
  Files,
  GraduationCap,
  HardDrive,
  History,
  Info,
  Keyboard,
  KeyRound,
  Languages,
  LayoutGrid,
  ListChecks,
  Lock,
  MessageSquareText,
  MonitorDot,
  Network,
  PackagePlus,
  Plug,
  Palette,
  Timer,
  MapPin,
  PanelsTopLeft,
  Power,
  QrCode,
  RefreshCw,
  Route,
  ScanSearch,
  Type,
  Scissors,
  Server,
  Settings2,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Smartphone,
  SquarePen,
  SunMoon,
  TerminalSquare,
  TextWrap,
  type LucideIcon,
  Upload,
  UserRound,
  UsersRound,
  Volume2,
  Waypoints,
  Wrench,
  FlaskConical,
  Library,
  Brain,
  PanelRight,
  StickyNote,
} from "lucide-react";
import type { TranslationKey } from "./i18n/translations";
import type { SettingsSectionId } from "../state/uiStore";

/** One pane inside a section that has a sub-rail. */
export interface SettingsTabDef {
  id: string;
  labelKey: TranslationKey;
  icon: LucideIcon;
  /** The one-line explanation shown above the pane. Optional because a few panes are self-evident
   *  enough that a line under their own name would repeat it. */
  hintKey?: TranslationKey;
  /**
   * Extra words this pane should answer to in the search, as a translated comma-separated list.
   *
   * Necessary because a pane is almost never looked for by its own name: nobody types "Language
   * servers", they type "LSP" or "autocomplete". Keeping the synonyms in the dictionary rather than
   * here means they can differ per language, which matters — "atajos" and "shortcuts" have
   * different neighbours.
   */
  searchKey?: TranslationKey;
  /** A small heading the rail prints above this pane — where a long rail falls into parts
   *  (Motores · Consumo, Cuentas · Comportamiento). */
  headingKey?: TranslationKey;
}

export interface SettingsSectionDef {
  id: SettingsSectionId;
  labelKey: TranslationKey;
  icon: LucideIcon;
  /** Which of the nav's four groups lists it: the app itself, code, AI, or one of the apps. */
  group: "app" | "code" | "ai" | "apps";
  /**
   * The section's own colour: its tile in the nav and the search, and the glyphs of its rail. Twenty
   * grey glyphs of one size and weight made the nav one flat column to read word by word (user
   * report, 2026-10-09); a colour per section is recognised before its name is read. Spread around
   * the wheel so neighbours never share a hue, and mid-strength (Tailwind's 600s, mostly) so the white
   * glyph on the selected row's solid tile reads in both themes.
   */
  color: string;
  /**
   * `workspace`: every setting in it belongs to the open workspace (PR review). The nav used to
   * have a group for these; now the section says it in its header, and a row that may differ per
   * workspace says it on the row — see «Workspaces y proyectos › Este workspace».
   */
  scope?: "workspace";
  tabs?: SettingsTabDef[];
  searchKey?: TranslationKey;
}

/**
 * The sections, in the order the nav lists them.
 *
 * The order is an argument, not an accident, and it is the one the nav has always made: the things
 * you set once and forget (General, Appearance) first, the things you touch while working in the
 * middle, and the two you visit twice — once to set up, once on the day something went wrong —
 * last.
 */
export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  // ------------------------------------------------------------------ the app itself
  {
    id: "general",
    labelKey: "settings.general",
    icon: Globe,
    group: "app",
    color: "#64748b",
    // The grouping the user chose: the language beside the version (updates, the site, Ko-fi — all in
    // `UpdateSection`), the tours on their own, and the app's own files.
    tabs: [
      { id: "language", labelKey: "settings.tabLanguageUpdates", icon: Languages, searchKey: "settings.searchTermsLanguageUpdates" },
      { id: "changelog", labelKey: "settings.tabChangelog", icon: History, searchKey: "settings.searchTermsChangelog" },
      { id: "tours", labelKey: "tour.settingsTitle", hintKey: "tour.settingsHint", icon: GraduationCap, searchKey: "settings.searchTermsTours" },
      { id: "data", labelKey: "settings.tabAppData", icon: HardDrive, searchKey: "settings.searchTermsAppData" },
      // The version, the log folder and the way to report a problem — which were only ever in the
      // macOS Help menu, so Windows and Linux had none of them.
      { id: "about", labelKey: "settings.tabAbout", icon: Info, searchKey: "settings.searchTermsAbout" },
    ],
  },
  {
    id: "appearance",
    labelKey: "settings.appearance",
    icon: Palette,
    group: "app",
    color: "#db2777",
    // The two small choices about the whole app's look share a pane; the schemes, a grid per mode,
    // are a visit of their own. The thinking mark came here from the AI section (2026-10-09): it is
    // how something looks, and its voice is in «Voz y sonido».
    tabs: [
      { id: "look", labelKey: "settings.tabModeColor", icon: SunMoon, searchKey: "settings.searchTermsModeColor" },
      // The interface and code faces (user, 2026-12-07) — see `lib/fonts.ts`.
      { id: "fonts", labelKey: "settings.tabFonts", icon: Type, searchKey: "settings.searchTermsFonts" },
      // «Tu espacio»: which rail apps show, in what order, and the work profiles that set both.
      { id: "rail", labelKey: "settings.tabRail", icon: PanelRight, searchKey: "settings.searchTermsRail" },
      { id: "themes", labelKey: "settings.editorThemes", icon: Palette, searchKey: "settings.searchTermsThemes" },
      // No line under the title: the user asked for it gone (2026-10-08) — the tiles running above
      // the state picker say what this is better than a sentence did.
      { id: "thinking", labelKey: "settings.thinkingTitle", icon: BrainCircuit, searchKey: "settings.searchTermsThinking" },
    ],
  },
  {
    id: "keybindings",
    labelKey: "shortcuts.title",
    icon: Keyboard,
    group: "app",
    color: "#4f46e5",
    // One pane per group of commands — every `ShortcutGroup`, in the order the type lists them:
    // the app-wide ones, then the repository's, then each app's. Ids are `ShortcutGroup`s and the
    // labels say what the groups' own labels say (`SHORTCUT_GROUP_LABELS`); a test holds the two
    // lists to each other, so a group cannot be left without a pane again (until 3.0.13 eleven of
    // twenty-six had one, and every command in the other fifteen could not be rebound).
    tabs: [
      { id: "general", labelKey: "shortcuts.groupGeneral", hintKey: "shortcuts.recordHint", icon: Keyboard },
      { id: "panels", labelKey: "shortcuts.groupPanels", hintKey: "shortcuts.recordHint", icon: PanelsTopLeft },
      { id: "postits", labelKey: "postits.title", hintKey: "shortcuts.recordHint", icon: StickyNote },
      { id: "views", labelKey: "shortcuts.groupViews", hintKey: "shortcuts.recordHint", icon: LayoutGrid },
      { id: "navigation", labelKey: "shortcuts.navigation", hintKey: "shortcuts.recordHint", icon: Compass },
      { id: "workspace", labelKey: "shortcuts.groupWorkspace", hintKey: "shortcuts.recordHint", icon: Briefcase },
      { id: "editor", labelKey: "shortcuts.groupEditor", hintKey: "shortcuts.recordHint", icon: FileCode2 },
      { id: "terminal", labelKey: "shortcuts.groupTerminal", hintKey: "shortcuts.recordHint", icon: TerminalSquare },
      { id: "git", labelKey: "shortcuts.groupGit", hintKey: "shortcuts.recordHint", icon: GitBranch },
      { id: "pipelines", labelKey: "tabbar.pipelines", hintKey: "shortcuts.recordHint", icon: Route },
      { id: "reviewer", labelKey: "tabbar.reviewer", hintKey: "shortcuts.recordHint", icon: ShieldCheck },
      { id: "codemap", labelKey: "shortcuts.groupCodemap", hintKey: "shortcuts.recordHint", icon: Network },
      { id: "api", labelKey: "api.title", hintKey: "shortcuts.recordHint", icon: Wrench },
      { id: "database", labelKey: "shortcuts.groupDatabase", hintKey: "shortcuts.recordHint", icon: Database },
      { id: "chat", labelKey: "tabbar.chat", hintKey: "shortcuts.recordHint", icon: MessageSquareText },
      { id: "agents", labelKey: "shortcuts.groupAgents", hintKey: "shortcuts.recordHint", icon: Bot },
      { id: "vault", labelKey: "tabbar.vault", hintKey: "shortcuts.recordHint", icon: KeyRound },
      { id: "notes", labelKey: "shortcuts.groupNotes", hintKey: "shortcuts.recordHint", icon: NotebookPen },
      { id: "stories", labelKey: "shortcuts.groupStories", hintKey: "shortcuts.recordHint", icon: ListChecks },
      { id: "diagrams", labelKey: "shortcuts.groupDiagrams", hintKey: "shortcuts.recordHint", icon: Waypoints },
      { id: "canvas", labelKey: "shortcuts.groupCanvas", hintKey: "shortcuts.recordHint", icon: SquarePen },
      { id: "containers", labelKey: "shortcuts.groupContainers", hintKey: "shortcuts.recordHint", icon: Server },
      { id: "remote", labelKey: "shortcuts.groupRemote", hintKey: "shortcuts.recordHint", icon: Smartphone },
      { id: "toolbox", labelKey: "shortcuts.groupToolbox", hintKey: "shortcuts.recordHint", icon: Blocks },
      { id: "quality", labelKey: "shortcuts.groupQuality", hintKey: "shortcuts.recordHint", icon: Gauge },
      { id: "codi", labelKey: "shortcuts.groupCodi", hintKey: "shortcuts.recordHint", icon: AudioLines },
      { id: "settings", labelKey: "shortcuts.groupSettings", hintKey: "shortcuts.recordHint", icon: Settings2 },
    ],
    searchKey: "settings.searchTermsKeys",
  },
  {
    id: "notifications",
    labelKey: "notifications.settingsTitle",
    // The bell, the same glyph as the status bar's notification centre these settings are about.
    icon: Bell,
    group: "app",
    color: "#dc2626",
    // The questions in the order they get asked: what it sounds like, whether it reaches me when I
    // am not looking, and about what — and, per source, whether it shows, sounds or is said aloud.
    // The synonyms are per pane rather than on the section — a section-level list answers for every
    // pane at once, so "sonido" used to list all of them.
    tabs: [
      {
        id: "sound",
        labelKey: "notifications.soundTitle",
        hintKey: "notifications.soundPaneHint",
        icon: Volume2,
        searchKey: "settings.searchTermsSound",
      },
      {
        // How the floating notices look, move and where they sit (user, 2026-12-12).
        id: "appearance",
        labelKey: "notifications.appearanceTitle",
        hintKey: "notifications.appearancePaneHint",
        icon: Palette,
        searchKey: "settings.searchTermsNoticeLook",
      },
      {
        // How long they stay, how many, how they move and what the hand does (2026-12-12).
        id: "behavior",
        labelKey: "notifications.behaviorTitle",
        hintKey: "notifications.behaviorPaneHint",
        icon: Timer,
        searchKey: "settings.searchTermsNoticeBehavior",
      },
      {
        // Where they sit, how far from the edge and from each other — its own tab (user, 2026-12-12).
        id: "position",
        labelKey: "notifications.positionTitle",
        hintKey: "notifications.positionPaneHint",
        icon: MapPin,
        searchKey: "settings.searchTermsNoticePosition",
      },
      {
        id: "delivery",
        labelKey: "notifications.deliveryTitle",
        icon: MonitorDot,
        searchKey: "settings.searchTermsNotifications",
      },
      {
        id: "sources",
        labelKey: "notifications.sourcesTitle",
        hintKey: "notifications.sourcesHint",
        icon: Bell,
        searchKey: "settings.searchTermsSources",
      },
    ],
  },
  {
    // What listens and what speaks, out of the AI section where three of its panes used to sit
    // (2026-10-09): the devices first, then what is downloaded for them, then the three features.
    id: "voice",
    labelKey: "voice.sectionTitle",
    icon: AudioWaveform,
    group: "app",
    color: "#ea580c",
    tabs: [
      { id: "devices", labelKey: "voice.devices", hintKey: "voice.devicesHint", icon: Speaker, searchKey: "settings.searchTermsDevices" },
      { id: "models", labelKey: "voice.modelsTab", hintKey: "voice.hint", icon: Download, searchKey: "settings.searchTermsVoice" },
      { id: "dictation", labelKey: "dictation.title", hintKey: "dictation.hint", icon: Mic, searchKey: "settings.searchTermsDictation" },
      { id: "meetings", labelKey: "meetings.settings.title", hintKey: "meetings.settings.hint", icon: AudioLines, searchKey: "meetings.settings.searchTerms" },
      { id: "calls", labelKey: "teamCall.settings.title", hintKey: "teamCall.settings.hint", icon: Phone, searchKey: "teamCall.settings.searchTerms" },
      { id: "reading", labelKey: "speech.title", hintKey: "speech.hint", icon: Volume2, searchKey: "settings.searchTermsReading" },
      { id: "pronunciation", labelKey: "speech.pronounceTab", hintKey: "speech.pronounceHint", icon: Speech, searchKey: "settings.searchTermsPronunciation" },
    ],
  },
  {
    id: "backup",
    labelKey: "backup.title",
    icon: DatabaseBackup,
    group: "app",
    color: "#0d9488",
    tabs: [
      {
        id: "content",
        labelKey: "backup.tabContent",
        hintKey: "backup.tabContentHint",
        icon: ListChecks,
        searchKey: "settings.searchTermsBackupContent",
      },
      { id: "password", labelKey: "backup.tabPassword", hintKey: "backup.tabPasswordHint", icon: KeyRound },
      { id: "backup", labelKey: "backup.tabBackup", icon: Upload },
      { id: "restore", labelKey: "backup.tabRestore", icon: Download, searchKey: "settings.searchTermsRestore" },
      { id: "guides", labelKey: "backup.tabGuides", hintKey: "backup.tabGuidesHint", icon: BookOpen },
    ],
  },
  {
    id: "statistics",
    labelKey: "stats.title",
    icon: ChartColumn,
    group: "app",
    color: "#7c3aed",
    // Each pane is one side of the same question — the scope (every workspace or one) and the window
    // sit above the rail and hold across them.
    tabs: [
      { id: "overview", labelKey: "stats.tabOverview", icon: Gauge, searchKey: "stats.searchTerms" },
      { id: "apps", labelKey: "stats.tabApps", hintKey: "stats.tabAppsHint", icon: LayoutGrid, searchKey: "stats.searchTermsApps" },
      { id: "workspaces", labelKey: "stats.tabWorkspaces", hintKey: "stats.tabWorkspacesHint", icon: Briefcase },
      { id: "repos", labelKey: "stats.tabRepos", hintKey: "stats.tabReposHint", icon: FolderGit2 },
      { id: "chats", labelKey: "stats.tabChats", hintKey: "stats.tabChatsHint", icon: MessageSquareText, searchKey: "stats.searchTermsChats" },
      { id: "ai", labelKey: "stats.tabAi", hintKey: "stats.tabAiHint", icon: Bot, searchKey: "stats.searchTermsAi" },
      { id: "git", labelKey: "stats.tabGit", hintKey: "stats.tabGitHint", icon: GitBranch },
      { id: "commands", labelKey: "stats.tabCommands", hintKey: "stats.tabCommandsHint", icon: Keyboard, searchKey: "stats.searchTermsCommands" },
      { id: "errors", labelKey: "stats.tabErrors", hintKey: "stats.tabErrorsHint", icon: ShieldAlert },
    ],
  },

  {
    id: "installations",
    labelKey: "installations.title",
    icon: Download,
    group: "app",
    color: "#0d9488",
    searchKey: "installations.searchTerms",
    tabs: [
      { id: "system", labelKey: "installations.system", icon: Wrench, searchKey: "installations.searchSystem" },
      { id: "agent", labelKey: "installations.agents", icon: TerminalSquare, searchKey: "installations.searchAgents" },
      { id: "model", labelKey: "installations.models", icon: Cpu, searchKey: "installations.searchModels" },
      { id: "cloud", labelKey: "installations.cloud", icon: Cloud, searchKey: "installations.searchCloud" },
      { id: "container", labelKey: "installations.containers", icon: Blocks, searchKey: "installations.searchContainers" },
      { id: "analysis", labelKey: "installations.analysis", icon: ScanSearch, searchKey: "installations.searchAnalysis" },
    ],
  },

  // ------------------------------------------------------------------ code
  {
    id: "projects",
    labelKey: "settings.projects",
    icon: FolderGit2,
    group: "code",
    color: "#d97706",
    // The second pane is what replaced the nav's «Workspace» group: everything the open workspace
    // does differently, together, each row a way to the pane that sets it.
    tabs: [
      { id: "list", labelKey: "settings.tabWorkspaces", icon: Briefcase, searchKey: "settings.searchTermsProjects" },
      { id: "current", labelKey: "settings.tabThisWorkspace", hintKey: "settings.thisWorkspaceHint", icon: Layers, searchKey: "settings.searchTermsThisWorkspace" },
      // «Abrir en …»: the app's editor, the workspace's, each repository's.
      { id: "externalEditor", labelKey: "externalEditor.title", hintKey: "externalEditor.hint", icon: Code2, searchKey: "externalEditor.searchTerms" },
      // «Entorno»: which env files every repository's «Entorno» reads, and the folders it skips.
      { id: "repoEnv", labelKey: "env.settings.title", hintKey: "env.settings.hint", icon: Braces, searchKey: "env.settings.searchTerms" },
      // «Políticas de seguridad»: what a container may be in each workspace (`containers::policy`).
      { id: "policies", labelKey: "settings.policies.tab", hintKey: "settings.policies.tabHint", icon: ShieldCheck, searchKey: "settings.policies.searchTerms" },
    ],
  },
  {
    id: "editor",
    labelKey: "settings.editorSection",
    icon: FileCode2,
    group: "code",
    color: "#2563eb",
    // Most used first: how the text looks, whether a save formats it, how each kind of file opens —
    // then the three lists you maintain.
    tabs: [
      // How the text is laid out on screen — size, word wrap and inlay hints. Beside Formatting and
      // not inside it: formatting rewrites the file, this never touches it.
      {
        id: "display",
        labelKey: "editor.display",
        hintKey: "editor.displayHint",
        icon: TextWrap,
        searchKey: "settings.searchTermsEditorDisplay",
      },
      // Formatting: the repository's Prettier, and whether a save formats first.
      {
        id: "format",
        labelKey: "editor.formatting",
        hintKey: "editor.formattingHint",
        icon: AlignLeft,
        searchKey: "settings.searchTermsFormatting",
      },
      // How each kind of file opens: the language a suffix opens as, the explorer's nesting, CSV's
      // colours — the first two only reachable from the editor itself until now.
      {
        id: "files",
        labelKey: "editor.files",
        hintKey: "editor.filesHint",
        icon: Files,
        searchKey: "settings.searchTermsEditorFiles",
      },
      {
        id: "icons",
        labelKey: "icons.title",
        hintKey: "icons.settingsHint",
        icon: Palette,
        searchKey: "settings.searchTermsIcons",
      },
      {
        id: "snippets",
        labelKey: "snippets.title",
        hintKey: "snippets.hint",
        icon: Scissors,
        searchKey: "settings.searchTermsSnippets",
      },
      {
        id: "languageServers",
        labelKey: "settings.lspTitle",
        hintKey: "settings.lspHint",
        icon: Braces,
        searchKey: "settings.searchTermsLsp",
      },
    ],
  },
  {
    id: "terminal",
    labelKey: "settings.terminal",
    icon: TerminalSquare,
    group: "code",
    color: "#52525b",
    tabs: [
      { id: "default", labelKey: "settings.terminalDefault", hintKey: "settings.terminalDefaultHint", icon: TerminalSquare },
      { id: "detected", labelKey: "settings.terminalDetected", hintKey: "settings.terminalDetectedHint", icon: ScanSearch },
      { id: "custom", labelKey: "settings.terminalCustom", icon: SquarePen },
      { id: "appearance", labelKey: "settings.terminalAppearance", hintKey: "settings.terminalAppearanceHint", icon: Type },
    ],
    searchKey: "settings.searchTermsTerminal",
  },
  {
    id: "git",
    labelKey: "settings.git",
    icon: GitBranch,
    group: "code",
    color: "#f05032",
    tabs: [
      { id: "identity", labelKey: "settings.tabGitIdentity", hintKey: "settings.gitIdentityHint", icon: UserRound, searchKey: "settings.searchTermsGitIdentity" },
      { id: "fetch", labelKey: "settings.tabAutoFetch", hintKey: "settings.autoFetchDescription", icon: RefreshCw, searchKey: "settings.searchTermsAutoFetch" },
      { id: "secrets", labelKey: "settings.tabSecretScan", hintKey: "settings.secretScanDescription", icon: ShieldAlert, searchKey: "settings.searchTermsSecretScan" },
      { id: "blame", labelKey: "settings.tabBlame", hintKey: "settings.blameDescription", icon: History, searchKey: "settings.searchTermsBlame" },
      { id: "locked", labelKey: "settings.tabLockedBranches", hintKey: "settings.lockedBranchesDescription", icon: Lock, searchKey: "settings.searchTermsLockedBranches" },
    ],
  },
  {
    id: "azure",
    labelKey: "settings.integrationsSection",
    icon: Blocks,
    group: "code",
    color: "#0891b2",
    // The accounts, by their brand names (`HOSTING_PROVIDERS` — `GitHostingSettings` draws them with
    // their marks), then what the app does with them. Pipelines' one setting came here from a
    // section of its own (2026-10-09): it only means anything once a host is connected above it.
    // The ids are the providers', so `openSettings("azure", provider)` and a search hit agree.
    tabs: [
      { id: "azure", labelKey: "integrations.azure", headingKey: "settings.railAccounts", icon: Cloud, searchKey: "settings.searchTermsIntegrations" },
      { id: "github", labelKey: "integrations.github", icon: GitBranch, searchKey: "settings.searchTermsIntegrations" },
      { id: "gitlab", labelKey: "integrations.gitlab", icon: GitBranch, searchKey: "settings.searchTermsIntegrations" },
      { id: "bitbucket", labelKey: "integrations.bitbucket", icon: FolderGit2, searchKey: "settings.searchTermsIntegrations" },
      { id: "jira", labelKey: "integrations.jira", icon: Blocks, searchKey: "settings.searchTermsIntegrations" },
      { id: "monday", labelKey: "integrations.monday", icon: LayoutGrid, searchKey: "settings.searchTermsIntegrations" },
      { id: "linear", labelKey: "integrations.linear", icon: LayoutGrid, searchKey: "settings.searchTermsIntegrations" },
      // "Availability" is folded in: "why is there no Pipelines tab on this repository" is the
      // question this pane is opened with, and the answer sits under the one knob.
      { id: "pipelines", labelKey: "tabbar.pipelines", headingKey: "settings.railBehaviour", hintKey: "pipelines.pollHint", icon: Route, searchKey: "settings.searchTermsPipelines" },
    ],
  },

  // ------------------------------------------------------------------ AI
  {
    id: "claude",
    labelKey: "settings.aiSection",
    icon: Bot,
    group: "ai",
    color: "#7c3aed",
    // The engines and what they cost. Voice, dictation and meetings went to «Voz y sonido», the
    // thinking mark to Appearance and the tasks to a section of their own (2026-10-09) — thirteen
    // panes was a section nobody could hold in their head.
    tabs: [
      {
        id: "providers",
        labelKey: "settings.providersTitle",
        hintKey: "settings.providersHint",
        headingKey: "settings.railEngines",
        icon: Server,
        searchKey: "settings.searchTermsProviders",
      },
      // Right after the providers: which engines exist, then which logins each one has.
      {
        id: "accounts",
        labelKey: "accounts.title",
        hintKey: "accounts.hint",
        icon: UsersRound,
        searchKey: "settings.searchTermsAccounts",
      },
      // The hybrid task's executor: the model that runs on this machine. Plain icon, like the rest
      // of the rail — a settings row is a place, not a model at work.
      {
        id: "localModel",
        labelKey: "localexec.title",
        hintKey: "localexec.hint",
        icon: Cpu,
        searchKey: "settings.searchTermsLocalModel",
      },
      {
        id: "completion",
        labelKey: "localai.title",
        hintKey: "localai.hint",
        // Plain, like the rest of the rail: a settings row is a place, not a model at work (the
        // user, 2026-10-01 — the AI gradient "no tiene nada que ver" outside one).
        icon: Sparkles,
        searchKey: "settings.searchTermsCompletion",
      },
      // The local AI platform (2026-10-19): what CodeFlow measures, knows, remembers and learns —
      // owned by the app, not by whichever model is loaded.
      {
        id: "diagnostics",
        labelKey: "evals.title",
        hintKey: "evals.hint",
        headingKey: "settings.railLocalAi",
        icon: FlaskConical,
        searchKey: "settings.searchTermsDiagnostics",
      },
      {
        id: "knowledge",
        labelKey: "knowledge.title",
        hintKey: "knowledge.hint",
        icon: Library,
        searchKey: "settings.searchTermsKnowledge",
      },
      {
        id: "memory",
        labelKey: "memory.paneTitle",
        hintKey: "memory.hint",
        icon: Brain,
        searchKey: "settings.searchTermsMemory",
      },
      {
        id: "learning",
        labelKey: "learning.title",
        hintKey: "learning.hint",
        icon: GraduationCap,
        searchKey: "settings.searchTermsLearning",
      },
      // The two that configure nothing; they read back the consequences of the ones above.
      {
        id: "limits",
        labelKey: "quota.title",
        hintKey: "quota.hint",
        headingKey: "settings.railUsage",
        icon: Gauge,
        searchKey: "settings.searchTermsLimits",
      },
      {
        id: "usage",
        labelKey: "usage.statsTitle",
        hintKey: "usage.statsHint",
        icon: ChartColumn,
        searchKey: "settings.searchTermsUsage",
      },
    ],
  },
  {
    // Other code bases cloned as memory for the AI surfaces (2026-10-22). Global, beside the AI
    // section rather than inside it: a list the user manages, not a setting of one engine.
    id: "references",
    labelKey: "refrepos.title",
    icon: FolderGit2,
    group: "ai",
    color: "#9333ea",
    tabs: [
      { id: "repos", labelKey: "refrepos.tabRepos", hintKey: "refrepos.tabReposHint", icon: FolderGit2, searchKey: "refrepos.searchTerms" },
      { id: "use", labelKey: "refrepos.tabUse", hintKey: "refrepos.tabUseHint", icon: SlidersHorizontal },
    ],
    searchKey: "refrepos.searchTerms",
  },
  {
    // A section of its own since 2026-10-09, one pane per area of the app — it used to be one list
    // of twenty-five rows inside the AI section. The search box in every pane still searches all.
    id: "tasks",
    labelKey: "settings.tasksTitle",
    icon: SlidersHorizontal,
    group: "ai",
    color: "#c026d3",
    tabs: [
      { id: "git", labelKey: "task.areaGit", icon: GitBranch, searchKey: "settings.searchTermsTasksGit" },
      { id: "review", labelKey: "task.areaReview", icon: ShieldCheck, searchKey: "settings.searchTermsTasksReview" },
      { id: "stories", labelKey: "task.areaStories", icon: BookOpen, searchKey: "settings.searchTermsTasksStories" },
      { id: "docs", labelKey: "task.areaDocs", icon: NotebookPen, searchKey: "settings.searchTermsTasksDocs" },
      { id: "code", labelKey: "task.areaCode", icon: FileCode2, searchKey: "settings.searchTermsTasksCode" },
      { id: "data", labelKey: "task.areaData", icon: Database, searchKey: "settings.searchTermsTasksData" },
      { id: "chat", labelKey: "task.areaChat", icon: MessageSquareText, searchKey: "settings.searchTermsTasksChat" },
      { id: "other", labelKey: "task.areaOther", icon: Workflow, searchKey: "settings.searchTermsTasksOther" },
    ],
    searchKey: "settings.searchTermsTasks",
  },
  {
    // Codi, the voice assistant: a section of its own under IA since 2026-10-22 (it was the last pane
    // of «Voz y sonido») — it listens with what «Voz y sonido › Modelos» downloads and speaks with
    // the reading aloud's voice unless it has its own, and it keeps growing.
    id: "codi",
    labelKey: "codi.settings.title",
    icon: Speech,
    group: "ai",
    color: "#6366f1",
    tabs: [
      { id: "listen", labelKey: "codi.settings.listenBlock", icon: Mic, searchKey: "codi.settings.searchTerms" },
      { id: "brain", labelKey: "codi.settings.brainBlock", icon: Brain, searchKey: "codi.settings.searchTermsBrain" },
      { id: "voice", labelKey: "codi.settings.voiceBlock", hintKey: "codi.settings.voiceHint", icon: Volume2 },
      { id: "desktop", labelKey: "codi.settings.desktopBlock", icon: Monitor, searchKey: "codi.settings.searchTermsDesktop" },
      { id: "routines", labelKey: "codi.routines.block", hintKey: "codi.routines.hint", icon: ListChecks, searchKey: "codi.settings.searchTermsRoutines" },
      { id: "privacy", labelKey: "codi.settings.privacyTab", icon: ShieldCheck, searchKey: "codi.settings.searchTermsPrivacy" },
    ],
  },
  {
    id: "review",
    labelKey: "settings.review",
    icon: GitPullRequest,
    group: "ai",
    color: "#16a34a",
    scope: "workspace",
    // Its two prompts (the standard, the PR description) are edited in «Tareas y prompts» only —
    // they used to be editable from both places.
    tabs: [
      { id: "engine", labelKey: "settings.reviewTabEngine", icon: SlidersHorizontal, searchKey: "settings.searchTermsReviewEngine" },
      { id: "context", labelKey: "settings.reviewTabContext", icon: MessageSquareText },
      { id: "memories", labelKey: "settings.reviewTabMemories", icon: History },
      { id: "metrics", labelKey: "settings.reviewTabMetrics", icon: BarChart3, searchKey: "settings.searchTermsReviewMetrics" },
    ],
    searchKey: "settings.searchTermsReview",
  },
  {
    // What a model may use beside reading and writing code. Both used to sit in the nav's
    // «Workspace» group although each row picks its own scope.
    id: "tools",
    labelKey: "settings.toolsTitle",
    icon: Plug,
    group: "ai",
    color: "#0284c7",
    tabs: [
      { id: "skills", labelKey: "settings.skills", icon: PackagePlus, searchKey: "settings.searchTermsSkills" },
      { id: "mcp", labelKey: "settings.mcp", icon: Plug, searchKey: "settings.searchTermsMcp" },
      { id: "hdp", labelKey: "settings.hdp", icon: ShieldCheck, searchKey: "settings.searchTermsHdp" },
    ],
  },

  // ------------------------------------------------------------------ the apps
  {
    id: "api",
    labelKey: "api.settings.title",
    icon: Wrench,
    group: "apps",
    color: "#e11d48",
    tabs: [
      { id: "network", labelKey: "api.settings.network", icon: Network, searchKey: "settings.searchTermsNetwork" },
      { id: "proxy", labelKey: "api.settings.proxy", icon: Waypoints, searchKey: "settings.searchTermsProxy" },
      {
        id: "certificates",
        labelKey: "api.settings.certificates",
        icon: ShieldCheck,
        searchKey: "settings.searchTermsCertificates",
      },
      { id: "general", labelKey: "settings.general", icon: Settings2 },
      { id: "collab", labelKey: "api.collab.title", icon: Share2, searchKey: "settings.searchTermsCollab" },
    ],
  },
  {
    // The drivers every connection uses, which until 2026-10-09 lived only inside the data sources
    // dialog — a global setting reachable from one modal.
    id: "databases",
    labelKey: "settings.databasesTitle",
    icon: Database,
    group: "apps",
    color: "#0e7490",
    tabs: [{ id: "drivers", labelKey: "settings.driversTitle", hintKey: "settings.driversHint", icon: Database, searchKey: "settings.searchTermsDrivers" }],
  },
  {
    id: "vault",
    labelKey: "tabbar.vault",
    icon: KeyRound,
    group: "apps",
    color: "#ca8a04",
    // Two panes because they are two different errands, not because the pane was long: one is
    // configuration you set and forget, the other is a report you come back to read.
    tabs: [
      { id: "settings", labelKey: "vault.settings", icon: Settings2 },
      {
        id: "health",
        labelKey: "vault.healthTitle",
        hintKey: "vault.healthHint",
        icon: ShieldCheck,
        searchKey: "settings.searchTermsVaultHealth",
      },
    ],
    searchKey: "settings.searchTermsVault",
  },
  {
    // The Revisor tab's own settings — named with SonarQube in the nav because «Revisor» beside
    // «Revisión de PR» read as the same thing twice.
    id: "reviewer",
    labelKey: "settings.reviewerSection",
    icon: ShieldCheck,
    group: "apps",
    color: "#059669",
    tabs: [
      { id: "general", labelKey: "reviewer.paneGeneral", hintKey: "reviewer.paneGeneralHint", icon: Power, searchKey: "settings.searchTermsReviewerGeneral" },
      { id: "sonarqube", labelKey: "reviewer.paneSonar", hintKey: "reviewer.paneSonarHint", icon: Server, searchKey: "settings.searchTermsReviewerSonar" },
      { id: "rules", labelKey: "reviewer.paneRules", hintKey: "reviewer.paneRulesHint", icon: ListChecks, searchKey: "settings.searchTermsReviewerRules" },
      { id: "servers", labelKey: "reviewer.paneServers", hintKey: "reviewer.paneServersHint", icon: Cloud, searchKey: "settings.searchTermsReviewerServers" },
      { id: "dependencies", labelKey: "deps.paneTitle", hintKey: "deps.paneHint", icon: PackagePlus, searchKey: "deps.searchTerms" },
    ],
  },
  {
    id: "remote",
    labelKey: "remote.title",
    icon: Smartphone,
    group: "apps",
    color: "#6366f1",
    // The groups the one long panel was built from, each now its own pane — in the order they are
    // needed: switch the server on, pair a phone, then look after what is paired and what it may do.
    tabs: [
      { id: "server", labelKey: "remote.groupServer", icon: Server },
      { id: "pairing", labelKey: "remote.groupPairing", icon: QrCode },
      { id: "devices", labelKey: "remote.devices", icon: Smartphone },
      { id: "terminal", labelKey: "remote.groupTerminal", icon: TerminalSquare },
      { id: "access", labelKey: "remote.groupAccess", icon: ShieldCheck },
      { id: "activity", labelKey: "remote.groupActivity", hintKey: "remote.activityHint", icon: History },
    ],
    searchKey: "settings.searchTermsRemote",
  },
];

/** The nav's four groups, in order — what a section's `group` names. */
export const SETTINGS_GROUPS: { id: SettingsSectionDef["group"]; labelKey: TranslationKey }[] = [
  { id: "app", labelKey: "settings.groupApp" },
  { id: "code", labelKey: "settings.groupCode" },
  { id: "ai", labelKey: "settings.groupAi" },
  { id: "apps", labelKey: "settings.groupApps" },
];

/**
 * Sections that carry a **vertical** sub-rail and scroll the pane beside it rather than the whole
 * column, so their heading and rail stay put while you read down a long list.
 *
 * It lives here rather than in `SettingsView` because it is a fact about a section, and this file is
 * where the other three live. That move is not tidiness: the set is the second half of building a
 * rail, and when it was somewhere else the first half could be written without it — which is exactly
 * what happened. A pane with a rail and no entry here gets no definite height to divide, so its own
 * `overflow-y` never engages and the rail scrolls away with the content it was meant to stay above.
 * The test beside this file makes that omission impossible to ship.
 */
export const SELF_SCROLLING_SECTIONS = new Set<SettingsSectionId>([
  "statistics",
  "general",
  "appearance",
  "keybindings",
  "notifications",
  "voice",
  "codi",
  "backup",
  "installations",
  "projects",
  "editor",
  "terminal",
  "git",
  "azure",
  "claude",
  "references",
  "tasks",
  "review",
  "tools",
  "api",
  "databases",
  "vault",
  "reviewer",
  "remote",
]);

/**
 * Sections with panes but deliberately *no* vertical rail — a horizontal strip with an underline
 * instead (see the note in `ActivePill` on why those are two indicators and not one).
 *
 * Empty since PR review moved onto a rail like every other section (2026-10-09). Kept, so a section
 * that grows panes still has to make this choice on purpose instead of falling into one.
 */
export const HORIZONTAL_TAB_SECTIONS = new Set<SettingsSectionId>([]);

/** The tabs of one section, or an empty array for a section that has none. */
export function tabsFor(id: SettingsSectionId): SettingsTabDef[] {
  return SETTINGS_SECTIONS.find((section) => section.id === id)?.tabs ?? [];
}

/** One place the search can send you: a section, and optionally a pane inside it. */
export interface SettingsHit {
  section: SettingsSectionDef;
  tab?: SettingsTabDef;
  /** The section's name, always — a result reading only "Proxy" doesn't say where it lives. */
  breadcrumb: string;
  label: string;
}

/**
 * Folds away accents and case so "revision" finds "Revisión".
 *
 * The app is bilingual and half its section names carry a diacritic; requiring the user to type
 * one is requiring them to know which word they are looking for before they look for it.
 */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Every pane whose name — or whose synonyms — match the query.
 *
 * Ranking is deliberately crude and deliberately stable: a name that *starts* with the query beats
 * one that merely contains it, which beats one matched only through its synonym list. Anything
 * cleverer (fuzzy subsequences, typo distance) reorders results as you type, and a list that
 * reorders under the cursor is one you cannot arrow through.
 */
export function searchSettings(
  query: string,
  t: (key: TranslationKey) => string,
  options: { includeWorkspace?: boolean } = {},
): SettingsHit[] {
  const wanted = fold(query);
  if (!wanted) return [];
  const { includeWorkspace = true } = options;

  const scored: { hit: SettingsHit; rank: number }[] = [];

  const consider = (section: SettingsSectionDef, tab?: SettingsTabDef) => {
    const label = t(tab?.labelKey ?? section.labelKey);
    const sectionLabel = t(section.labelKey);
    const folded = fold(label);
    // The section's own name counts towards its panes: typing "backup" should surface its five
    // tabs, not just the section row that leads to them.
    const foldedSection = fold(sectionLabel);
    const synonyms = fold([tab?.searchKey, section.searchKey].filter(Boolean).map((k) => t(k!)).join(","));

    let rank: number;
    if (folded.startsWith(wanted)) rank = 0;
    else if (folded.includes(wanted)) rank = 1;
    else if (tab && foldedSection.includes(wanted)) rank = 2;
    else if (synonyms.includes(wanted)) rank = 3;
    else return;

    scored.push({
      hit: { section, tab, breadcrumb: sectionLabel, label },
      rank,
    });
  };

  for (const section of SETTINGS_SECTIONS) {
    if (section.scope === "workspace" && !includeWorkspace) continue;
    consider(section);
    for (const tab of section.tabs ?? []) consider(section, tab);
  }

  scored.sort((a, b) => a.rank - b.rank);
  return scored.map((entry) => entry.hit);
}
