# Incident dashboard map (second Vite app)

Static demo: multiple incidents with radius rings, **dashboard status** legend (Reported / In-Progress / Resolved), and **incident type** shape legend. Runs separately from the operational map in the parent folder.

## Setup

```bash
cd dashboard
npm install
```

Create `dashboard/.env` with the same `VITE_MAPBOX_TOKEN` as the parent app.

## Run

```bash
npm run dev
```

Dev server defaults to **port 5174** (parent app is usually 5173).

## Build

```bash
npm run build
```

Output: `dashboard/dist/`.

## Updating locations on a static host (Netlify, S3, etc.)

The app loads **`incidents.json`** from the site root (copied from `public/incidents.json` at build time). After deploy you can **replace** `dist/incidents.json` on the host (or upload a new file to the same URL) to change coordinates, radii, ids, `status` (`Reported` | `In-Progress` | `Resolved`), and `typeKey` — **no rebuild required** as long as the browser can fetch the updated JSON.

If the file is missing or invalid, the built-in demo list is used.

Schema example:

```json
{
  "incidents": [
    { "id": 1, "lat": 33.83, "lng": -117.91, "radiusMiles": 3, "status": "Resolved", "typeKey": "water" }
  ]
}
```
