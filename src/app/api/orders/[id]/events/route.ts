import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { trackOrder } from "@/commerce/orders";

export const maxDuration = 60;
const STREAM_MS = 50_000; // end before the platform cuts us off; EventSource reconnects by itself
const POLL_MS = 2_000;

/** Pushes the order to the browser whenever its status or remaining time changes. */
export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => {
    const user = await requireUser(request);
    const { id } = await params;
    await trackOrder(user, id); // 404 before the stream starts
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const until = Date.now() + STREAM_MS;
        let last = "";
        try {
          while (Date.now() < until && !request.signal.aborted) {
            const order = await trackOrder(user, id);
            const state = `${order.status}:${order.minutes_left}`;
            if (state !== last) controller.enqueue(encoder.encode(`data: ${JSON.stringify(order)}\n\n`));
            last = state;
            if (order.status === "DELIVERED" || order.status === "CANCELLED") break;
            await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          }
          controller.close();
        } catch {
          // The browser went away mid-write. Nothing to clean up.
        }
      },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
  });
