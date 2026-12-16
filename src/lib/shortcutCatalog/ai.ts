import { defineShortcuts } from "../shortcutTypes";

/**
 * The ai area's commands: the Chat app and the assistant's chats, Agents, the keyring and Codi. See
 * `lib/shortcuts.ts` for the core ones (`chat.focusComposer`, `assistant.*`, `vault.lock`,
 * `codi.open`, `dictation.toggle`) and `lib/shortcutTypes.ts` for what each field means.
 *
 * Scopes. `chat` is the Chat app's view scope, and the assistant panel declares it on its root
 * (`AiPanel`), so the same keys work in both. Each surface's handlers check that the key is theirs
 * (`components/chat/chatKeys`), since the panel and the Chat app can be on screen together.
 * `chat.composer` is declared on the composers' text boxes; `agents.approval` on a card that waits
 * for a yes or a no. The `informational` ones are keys a component owns (a composer's Enter, a
 * card's digits, a call's Space), listed in the scope of the screen they work on. `codi` is the Codi window's: no screen of the main window declares it, and the
 * Codi window listens for its own keys (`CodiWindow`).
 */
export const AI_SHORTCUTS = defineShortcuts([
  // ── Chat ──────────────────────────────────────────────────────────────────────────────────
  {
    // The composer's own Enter, listed so it can be found. Whether Enter or ⌘Enter sends is the
    // setting in Ajustes › IA (`chatSendWithModEnter`), not a binding.
    id: "chat.sendKeys",
    group: "chat",
    scope: "chat",
    label: { es: "Enviar / salto de línea", en: "Send / new line" },
    defaultChord: ["Enter", "Shift+Enter"],
    informational: true,
  },
  {
    id: "chat.newConversation",
    group: "chat",
    scope: "chat",
    label: { es: "Nueva conversación", en: "New conversation" },
    defaultChord: "Mod+N",
  },
  {
    id: "chat.changeModel",
    group: "chat",
    scope: "chat",
    label: { es: "Cambiar de modelo", en: "Change model" },
    defaultChord: "Mod+/",
  },
  {
    id: "chat.regenerate",
    group: "chat",
    scope: "chat",
    label: { es: "Volver a generar la última respuesta", en: "Regenerate the last answer" },
    defaultChord: "Mod+R",
  },
  {
    id: "chat.copyLastAnswer",
    group: "chat",
    scope: "chat",
    label: { es: "Copiar la última respuesta", en: "Copy the last answer" },
    defaultChord: "Mod+Shift+C",
  },
  {
    id: "chat.attach",
    group: "chat",
    scope: "chat",
    label: { es: "Adjuntar archivo", en: "Attach a file" },
    defaultChord: "Mod+U",
  },
  {
    id: "chat.searchConversations",
    group: "chat",
    scope: "chat",
    label: { es: "Buscar conversaciones", en: "Search conversations" },
    defaultChord: "Mod+P",
  },
  {
    id: "chat.find",
    group: "chat",
    scope: "chat",
    label: { es: "Buscar en el chat", en: "Find in the chat" },
    defaultChord: "Mod+F",
  },
  {
    // ⇧Tab as in Claude Code; ⌘⌥⇧P (`assistant.planMode`) still works from anywhere. Only in the
    // text box, which declares `chat.composer`, and only where the chat has a plan mode.
    id: "chat.planModeComposer",
    group: "chat",
    scope: "chat.composer",
    label: { es: "Cambiar de modo: Editar, Plan, Guía (en el cuadro de texto)", en: "Switch mode: Edit, Plan, Guide (in the text box)" },
    defaultChord: "Shift+Tab",
    allowInText: true,
  },
  {
    id: "chat.rename",
    group: "chat",
    scope: "chat",
    label: { es: "Renombrar la conversación", en: "Rename the conversation" },
    defaultChord: "F2",
  },
  {
    id: "chat.export",
    group: "chat",
    scope: "chat",
    label: { es: "Exportar la conversación", en: "Export the conversation" },
    defaultChord: "Mod+Shift+S",
  },
  {
    // From anywhere in the chat but a text field: the composers stop on Escape themselves, after
    // their own menus have had it.
    id: "chat.stop",
    group: "chat",
    scope: "chat",
    label: { es: "Detener la respuesta", en: "Stop the answer" },
    defaultChord: "Escape",
  },
  {
    // `QuestionCard`'s own keys: a digit picks an option of the question the focus is in.
    id: "chat.questionOption",
    group: "chat",
    scope: "chat",
    label: { es: "Elegir una opción de la pregunta (1–9)", en: "Pick an option of the question (1–9)" },
    defaultChord: "1",
    informational: true,
  },

  // ── Agents ────────────────────────────────────────────────────────────────────────────────
  {
    id: "agents.approve",
    group: "agents",
    scope: "agents.approval",
    label: { es: "Aprobar", en: "Approve" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "agents.reject",
    group: "agents",
    scope: "agents.approval",
    label: { es: "Rechazar", en: "Reject" },
    defaultChord: "Mod+Backspace",
  },
  {
    id: "agents.inbox",
    group: "agents",
    scope: "agents",
    label: { es: "Bandeja de lo que espera tu respuesta", en: "What waits on your answer" },
    defaultChord: "Mod+Shift+I",
  },
  {
    // From the task's own box, like the chat composers: Escape elsewhere closes what is open.
    id: "agents.stop",
    group: "agents",
    scope: "agents",
    label: { es: "Detener la tarea", en: "Stop the task" },
    defaultChord: "Escape",
  },
  {
    id: "agents.nextSection",
    group: "agents",
    scope: "agents",
    label: { es: "Sección siguiente", en: "Next section" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "agents.prevSection",
    group: "agents",
    scope: "agents",
    label: { es: "Sección anterior", en: "Previous section" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },
  {
    // A task on the board and in the workshop, an agent in Agentes, a team in Equipos.
    id: "agents.new",
    group: "agents",
    scope: "agents",
    label: { es: "Nuevo (tarea, agente o equipo)", en: "New (task, agent or team)" },
    defaultChord: "Mod+N",
  },
  {
    id: "agents.pullTickets",
    group: "agents",
    scope: "agents",
    label: { es: "Traer tickets", en: "Fetch tickets" },
    defaultChord: "Mod+R",
  },
  {
    // `CallRoom`'s own keys, while a call is on screen.
    id: "agents.callInterrupt",
    group: "agents",
    scope: "agents",
    label: { es: "Llamada: cortar a quien habla", en: "Call: stop whoever is speaking" },
    defaultChord: "Space",
    informational: true,
  },
  {
    id: "agents.callMute",
    group: "agents",
    scope: "agents",
    label: { es: "Llamada: silenciar el micrófono", en: "Call: mute the microphone" },
    defaultChord: "M",
    informational: true,
  },

  // ── Keyring ───────────────────────────────────────────────────────────────────────────────
  {
    // Only with no text selected: a selection is copied as text, as anywhere.
    id: "vault.copyPassword",
    group: "vault",
    scope: "vault",
    label: { es: "Copiar la contraseña", en: "Copy the password" },
    defaultChord: "Mod+C",
  },
  {
    id: "vault.copyTotp",
    group: "vault",
    scope: "vault",
    label: { es: "Copiar el código TOTP", en: "Copy the TOTP code" },
    defaultChord: "Mod+Alt+C",
  },
  {
    id: "vault.find",
    group: "vault",
    scope: "vault",
    label: { es: "Buscar en la bóveda", en: "Search the keyring" },
    defaultChord: "Mod+F",
  },
  {
    id: "vault.new",
    group: "vault",
    scope: "vault",
    label: { es: "Nueva entrada", en: "New entry" },
    defaultChord: "Mod+N",
  },
  {
    id: "vault.edit",
    group: "vault",
    scope: "vault",
    label: { es: "Editar la entrada", en: "Edit the entry" },
    defaultChord: "Mod+E",
  },
  {
    id: "vault.save",
    group: "vault",
    scope: "vault",
    label: { es: "Guardar la entrada", en: "Save the entry" },
    defaultChord: "Mod+S",
  },
  {
    id: "vault.generate",
    group: "vault",
    scope: "vault",
    label: { es: "Generar contraseña", en: "Generate a password" },
    defaultChord: "Mod+G",
  },
  {
    // Held, not pressed: `VaultItemDetail` shows the masked values while ⌥ (Alt) is down.
    id: "vault.peek",
    group: "vault",
    scope: "vault",
    label: { es: "Ver los secretos mientras mantienes", en: "Show the secrets while held" },
    defaultChord: "Alt",
    informational: true,
  },

  // ── Codi ──────────────────────────────────────────────────────────────────────────────────
  {
    id: "codi.mic",
    group: "codi",
    scope: "codi",
    label: { es: "Micrófono de Codi", en: "Codi's microphone" },
    defaultChord: "Mod+Shift+Space",
  },
  {
    id: "codi.typeOrder",
    group: "codi",
    scope: "codi",
    label: { es: "Escribir una orden a Codi", en: "Type an order to Codi" },
    defaultChord: "Mod+L",
  },
  {
    // `CodiWindow`'s push-to-talk, in «mantén para hablar» mode.
    id: "codi.pushToTalk",
    group: "codi",
    scope: "codi",
    label: { es: "Mantén para hablar", en: "Hold to talk" },
    defaultChord: "Space",
    informational: true,
  },
]);
