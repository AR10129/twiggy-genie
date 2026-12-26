import { baseName, offersFrom } from "@/agent/options";
import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { searchRestaurants } from "@/commerce/catalogue";
import { currentMoment } from "@/commerce/moment";

const COUNT = 6;

/** Up to six different dishes that suit the hour and the weather, and that this user can eat and afford. */
export const GET = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    const moment = await currentMoment(user.city);
    const { restaurants } = await searchRestaurants(user, { query: moment.query, max_price: user.budget ?? undefined, limit: 20 });
    const dishes = [...new Set(offersFrom(restaurants).map((offer) => baseName(offer.name)))];
    return Response.json({ text: moment.english, dishes: dishes.slice(0, COUNT) });
  });
