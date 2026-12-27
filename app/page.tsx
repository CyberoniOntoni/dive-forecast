import { connection } from "next/server";
import { Suspense } from "react";
import { SiteMap } from "@/components/SiteMap";
import { listSites } from "@/lib/actions";
import { toMaldivesWall } from "@/lib/forecast";
import { listedNowcasts } from "@/lib/nowcast-cache";
import { atollNamesById } from "@/lib/site-labels";
import { readCatalog } from "@/lib/store";

async function SiteMapSection() {
  await connection();
  const sites = await listSites();
  // Nowcasts need each site's atoll. The list also includes pins the user added.
  const atolls = readCatalog().atolls;
  const maldivesWall = toMaldivesWall(new Date().toISOString());
  const nowcasts = await listedNowcasts(sites, atolls, maldivesWall);
  return (
    <SiteMap
      sites={sites}
      nowcasts={nowcasts}
      maldivesWall={maldivesWall}
      atollNames={atollNamesById(atolls)}
    />
  );
}

export default function Home() {
  return (
    <main id="map-page" className="flex min-h-0 w-full flex-1 flex-col">
      <h1 className="sr-only">50Bar: Maldives dive currents map</h1>
      <Suspense
        fallback={
          <div className="flex min-h-[50dvh] flex-1 items-center justify-center text-sm text-foam/80">Loading sites…</div>
        }
      >
        <SiteMapSection />
      </Suspense>
    </main>
  );
}
