import { DefaultChatTransport, readUIMessageStream, type DynamicToolUIPart } from "ai";
import type { GenieMessage, GenieMetadata } from "@/agent/genie";
import type { Intent, Run } from "./checks";

export type Turn = Run["turns"][number] & { meta: GenieMetadata };

/** A fresh user chatting with a running app over HTTP. */
export async function openSession(base: string, profile: Intent["profile"], rpm?: number) {
  async function json(path: string, init: RequestInit = {}) {
    const response = await fetch(base + path, init);
    const body = await response.json();
    if (!response.ok) throw new Error(`${path}: ${body.message}`);
    return body;
  }

  const { token } = await json("/api/eval/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
  const headers = { Authorization: `Bearer ${token}` };
  const transport = new DefaultChatTransport<GenieMessage>({
    api: `${base}/api/chat`, headers,
    prepareSendMessagesRequest: ({ messages }) => ({ body: { text: messages.at(-1)!.parts.map((p) => (p.type === "text" ? p.text : "")).join("") } }),
  });

  return {
    cart: async (): Promise<Run["cart"]> => (await json("/api/cart", { headers })).cart,
    async say(text: string): Promise<Turn> {
      const stream = await transport.sendMessages({
        trigger: "submit-message", chatId: "eval", messageId: undefined, abortSignal: AbortSignal.timeout(90_000),
        messages: [{ id: "1", role: "user", parts: [{ type: "text", text }] }],
      });
      let message: GenieMessage | undefined;
      for await (const update of readUIMessageStream<GenieMessage>({ stream, terminateOnError: true })) message = update;
      const parts = message?.parts ?? [];
      const tools = parts.filter((p): p is DynamicToolUIPart => p.type === "dynamic-tool")
        .map((t) => ({ name: t.toolName, input: t.input, output: (t.state === "output-available" ? t.output : { ok: false }) as Record<string, any> }));
      // One model call per tool call plus the final answer. The wait is not counted in latency.
      if (rpm) await new Promise((resolve) => setTimeout(resolve, ((tools.length + 1) * 60_000) / rpm));
      return { reply: parts.map((p) => (p.type === "text" ? p.text : "")).join(" ").trim(), tools, meta: message?.metadata ?? {} };
    },
  };
}
