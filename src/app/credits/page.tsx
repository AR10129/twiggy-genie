import type { Metadata } from "next";
import Link from "next/link";
import credits from "@/components/photo-credits.json";

export const metadata: Metadata = { title: "Photo credits: Twiggy Genie" };

export default function Credits() {
  return (
    <main className="credits">
      <Link href="/" className="link">Back to Twiggy Genie</Link>
      <h1>Photo credits</h1>
      <p>Photos show the kind of dish, not the exact plate a restaurant serves. All come from Wikimedia Commons, and were cropped and resized. The changed versions keep the license of the original.</p>
      <p>Weather data by <a href="https://open-meteo.com/">Open-Meteo.com</a>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</p>
      <ul>
        {Object.entries(credits).map(([slug, photo]) => (
          <li key={slug}>
            <img className="photo" src={`/dishes/${slug}.webp`} alt="" width={720} height={540} loading="lazy" />
            <span><b>{photo.dish}</b><br /><a href={photo.source}>{photo.title}</a> by {photo.by}, <a href={photo.licenseUrl}>{photo.license}</a></span>
          </li>
        ))}
      </ul>
    </main>
  );
}
