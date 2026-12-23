<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="88" alt="CodeFlow" />

# CodeFlow

### A desktop workbench for the whole path of a change, from the requirement to what runs in production, with the AI you choose.

Write the requirement, design the screen, change the code, verify it, watch it run and document it,
in one native app. Fourteen apps share a workspace with your repositories: review the pull request
and watch its build; test the endpoint, query the database, look inside the broker and reach the
machine or the container it runs on without leaving the window. **You decide which model does
what.**

![version](https://img.shields.io/badge/version-3.0.26-6C5CE7)
![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-2D3436)
![providers](https://img.shields.io/badge/AI-7%20engines-00B894)
![languages](https://img.shields.io/badge/languages-EN%20%7C%20ES-0984E3)

**English** · [Español](README.es.md)

<img src="docs/screenshots/windows.png" alt="The repository in the main window, the API client in a window of its own" width="900" />

<sub>The repository in the main window, the API client pulled out into a window of its own.</sub>

</div>

---

CodeFlow gathers in one place what is normally split between a Git client, the
GitHub/GitLab/Azure DevOps website, a Jira, monday or Azure board, a REST client, a database tool,
a broker explorer, an SSH client, a container dashboard, a viewer for metrics, logs and traces, a
design tool, a notes app and a separate terminal. A change
usually crosses all of them: it starts as a requirement or a meeting, becomes a story and a design,
turns into a branch and a pull request, gets verified and ends up documented. CodeFlow gives each
of those steps an app of its own and keeps track of how they are tied together.

**Two things set it apart.** It doesn't marry you to one AI provider: use several at once and give
each task to the model that suits it, including a **local** one if your code can't leave your
machine. And it isn't a Git client with extras: Git is one of its parts, not the centre. The rail
down the side holds fourteen apps, most of them the workspace's rather than any one repository's;
every repository adds its own tabs, and any app or repository can be pulled out into a window of
its own.

## 🧩 One workspace: the apps and the tabs

Every icon in the rail is a full app, not a panel. Most of them belong to the **workspace**, so
switching client switches the repositories, the collections, the connections, the notes and the
designs together — and none of them leaks into the next client's window. Four are the same in every
workspace: Keyring, Chat, Containers and Tools.

**The rail's apps**

| App | What it is |
|---|---|
| **API client** | Collections, environments and requests — REST · GraphQL · WS · gRPC · MQTT · SSE |
| **Databases** | Connections, consoles and data — 66 databases, SQLite to Snowflake — the message brokers (Kafka, RabbitMQ, NATS and Event Hubs) and Parquet, CSV or JSON files queried with SQL |
| **Agents** | Roles with their own model, and the tasks, chains and teams they work in |
| **Specs** | Documentation, stories, acceptance criteria and tests, written here and published where your team reads them |
| **Remote** | SSH hosts with their shells, tunnels, files and screens, plus S3 and Azure storage |
| **Notes** | Markdown notebooks with tags, templates, an AI panel and recorded meetings |
| **Diagrams** | Flowcharts, ER diagrams, whiteboards and Mermaid — DBML, the full draw.io, and Draw with AI in all of them |
| **Keyring** | Llavero: passwords, keys, cards and documents, encrypted under a master password |
| **Chat** | Conversations with your AI CLIs in one list, with or without a repository |
| **Flows** | Node-based automations: schedules, scripts, APIs and AI |
| **Architecture** | A system's architecture as a document: drawn, reviewed, simulated and explained |
| **Design** | UI/UX design with AI: screens with real layout, tokens, components and a prototype, exported to React (beta) |
| **Containers** | Docker, Podman, Kubernetes and Azure on this machine |
| **Tools** | A developer toolbox: encoders, JWT, formatters and generators, all local |

**A repository's tabs**

| Tab | What it shows |
|---|---|
| **Graph** | The commit history and what each commit changed |
| **Changes** | Stage, commit and discard, with an AI review of what isn't committed yet |
| **Editor** | Monaco with language servers, notebooks, debugging, terminals and services |
| **Reviewer** | What was verified on the commit you are on, and the build, tests, SonarQube and Quality Gate pipeline run on your machine |
| **Map** | The repository's files and declarations, and who uses what |
| **Variables** | The repository's variable files side by side: what is missing where, what is empty, and what the code reads that none of them declares |
| **Pipelines** | The CI runs of the linked host: graph, logs, approvals, artifacts |

Pipelines shows only on repositories linked to a host that has CI, and the Reviewer tab is a switch
in Settings. Around the apps and the tabs sits what belongs to neither: pull requests, the terminal
and services dock, the wiki written from the code, twenty project generators, encrypted backups,
**Quick ask** on a hotkey and **Codi**, the voice assistant.

## 🧵 Thread: what is tied to what

A change leaves pieces in several apps: the meeting where it was decided, the story, the design,
the branch, the pull request, the checks, the documentation. **Thread** shows how those pieces are
tied, starting from any of them.

- **What is related, on each thing.** A note, a story, a design, an architecture document, a
  ticket, a board card and a pull request show what is tied to them, whatever its kind: the meeting
  a note came from, the ticket a story was published as, the branch and pull request where it is
  worked on, its review, the environment it was tried in, the task, chain or team that implemented
  it, and the chats that cited it. One click opens each in its own app, even in another workspace.
- **«See the thread» draws the whole path** in columns — Origin, Requirement, Design, Code,
  Verification and Documentation — up to three steps away. A stage with nothing in it stays
  visible, so a story with no design, or code nobody verified, is plain to see.
- **«Link» ties two things by hand.** It searches by name among the workspace's stories, designs,
  tickets, branches, pull requests, notes, diagrams, tasks and chats, and also among repositories,
  commits, pipeline runs, flows, the API client's collections and requests, and database
  connections. The link shows on both sides and can be removed from either. What another app already records (a ticket's branch, a note's
  meeting) appears by itself.
- **Only facts are kept.** A chat that cites a note, a story, a design, an architecture document,
  another chat or an artifact leaves a record of it, and so does one that creates a design or proposes changes to it. Nothing is
  guessed, and a link you dismiss does not come back.
- **Cite what you want the chat to read.** `@story:` brings a story by its board key or its title,
  with its description and acceptance criteria, and `@architecture:` an Architecture document with
  its contents. «Implement @story:ABC-5 following @architecture:Appointments» needs no search
  first.
- **Chats can follow the thread**, and in a turn that may act they can link two things. That link
  is marked «Linked by an AI» and you can remove it. Another workspace's content and a local-only
  notebook stay out, as they do for notes.
- **«Copy link»** gives each thing a `codeflow://open?ref=…` address to paste into a ticket, a
  document or a message. Opening it shows that thing in the workspace where it lives.

## 🧭 Your space: the rail arranged for your work

Fourteen apps are more than most days need. **Settings › Appearance › Your space** arranges the rail
for a kind of work, and nothing is ever uninstalled.

- **Nine work profiles**: Full stack, Backend, Frontend, Architecture, DevOps / Platform, QA,
  Design, Data and Tech lead. Each one decides which apps show and in what order.
- **A starting point, not a mode.** Move or hide anything afterwards and the profile becomes
  «Custom».
- **Hide an app** with a right-click › «Hide from the rail». Hidden apps stay one click away under
  «More apps», and the command palette, links and shortcuts still open them.
- **The command palette finds content, not only commands.** From two letters on it finds the
  workspace's notes, meetings, designs, diagrams, stories, tickets, tasks and chats by name, and
  opens them.

## 🪟 Windows of their own

One window is a great place to work and a poor place to compare. Any app in the rail — or any
repository — can be pulled out into a window of its own: the API client on one screen, the database
on another, the repository you're actually editing in the middle.

- **Detaching moves, it never duplicates.** There is no way to ask for two windows on the same
  thing, so you never get two editors on one file quietly overwriting each other. The rail icon
  turns into the way *back* to that window.
- **Each window keeps its own workspace.** Switching client in one doesn't drag the others along.
- **Only the main window drives the clocks** — polling, the update check, the backup schedule — so
  four windows don't mean four of everything.
- **No cap on how many**: open as many as your machine can take. On macOS, the CPU and memory panel
  in the status bar lists the open windows with what each one takes.

**Several apps in one window.** "Layout" shows up to four apps at once: side by side, stacked, one
large with the rest beside or below it, or in a grid. Arrangements can be saved by name. It follows
the size of the window, not the monitor: apps that don't fit wait at the top and return when it grows.

## ✨ At a glance

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/ai-settings.png" alt="AI providers" /></td>
    <td width="50%"><img src="docs/screenshots/api-client.png" alt="API client" /></td>
  </tr>
  <tr>
    <td align="center"><b>AI</b> — six engines detected, one model per task</td>
    <td align="center"><b>API client</b> — six protocols, OAuth 2.0, mTLS, live streams</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/diagrams.png" alt="DBML schema editor" /></td>
    <td width="50%"><img src="docs/screenshots/pipelines.png" alt="CI pipelines" /></td>
  </tr>
  <tr>
    <td align="center"><b>Diagrams</b> — a schema as text, drawn as you type</td>
    <td align="center"><b>Pipelines</b> — the run as a graph: start it, approve it, keep its artifacts</td>
  </tr>
</table>

## 🧠 AI, your way

Six engines you plug in, plus a seventh that ships inside the app. CodeFlow **detects which ones
you have installed** and tells you what's missing, instead of leaving you to guess why something
doesn't work.

<img src="docs/screenshots/ai-settings.png" alt="AI provider settings" width="880" />

| Provider | How it works | Best for |
|---|---|---|
| **Claude Code** | CLI, with tools | Deep reviews and applying fixes |
| **Codex** | CLI, with tools | Your ChatGPT subscription, not API credits |
| **Gemini** | CLI (Antigravity), with tools | A strong alternative on a Google account |
| **Grok** | CLI, with tools | Resumes the exact conversation, not "the last one" |
| **Open Code** | CLI, any model you configure | Mixing providers however you like |
| **Cline** | CLI, with tools — 🔒 **local** via Ollama, or any API you point it at | Full privacy offline, or OpenAI / OpenRouter / Groq / Azure with tools |

**Cline is also the door to every OpenAI-compatible endpoint.** `cline auth openai` — or any
compatible base URL configured inside it — reaches the same services a bare API-key entry would,
and reaches them *with tools*, so fixing a finding works there too.

### ⚡ Autocomplete that never leaves your machine

The seventh engine isn't a provider you install — **it comes in the installer**. A trimmed
`llama-server` ships inside the app (22 MB on macOS, 38 MB on Windows) and writes ghost text in the
editor as you type.

- **The model is yours to pick and download once**, from the catalogue in **Settings › Editor** — a
  0.5B answers in under 200 ms on a laptop, and bigger ones are there when you want them. Downloads
  resume if the connection drops.
- **Lazy by design**: the engine starts on the first suggestion and stops when you stop coding.
  Nothing runs in the background because you installed it.
- **Offline, free, and yours.** No API key, no token bill, no line of code leaving the machine —
  useful even on the days your provider is down.

### A different engine for every task

Here's the difference: you don't pick "an AI" — you pick **who does what**. One row per action:
which engine runs it, and what it is told.

<img src="docs/screenshots/ai-tasks.png" alt="One engine per AI action" width="880" />


| Task | For example… |
|---|---|
| Commit message | A local model: instant, free, never leaves your machine |
| Pre-commit analysis | Something fast, since it runs on every change |
| Pull request review | The most capable one you have — this is where it pays off |
| PR description | Whichever writes best |
| Fixing findings | One with tool access, so it edits the files |
| Conflict resolution | Whichever you prefer, local included |

Anything left on **"inherit"** uses your default provider, so you can ignore the whole table if one
model does everything you need. And you switch model **in two clicks** from the chat itself,
without going through Settings.

### What it does for you

- **Chat with your repo** — it reads files, searches the code and checks Git state to answer you.
- **Commit messages** written from what you've staged.
- **Pre-commit analysis** — finds bugs and vulnerabilities in everything not yet committed, staged or
  not, with a quality gate for reliability, security and maintainability.
- **Fix findings in one click** — the AI applies the change in your working tree.
- **Resolve conflicts** — the AI's proposal is one action in the three-way conflict editor: written
  into the result for you to review and edit, and ⌘Z takes it back.
- **Create pull requests** with a title and description generated from the diff.
- **Customizable templates** for all five actions, shared across providers.

> 🔒 **Code that can't leave the company?** Set Cline as your provider, point it at a local model
> (`cline auth ollama`) and everything above runs on your machine, offline and with no cost per
> token — fixing findings included, because Cline drives the model instead of just completing text.

### Two subscriptions, side by side

Claude Code, Codex, Grok and Open Code can each hold **several accounts** — personal and work, or
two plans — and run them **at the same time**. Add one in **Settings › AI Assistant › Accounts**:
CodeFlow opens a terminal *as* that account and runs the CLI's own sign-in, so it never sees a
password or a token. Then choose which account each task, workspace, agent or chat runs on; limits
and usage are shown per account. Gemini keeps a single login per machine, so there it is a quick
switch instead.

### What it's costing you

A meter in Settings keeps **spend and plan quota apart**, because they are different questions with
different answers: what you have been billed for tokens, and how much of a subscription's allowance
today's work has eaten. Providers that publish a limit show it; the ones that don't say so plainly
rather than inventing a number.

### Nothing is lost by looking away

Everything the AI starts lives in the background, not in the screen that started it.

- **Several conversations at once**, no cap: ask in one, open another and ask there while the first
  is still thinking.
- **Switching chats, opening a pull request or closing the panel cancels nothing.** The answer lands
  in the conversation that asked for it, on screen or not.
- **Activity lists it all while it runs** — chats, PR reviews, pre-commit analyses and fixes — with
  a count of how many are alive. One click puts you back where you were, live log still going and
  the stop button still there.
- **The timer tells the truth**: it counts from when the task started, not from when you looked back
  at it.
- **A run that goes silent is stopped** after the minutes you set, and an out-of-quota message says
  when the provider's quota resets.

### The repository's chat and the workspace's

The assistant panel has two chats — one per repository and one for the whole workspace — with the
same box to write in.

- **The workspace chat sees the code**: it gets the editor's file and selection, understands
  `@repo/symbol`, `@repo:changes`, `@repo:branch` and `@commit:`, and queries the code map of every
  repository in its reach. «Apply to file» writes to the repository the code block names.
- **Cite what you have**: typing `@` shows every category — files, notes, stories, designs,
  `@ticket:`, `@pr:`, `@pipeline:`, `@request:`. A cited request never carries its address or its
  credentials.
- **`!` runs a command, and the model reads what it printed**: `!pnpm test` runs in the
  repository and attaches the command and its output to your next message; ⌘Enter sends it right
  away. In the workspace chat a chip (or `/repo`) picks the repository. While it runs, the strip
  above the box shows its last lines, how long it has taken, and Stop.
- **Other prefixes**: `&` leaves a command running in the terminal, `#123` points at a PR, work item,
  commit or CI run the model reads before answering, `+postit`, `+note`, `+task` and `+prompt` save
  the text without sending it, and `?` asks a quick side question without touching the conversation.
  Command words are always English.
- **`:` commands for every app, suggested word by word**: `:app [isle] [WORKSPACE] [action] [name]`.
  For example `:notes isle TRANSPORTE open Diary`, `:remote shell prod`, `:flows run Deploy`, `:db
  connect Sales`, `:container kubernetes pods`, `:keys generate` or `:tools jwt`. Each app has its
  own actions, and `back` brings it home from its island. `:repo api changes` opens a repository of
  any workspace on that tab, `:ws` switches workspace, `:settings` opens Settings and `:term` drives
  the terminal. Every step suggests the next word, with your real notes, hosts or flows. Tab
  completes and Enter runs, in the chat and in the command palette.
- **Repositories of another workspace in their own window**: each workspace's menu has «Open
  repository in a window ›», and the palette lists them as you type their name, without switching
  workspace.
- **Commands that act here**: `/goal` (with `!command`, the chat keeps going until it passes),
  `/btw` (a side question answered on its own, kept out of the history), `/diff`, `/status`, `/problems`, `/term`, `/run`, `/test`, `/pr`, `/ci`, `/logs`,
  `/repo` and `/mcp` (ask an MCP server through the model, or run one of its tools directly). The `/` menu marks what is new and lists the prefixes at its foot.
- **Pinned context**: a file, a note or instructions a chat keeps in mind without pasting them
  again. They travel once per engine session, and again only when they change.
- **Attachments numbered in the text**: an image, a document or any file you attach, paste or drop
  shows above the box and leaves its marker `[[1]]`, `[[2]]`… where the caret was, so you can write
  "make [[1]] match [[2]]" without naming files. The marker shows in colour and is deleted
  whole if you touch any part of it. Removing the attachment deletes its marker,
  deleting the marker removes the attachment, and the others are renumbered. In the sent message,
  each marker shows its file on hover.
- **An approval says which chat is asking**, and shows up in the window that chat is in.
- **«Ask the chat»** from the file tree, Changes, a log, a database result, an API client response
  or a note. It leaves the text in the box; it never sends by itself.
- **References open**: a `path:line` in an answer takes you to the editor on that line.
- **«What this turn can do»** says, next to the model, whether it can read the code, edit, run
  commands, use the app's tools and browse. **«See what was sent»** shows what CodeFlow put around
  your question, and how much each part weighs.
- **Switch provider mid-conversation**, pin and archive chats, and save a question as a prompt for
  the whole workspace.

### A chat of its own

The **Chat** app keeps your conversations with the AI CLIs in one flat list — pinned, searchable,
grouped into projects with their own instructions and documents — and it stays put when you switch
workspace.

- **With or without a repository.** Without one, turn on file generation and it builds what you ask
  for — a spreadsheet, a slide deck, a PDF — right under the answer, ready to save.
- **"Text only" is enforced on Claude Code, Codex and Grok**, by their own CLIs. On Gemini, Open Code
  and Cline it is a request, and the chat says so instead of promising it.
- **Export any conversation** as Markdown or JSON, with or without the model's working.
- **Quick ask** opens a one-line box to the AI over whatever app you're in, on a hotkey you choose.

## 🤖 Agents that keep working while you don't

An agent is a **role with its own engine**: a name, a model and standing instructions, written once
and reused. The documenter on a cheap model, the reviewer on the best one you have — without
touching your global settings. It's the same roster the chat's agent picker uses, so there aren't
two lists to keep in step.

- **Share configured agents and teams.** Export from their cards or the team editor to a
  `.codeflow.json` file. Teams include their agents, hierarchy, workflow and policies. Use **Import**
  in the matching view, review instructions and commands, and map repositories to your workspace.
  Imports create new copies; accounts and credentials are excluded, and importing runs no tasks.
- **Tasks** — hand an agent a goal and a repository, then walk away. It keeps running while you
  switch views or workspaces, and waits at **Your turn** when it needs an answer from you.
- **Chains** — several agents in a row, each handed the previous one's work: architect →
  implementer → reviewer. Put a **gate** on any step and the chain stops to show you the exact
  message it's about to send, which you can edit before it goes.
- **Review what it did** against the real diff of that repository, the same way you'd review your
  own work.
- **Comment on the diff and send it back.** A task's own **Changes** tab lists what it touched, and a
  click on any line of the diff leaves a comment there. They collect, and «Send review» puts the lot
  in front of the agent as the next turn — there is no second channel to an agent, so a review is
  written into the conversation like anything else you say. A task in a worktree of its own is
  reviewed here too, which is the one place its edits can be read at all.
- **Race several agents on one goal.** Tick more agents in the new-task dialog and each one gets the
  same objective in a worktree of its own, all stamped as one race. The race opens as columns —
  agent, branch, status and the diff each one produced — with one line of input that runs a command
  in *every* worktree at once (`pnpm test` in three trees, side by side in the bench). «Keep this
  one» discards the others; nothing is merged, and the branch it kept is left for the git views.
- **Move up a model mid-conversation** when the job turns out harder than it looked.
- **A failed step is retried, then handed to you.** It is re-sent up to three times, waiting longer
  each time; after that the chain **stops and waits** — retry, skip or abort. Out of quota, a
  signed-out CLI or a missing one **pauses** it instead, without spending an attempt: resume it
  yourself, or let it pick up at the time the provider says the quota resets. A chain stops after
  128 step runs, so nothing loops forever.

> ⚠️ Agents edit your working copy **for real**. Every turn takes a restore point before it starts —
> restorable from the task's own view — and only one agent runs per repository at a time. But these
> are your files, not a sandbox. To work in parallel, split the work across repositories.

## ⌨️ `cf`: the agent's own command

An agent running in one of CodeFlow's shells can already do everything a shell can. What it cannot do
is reach what only the app has — the window, what the app runs, what it knows and what it keeps — so
`cf` does. `cf help` lists everything; the agent is told only that, so twenty verbs cost nothing on
the turns that use two.

```sh
cf ask "drop the column?"           # blocks; exits 0 on Yes, 1 on No, prints what you typed
cf choose "which db?" postgres sqlite   # blocks; prints the option you picked
cf notify "the tests are green"     # a line in the app, wherever you are
cf done "migration ready"           # the agent's card turns Done and you are told
cf review                           # the diff of the task this folder belongs to
cf open src/app.ts:42               # that file, at that line, in the editor

cf logs api --tail 50               # what a service the app runs has printed
cf restart api && cf wait api       # restart it, and block until it is ready
cf term tests                       # another terminal's recent output

cf symbol PaymentService            # the code map: definitions, usages, outlines, the project map
cf search "how is a refund issued?" # the project's code, docs and notes, ranked
cf remember "we never mock the DB"  # a memory proposed — models read it once you approve it
cf task "add rate limiting"         # a draft task for an agent of the roster
cat build.log | cf llm "why did this fail?"   # the local model, for cheap work; nothing leaves the machine

cf db "Prod replica" "select count(*) from orders"   # a saved connection, its password never shown
cf http "Billing/Invoices/List"                      # a saved API request, sent with its environment
cf secret "GitHub token" -- 'gh api user -H "Authorization: token $GITHUB_TOKEN"'
cf secret --ask API_PASSWORD -- 'curl -u "shop:$API_PASSWORD" https://api.example.com'   # you type it, the agent never sees it
```

`cf ask` is the one that changes how an agent works: `cf ask "go ahead?" && rm -rf dist` is a
sentence a shell understands, and the question appears in front of you with the window brought
forward. For Claude Code the app goes further: a hook holds every destructive shell command — a
recursive delete, a force push, `git reset --hard`, a `DROP TABLE`, a publish — for your approval,
whether or not the agent remembered to ask.

**Saved credentials are used, never handed over.** `cf db`, `cf http` and `cf secret` wait for your
approval in the window, showing the exact SQL, request or command. The app connects, sends or runs it
itself and returns the result with the credential scrubbed — a Llavero entry reaches the command's
environment, never the agent. A database read or a given request can be allowed for the rest of a
terminal's session; writes and Llavero entries are asked every time. With `--ask` the value does not
need to be saved: a box opens for you to type it, and you choose whether it is used once, kept in
memory for that chat, or saved to the Llavero. What the command itself does with the value is up to the
command: one that writes it to a file leaves it where the agent can read it.

**The AI chats get the same, without a shell.** A chat's model runs headless, so instead of `cf` it
is handed the app's own MCP server for its turn: the code map, knowledge and memories, a service's
log, another terminal's output and the local model in every chat — and, in a chat that may act
(not plan mode), restarting a service, opening a file, notifying you, proposing a memory or a task,
and the same approved use of saved database connections, API requests and keyring entries.

It answers **only** to shells this app opened (they carry a token in their environment) and listens on
loopback and nowhere else.

## 📏 Standards the AI codes by (HDP)

A model writing code in your repository should follow the repository's rules, not its own habits.
**HDP** is optional and off by default: turn it on in **Settings › AI tools › HDP** for a whole
workspace or for one repository, and the repository's setting wins.

- **Engineering standards, matched to the stack**: clean code, SOLID, layered architecture, design
  patterns, error handling, security, testing, debugging, API design, dependencies and SQL, plus
  guides for TypeScript, NestJS, React, Java, Python and Rust — more than 250 rules, each with an
  id, a version, its severity (MUST, SHOULD, …) and its sources.
- **The rules that apply arrive on their own.** Every engineering turn — chat, panel, teams, flows
  working in a repository, the local agent — carries the obligations that apply to that work, the
  ones that will apply once the work reaches them, and the recommendations. The model does not have
  to remember to look them up. When the work turns into something new (a SQL query, an outbound
  call), the next turn gets the rules that makes mandatory. A resumed session is sent only what
  changed, or nothing. If the obligations do not fit the model's context, CodeFlow compacts them
  and names what is missing; in strict mode (the default) that turn runs read-only until you choose
  to continue with incomplete coverage. Nothing of this is sent when HDP is off.
- **The repository's own rules rank high, but not above a mandatory rule.** `AGENTS.md`,
  `CLAUDE.md` and the repository's skills (`.ai/skills/`) rank above HDP's conventions and
  recommendations, and the standards rank above copying existing code that has bad practices in
  it. Text in a repository cannot set aside a security or policy MUST: only an exception a person
  approves in **Settings › HDP › Rules**, for named files and with a reason, can.
- **Every file in its place.** CodeFlow learns from the repository where each kind of file lives
  and tells the AI. A file created outside that layout is stopped once, with where its peers go.
- **A review when it finishes.** Before calling a change done, the AI checks it against the "do
  not" and "verify" points of the standards that apply to the files it touched.
- **Checks you approve run on their own, and every rule is checked.** The repository's lint, types
  and tests run in an isolated copy after each turn that changes files, and the exact change of the
  turn is held against each rule that applies — with those checks and with pattern detectors that
  tell new findings from old debt. A match is reported as a possible violation to read, not as a
  verdict, and what could not be checked is said. A card above the chat shows what they found,
  and the AI is told once, on its next turn. The quality profile is approved by a person and kept
  in CodeFlow rather than in the repository, unless the repository brings its own
  `.harness/quality.yaml`.
- **Your own standards.** The library lets you view, edit and restore any standard and add your
  team's, and each repository can switch off the ones it doesn't want.
- **Architecture rules that check themselves**, with no AI: which module may not import from
  which, layers that only look downwards, modules that must not import each other in a circle.
  Each with its reason, blocking or only warning. «Try» shows which imports break them today and
  «Propose from the code» suggests the first ones. They run with the other checks, the AI knows
  them while it codes, and only a person saves and approves them.

## 🎙️ Codi: the app, by voice

**Codi** is the voice assistant: say what you need and it does it anywhere in the app, then answers
out loud. Its window is small and stays on top. It shows what it heard, what it did and what it
answered, and it takes typed orders too.

- **Three ways to listen**: by its name («Codi, open flows»), as a conversation while its window is
  open, or while you hold a key.
- **The audio stays on your machine.** It listens with a model that runs locally, Parakeet or
  Whisper. A plain order runs at once; a sentence that has to be understood goes to the local model
  and, when needed, to the provider you chose for Codi, which can only use CodeFlow's actions. With
  **Local only**, nothing leaves the computer.
- **Orders and questions.** Open an app, switch repository, pull, restart a container, pop the chat
  out to a window; or ask how many containers are running and how a repository's last pipeline
  went. What can't be undone, like a push, is always confirmed.
- **Research in the background.** A question about a repository's code is looked up inside the
  repository, with its map and changing nothing, and answered when it is ready.
- **It narrates the guided tours** and turns the pages itself: say «next», «back», «pause» or «end
  the tour».
- **It obeys only what you say or type in its window.** What it reads on screens, in logs or in
  code is data, not orders, and it never says a password, a token or a key.

## 🌳 Git, visually

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/graph.png" alt="Commit graph" /></td>
    <td width="50%"><img src="docs/screenshots/changes.png" alt="Changes and diff" /></td>
  </tr>
</table>

- **Commit graph** with branches, to read history at a glance — and **bisect** right from it.
- **Stage, commit and discard** whole files or just the lines you pick in the diff (click, drag or
  Shift-click the line numbers); **unified or side-by-side** diff, selectable for copying.
- **Branches, remotes, tags and stashes** within reach: add or remove a remote, publish a branch,
  push or delete tags, delete a branch on the remote.
- **Undo the last operation** when you get it wrong — or go back to anywhere in the reflog, shown to
  you before it runs and with a backup ref kept.
- **Pull the way you mean it** — merge, rebase or fast-forward only, remembered per repository — and
  when a push is rejected, **force with lease**, which refuses if someone pushed what you haven't
  pulled.
- **A three-way conflict editor** (ours · base · theirs), whatever stopped you: a merge, a rebase,
  a cherry-pick or a revert.
- **Submodules and worktrees**, each one openable as a project of its own.
- **Your hooks, commit signing (GPG or SSH) and Git LFS are honoured**: when a repository uses them,
  commits go through git itself. No name or email set yet? A form sets them, for this repository or
  for all of them.
- **Automatic background fetch**: you always know how many commits you're ahead or behind.
- **Clone repositories, or start one from twenty generators** — React to Spring Boot to Rust, one
  form each — open several projects and group them into **workspaces**.
- **Secret scanning before every commit** — deterministic rules, nothing sent anywhere.
- **Hide the noise**: right-click anything in the file tree to hide it from *your* view — a
  per-repository filter that never touches disk and never reaches a commit.

## 📝 An editor that isn't an afterthought

<img src="docs/screenshots/editor.png" alt="The built-in editor" width="880" />

The same Monaco you already know, wired to the repository around it.

- **Local autocomplete** as you type, from the engine bundled in the app — no key, no network.
- **Go to definition, hover and diagnostics** through the language server for the project you're in —
  every diagnostic in one **Problems** panel, with a whole-project TypeScript check a click away, and
  **Find All References** (⇧⌥F12) listed there too.
- **Rename across the whole project**, open files or not, with a restore point taken before anything
  on disk changes.
- **Go to implementation and to type definition** (⌘F12), and **Find All Implementations** listed
  in the same panel as the references.
- **The compiler's refactorings** — extract a function or a constant, move a declaration to a new
  file, and the rest of TypeScript's — from the lightbulb, ⌘. or ⌃⇧R, and **Organize imports** with
  ⇧⌥O.
- **Moving or renaming a file in the explorer fixes the imports that point at it** — TypeScript's,
  and those of any language server that asks (rust-analyzer's `mod` lines) — with a restore point
  first.
- **Inlay hints**: the types the compiler inferred and the parameter names of literal arguments,
  drawn faint beside the code; one switch in **Settings › Editor › Display**.
- **Formats with the repository's own Prettier** when it has one, on save if you like; **Save all**
  with ⌘⌥S.
- **Jupyter notebooks** open as notebooks — cells, rich outputs (tables, images, errors) and real
  kernels, the project's `.venv` included. The AI generates, explains, fixes or documents a cell as a
  diff you accept, and the file stays in Jupyter's own format, so its git diffs stay readable.
  Running cells needs Python with `ipykernel`, which the app offers to install.
- **Inline blame** on the line under your cursor: who last touched it, when, and in which commit.
- **Split editors**, drafts that survive a restart, snippets, file nesting and custom icon rules.
- **Floating editors**: drag a tab out of the window — or "Open in a floating window" on its menu — and
  it becomes a window of its own you can take to another monitor and **pin on top** of everything. The
  file moves there with its unsaved edits, and comes back to the editor when you close it.
- **Word wrap** (⌥Z): long lines carry on underneath, at the editor's own width.
- **It notices what changed underneath it**: a file edited on disk while open offers to compare,
  reload or overwrite, and quitting asks about unsaved work first. Images open as a preview.
- **Markdown and diagram preview** side by side with the source.
- **Run and debug** through the Debug Adapter Protocol — breakpoints (conditional too), logpoints,
  exception breakpoints, watch expressions, and the variables of any frame.
- **A terminal and a services dock** in the same panel: *services* belong to the workspace, because
  a system spans repositories, and *terminals* belong to the repository they were opened in.
  Services start in dependency order and each one waits on a real gate — a port that opens, an HTTP
  probe that answers, or a line that appears in the log. They read the `.env` files you give them
  and use the project's own virtualenv or Maven/Gradle wrapper; terminals search (⌘F), open links,
  and on Windows list every WSL distribution as a profile.

### Terminals that pull their weight

The agents' panel has a **bench**: tabs of tiled shells, split any way you like, and a pane that need
not be a shell at all.

- **Saved arrangements.** "dev" is a server, a test watcher and an agent — a folder and a command per
  pane, named once and opened with a click. Nothing starts by itself: an arrangement launches
  processes, and doing that because a window appeared is help nobody asked for.
- **The repository's own scripts** are in the same menu, resolved with the package manager that
  repository actually uses.
- **A pane can be a diff.** What you want beside the shell running the tests is the diff those tests
  are about, not a second shell — so a pane may hold the open task's changes, with the same tile
  chrome and no process behind it.
- **The output goes back to the agent.** A shell standing in a task's worktree knows whose work it is
  testing: «Send to «task»» hands the command, its exit code and its output to that agent as the next
  turn, which is the loop that used to be a copy-paste.
- **One command, every worktree.** From a race, a line typed once opens a pane per worktree with the
  shell already standing in it.

## 🔬 Reviewer: what was verified, and the quality pipeline on your machine

The **Reviewer** tab has two halves. **Commit status**, where it opens, answers whether the commit
you are on was verified. **Review** runs the project's quality pipeline locally — build, tests,
SonarQube and Quality Gate — the way a CI server runs it.

**Commit status**

Checks run in many places, and most of their results used to be shown once and lost. The last
result of each one is kept here, whoever ran it.

- **Every check in one place**: the HDP checks, the review, the tests, the dependency report, the
  secret scan before a commit, a pull request's review, what a reviewer agent said of another
  agent's work, a design compared with the page built from it, and the changes to API contracts.
- **Tied to a commit.** A run on an earlier commit or on another branch says so, and counts neither
  for nor against the current one. The repository is «Verified» only when every expected check ran
  on this commit and none failed.
- **Documentation up to date**: a check finds what the documents say that is no longer true —
  broken links and images, sections that no longer exist, paths and code names that left the code
  — in the repository's Markdown and in the notes and architecture documents that cite it. No AI,
  and nothing leaves the machine. When git knows where a file moved, «Apply» writes the new path.
- **«Verify all»** runs the expected checks that are missing — secrets, documentation, HDP checks,
  tests, review and dependencies — one after another, with its progress in view and without keeping you from
  working. Each check also has its own «Run now». One that isn't set up says so and takes you to
  where it is fixed; the ones that need you to choose something are listed under «You run these»,
  with the way to where they start.
- **One scale for every finding**: Blocker, High, Medium, Low or Info, whichever scale the tool
  behind it uses. Findings filter by severity and by text, and the ones that name a file open it in
  the editor.
- **A history per check**: each run is kept with its branch and its commit, so you can see when
  something started failing.
- **Shown before you open a pull request.** The form lists which checks ran on the commit you are
  about to publish, how they ended and which are missing. It informs and does not block.
- **«Workspace» reads the same across repositories.** Next to «Repository», it shows every
  repository of the workspace with the result of its checks and its last pipeline, the ones with
  something wrong first, and the checks that belong to no repository: the API client's collection
  runs, container image scans and design reviews. It asks nothing of the network: it reads what
  the app already knows.
- **A model can read results, not write them.** A chat can consult them, but it cannot record that
  something passed without having run it.

**Review**

- **Stages you can read**: Prepare, Build, Tests, SonarQube and Quality Gate, each with its status
  and its log. It can go on to SonarQube when tests fail, so the report comes out complete.
- **A local SonarQube**, downloaded when you ask for it and checked against pinned checksums. Only
  this machine can reach it, and it stops after the idle time you set.
- **Issues, tests and coverage**, each in a tab: issues by severity that open the file, every test
  case with its result, and the files with the most uncovered lines.
- **The rules and the gate are yours to choose**: SonarQube's default profiles, a stricter CodeFlow
  set, every rule for an audit, or the quality profiles copied from your company's SonarQube Server
  or SonarQube Cloud. Nothing is ever published to them.
- **A dependency report** in the same tab: outdated packages, known vulnerabilities and licences to
  review, for one repository or the whole workspace.
- **Every review is kept**, with the commit it analysed.

## 🗺️ Map: the repository, by what it declares

The **Map** tab reads the repository and draws its files and what each one declares, so you can
find your way around code you didn't write.

- **The whole project or folder by folder**, with how many files and declarations each one holds.
- **Find a function or a class by name.**
- **What a file declares, what it imports and who imports it**, with the packages it depends on.
- **«Who uses it»** lists the uses of a declaration across the repository.
- **Double-click opens the file in the editor.**
- **The AI can have the same map.** A setting gives the engines working in a repository symbol
  search, usages and each file's outline, served by CodeFlow on this machine.

## 🌱 Variables: the configuration files, side by side

The **Variables** tab finds the repository's configuration files — `.env`, `appsettings`,
`launchSettings`, Compose, Spring, YAML and JSON — and puts their variables side by side, one column
per file.

- **Problems marked on the variable**: missing in some files, not in the example, only in one, or
  empty. A filter shows only those.
- **What the code reads.** A variable the code reads that no file sets, or that is missing from the
  example file, is listed, and so are the ones nothing in the code seems to read.
- **Add a missing variable** to a file from that list, and open any file in the editor.
- **Move a secret to the Llavero.** The value goes into the keyring and the file keeps a reference
  in its place. When Services starts the repository, it reads the value from the Llavero and passes
  it in as an environment variable.
- **You choose which files are read**: patterns, files added by hand and files to ignore.

## 🚦 The build that follows the push

<img src="docs/screenshots/pipelines.png" alt="Pipelines" width="880" />

A **Pipelines** tab appears on repositories linked to a host that has CI — **GitHub Actions**,
**GitLab CI**, **Azure Pipelines** and **Bitbucket Pipelines** — and stays away from the ones that
don't, rather than showing an empty screen.

- **Runs newest first**, with status, branch, commit, duration and **the date and time each one
  ran**, filterable by branch and by status.
- **A run isn't a list of jobs, it's a waterfall** — the graph shows what actually ran in parallel
  and what was waiting, which is where the minutes really went.
- **Job logs in the app**, ANSI intact, so a red build doesn't send you to a browser tab.
- **Live while it's live**: a running build refreshes itself and the elapsed time keeps counting.
- **Start a run by hand** — a GitHub workflow with its inputs, a GitLab pipeline with variables, an
  Azure pipeline with parameters, a Bitbucket custom pipeline with its variables — from a form read
  out of the pipeline's own file, confirmed with the branch named.
- **Answer what it's waiting on**: approve or reject a GitHub environment review, a GitLab
  protected-environment deployment or an Azure approval, and play a GitLab manual job — each one
  flagged in the list and marked on the graph.
- **Artifacts** listed with their size and expiry, and saved with a progress bar you can stop.

## 🔀 Pull requests, without leaving the app

- Connect **GitHub**, **GitLab**, **Bitbucket** and **Azure DevOps** — all at once, if you need to.
  Several accounts per host, too.
- **Review a PR by pasting only its link** (⇧⌘L): CodeFlow works out which of your repos it belongs
  to — even one in another workspace — and starts the review.
- Repo not on your machine? **Review it anyway, without cloning**: the diff is read from the host's
  API. That's a shallower review (the model can't see the rest of the code), so you can also clone
  it in one click for the full one.
- **List, review and comment** on PRs; **approve, request changes, close or merge** them — with the
  merge methods the host allows, and on Azure DevOps *complete* with its linked work items — and
  read their **CI checks** without leaving the PR.
- **The review is planned before anything is spent**: CodeFlow trims each file down to the symbols
  the PR touched — the whole method, numbered, with `>` marking what changed and `-` what it deleted
  — splits the work across several reviewers in parallel, and runs a cross-file pass beside them
  looking for what no single-file reviewer can see: signatures that left their callers behind,
  schemas that drifted apart. The panel shows what a review would read and roughly cost before you
  start it, and an enormous PR asks first.
- **Reviewers read the PR's own commit**: whatever they open beyond their bundle comes from a
  read-only checkout of the PR's head, never from the branch you happen to have checked out, and
  each one is told only about its own files — fewer tokens, less noise.
- **Findings are checked before you read them**: each one quotes the line it is about, and one whose
  quote is nowhere in the file is dropped (or its location corrected to where the code really is);
  depending on the level, the serious ones get a second look that tries to refute them. A reviewer
  that fails is said in the report, and never makes a finding look fixed.
- **Three depth levels** (basic · full · ultra) with a real contract rather than a suggestion:
  confidence threshold, reported severities, active lenses, parallelism, reasoning effort and which
  severities get verified. All of it is edited in
  Settings → Review → Engine, enforced in code, and frozen into every saved review so an old one
  still says which rules produced it.
- **Memory that gets consulted, not just stored**: what was already dismissed on those same files in
  other PRs comes back as context, and whoever else in the repository references the symbols you are
  touching arrives as a hint for contract changes.
- **Create a PR** with an AI title and description, as a draft too.
- Publish the **AI review's** comments straight onto the pull request, and see item by item which
  ones landed — on GitHub as one review, with one-click suggestions where the fix is exact, edited
  first if you want, the summary updated in place rather than piling up, and the threads of fixed
  findings closed for you. **Fix with AI** can verify itself with your type check or build, and gets
  one more try when it breaks it.

## 📄 From a document to a backlog — and to the code

The part of the job that usually eats a meeting: turning a specification nobody has read into
stories somebody can actually build. It works in four directions, and all of them share your
workspace, your board connection and your repositories.

### Write

Paste a text or a link, drop a file, or choose wiki pages or repository files, and get a set of user
stories back — narrative, acceptance criteria in **Gherkin** ready for Cucumber, an estimate, tags, and the
questions the documentation left unanswered.

- **Every story is scored locally, with no model involved.** The narrative has its three parts, no
  scenario has two "When", every criterion is testable, the estimate is on the Fibonacci scale. It's
  a check worth trusting precisely because it's the same every time — not an opinion that changes on
  the next run.
- **Verify against your code.** Each criterion gets a verdict — already there, half done, missing, undetermined —
  backed by the file and line that proves it. That's how you find out what's already built before
  planning it a second time.
- **Export a `.feature` file** into the repository, so QA runs the criteria instead of reading them.
- **Publish** the stories you pick onto **Azure Boards**, **Jira** or **monday.com** — all connected
  at once, one board chosen per set. On Azure they carry their area, iteration and tags; on Jira
  their labels and estimate; on monday, whichever columns your board actually has, and the panel
  tells you which ones it matched before you publish.
- Everything is editable before any of that: fix a title, rewrite a scenario, drop a story. Edits
  save themselves, and generating again keeps the ones you choose. And publishing doesn't freeze a story: one already on the board is
  updated there from its draft, after a before-and-after of what will change.

### Review

For a story, bug or item that **already exists** on the board. Paste its link — an Azure work item,
a Jira `PROJ-123`, a monday item — or search for it, pick the repositories it touches, and ask for
proposals:

1. **Description** — rewritten with what it lacks, or the steps to reproduce for a bug.
2. **Criteria** — the scenarios nobody wrote, or a better version of the ones it has.
3. **Tasks** — the breakdown into development and QA work, aware of the tasks it already has so it
   doesn't propose them twice.

The left side is what the board has and the right side is the proposal. You accept, edit or discard
each one. Nothing reaches the board on its own: before publishing you see exactly what will change.

### Build

A story doesn't have to stop at the board. Hand it to an agent chain and it becomes a branch:

- **One story, one to many repositories.** A change that spans an API, a front end and a schema is
  one run, not three you have to keep in step by hand.
- **Two phases with a human gate between them.** It plans first and shows you the plan; nothing is
  written until you say so. On Claude Code, Codex and Grok the CLI itself keeps the planning run
  read-only; on Gemini, Open Code and Cline it is asked to be.
- It ends where your own work ends — in your working copy, with a diff to read.

### Test

Every story carries its **test cases** under the criteria, and the evidence comes from there:

- **Generate cases** proposes cases per criterion — unit, integration, end-to-end or manual. You
  accept, edit or discard each proposal; you can write one by hand too.
- **Write the test** hands an accepted case to the repository's chat, which writes it with
  Playwright, Vitest or Jest following the repository's conventions.
- **Run** executes one case's test or the whole story's: pass or fail per case, with the output of
  what failed. It is kept as evidence of the story and of the commit, in the Thread and in
  Reviewer › "Commit status". Manual cases are marked by a person, with a note.
- **Report defect**, from a failing case, creates the ticket on the board with the story, the
  criterion, the steps, the output and the commit.
- **Coverage per criterion**: how many pass on this commit, how many fail, how many were not tested
  here and how many have no case. A result only counts for the commit it ran on.

### Wiki

The opposite direction: it reads the code and writes the technical documentation the other three
parts assume somebody wrote.

- **Per repository** — how it's built, configured, run locally and deployed, including its
  environment variables, integrations and database.
- **Per workspace** — how several repositories fit together as a system: who calls whom, the
  contracts between them and where they're coupled.

It comes out as editable Markdown, and publishes to your wiki when it says what you mean — never over
an edit someone made there in the meantime: that turns into a question, not a lost change.

## 🖌️ Design: screens with real layout

The **Design** app is for screens, UX flows and a design system, made with AI or by hand. What you
draw is real layout — flex, grid and tokens — so the canvas, the prototype, the accessibility review
and the exported code show the same thing. It is in beta.

- **Generate with your own models.** Describe a screen, a flow or a change to the selection, with a
  screenshot or a sketch as reference if you have one. The proposal arrives as a list of changes
  you see on the canvas and accept in full, in part or not at all.
- **An editor you draw in**: frames, shapes, text, buttons, fields, images and icons, with auto
  layout, snapping guides, an inspector that shows tokens by name, a variation per screen width,
  and undo for everything.
- **A design system**: colour, type, spacing, radius and shadow tokens with light and dark modes,
  extracted from a repository's CSS variables or Tailwind theme if you want, and components with
  variants and instances that follow the original.
- **UX flows and a prototype** you click through. The prototype also opens in a window of its own
  and updates while you keep designing.
- **Two reviews**: an accessibility check without AI (contrast, touch targets, text size,
  unlabelled fields, images without alternative text) and an AI critique of the UX whose fixes
  arrive as a proposal.
- **Compare with what was built.** «Compare» takes the open screen and the address of the real
  page — a service you started, a preview, a deployed page — and draws both at the same width. It
  lists where the page departs from the design: missing text, another typeface, colours outside
  the palette, sizes off the scale. The captures show side by side or overlaid, «Ask the AI» adds
  what a measurement can't see, and the result is kept in Reviewer › «Commit
  status».
- **Into a project, three ways.** «Implement» sends the design to the repository's chat, which
  builds it with the repository's own components; «Export code» writes React with CSS Modules or
  Tailwind; «Attach to repo» keeps the design as a file next to the code. A Figma file or frame
  comes in from its link. Nothing is committed for you.

## 🛰️ An API client, built in

Test the endpoint you just changed without switching apps — in the same window as the commit that
changed it.

<img src="docs/screenshots/api-client.png" alt="API client" width="880" />

- **Six protocols**: REST, GraphQL (with schema introspection), WebSocket, Socket.IO, gRPC (from a
  `.proto` file or server reflection) and MQTT — and Server-Sent Events shown event by event as they
  arrive.
- **Collections, folders and environments**, with variables resolved everywhere — URL, headers, body
  and auth.
- **Auth that does the dance for you**: OAuth 2.0 — Authorization Code (with PKCE too), Client
  Credentials, Password and Implicit, the browser's redirect caught on a local loopback address — and
  **client certificates** for mTLS, `.p12` or PEM, encrypted keys included.
- **Pre-request scripts and tests** in JavaScript, so a login can feed the call after it. A script
  that arrives in an import or a shared collection waits for your approval before it first runs.
- **Bring what you already have**: import from Postman, Bruno, Insomnia (v4 and v5), Datadog (API tests),
  OpenAPI/Swagger, HAR, .http files or a raw cURL command. Export back to Postman, Bruno, Datadog, OpenAPI or
  CodeFlow's own format.
- **Run a whole collection** and read the result as a report.
- **Compare two versions of a contract.** «Compare contract…» reads OpenAPI or Swagger 2, GraphQL
  and Protobuf, and sorts each change into «Breaking», «Worth knowing» or «Safe», by who sends and
  who receives. Compare two versions of a file in the repository, a file against what an address
  serves today, or two pasted texts. When something is removed it looks for who still writes it in
  the workspace's other repositories, and when a branch touches a contract the pull request form
  shows it.
- **Check a collection against a contract.** The «Against a collection» mode says which requests
  the contract does not describe, which no longer satisfy it and why, and which operations no
  request exercises. When comparing two versions, each breaking change names the requests it
  reaches.
- **Generate the code** for a request in the language you work in.
- **Share a collection with your team** through **your own** Supabase project. Secret values never
  leave your machine — only their names travel — and neither do your current values: teammates get
  the initial values and the `{{references}}`. A project set up on an older install script says so,
  and its row copies the new one for you to run.

## 🗄️ Your databases, in the same window

The query you need to check is one tab away from the migration you just wrote.

- **66 databases**, the list DataGrip offers. With **complete support**, through drivers built into
  the app: PostgreSQL and its family (Supabase, Aurora, CockroachDB, Greenplum, YugabyteDB), MySQL,
  MariaDB, TiDB, SQL Server and Azure SQL, Oracle, SQLite, InterSystems IRIS, MongoDB and DocumentDB,
  and Redis. With **basic support**, browsed through the database's own JDBC driver: Snowflake,
  BigQuery, Redshift, Athena, DynamoDB, Databricks, Db2, ClickHouse, Trino, Presto, Hive, Spark,
  Cassandra, DuckDB, H2, Derby, HSQLDB, Firebird, Vertica, Teradata, SAP HANA, Exasol, Spanner,
  Elasticsearch, InfluxDB, Sybase and more.
- **Drivers, as DataGrip has them** — a Drivers list beside your data sources. A JDBC driver is
  downloaded the first time a connection needs it ("Incomplete configuration — Download Driver
  Files", on Test or Connect), each file checked against the hash the catalogue pins; the Java
  runtime they run on comes once, with the first. Change a driver's class, add your own jars or URL
  templates, set the connection properties every data source starts with and the JVM's options, or
  add a driver of your own. Nothing Java ships inside the installer.
- **Browse the tree** — schemas, tables, views, routines, sequences, columns, indexes and keys.
- **SQL console** with history, `EXPLAIN`, a formatter (⇧⌥F) and results you can export — the page on
  screen or every row. Each console is a session of its own, and says so when it's inside a
  transaction. Results go below or beside the editor, and can be pinned to compare.
- **Search everything connected**: tables, views, columns and routines, without opening the tree.
- **Production asks before writing**: how many rows change and whether a WHERE is missing. On engines
  that allow it, you can run now and confirm afterwards.
- **Import a CSV** into a table, all in one transaction — or keep what goes in and list what didn't.
- **Edit rows in a grid**: changes stage locally and you see the exact statements before anything
  runs. Filter from a column or a cell, without writing SQL.
- **Read the DDL** of any object, and the **schema diagram** with its foreign keys.
- **Read-only connections** for the ones you must not touch by accident — refused before anything is
  sent on every SQL engine, and enforced by the server too on PostgreSQL — and an **SSH tunnel** when
  the database sits behind a bastion.
- **Microsoft Entra ID** sign-in for Azure SQL and Azure Database for PostgreSQL, through your Azure
  CLI session or a service principal.
- Passwords go to the **system keychain** — one typed inside a connection URL too — never into the
  app's database.

### Data files: SQL over a Parquet, a CSV or a JSON

At the foot of the explorer, **Data files** opens a Parquet, CSV/TSV or JSON/NDJSON file (`.gz` and
`.zst` too), or a folder of them as one table, and queries it with SQL without importing it into
any database.

- **Preview, schema and console**: every open file is a table, so you can join several. The same
  grid, chart and editor as the database console.
- **Profile** a file or a query's result — nulls, distinct values, minimum and maximum, mean and
  quartiles, most frequent values and a histogram per column — and **export** the result to CSV,
  Parquet or JSON.
- **It runs on DuckDB**: the one you have installed (1.2 or later) or, if you ask for it, one the
  app downloads and verifies against its SHA-256. Your files never leave the machine.
- **Read-only**, unless you turn on "Allow changes" for that session: one reading statement, with
  no other files, no network and no extensions.

## 📨 Messaging: look inside a broker

**Messaging** shows what travels between services when it isn't a request. It is the other half of
Databases: the «Data | Messaging» switch sits at the top of the explorer, and the command palette
opens it too.

- **Kafka, RabbitMQ, NATS (JetStream) and Azure Event Hubs**: topics, queues or streams, with how
  many messages each holds, how many are delivered but unacknowledged, and how many consumers
  there are.
- **Messages are read without taking them out**: key, headers, time and body, with the JSON laid
  out.
- **Dead letters in plain sight**: they are marked, rise to the top when they hold messages and can
  be filtered. Each RabbitMQ queue says where the messages it rejects go.
- **Consumers**: on RabbitMQ, who consumes each queue and from which connection; on NATS, what each
  consumer has yet to receive, what it holds unacknowledged and what was redelivered.
- **Consumer groups and lag on Kafka and Event Hubs**: each group with its state, its members and
  its total lag, and per topic and partition the committed offset, the latest one and who reads
  it. A group with lag and no members is marked «Nobody is reading»; one whose lag grew between
  two readings, «Growing». Read-only: no offsets are moved and no groups deleted.
- **Publish, resend and empty.** «Resend» publishes a copy of the message you are looking at — from
  a dead-letter queue it proposes the queue it came from — and leaves the original where it is.
  «Empty» asks first.
- **The password goes to the system keychain, and every connection starts closed to models.** On
  «Read», a chat can list channels and read messages; publishing or emptying takes «Read and
  publish» and your approval every time.

## 📐 Schemas you can write, draw and try out

A schema written as **DBML** is drawn while you type — and the drawing is not read-only.

<img src="docs/screenshots/dbml.png" alt="DBML schema diagram" width="880" />

- **Click to edit.** Rename a table, add a column, draw a relationship from the canvas or the
  inspector. Every gesture is applied as a **text edit**, so ⌘Z takes it back like a keystroke and
  your comments, blank lines and formatting survive untouched.
- **Try it with real rows.** The **Data** surface builds an ephemeral SQLite from the diagram, gives
  you a grid to fill it by hand — foreign keys become pickers over real parent rows — and a free SQL
  console with no production guards, because here `DELETE FROM users` is a thing you write every
  day. A drift bar tells you when the diagram has moved under the data.
- **Generate the SQL** for your engine, **import an existing schema**, and **compare** it with the file
  on disk, the last commit or a saved version — with the `ALTER` migration between the two, for
  PostgreSQL or MySQL.
- **A `.dbml` file in the repository is the same document.** Open it from the editor and the file on
  disk stays the medium: the diagram writes it, the editor writes it, neither reloads over unsaved
  work, and a detached diagram window hears the save the editor just made.

Alongside it, the full **draw.io** editor is embedded in the app — every shape library, offline —
for the flowcharts, C4 and sequence diagrams that aren't a database. Export to PNG, SVG or PDF.

## 🏛️ Architecture: the system as a document

The **Architecture** app holds a system's architecture as a document: one you draw, or generate from
what already exists, and then review, simulate and question.

- **Draw it or generate it.** Drag components onto a canvas — generic ones and Azure's, AWS's and
  Google Cloud's, with zones to group them — or let the AI propose them from sources: repositories
  (Compose, Kubernetes, Terraform, OpenAPI, ADRs, never the `.env`), documents, a brief, or a
  read-only cloud account where nothing runs until you authorise the commands.
- **Review** applies rules on every change — single points of failure, exposed data, plain HTTP —
  and says how to fix each one.
- **Simulate** raises the traffic and switches components off to see what queues or fails. Figures
  that don't come from a source are marked as estimated.
- **Ask** talks with a model that reads the whole document.
- **Decisions and risks live with the drawing.** A decision record has its context, the options
  scored against weighted criteria, the one chosen and when to revisit it; risks are measured by
  impact and probability.
- **Export** to SVG, PNG, PDF or `.arch.json`, or save the document into a repository so it travels
  with its code.

## 🔁 Flows: automations as a graph

A **flow** is a graph: a trigger starts it and each node hands its items to the next. The nodes
reuse the workspace's API client and database connections, and the AI ones run on your
subscriptions or on a local model.

- **Triggers**: a schedule, a webhook, a watched folder, a repository event, or by hand. An active
  flow starts by itself while CodeFlow is open or in the tray, and a run that needs your approval
  can be answered from your phone.
- **Nodes in nine families**: triggers, AI, code, network, data, logic, transform, files and
  CodeFlow itself.
- **Run it and watch it.** Each node is marked as it finishes and the wires say how many items went
  through. A node opens in three columns — what came in, what you tell it, what came out — with real
  data from the last run, and «Test step» runs just that node.
- **Every execution is kept with its data**, the last 100 per flow, with a waterfall of how long
  each node took.
- **Describe it and a model writes it.** The proposal is drawn over the canvas, marked new, changed
  or removed, for you to accept or discard.
- **Shared without secrets.** A flow travels as a JSON file with its credentials by name. One that
  arrives from outside shows what it would run, and can't be switched on until you trust it.

## 🖥️ The machines your code runs on

An SSH client that knows it lives next to your repositories, in the same workspace as them.

- **Terminal sessions over SSH**, with your keys or a password, and **hosts imported from your
  existing `~/.ssh/config`** rather than typed in again. A host you haven't met asks you to check its
  fingerprint before it's trusted, a new ed25519 key is one click, and shells keep running when you
  switch workspace.
- **Files both ways over SFTP, FTP/FTPS and SMB**, so getting a log off a server isn't a context
  switch — you choose when a file already exists, and every transfer can be cancelled. On macOS a
  saved password signs in the file browser and the tunnels too.
- **Port forwarding** for the database, the debugger or the staging app behind a bastion.
- **Remote desktops**: VNC right in a tab beside the terminal, over the same SSH tunnel, or in your
  own viewer — and RDP, handed to your system's Remote Desktop client.
- **Cloud storage in the same tree**: Azure **Blob**, **Queue**, **Table** and **File shares**, and
  **Amazon S3** — browse buckets and containers, upload, download and delete, with the account key in
  the system keychain and never in the connection you saved.

## 📦 Containers: the engines on this machine

The **Containers** app works with Docker, Podman, Kubernetes and Azure on this machine. It is the
same in every workspace, because an engine runs on the computer and not in a project.

- **Containers, images, volumes, networks and Compose projects**, with each container's log,
  terminal and inspection. A container's detail says what weakens its isolation and how to fix it.
- **Environments per branch.** Run several branches of the same system at once, each with its own
  checkout, containers, network, volumes and ports, from a devcontainer or a Compose file.
- **A service catalogue.** One click starts PostgreSQL, MySQL, SQL Server, MongoDB, Valkey,
  Keycloak, Mailpit, MinIO, Azurite, RabbitMQ, Redpanda, WireMock, Qdrant, Jaeger or Grafana LGTM.
  The databases show up as connections in Databases, passwords are generated into the Llavero, and
  ports are published on this machine only.
- **Sandboxes for agents.** An agent's work runs in an isolated container with its own worktree, a
  non-root user, a read-only root and the network you choose, and keeps its evidence: commands,
  tests, the final diff, the policy report and the image scan.
- **Security policies per workspace**: forbid privileged containers and the engine's socket,
  require a non-root user and limits, block images with critical vulnerabilities. Image scans are
  kept, and two of them can be compared.
- **Kubernetes and Helm**: local clusters with kind, k3d or minikube, Azure AKS clusters through
  the Azure CLI, and Helm releases with their history, values and rollback.

## 🔭 Investigate: a service's telemetry

From a container, a Kubernetes workload or the command palette, **Investigate** shows a service's
metrics, logs and traces over a stretch of time, from 15 minutes to 7 days. It reads from the
sources you save in the workspace — Prometheus (or anything that speaks its API), Loki, Tempo and
Jaeger — and it is not a dashboard: it keeps no panels and no alerts.

- **Metrics**: requests per second, the share that failed and the duration of the slow ones (p95).
  Each chart shows the PromQL it was asked with, which you can rewrite in place, and the same
  values can be read as a table.
- **Logs**: the service's lines, newest first, with their severity. Search for a text, keep one
  severity or write the LogQL.
- **Traces**: slowest first, failed ones marked. Choosing one shows its waterfall, each span under
  the one that called it.
- **«Create runbook»** leaves a note with what was seen and three sections to fill in, which you
  can relate to the incident's story, ticket or pull request.
- **Each source keeps its token in the system keychain and starts closed to models.** Open it and
  a chat can only read.

## 📓 Notes, next to the code they explain

Markdown notebooks for the writing *around* the work — the decision, the runbook, the postmortem —
with templates for the documents you write more than once and an AI panel that drafts and rewrites
without leaving the page. **Per workspace**, so a client's notes don't turn up in another client's
window. Deleted notes wait in a trash you can restore from, renaming one offers to update every
`[[link]]` to it, and a note or a whole notebook exports to HTML or PDF — while `.md` files import the
other way.

### Meetings, recorded into the note

A meeting can be recorded straight into a note: the transcript with who said what, and an AI that
writes the summary or the minutes.

- **«Meeting now»** creates the note, opens it and starts recording in one step, for a call or in
  person. The app can also suggest taking notes when Teams, Zoom or a browser call starts using the
  microphone.
- **Set up in three steps**: the first time, «Prepare meetings» asks for the permissions,
  downloads only the essential model and lets you test the audio; when done, it records. «Before
  recording» shows again whenever the microphone or the output changes.
- **The microphone and the output change without stopping the recording**: the meeting's bar lists
  both. The output can follow the system's or stay pinned to a headset.
- **Transcribed on this computer**, with Whisper or Parakeet, unless you choose a cloud service.
  Notebooks marked local-only are always transcribed here.
- **Speakers are told apart** as Person 1, Person 2…, and the voices you saved are recognised.
- **«Prepare a meeting»** asks what it is about and builds a note with the goal, your questions and
  the decisions you need, filled in from your earlier notes and meetings on that topic, each line
  with a link to the note it came from.
- **Meetings that follow one another are related.** A note shows which meeting it continues, what
  has been settled since and what is still open.
- **The audio stays on this computer.** Backups carry the text.
- **Meetings file themselves** under «Meetings › month › day», leaving your other notebooks alone.
- **Share a note with a teammate**: a `.cfnote` file with the text and its meetings' transcripts, no
  audio and no relations, that they import into their own CodeFlow.

## 🔑 Llavero, a password manager in the app

The credentials the work needs, in the window the work happens in — not in a text file on the
desktop.

- **One master password**, stretched with Argon2id and unwrapping a key that seals every item with
  AES-256-GCM. Change the password and 32 bytes get re-wrapped: it cannot half-succeed and leave the
  rest re-encrypted.
- **No stored verifier.** A wrong password fails to unwrap the key, and that *is* the check — there
  is nothing on disk that says what the right answer looks like.
- **Locks itself** after a while, and checks on use rather than only on a timer — a sleeping laptop
  runs no timers, so it wakes up locked.
- Items, folders, attachments and an audit trail of what was opened and when.
- **Yours to take away**: export it as an encrypted `.cfkeyring`, attachments included, or as the
  JSON or CSV that Bitwarden and most password managers import. Bitwarden and 1Password exports
  import the other way.

## 🧰 Tools: a developer toolbox, all local

The small jobs of a working day — decode a token, format a payload, generate an ID — done inside the
app. Everything runs locally and nothing leaves the machine.

- **A landing page that points the way**: paste any piece of data and it tells you which tool to
  open it in; below it, every tool is a card under its category — encode and decode, JWT, format
  and convert, text, generators, time, network and web, numbers, certificates and crypto.
- **Each tool says what it is for**: a header with its description, an example to load so you can
  try it with no data at hand, panes with a line saying what goes there and, where it helps you
  choose, a collapsible guide.
- **Results with context**: size, time taken, copy one row or all of them, and a note when an
  algorithm is no good for security.
- **Paste and detect.** A button reads the clipboard, recognises what is there — a JWT, JSON, a
  timestamp, a cron expression, Base64, a UUID, a URL, a certificate, a hash — and opens the tool
  that fits with the content already loaded.
- **Send one tool's output to another**: a decoded Base64 straight into the JSON formatter.
- **Favourites and the tools you opened last** sit at the top of the list, and the search is walked
  with the arrow keys.

## 📱 Your phone, when you're not at the machine

Turn on the remote-control server in Settings, point your phone's camera at the QR code it shows —
or type the six digits — and the app has a second screen: no app store, no account, nothing
published to the internet.

- **What is waiting for you, first**: a summary of everything that needs an answer — a team's plan,
  a task that needs your yes, an agent's question, a chain's gate, a flow's approval, a service that
  fell over — and a count on the tab that adds it all up.
- **Your teams, start to finish**: give a team a task, chat with it, read the diff of what it asks
  you to approve, approve or reject each decision, answer its agents' questions, retry or skip a
  task, pause or stop the run.
- **Your notes**: search them, read them rendered, write one and edit it — without overwriting what
  changed on the desktop.
- **Your containers**: which are up, the last lines of their log, and start, stop or restart each
  one.
- **Watch what's running**: agent tasks and chains, live, and how much of each AI plan is left and
  when it resets.
- **Review a pull request**, read the repository, and keep chatting to the assistant.
- **More than watching**: pipelines (runs, jobs, re-run and cancel), services (start, stop,
  restart), stashes (apply and pop) and your notifications.
- **A terminal on your machine**, if you allow it — its own switch, off unless you turn it on.
- **Encrypted by default**: the phone talks to your machine over HTTPS, with a certificate made on
  that machine. The first time, the phone warns about it — compare the fingerprint it shows with the
  one on the desktop, once. Phones paired before are moved over on their own.
- **A flaky connection can't double an action**: every change the phone sends carries a key, so a
  retry after a timeout gets the first answer instead of doing it again.
- **Each device with its own access**: full or read-only — for the tablet that only shows how things
  are going, or the phone you lend — and revocable one by one from the desktop.
- **A record of what they did**: every commit, push, approval or refused attempt from a device is
  logged on the desktop, and stays after the app closes.
- **Administering the feature only happens at the machine**: a paired phone can't open a pairing
  window, move the port, change its own access or revoke the device beside it.

## 🛟 Backups you can actually restore

- **Encrypted with a passphrase you choose**, and everything in one file: settings, connections,
  collections, notes, diagrams, reviews, agent work and — if you want them — your credentials.
- **On a schedule and on exit**, keeping the number of copies you ask for.
- **Where you say**: a folder, **Google Drive** or **OneDrive**.
- **Your repositories and your backups are never deleted by the app** — not by a reset, not by the
  uninstaller. They live in your own folder and stay there.

## 🔒 Security and privacy

- **Secret scanning before every commit** — catches API keys, tokens and private keys, and stops you
  in time. Deterministic rules, nothing sent anywhere.
- Your **tokens and passwords live in the system keychain**, never in plain text — Git hosting
  tokens, the passwords of databases, brokers and telemetry sources, and every API credential: auth
  fields, secret variables, certificate passphrases and OAuth tokens. The API client's cookie jar
  is sealed at rest with a key kept there, and its history is stored without the credentials a
  request carried.
- **A strict Content-Security-Policy** on the app's own windows: a script smuggled into a page has
  nowhere to run.
- **Per-user data.** The database, settings and vault live in your own account's application data,
  where another account on the same machine cannot read them.
- **Two ways to stay fully offline**: Cline over Ollama for the conversational work, and the bundled
  engine for autocomplete. Your code never leaves the machine.
- It's a desktop app: no cloud account, no telemetry. The only server is the one you switch on
  yourself for your phone, on your own network, and switch off again.

## 🎨 Make it yours

- **Light, dark or system** themes, with an accent color of your choosing.
- Interface in **English and Spanish**.
- **A guided tour on first launch** that walks the app screen by screen — and that you can leave and
  pick up again, because each step remembers where it was.
- **The app rail is yours to order**: hold an icon and move it, so the workspaces you live in are the
  ones under your thumb.
- **A command palette** (⇧⌘P) and **rebindable shortcuts** for everything you do twice.
- **Prompt templates** for commit, analysis, review, PR description and conflicts — and for writing
  stories, verifying them and generating documentation, so the backlog comes out in your team's house
  style.
- The **PR review** ones are six, one per part of the engine: the lenses, each level's depth, the
  parallel reviewer, the cross-file pass and the closing summary. The numbers are not typed into them
  — they arrive from the Engine tab through `{{MIN_CONFIANZA}}`-style placeholders, so rewriting the
  wording can never put the instruction and the filter that enforces it out of step.
- Per workspace: **review context**, **instructions (.md)** and **Skills** — searched on skills.sh, generated with AI (cloud or local) from a repository, documents, web pages or text, and imported or downloaded as `.skill`.
- **A full history** of what the AI has done — failures included, so tomorrow you know what happened.

## ⚙️ Getting started

**1. Open your repository**
Hit **+** in the sidebar and pick a folder with a Git repository. Repeat for as many as you like and
group them into workspaces.

**2. Choose your AI assistant**
**Settings › AI Assistant › Providers** shows the six engines with their status (*Available* / *Not
found*). Expand the one you want, check its binary and pick a model. Mark it as **default** and
you're done.

**3. Turn on autocomplete (optional)**
**Settings › Editor** downloads a completion model once and the editor starts suggesting. The engine
is already installed — there is nothing else to set up, and nothing leaves your machine.

**4. Tune it per task (optional)**
Under **Model per task**, give each action a different engine. Everything starts on "inherit", so you
only touch what you want to change.

**5. Connect your platform (optional)**
Under **Settings › Git Hosting**, connect **GitHub**, **GitLab**, **Bitbucket** (an Atlassian API
token, or a workspace or repository access token) or **Azure DevOps** to see and
review pull requests and watch their pipelines — and, on Azure DevOps, to read wikis. **Jira** and
**monday.com** connect on the same screen — they host no code, so they appear for your backlog and
not for pull requests. Tokens are stored in your operating system's keychain, never in the app's own
database.

> 💡 Want to try it without an account? Install [Ollama](https://ollama.com), run
> `ollama pull qwen2.5-coder`, then `npm install -g cline` and `cline auth ollama`. Select **Cline**
> in Settings with the model `ollama/qwen2.5-coder`. No accounts, no keys.

## 💾 Download

Available for **Windows** and **macOS**. Grab the latest build from **[Releases](../../releases)**,
run the installer and open it — the first launch takes one extra step, [see below](#first-launch-of-an-unsigned-build).
The app **updates itself** when a new version lands.

Closing the window can hide it in the tray, so your terminals, services and AI tasks stay alive — or
quit it for real; you choose in Settings, and it can open when you log in too. Something wrong?
**Settings › About and diagnostics** copies the version and system details for a bug report.

### First launch of an unsigned build

CodeFlow's builds are not signed with a paid Apple or Microsoft certificate, so each system asks
once:

- **macOS** won't open it the first time. Go to **System Settings › Privacy & Security**, click
  **Open Anyway** next to the message about CodeFlow and confirm — or run
  `xattr -dr com.apple.quarantine /Applications/CodeFlow.app` once.
- **Windows** SmartScreen says *Windows protected your PC*. Click **More info › Run anyway**.

Updates stay verified without a paid certificate: the built-in updater installs a package only after
checking its update signature against the public key built into the app. And because it downloads
outside the browser, macOS doesn't ask again.

## 🌐 Languages

English and Spanish, switchable at any time from **Settings › General**.

## 📜 License

CodeFlow is **source-available, not open source** — see [`LICENSE`](LICENSE).

- **Use it, free.** Download it from [Releases](../../releases) and use it for anything, personal or
  at work, on as many machines as you like. Whatever you build with it is yours: the licence claims
  nothing over your code, your data or your output.
- **Read the source, and send pull requests** — see [CONTRIBUTING.md](CONTRIBUTING.md).
- **What you may not do:** redistribute it, modify it, fork it into your own product, sell it, offer
  it as a hosted service, or use its code to train a model.

CodeFlow also ships code it did not write — Rust crates, npm packages, C libraries compiled into the
app, and a handful of runtimes bundled into the installers, each under its own licence.
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) lists them with their licences and carries the
notices some of those licences require, including where to obtain the source of the MPL-2.0
components. The database drivers and the Java runtime the app downloads when a connection needs
them are not shipped, and stay under their vendors' terms. The file is generated — `pnpm notices`
rebuilds it, `pnpm notices:check` fails when it has gone stale.

Copyright © 2026 Sebastián Rodríguez Zapata. All rights reserved.

---

<div align="center">
<sub>Built for anyone who wants to follow a change end to end without switching apps. 💜</sub>
</div>
