import { baseName } from "@/agent/options";

const photoOf = (dish: string) => `/dishes/${baseName(dish).toLowerCase().replaceAll(" ", "-")}.webp`;

/** A real photo of the kind of dish. The name is always written next to it, so screen readers skip the photo. */
export const DishPhoto = ({ dish, className }: { dish: string; className?: string }) =>
  <img className={`photo ${className ?? ""}`} src={photoOf(dish)} alt="" width={720} height={540} loading="lazy" />;
