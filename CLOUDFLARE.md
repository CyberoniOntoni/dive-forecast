# Running on Cloudflare Workers

The app also runs on Cloudflare Workers through [OpenNext](https://opennext.js.org/cloudflare). The Docker image
(`Dockerfile`, `docker-compose.yml`) still works unchanged; the code picks its storage at run time.

## What lives where

| Data | Docker / `next dev` | Worker |
| --- | --- | --- |
| Read-only data (`sites.json`, `rims.json`, `openings.json`, `islands.json`, `shoals.json`, `rim-reefs.json`, `shelter-grid.json`, `seaward-floor.json`, `lagoon-paths.json`, `tide-constants.json`, `replay.json`) | `data/` | Static assets under `/_data/`, copied by `scripts/cf-assets.ts`, fetched once per isolate (`lib/data-files.ts`); `shelter-grid.json` (8.5 MB) only by the sheltered-water actions and `rim-reefs.json` (about 1 MB) only by the current-flow ones, the rest by every action |
| Reports, ratings, added pins, accounts, sign-in codes | `data/store.json` | D1 database `dive-forecast` (binding `DB`): one table per list. A request reads the `store_version` row in `meta` and reuses its isolate's copy of the store while the version is the same (at most 10 minutes), else reads every table. A change writes only the rows it touched, in one transaction, guarded: it goes ahead only if those rows (and, for the sign-in codes and added pins, the list's membership) are as it read them, else nothing is written and it runs again on a fresh read; each write sets a new `store_version` (`lib/store.ts`, `lib/store-d1.ts`). The app creates the tables itself. On its first request it copied the old `store.json` from the R2 bucket into D1 (all or nothing, once); that R2 object was left as a backup. It still holds accounts as of 31 Oct, so delete it (owner step, § Moderation) for account deletion to reach every copy; D1's own 30-day restore history is the backup now |
| Open-Meteo cache | `data/marine-cache/` | `marine-cache/…` in the R2 bucket `dive-current-cache` (binding `CACHE`, created with the Asia-Pacific location hint; `lib/cache-bucket.ts`), plus a copy in the serving data centre's Cache API kept 30 hours (`lib/edge-cache.ts`): a copy that is due (past the 6-hour TTL, or behind a newer model run once the isolate knows of one) is checked against R2 before it is used (only Open-Meteo is left behind the response), so a map list or page is never made from a copy past the TTL while R2 holds a newer one; a copy that is not due is used without reading R2, and a due one is checked at most once per clock hour per point and isolate, and a failed R2 read keeps the copy it had. Plus an in-memory copy per isolate (`lib/marine.ts`). Reads and writes go to `CACHE` only. The warm-up also saves every current and wind series the map reads in one object, `series-bundle/v1.json` (about 2 MB, `lib/series-bundle.ts`), which an isolate reads once per warm-up before it builds a map list, a flow hour or an atoll's lagoon, so a fresh one makes one read instead of some 900; a point the file lacks, or a due one the warm-up missed, is read from its own object as before. Previews have no `CACHE` binding and keep everything in their `DATA` bucket |
| Site photos added by divers | `data/photos/` | `site-photos/<site>/<photo>.jpg` in the `DATA` bucket `dive-current-data` (previews use the preview bucket), JPEG only, at most 1.5 MB each after the browser shrinks them (`lib/site-photos.ts`) |
| Satellite imagery for saved atolls (Sentinel-2) | `data/imagery/<version>/` | `imagery/<version>/<z>/<x>/<y>.webp` in the `DATA` bucket, served at `/imagery/<version>/…` and cached for good (`lib/imagery.ts`). Made by `scripts/imagery/sentinel2.py` and sent with `npm run imagery:upload -- <dir>` (add `--preview` for the preview bucket, `--local` for a Node host) |
| Map nowcasts | computed per load | `nowcast/<hour>.json` in the `CACHE` bucket, with a copy in the serving data centre's Cache API: served at once for the same Maldives hour when it holds every site; remade only where an input changed (`lib/map-inputs.ts`): each site is saved with a stamp of the site and the reports its forecast reads, so a new report remakes only the sites that read it, a deploy remakes them all, and a site that read a series fetched before the newest SMOC run or Maldives day is remade, behind the response (`lib/nowcast-cache.ts`). A site with a stale hour, a point that gave no series or older series is retried every 5 minutes (one with no hour only while a point it reads has none, so a pin with no atoll is not), and so is everything while an isolate has not yet learnt the newest run, though the check behind the response first learns it (waiting at most 2 s). A list is saved under the hour it shows, so past half past, when the map shows the next hour, it reads that hour's list, which the warm-up saved with this one's; a site made again in between is put in both. The flow field (`flowfield/<hour>-m<model>.json`) reads no reports and is remade the same way |

`lib/cloudflare.ts` tells the two apart: OpenNext's request context exists only on a worker. Two rules come from
the Workers runtime:

- Every server action calls `ready()` first (`lib/actions.ts`), which preloads the data files and reads the store.
  The data loaders stay synchronous and read from that preload.
- A request must not wait on a promise that another request's I/O settles, or the runtime cancels it as hung. State
  that holds in-flight promises goes through `perRequest` (marine fetches in flight and request slots, atoll rings,
  lagoon openings, the store's write queue, the data preload), and so does the store snapshot a request reads. Memos
  of plain data stay shared.

Background cache refreshes run under `waitUntil` (`runInBackground`).

The worker's entry is `cloudflare-worker.js`, which wraps OpenNext's `.open-next/worker.js`: it answers 405 to
anything but GET, HEAD and server-action POSTs (`lib/request-guard.ts`), so bot probes such as WordPress's
`POST /?rest_route=/batch/v1` never render the map.

### Cache warm-up (cron)

Pages only ever ask Open-Meteo behind the response, and only for a copy the warm-up has missed (past the 6 h TTL by age, or, on a worker with `AUTH_SECRET` set, 75 min past a newer run or a new Maldives day; a due copy is checked against R2 first, at most once per clock hour per point and isolate), so without help the first visitor after a quiet spell reads
every series from R2 and the first map of each hour builds every site's nowcast. A cron trigger
(`triggers.crons` in `wrangler.jsonc`, hourly at :50) runs `scheduled()` in `cloudflare-worker.js`, which asks
`POST /api/warm` through Next with `AUTH_SECRET` in a header (`lib/warm.ts`; the worker answers 404 to that path from
outside, and the route does without the token). It builds and saves the next hour's map nowcasts, the hour's after it from the same loads (the map shows that one from half past), and the map's current-flow field (`lib/flow-field-cache.ts`, R2 key `flowfield/<hour>-m<model>.json`, the model version in it so a deploy never serves the old model's field), and on the way
refreshes every series that is due (each site's own, ring points, lagoon openings, offshore waves and wind): the sea-level,
current and wave series once Open-Meteo's metadata shows a newer model run (SMOC once a day, MFWAM twice;
`lib/model-runs.ts`, metadata calls are free) or a new Maldives day has moved the requested window, the wind (and the
rest while the metadata cannot be read) at 4.5 hours old, so with an hour between runs none passes the 6-hour TTL. Points
in one SMOC grid cell share one request; offshore waves and wind come after the map, so a down wave host cannot hold it up. The map's loads may ask Open-Meteo for 5 minutes and the waves' for 3 (Cloudflare stops a run at 15): past that a point uses the series it has. Last, it asks for the ocean current's grid that the flow layer's open sea is drawn from (`lib/ocean-grid.ts`, R2 key `marine-cache/ocean-grid-v1.json`): about 680 points once per SMOC run, 416 at most a run, since Open-Meteo counts each point as a call and allows 600 a minute; after a new run it is whole again at the second warm-up. Each run also deletes hourly maps and flow fields over two days old (`dropOldHours` in `lib/cache-bucket.ts`), up to 1,000 of each. A missed run changes nothing but speed. A run whose map list R2 refused fails (Trigger events show it); `offshoreFailed` in the log counts atolls that got no waves or wind. Its edge copies land in the cron's own data centre only: visitors' data centres copy from R2, which is why the caches sit in an Asia-Pacific bucket. Each run's result is
in the worker's logs (`Cache warm-up: {...}`); past runs are under the worker's Settings → Trigger events. No
`AUTH_SECRET`, no warm-up. Preview builds run no cron.

## Commands

```bash
npm run replay        # writes data/replay.json, which the build ships
npm run cf:build      # OpenNext build + data files into .open-next/assets/_data
npm run cf:preview    # cf:build, then wrangler dev on http://localhost:8787 with a local R2 bucket and D1 database (.wrangler/state)
npm run cf:deploy     # cf:build, then deploys to the account wrangler is logged in to
npm run d1:export     # the live D1 store as data/store.json (for verify, replay --store or a Docker host)
```

## First deploy (Cloudflare dashboard)

1. **R2:** R2 Object Storage → Create bucket → name `dive-current-data`. R2 asks for a payment method even on
   the free allowance. Then a second bucket for the caches: name `dive-current-cache`, Location → Provide a location
   hint → Asia-Pacific (APAC). The hint is only taken at creation; a bucket cannot be moved later.
   `wrangler deploy` fails while a bound bucket is missing, so an existing deployment creates this bucket before the
   change that binds it is deployed.
2. **D1:** Storage & Databases → D1 → Create → name `dive-forecast` (location Asia-Pacific); put its id in
   `wrangler.jsonc` under `d1_databases`. Existing reports (optional): before the first request, upload an existing
   `data/store.json` to the R2 bucket as `store.json` (`npx wrangler r2 object put dive-current-data/store.json --file data/store.json --remote`);
   the worker copies it into D1 once. Without it the worker starts with no reports, ratings or added pins.
3. **Worker from GitHub:** Workers & Pages → Create → Import a repository → `CyberoniOntoni/dive-forecast` (the worker is named `dive-forecast`, matching `wrangler.jsonc`).
   - Build command: `npm run replay && npm run cf:build`
   - Deploy command: `npx wrangler deploy`
   - Non-production branch deploy command: `npx wrangler preview` (each PR branch gets a preview URL). It reads only
     the `previews` block in `wrangler.jsonc`, which points at a separate D1 database `dive-forecast-preview` and R2
     bucket `dive-current-data-preview`, so previews start empty and never write to the live data. Without that block
     the command fails at the end of every PR build. A binding added at the top level needs a preview copy there too.
   - Production branch: `main`
4. The worker is then live at `dive-forecast.<your-subdomain>.workers.dev`. To use your domain, open the worker →
   Settings → Domains & Routes → Add → Custom domain (the live site is `50bar.app`). The domain's DNS must be on
   Cloudflare.

## Sign-in (accounts)

Reporting the current, rating a site and adding a site need a signed-in diver; reading stays open to everyone.
Sign-in is by email code (no passwords): the diver types an email, gets a 6-digit code and a link, and picks a
nickname the first time. Only the nickname is ever shown. `APP_URL`, `EMAIL_FROM` and `MAILGUN_DOMAIN` are in `wrangler.jsonc`
`vars` (a deploy replaces variables typed into the dashboard with that file's). The two secrets go in Workers & Pages →
`dive-forecast` → Settings → Variables and Secrets, as type Secret, which deploys keep. For Docker, all of them go in a
`.env` next to `docker-compose.yml`:

| Name | What | Example |
| --- | --- | --- |
| `AUTH_SECRET` (secret) | Signs the session cookie and code hashes. Any long random string, e.g. `openssl rand -base64 48`. Changing it signs everyone out. | |
| `MAILGUN_API_KEY` (secret) | Mailgun → Account → API Security → a sending or private API key. | |
| `MAILGUN_DOMAIN` | The verified Mailgun sending domain. | `mailgun.50bar.app` |
| `MAILGUN_FROM` | Optional sender. Defaults to `50bar <login@MAILGUN_DOMAIN>`. | `50bar <login@mailgun.50bar.app>` |
| `MAILGUN_REGION` | `eu` for an EU Mailgun account; otherwise leave unset. | |
| `APP_URL` | The site's address, for the link in the email. Without it the email has the code only. | `https://50bar.app` |
| `EMAIL_FROM` | Sender for Cloudflare Email Sending (worker only, with the `EMAIL` binding). Without it the worker uses Mailgun alone. | `login@50bar.app` |

On the worker the email goes out through Cloudflare Email Sending first (the `EMAIL` `send_email` binding in
`wrangler.jsonc`, `lib/email.ts`), and through Mailgun when Cloudflare refuses or fails, for example while the domain
is not onboarded or the beta's daily quota is used up. Docker and `next dev` have no binding and use Mailgun alone.
To turn on Cloudflare sending, onboard the domain once: Compute → Email Service → Email Sending → Onboard Domain →
`50bar.app`. Cloudflare adds the SPF, DKIM and bounce MX records on `cf-bounce.50bar.app` and a DMARC record on
`_dmarc.50bar.app` itself. Sends show up under Email Sending → Activity; refused ones in the worker log as
"Sign-in email via cloudflare failed". Sending to any address needs Workers Paid: 3,000 emails a month are included,
then $0.35 per 1,000.

Mailgun's domain needs its DNS records (SPF TXT, DKIM TXT, MX and the tracking CNAME it lists) added in Cloudflare
DNS for 50bar.app. Without `AUTH_SECRET` and at least one way to send (Cloudflare or Mailgun), production says signing in is not set up; `next dev`
needs none of them and prints the code to its own log instead. Users, pending codes (hashed) and ratings per diver live
in the store (D1 on the worker); points and badges are worked out from the reports (`lib/points.ts`), nothing extra is stored.

Limits (`lib/accounts.ts`): 5 codes per address and 30 per IP address (an IPv6 /64) an hour (the IP is kept only as an HMAC with
`AUTH_SECRET`), 200 an hour in all, 5 wrong tries per code and 20 wrong codes per address a day (then the address is locked till the day is up); 10 added sites per diver a day (`lib/actions.ts`). "Sign
out everywhere" on the account page sets `sessionsValidFrom` on the user, which ends every older cookie.

**Hiding an added site** (spam, a duplicate): set `hidden` on it and bump the version so isolates read it at once:

```bash
npx wrangler d1 execute dive-forecast --remote --command "UPDATE sites SET data = json_set(data, '$.hidden', json('true')) WHERE key = '<site-id>'; UPDATE meta SET value = lower(hex(randomblob(16))) WHERE key = 'store_version'"
```

Any hand edit in D1 should bump `store_version` the same way; otherwise isolates see it within 10 minutes.

**Moderation** (Google Play's user-generated content rules, `lib/moderation.ts`): divers agree to `/terms` at sign-in,
can Report reviews, added sites and diver pages and Block divers, on the web and in the app. Set the secret
`MODERATOR_EMAILS` (comma-separated sign-in emails; a secret, so it survives deploys and stays out of the repo):

```bash
npx wrangler secret put MODERATOR_EMAILS
```

Each new report emails them (same routes as sign-in codes), and signed in with one of those emails, the account page
links `/moderation`: open reports with Remove content, Ban diver (signs them out, refuses their sign-in, removes all they
posted except dive reports) and Dismiss. Below them, Recent activity lists the last 30 days of dive reports, reviews
and ratings, added sites, dive plans, sign-ups and content reports (100 to a page, with tabs by kind; the store-review
account's are labelled), with Remove (a review, an added site, a profile's text) and Ban diver straight from the feed,
no report needed; open reports on the same thing close with it. A malicious or made-up dive report can be hidden there
(Hide report, or Hide all their reports): it stays stored and can be shown again, but stops teaching the forecast (on
the site page at once, on the map from its next rebuild, as with a new report) and leaves verify, points and the site
page. Banning a diver keeps their dive reports; hide them as well if they
were made up. The server never bans a moderator themselves or the
store-review account (`banRefusal` in `lib/moderation.ts`). Photos are cached an hour (`app/site-photos`), so a removed one stops showing
within the hour.

**Store-review account** (Play Console → App content → Sign in details; `lib/review-account.ts`): reviewers cannot read
an inbox, so one address signs in with a fixed code and no email is sent for it. Set both secrets (the code is six
digits; pick a random one):

```bash
npx wrangler secret put REVIEW_EMAIL   # an address nobody would guess, e.g. review-<random letters>@50bar.app
npx wrangler secret put REVIEW_CODE    # e.g. 6 random digits
```

The reviewer taps "Email me a code", then types that code; everything else is the normal sign-in (15 minutes, 5 tries,
the hourly limits, the content rules box). The account is an ordinary diver and never a moderator, even if its address
is in `MODERATOR_EMAILS`. Its first sign-in marks the user as the review account for good (`User.storeReview`), so its
dive reports never teach the forecast, earn points or count in `npm run verify`, its reports and ratings (with review
text and photos) show only to itself, the sites it adds are listed (map, app, plan editor) only for itself, though their
pages open for anyone with the link, and it is left off the scoreboard, even after you change `REVIEW_EMAIL`; deleting
the account deletes its reports and hides its sites. Never ban the account, or the next review cannot sign in. Use an address nobody would guess: anyone who knows it can
use up its five codes an hour, or keep guessing the fixed code. To turn it off, `npx wrangler secret delete
REVIEW_CODE`; to change the code, put a new one and update Play Console.

Two more owner steps for Google Play:

- **`privacy@50bar.app`** (on `/privacy`) and **`support@50bar.app`** (on `/privacy`, `/terms`, `/account`, `/android` and the
  app's You tab) must deliver: Cloudflare dashboard → the `50bar.app` zone → Email → Email Routing → add each as a
  custom address forwarding to your inbox (verify the destination). Both are set up. To change one, edit
  `PRIVACY_EMAIL` / `SUPPORT_EMAIL` in `app/privacy/page.tsx`, `CONTACT` in `app/terms/page.tsx`, `SUPPORT_EMAIL` in `lib/android-app.ts`, `app/account/page.tsx`
  and `AccountScreen.kt`.
- **Delete the old R2 `store.json`** (copied into D1 on 31 Oct, still holding accounts from then), so a deleted account
  leaves no copy behind: `npx wrangler r2 object delete dive-current-data/store.json --remote` (the `DATA`
  bucket). Run `npm run d1:export` first if you want a local copy.

## Cost

Workers Paid ($5/month) is needed: a map load spends about 2-4 s of CPU working out every site's nowcast, far over
the free plan's 10 ms. `limits.cpu_ms` in `wrangler.jsonc` is 30 s. Paid includes 30M CPU-ms a month, about
10,000 map loads; beyond that it is $0.02 per million CPU-ms (about $0.00005 per map load). The warm-up builds the map
once an hour, roughly 2-3M CPU-ms a month, and asks Open-Meteo for every point about every 5 hours (a few thousand
requests a day, inside its free 10,000). R2 (under 20 MB stored, a few
thousand writes a day) stays inside its free allowance. D1 on Workers Paid includes 25 billion rows read and 50 million
rows written a month and 5 GB stored; a request reads one row while nothing changed, and every store row after a write.

Each current-flow hour opened for the first time costs a few seconds of CPU. One visitor can have 20 made a minute
(`ratelimits` in `wrangler.jsonc`; counted per Cloudflare location, approximately), and as many old saved ones made
again; past that the old one is served as it is. Hours that are current are not counted.

## Moving reports back

Run `npm run d1:export` (wrangler signed in) and put the `data/store.json` it writes on the Docker host. The file is not
tracked by git since Dec 2026: on a host that pulled it before, copy it aside, pull, then put it back. D1 also keeps
30 days of point-in-time restore (Time Travel: `npx wrangler d1 time-travel restore dive-forecast --timestamp=…`).
