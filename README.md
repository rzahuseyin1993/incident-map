# Emergency Response Map (React + Mapbox)

This app is now implemented with React and Mapbox GL JS.

## Features

- Incident marker and ICP marker with separate marker styles.
- 1-mile radius circle around incident location.
- 1,299 home locations loaded from `data/locations.json`.
- Required workflow per home:
  - Not Started (red)
  - Closed (orange)
  - Purged (other orange)
  - Restored (green)
- Optional photo attachment when moving to the next step.
- Status/photo progress persisted to browser local storage.

## Setup

1. Install dependencies:

```powershell
npm install
```

2. Create `.env` in this folder with your Mapbox token:

```env
VITE_MAPBOX_TOKEN=your_mapbox_access_token_here
```

3. Run development server:

```powershell
npm run dev
```

4. Open the local URL shown in terminal (usually `http://localhost:5173`).
