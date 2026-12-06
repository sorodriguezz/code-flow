import type { ChatAttachment } from "./tauri/chatCommands";

/**
 * The files of a question that can go out again with «Regenerar»: the ones that still name their
 * staged copy by id, which is what `chat_send` resolves. A chip that only names a file — a question
 * stored before ids were kept — has nothing to resend, and is left out rather than sent broken.
 */
export function resendableFiles(files: readonly { name: string }[] | undefined): ChatAttachment[] {
  return (files ?? []).filter((file): file is ChatAttachment => "id" in file && typeof file.id === "string" && file.id !== "");
}
