export const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

export interface OrderTiming {
  placed_at: Date;
  cancelled_at: Date | null;
  prep_minutes: number;
  travel_minutes: number;
}

/** How many simulated minutes pass per real minute. At 10x a 40-minute order takes 4 minutes. */
const speed = () => Math.max(1, Number(process.env.SIM_SPEED) || 10);

/**
 * The simulator is a pure function of time. Nothing runs in the background, so an
 * order progresses correctly even while a free-tier server is asleep.
 */
export function timeline(order: OrderTiming): { status: (typeof STATUSES)[number]; at: Date }[] {
  const minutes = [0, 1, 2, order.prep_minutes, order.prep_minutes + order.travel_minutes];
  return STATUSES.map((status, i) => ({
    status,
    at: new Date(order.placed_at.getTime() + (minutes[i]! * 60_000) / speed()),
  }));
}

/** The steps an order has really been through. Future ones are left out: an AI once read a planned DELIVERED as done. */
export function history(order: OrderTiming, now = new Date()): { status: OrderStatus; at: Date }[] {
  const until = order.cancelled_at ?? now;
  const reached: { status: OrderStatus; at: Date }[] = timeline(order).filter((step) => step.at <= until);
  return order.cancelled_at ? [...reached, { status: "CANCELLED", at: order.cancelled_at }] : reached;
}

export function statusAt(order: OrderTiming, now = new Date()): OrderStatus {
  if (order.cancelled_at) return "CANCELLED";
  let current: OrderStatus = "PLACED";
  for (const step of timeline(order)) if (step.at <= now) current = step.status;
  return current;
}

/** Simulated minutes left until delivery. */
export function minutesLeft(order: OrderTiming, now = new Date()): number {
  const elapsed = ((now.getTime() - order.placed_at.getTime()) / 60_000) * speed();
  return Math.max(0, Math.ceil(order.prep_minutes + order.travel_minutes - elapsed));
}

/** Once the rider has the food it is too late to cancel. */
export const canCancel = (status: OrderStatus) => ["PLACED", "ACCEPTED", "PREPARING"].includes(status);
