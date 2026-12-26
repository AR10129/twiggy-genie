import { consumeStream, createUIMessageStreamResponse, generateId, toUIMessageStream } from "ai";
import { z } from "zod";
import { BACKUP } from "@/agent/backup/name";
import { RULES } from "@/agent/code-first";
import { runGenie, type GenieMessage } from "@/agent/genie";
import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { withinRateLimit } from "@/auth/users";
import { getDb } from "@/db";
import { TwiggyError } from "@/commerce/types";

export const maxDuration = 60;
const HISTORY = 20;

async function loadChat(userId: string): Promise<GenieMessage[]> {
  const db = await getDb();
  const [row] = await db.query<{ messages: GenieMessage[] }>("SELECT messages FROM chats WHERE user_id = $1", [userId]);
  return row?.messages ?? [];
}

async function saveChat(userId: string, messages: GenieMessage[]): Promise<void> {
  const db = await getDb();
  await db.query(
    "INSERT INTO chats (user_id, messages) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET messages = EXCLUDED.messages",
    [userId, JSON.stringify(messages)],
  );
}

/** Keeps recent turns, always starting at a user message. */
function recent(messages: GenieMessage[]): GenieMessage[] {
  const tail = messages.slice(-HISTORY);
  return tail.slice(Math.max(0, tail.findIndex((message) => message.role === "user")));
}

export const GET = (request: Request) => route(async () => Response.json({ messages: await loadChat((await requireUser(request)).id) }));

export const DELETE = (request: Request) =>
  route(async () => {
    await saveChat((await requireUser(request)).id, []);
    return Response.json({ ok: true });
  });

/** The browser sends only its new text. History comes from the database, so tool results cannot be forged. */
export const POST = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    const { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(await request.json());
    if (!(await withinRateLimit(`chat:${user.id}`, 20))) throw new TwiggyError("RATE_LIMITED", "You're going fast! Try again in a minute.");

    const started = Date.now();
    const history: GenieMessage[] = [...(await loadChat(user.id)), { id: generateId(), role: "user", parts: [{ type: "text", text }] }];
    const used: string[] = [];
    const result = await runGenie(user, recent(history), (id) => used.push(id));

    return createUIMessageStreamResponse({
      stream: toUIMessageStream<any, GenieMessage>({
        stream: result.stream,
        originalMessages: history,
        generateMessageId: generateId,
        sendReasoning: false,
        messageMetadata: ({ part }) =>
          part.type === "finish"
            ? { inputTokens: part.totalUsage.inputTokens, outputTokens: part.totalUsage.outputTokens, latencyMs: Date.now() - started, models: [...new Set(used)], aiCalls: used.filter((id) => id !== RULES && id !== BACKUP).length }
            : undefined,
        onError: (error) => {
          console.error("Genie failed", error);
          return "Genie hit a problem. Please try again in a moment.";
        },
        onEnd: ({ messages }) => saveChat(user.id, messages),
      }),
      consumeSseStream: consumeStream, // finish and save the turn even if the tab closes
    });
  });
