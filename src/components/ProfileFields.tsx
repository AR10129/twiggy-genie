import type { Profile } from "./api";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const DIETS = [["veg", "Vegetarian"], ["jain", "Jain"], ["eggetarian", "Eggetarian"], ["nonveg", "Non-vegetarian"]] as const;
const ALLERGENS = [["peanut", "Peanut"], ["tree_nut", "Tree nuts"], ["dairy", "Dairy"], ["gluten", "Gluten"], ["soy", "Soy"], ["egg", "Egg"], ["shellfish", "Shellfish"], ["fish", "Fish"]] as const;

/** Reads diet and allergies back out of a submitted form. */
export function readEating(form: HTMLFormElement) {
  const data = new FormData(form);
  const other = String(data.get("other") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return { diet: String(data.get("diet")), allergens: [...data.getAll("allergens").map(String), ...other] };
}

/** Reads all the shared fields. */
export function readProfile(form: HTMLFormElement) {
  const data = new FormData(form);
  return {
    ...readEating(form), address: String(data.get("address")), city: String(data.get("city")),
    budget: data.get("budget") ? Number(data.get("budget")) : null,
  };
}

export function ProfileFields({ user }: { user?: Profile }) {
  return (
    <>
      <label>Delivery address<input name="address" required minLength={3} maxLength={200} defaultValue={user?.address} placeholder="Flat, street, area" autoComplete="street-address" /></label>
      <div className="pair">
        <label>City<select name="city" defaultValue={user?.city ?? "Bengaluru"}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Budget per order (₹)<input name="budget" type="number" min={1} max={100000} defaultValue={user?.budget ?? ""} placeholder="Optional" /></label>
      </div>
      <EatingFields user={user} />
    </>
  );
}

/** What someone can eat. All a friend needs to fill in to join a group order. */
export function EatingFields({ user }: { user?: Profile }) {
  const known: string[] = ALLERGENS.map(([value]) => value);
  return (
    <>
      <label>Diet<select name="diet" defaultValue={user?.diet ?? "veg"}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <fieldset>
        <legend>Allergies</legend>
        <div className="checks">
          {ALLERGENS.map(([value, label]) => (
            <label key={value}><input type="checkbox" name="allergens" value={value} defaultChecked={user?.allergens.includes(value)} />{label}</label>
          ))}
        </div>
        <input name="other" aria-label="Other allergies" placeholder="Others, separated by commas" defaultValue={user?.allergens.filter((a) => !known.includes(a)).join(", ")} />
        <small>Menus only label the eight above. For anything else, Twiggy warns you and asks twice before ordering.</small>
      </fieldset>
    </>
  );
}
