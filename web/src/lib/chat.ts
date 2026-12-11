// The same edit through OpenUI's own editMode on a chat model, via the dev server's /api/chat.
import { editModeMessages } from "./prompt";

export interface ChatReply {
  ok: boolean;
  model: string;
  text: string;
  secs: number;
  cost: number;
  error?: string;
}

export async function chatEdit(model: string, source: string, target: string, change: string, signal?: AbortSignal): Promise<ChatReply> {
  const r = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages: editModeMessages(source, target, change) }),
    signal,
  });
  return r.json();
}
