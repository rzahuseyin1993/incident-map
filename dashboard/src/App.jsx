import { useEffect, useRef } from "react";
import mapboxgl from "mapbox-gl";

/** Dashboard lifecycle status (not the ops-map Closed/Purged workflow). */
const DASHBOARD_STATUS = {
  Reported: "#ec407a",
  "In-Progress": "#fb8c00",
  Resolved: "#26a69a"
};

/** Incident type legend — demo uses Water in Main for all markers. */
const INCIDENT_TYPE_LEGEND = [
  { key: "equipment", label: "Equipment Failure", shape: "square", color: "#26a69a" },
  { key: "fire", label: "Fire Explosion", shape: "triangle", color: "#ef5350" },
  { key: "natural", label: "Natural Disaster", shape: "diamond", color: "#66bb6a" },
  { key: "tampering", label: "Tampering", shape: "hexagon", color: "#ab47bc" },
  { key: "water", label: "Water in Main", shape: "circle", color: "#29b6f6" }
];

/** Used if `public/incidents.json` is missing or invalid (e.g. first deploy). */
const DEMO_INCIDENTS = [
  {
    id: 1,
    lat: 33.83026508549902,
    lng: -117.91186416740685,
    radiusMiles: 3,
    status: "Resolved",
    typeKey: "water"
  },
  {
    id: 2,
    lat: 34.02420826189254,
    lng: -118.2318733937664,
    radiusMiles: 5,
    status: "Resolved",
    typeKey: "water"
  },
  {
    id: 3,
    lat: 34.15003371938986,
    lng: -118.14546645191857,
    radiusMiles: 3,
    status: "Resolved",
    typeKey: "water"
  },
  {
    id: 4,
    lat: 33.9734461,
    lng: -118.1080521,
    radiusMiles: 3,
    status: "Resolved",
    typeKey: "water"
  }
];

function normalizeIncident(row, idx) {
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const rm = Number(row.radiusMiles);
  const status =
    row.status && Object.prototype.hasOwnProperty.call(DASHBOARD_STATUS, row.status)
      ? row.status
      : "Resolved";
  return {
    id: row.id != null ? row.id : idx + 1,
    lat,
    lng,
    radiusMiles: Number.isFinite(rm) && rm > 0 ? rm : 3,
    status,
    typeKey: typeof row.typeKey === "string" && row.typeKey ? row.typeKey : "water"
  };
}

async function loadIncidents() {
  try {
    const url = `${import.meta.env.BASE_URL}incidents.json`;
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    const raw = Array.isArray(data) ? data : data?.incidents;
    if (!Array.isArray(raw) || raw.length === 0) throw new Error("empty");
    const list = raw.map(normalizeIncident).filter(Boolean);
    if (list.length === 0) throw new Error("no valid rows");
    return list;
  } catch (e) {
    console.warn("dashboard: using built-in demo incidents (incidents.json missing or invalid)", e);
    return DEMO_INCIDENTS;
  }
}

function createCircleGeoJSON(centerLng, centerLat, radiusMiles, points = 96) {
  const earthRadiusM = 6371008.8;
  const radiusM = radiusMiles * 1609.344;
  const angularDistance = radiusM / earthRadiusM;
  const φ1 = (centerLat * Math.PI) / 180;
  const λ1 = (centerLng * Math.PI) / 180;
  const coords = [];

  for (let i = 0; i <= points; i += 1) {
    const θ = ((i * 360) / points) * Math.PI / 180;
    const φ2 = Math.asin(
      Math.sin(φ1) * Math.cos(angularDistance) + Math.cos(φ1) * Math.sin(angularDistance) * Math.cos(θ)
    );
    const λ2 =
      λ1 +
      Math.atan2(
        Math.sin(θ) * Math.sin(angularDistance) * Math.cos(φ1),
        Math.cos(angularDistance) - Math.sin(φ1) * Math.sin(φ2)
      );
    coords.push([(λ2 * 180) / Math.PI, (φ2 * 180) / Math.PI]);
  }

  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [coords] },
        properties: {}
      }
    ]
  };
}

function buildRadiusFeatureCollection(incidents) {
  return {
    type: "FeatureCollection",
    features: incidents.map((inc) => {
      const fc = createCircleGeoJSON(inc.lng, inc.lat, inc.radiusMiles);
      const color = DASHBOARD_STATUS[inc.status] || DASHBOARD_STATUS.Resolved;
      return {
        ...fc.features[0],
        properties: { lineColor: color, id: inc.id }
      };
    })
  };
}

function markerDiv(typeColor, statusColor, shapeClass, label) {
  const el = document.createElement("div");
  el.className = `dash-marker dash-marker--${shapeClass}`;
  el.style.setProperty("--type-color", typeColor);
  el.style.setProperty("--status-color", statusColor);
  el.textContent = label;
  return el;
}

function incidentDetailUrl(id) {
  return `https://check-505.netlify.app/incident-detail-${id}.html`;
}

function normalizeHomeStatus(status) {
  if (status == null) return "NotStarted";
  const s = String(status).trim();
  if (s === "Not Started" || s === "NotStarted") return "NotStarted";
  if (s === "NA" || s === "N/A" || s === "NotApplicable" || s === "Na") return "NA";
  if (["Closed", "Purged", "Restored", "NA"].includes(s)) return s;
  return "NotStarted";
}

function devProxyPath(urlOrTemplate) {
  const s = String(urlOrTemplate).trim();
  if (!import.meta.env.DEV || !/^https?:\/\//i.test(s)) return s;
  try {
    const u = new URL(s);
    return `${u.pathname}${u.search}`;
  } catch {
    return s;
  }
}

function resolveMapDataUrlByIncidentId(incidentId) {
  const configured = import.meta.env.VITE_MAP_DATA_URL;
  const defaultTemplate =
    "https://scg-api.eztraksoftware.com/api/incidents/{incidentId}/map-data";
  let raw =
    configured && String(configured).trim() !== "" ? String(configured).trim() : defaultTemplate;

  const id = encodeURIComponent(String(incidentId));
  raw = raw.replaceAll("{incidentId}", id).replaceAll("{id}", id);
  return devProxyPath(raw);
}

async function loadPendingHomesForIncidents(incidents) {
  const out = [];
  await Promise.all(
    incidents.map(async (inc) => {
      try {
        const res = await fetch(resolveMapDataUrlByIncidentId(inc.id), { cache: "no-cache" });
        if (!res.ok) throw new Error(String(res.status));
        const data = await res.json();
        const rows = Array.isArray(data?.locations) ? data.locations : [];
        rows.forEach((loc, idx) => {
          const lat = Number(loc?.lat);
          const lng = Number(loc?.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
          if (normalizeHomeStatus(loc?.status) !== "NotStarted") return;
          out.push({
            key: `${inc.id}-${loc?.id ?? idx + 1}`,
            incidentId: inc.id,
            id: loc?.id ?? idx + 1,
            name: loc?.name || `Home ${loc?.id ?? idx + 1}`,
            lat,
            lng
          });
        });
      } catch (err) {
        console.warn(`dashboard: pending homes failed for incident ${inc.id}`, err);
      }
    })
  );
  return out;
}

/** Subtle pulse on radius fill + outline (Mapbox paint animation). */
function startRadiusPulse(map, cancelledRef, pulseRafRef) {
  const t0 = performance.now();
  const minFill = 0.07;
  const maxFill = 0.24;
  const minLine = 1.6;
  const maxLine = 3.6;
  const hz = 0.7;

  const tick = (now) => {
    if (cancelledRef.current) return;
    const t = (now - t0) / 1000;
    const w = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * hz);
    const fillOp = minFill + w * (maxFill - minFill);
    const lineW = minLine + w * (maxLine - minLine);
    try {
      if (map.getLayer("dashboard-radii-fill")) {
        map.setPaintProperty("dashboard-radii-fill", "fill-opacity", fillOp);
        map.setPaintProperty("dashboard-radii-line", "line-width", lineW);
      }
    } catch {
      return;
    }
    pulseRafRef.current = requestAnimationFrame(tick);
  };
  pulseRafRef.current = requestAnimationFrame(tick);
}

export default function App() {
  const mapRef = useRef(null);
  const containerRef = useRef(null);
  const markersRef = useRef([]);
  const pulseRafRef = useRef(null);
  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;
    const token = import.meta.env.VITE_MAPBOX_TOKEN;
    if (!token || !containerRef.current) return;
    mapboxgl.accessToken = token;

    const map = new mapboxgl.Map({
      container: containerRef.current,
      style: "mapbox://styles/mapbox/satellite-streets-v12",
      center: [-118.1, 34.0],
      zoom: 8
    });
    mapRef.current = map;

    map.addControl(new mapboxgl.NavigationControl(), "top-right");

    map.on("load", () => {
      void (async () => {
        const incidents = await loadIncidents();
        if (cancelledRef.current) return;

        const radiusData = buildRadiusFeatureCollection(incidents);
        map.addSource("dashboard-radii", { type: "geojson", data: radiusData });
        map.addLayer({
          id: "dashboard-radii-fill",
          type: "fill",
          source: "dashboard-radii",
          paint: {
            "fill-color": ["get", "lineColor"],
            "fill-opacity": 0.14
          }
        });
        map.addLayer({
          id: "dashboard-radii-line",
          type: "line",
          source: "dashboard-radii",
          paint: {
            "line-color": ["get", "lineColor"],
            "line-width": 2
          }
        });

        startRadiusPulse(map, cancelledRef, pulseRafRef);

        incidents.forEach((inc, idx) => {
          const typeMeta = INCIDENT_TYPE_LEGEND.find((t) => t.key === inc.typeKey) || INCIDENT_TYPE_LEGEND[4];
          const typeColor = typeMeta.color;
          const statusColor = DASHBOARD_STATUS[inc.status] || DASHBOARD_STATUS.Resolved;
          const el = markerDiv(typeColor, statusColor, typeMeta.shape, String(idx + 1));
          const detailUrl = incidentDetailUrl(inc.id);
          el.title = `Open incident ${inc.id} details`;
          el.addEventListener("click", () => {
            window.open(detailUrl, "_blank", "noopener,noreferrer");
          });
          const m = new mapboxgl.Marker({ element: el }).setLngLat([inc.lng, inc.lat]).addTo(map);
          markersRef.current.push(m);
        });

        const pendingHomes = await loadPendingHomesForIncidents(incidents);
        if (cancelledRef.current) return;
        pendingHomes.forEach((home) => {
          const el = document.createElement("div");
          el.className = "dash-marker dash-marker--pending";
          el.title = `Incident ${home.incidentId} · ${home.name} (pending)`;
          const popup = new mapboxgl.Popup({ offset: 20 }).setHTML(
            `<strong>${home.name}</strong><br/>Incident ${home.incidentId}<br/>Status: Not Started`
          );
          const m = new mapboxgl.Marker({ element: el })
            .setLngLat([home.lng, home.lat])
            .setPopup(popup)
            .addTo(map);
          markersRef.current.push(m);
        });

        const bounds = new mapboxgl.LngLatBounds();
        incidents.forEach((inc) => bounds.extend([inc.lng, inc.lat]));
        pendingHomes.forEach((home) => bounds.extend([home.lng, home.lat]));
        map.fitBounds(bounds, { padding: 80, maxZoom: 10, duration: 0 });
      })();
    });

    return () => {
      cancelledRef.current = true;
      if (pulseRafRef.current != null) {
        cancelAnimationFrame(pulseRafRef.current);
        pulseRafRef.current = null;
      }
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, []);

  const tokenMissing = !import.meta.env.VITE_MAPBOX_TOKEN;

  return (
    <div className="dash-layout">
      <main className="dash-map-wrap">
        {tokenMissing && (
          <div className="dash-warning">
            Copy <code>VITE_MAPBOX_TOKEN</code> from the parent app&apos;s <code>.env</code> into{" "}
            <code>dashboard/.env</code> (this package loads its own env at build time).
          </div>
        )}
        <div ref={containerRef} className="dash-map" />
      </main>

      <div className="dash-legend-strip" aria-label="Legend">
        <div className="dash-legend dash-legend--status">
          <h2 className="dash-floating-card__title">Status</h2>
          <div className="dash-legend__row">
            {Object.entries(DASHBOARD_STATUS).map(([name, color]) => (
              <span key={name} className="dash-legend__item">
                <span className="dash-dot" style={{ background: color }} />
                {name}
              </span>
            ))}
          </div>
        </div>

        <div className="dash-legend dash-legend--types">
          <h2 className="dash-floating-card__title">Incident type</h2>
          <div className="dash-type-row">
            {INCIDENT_TYPE_LEGEND.map((t) => (
              <span key={t.key} className="dash-type-item">
                <span
                  className={`dash-shape dash-shape--${t.shape}`}
                  style={{ "--shape-color": t.color }}
                />
                {t.label}
              </span>
            ))}
          </div>
          <p className="dash-legend__hint">
            Locations load from <code>incidents.json</code> on the server (edit after deploy). Marker links
            open detail pages.
          </p>
        </div>
      </div>
    </div>
  );
}
