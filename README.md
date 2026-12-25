# Cohete

Picks today’s work outfit from two things: the pants you’re wearing and the weather. Tap the pants and get one complete outfit (shirt, layer, coat if needed, shoes, belt, socks), the reason it works, and an alternate.

Black and white, one screen per job, no account. Works offline except for the weather.

## Use it

```sh
npm start          # http://localhost:8080
npm test           # engine and acceptance tests
```

No dependencies and no build step, same as Habito. To put it on your iPhone, host the folder on any static host (GitHub Pages: Settings → Pages → deploy from this branch), open it in Safari, then Share → Add to Home Screen. It runs full-screen and offline. Location needs HTTPS, which GitHub Pages provides.

On first launch it asks three questions: add the sneakers you wear now, whether the gray Wildfang vest is a tailored suit vest, and whether you already own the belt and socks. Settings → First-launch questions asks them again.

## Screens

| Tab | What it does |
|---|---|
| **Today** | Switch between today and your next office day (Tuesday to Thursday by default, set in Settings). In the evening and on days you’re not in, it opens on the next office day, so you can set the outfit the night before (Thursday evening plans Tuesday). Weather strip for that day (feels-like, rain, band), pants picker, Meeting day and Lunch walk toggles, the outfit card (every piece in wear order, belt and socks included; a belt or socks you don’t own yet show as a row with **I have these**), **Wear this** or **Set for Tuesday**, **Show alternate**, **Swap one piece**. |
| **Closet** | Owned and Wishlist, grouped by category. **+** adds an item: photo, name, category, color, tags, formality, warmth, status. After saving you see what it works with and what it never goes with. Wishlist items have **I bought this**. |
| **Rules** | Every rule in plain English. **Edit** turns rules on and off, changes soft-rule weights, and adds color clashes (“never pink with gray”). |
| **Settings** | Location (device or city search), °F/°C, weather bands and the rain threshold, office days, an evening reminder the night before each office day, closet export and import. |

## How it works

- `engine.js` is pure logic with no DOM or storage, so it’s fully tested. The main call is `pickOutfits(pants, weather, flags, closet, rules, wornLog, { bands })`. It returns `{ best, alternate, all, band }`.
- **Rules are data.** They live in `seed.json` and are copied into the app on first launch. They match on category, color, tags and formality, never on item ids, so a new piece follows every rule without a code change. Hard rules are `clash`, `never`, `layering` and `accessory`. Soft rules score with `all`, `each` or `recency`, gated by `flags` and `below`. The header of `engine.js` documents the format.
- **Weather bands are data too.** Each band has a minimum temperature, the layer combinations it allows, an outerwear requirement and a warmth minimum. If the closet can’t reach the minimum, you still get the warmest outfit, an under-dressed note, and the missing piece (“Add a coat”).
- **Generation** tries every shirt × layer combination × coat × shoes, drops anything that breaks a hard rule, adds belt and socks, scores with the soft rules and sorts. Ties go to the least recently worn shirt, then to item names, so results are stable.
- **Weather** comes from [Open-Meteo](https://open-meteo.com/): no key, free for non-commercial use, CC BY 4.0, and the attribution link is shown under the weather. The engine uses the lowest hourly feels-like temperature from 7 AM to 1 PM and the highest rain chance in that window. It fetches 7 days, enough to plan Tuesday from Thursday. Forecasts are cached for an hour. Offline, it uses the last forecast with a “Weather from [time]” label, or a temperature you set by hand.
- **Seed upgrades.** `seed.json` has a `seedVersion`, and items and rules added later carry `"since": N`. When saved data is older, `E.upgrade` adds the new pieces and rules updates changed seed rules (keeping your on/off switches and weights), and applies `patches`, field changes to seed items you still have. Pieces you deleted stay deleted. Imports are upgraded the same way.
- **Planning ahead.** A plan is a worn-log entry dated for that day. “Yesterday” for repeats means your last office day, so Tuesday’s pick avoids Thursday’s outfit. Wear counts only include days that have happened. If the forecast or closet changes overnight and the plan no longer passes the rules, the card says so and offers a fresh pick.
- **Storage:** the closet, rules, bands and worn log are in `localStorage` (`cohete:v1`). Photos are shrunk to small JPEGs and kept in IndexedDB. Saved and imported data is validated on load. Anything unreadable is set aside under `cohete:v1:unreadable:*` instead of being overwritten. Wear counts and last-worn dates are derived from the worn log.
- `sw.js` caches the app for offline use and fetches new files in the background. When a new version takes over, a banner offers **Reload**. The app checks whenever it comes back to the front, and Settings has **Check for updates**.

## Releasing

Bump the version in four places: `VERSION` and `RELEASED` in `engine.js`, `version` in `package.json`, `CACHE` in `sw.js`, and a new row in `CHANGELOG.md`. `npm test` fails if they disagree. The new cache name is what makes phones download the new files.

## Differences from the spec

The spec asked for Expo, SQLite and Jest. This follows Habito’s stack instead, so each piece maps across:

| Spec | Here |
|---|---|
| Expo / React Native app | Installable web app (home-screen PWA) |
| expo-sqlite + `seed.json` | `localStorage` + IndexedDB for photos, seeded from `seed.json` |
| expo-location | Browser geolocation, with Open-Meteo city search as the fallback |
| expo-image-picker | Camera or photo library through a file input |
| Jest | `node --test` (every acceptance test is in `test/engine.test.js`) |
| 7 AM notification with the outfit | You set the outfit the night before instead. A home-screen web app can’t schedule local notifications, so Settings adds a repeating evening calendar event that opens the app |

Rule S6 (“vest over blazer”) conflicts with R4 (never a blazer and a vest together), so S6 is read as “on lunch-walk days below 55°F, favor a vest instead of a blazer.” Rotation (S7) counts days since the shirt was last worn, capped at 7, and a never-worn shirt counts as 7.
