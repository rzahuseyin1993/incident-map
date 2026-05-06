import { useEffect, useMemo, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faCamera,
  faFloppyDisk,
  faHouse,
  faImage,
  faLock
} from "@fortawesome/free-solid-svg-icons";
import mapboxgl from "mapbox-gl";

const DEFAULT_INCIDENT = {
  name: "Incident",
  address: "7748 Crossway Dr, Pico Rivera, CA 90660",
  lat: 33.9734461,
  lng: -118.1080521
};

const DEFAULT_ICP = {
  name: "Incident Command Post",
  address: "8101 Rosemead Blvd, Pico Rivera, CA 90660",
  lat: 33.967966,
  lng: -118.106433
};

const STORAGE_KEY = "emergency-map-statuses-v2";

/**
 * Map data URL: VITE_MAP_DATA_URL or default https://scg-api.eztraksoftware.com/api/incidents/{incidentId}/map-data
 * (placeholders {incidentId} or {id}). Incident id at runtime: ?incidentId= / ?incident= → __MAP_INCIDENT_ID__ → VITE_DEFAULT_INCIDENT_ID → "3".
 */
function getRuntimeIncidentId() {
  if (typeof window === "undefined") return "3";
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get("incidentId") || params.get("incident");
  if (fromQuery != null && String(fromQuery).trim() !== "") {
    return String(fromQuery).trim();
  }
  const fromGlobal = window.__MAP_INCIDENT_ID__ ?? window.__INCIDENT_ID__;
  if (fromGlobal != null && String(fromGlobal).trim() !== "") {
    return String(fromGlobal).trim();
  }
  const fromEnv = import.meta.env.VITE_DEFAULT_INCIDENT_ID;
  if (fromEnv != null && String(fromEnv).trim() !== "") {
    return String(fromEnv).trim();
  }
  return "3";
}

/**
 * In dev, turn an absolute API URL into a same-origin path so the Vite proxy
 * (server.proxy /api -> https://scg-api.eztraksoftware.com) handles the request and the
 * browser never hits cross-origin CORS.
 */
function devProxyPath(urlOrTemplate) {
  const s = String(urlOrTemplate).trim();
  if (!import.meta.env.DEV || !/^https?:\/\//i.test(s)) return s;
  console.log('s here', s);
  try {
    const u = new URL(s);
    console.log('u here', u);
    console.log('pathname here', u.pathname);
    console.log('search here', u.search);
    return `${u.pathname}${u.search}`;
  } catch {
    return s;
  }
}

function resolveMapDataUrl() {
  const configured = import.meta.env.VITE_MAP_DATA_URL;
  const defaultTemplate =
    "https://scg-api.eztraksoftware.com/api/incidents/{incidentId}/map-data";
  let raw =
    configured && String(configured).trim() !== "" ? String(configured).trim() : defaultTemplate;

  // Replace placeholders BEFORE devProxyPath(): `new URL()` encodes `{`/`}` in paths,
  // which breaks string replace and produced /api/incidents/%7BincidentId%7D/map-data.
  if (raw.includes("{incidentId}") || raw.includes("{id}")) {
    const id = encodeURIComponent(getRuntimeIncidentId());
    raw = raw.replaceAll("{incidentId}", id).replaceAll("{id}", id);
  }

  return devProxyPath(raw);
}

/** PATCH/POST multipart: toStatus + optional photo. */
function locationStatusUpdateUrl(locationId) {
  const template =
    import.meta.env.VITE_LOCATION_STATUS_URL_TEMPLATE || "/api/locations/{id}/status";
  console.log('template url here', template, import.meta.env.VITE_LOCATION_STATUS_URL_TEMPLATE);
  console.log('locationId here', locationId);
  let path = String(template)
    .trim()
    .replace("{id}", String(locationId))
    .replace("{locationId}", String(locationId));
  console.log('path here', path);
  return devProxyPath(path);
}

const STATUS_UPDATE_METHOD = import.meta.env.VITE_LOCATION_STATUS_METHOD || "PATCH";

const STATUS_LINEAR = ["NotStarted", "Closed", "Purged", "Restored"];
const DRAWER_STATUS_OPTIONS = ["Closed", "Purged", "Restored", "NA"];

const STATUS_COLORS = {
  NotStarted: "#d32f2f",
  Closed: "#ef6c00",
  Purged: "#ff9800",
  Restored: "#2e7d32",
  NA: "#90a4ae"
};
const STATUS_LABELS = {
  NotStarted: "Not Started",
  Closed: "Closed",
  Purged: "Purged",
  Restored: "Restored",
  NA: "N/A"
};

const INCIDENT_MARKER_COLOR = "#8e24aa";

function resetIncidentMarkerElement(marker) {
  const el = marker.getElement();
  el.className = "marker marker-incident";
  el.style.background = INCIDENT_MARKER_COLOR;
  el.style.clipPath = "";
  el.style.borderRadius = "";
}

/** Valid one-step (or N/A) transitions for the update popup */
function canTransitionTo(from, to) {
  if (to === "NA") return from !== "NA" && from !== "Restored";
  if (from === "NA" || from === "Restored") return false;
  if (to === "Closed") return from === "NotStarted";
  if (to === "Purged") return from === "Closed";
  if (to === "Restored") return from === "Purged";
  return false;
}

function readStoredRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function normalizeStatus(status) {
  if (status == null) return "NotStarted";
  const s = String(status).trim();
  if (s === "Not Started" || s === "NotStarted") return "NotStarted";
  if (s === "NA" || s === "N/A" || s === "NotApplicable" || s === "Na") return "NA";
  if (["Closed", "Purged", "Restored", "NA"].includes(s)) return s;
  return "NotStarted";
}

function statusToPhotoKey(status) {
  if (status === "Closed") return "closed";
  if (status === "Purged") return "purged";
  if (status === "Restored") return "restored";
  return null;
}

function hasValidCoordinates(point) {
  if (!point || typeof point !== "object") return false;
  return Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng));
}

function areSameCoordinates(a, b, epsilon = 0.00001) {
  if (!hasValidCoordinates(a) || !hasValidCoordinates(b)) return false;
  return (
    Math.abs(Number(a.lat) - Number(b.lat)) < epsilon &&
    Math.abs(Number(a.lng) - Number(b.lng)) < epsilon
  );
}

function markerEl(color, label = "", variant = "home") {
  const el = document.createElement("div");
  el.className = `marker marker-${variant}`;
  el.style.background = color;
  el.textContent = label;
  return el;
}

/** Geodesic circle on the sphere (bearing clockwise from north). Matches real map distance ~radiusMiles. */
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
    const lngDeg = (λ2 * 180) / Math.PI;
    const latDeg = (φ2 * 180) / Math.PI;
    coords.push([lngDeg, latDeg]);
  }

  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [coords]
        },
        properties: {}
      }
    ]
  };
}

export default function App() {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const homeMarkersRef = useRef(new Map());
  const hasFittedBoundsRef = useRef(false);
  const hoverPopupRef = useRef(null);
  const recordsRef = useRef({});
  const incidentMarkerRef = useRef(null);
  const icpMarkerRef = useRef(null);

  const [records, setRecords] = useState(() => readStoredRecords());
  const [incident, setIncident] = useState(DEFAULT_INCIDENT);
  const [icp, setIcp] = useState(DEFAULT_ICP);
  const [radiusMiles, setRadiusMiles] = useState(1);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [mapDataLoading, setMapDataLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [locations, setLocations] = useState([]);
  const [photoFile, setPhotoFile] = useState(null);
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [statusError, setStatusError] = useState(null);
  const [drawerPendingStatus, setDrawerPendingStatus] = useState(null);

  useEffect(() => {
    setStatusError(null);
    setDrawerPendingStatus(null);
  }, [selectedId]);

  const selectedLocation = useMemo(
    () => locations.find((loc) => loc.id === selectedId) || null,
    [locations, selectedId]
  );

  const selectedRecord = useMemo(() => {
    if (!selectedLocation) return null;
    return (
      records[selectedLocation.id] || {
        status: "NotStarted",
        photos: { closed: null, purged: null, restored: null },
        updatedAt: null
      }
    );
  }, [records, selectedLocation]);

  const selectedPhotoPreviewUrl = useMemo(() => {
    if (!photoFile) return null;
    return URL.createObjectURL(photoFile);
  }, [photoFile]);

  useEffect(() => {
    return () => {
      if (selectedPhotoPreviewUrl) {
        URL.revokeObjectURL(selectedPhotoPreviewUrl);
      }
    };
  }, [selectedPhotoPreviewUrl]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    recordsRef.current = records;
  }, [records]);

  useEffect(() => {
    const mapDataUrl = resolveMapDataUrl();
    fetch(mapDataUrl)
      .then(async (res) => {
        const text = await res.text();
        if (!res.ok) {
          throw new Error(`Map data ${res.status}: ${text.slice(0, 200) || res.statusText}`);
        }
        try {
          return text ? JSON.parse(text) : {};
        } catch {
          throw new Error("Map data response was not valid JSON");
        }
      })
      .then((data) => {
        const apiIncident = data?.incident?.location;
        const apiIcp = data?.icp?.location;
        const incidentLat = Number(apiIncident?.lat);
        const incidentLng = Number(apiIncident?.lng);
        if (Number.isFinite(incidentLat) && Number.isFinite(incidentLng)) {
          setIncident({
            name: data?.incident?.name || "Incident",
            address: apiIncident.address || "",
            lat: incidentLat,
            lng: incidentLng
          });
        }
        const icpLat = Number(apiIcp?.lat);
        const icpLng = Number(apiIcp?.lng);
        if (Number.isFinite(icpLat) && Number.isFinite(icpLng)) {
          setIcp({
            name: "Incident Command Post",
            address: apiIcp.address || "",
            lat: icpLat,
            lng: icpLng
          });
        }
        setRadiusMiles(Number(data?.incident?.radiusMiles) || 1);

        const apiLocations = (data?.locations || [])
          .filter((loc) => loc && typeof loc === "object")
          .map((loc, idx) => {
            const lat = Number(loc.lat);
            const lng = Number(loc.lng);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
              return null;
            }
            const id = loc.id ?? idx + 1;
            return {
              id,
              name: loc.name || `Home ${id}`,
              address: loc.address,
              lat,
              lng,
              status: normalizeStatus(loc.status),
              photos: {
                closed: loc.photos?.closed || null,
                purged: loc.photos?.purged || null,
                restored: loc.photos?.restored || null
              },
              updatedAt: loc.updatedAt || null
            };
          })
          .filter(Boolean);
        setLocations(apiLocations);

        const initialRecords = {};
        apiLocations.forEach((loc) => {
          initialRecords[loc.id] = {
            status: loc.status,
            photos: { ...loc.photos },
            updatedAt: loc.updatedAt
          };
        });
        hasFittedBoundsRef.current = false;
        setRecords(initialRecords);
        recordsRef.current = initialRecords;
      })
      .catch((err) => {
        console.error("Failed loading API map data", err);
      })
      .finally(() => {
        setMapDataLoading(false);
      });
  }, []);

  useEffect(() => {
    const token = import.meta.env.VITE_MAPBOX_TOKEN;
    if (!token || !mapContainerRef.current || mapRef.current) return;
    mapboxgl.accessToken = token;

    const map = new mapboxgl.Map({
      container: mapContainerRef.current,
      style: "mapbox://styles/mapbox/satellite-streets-v12",
      center: [DEFAULT_INCIDENT.lng, DEFAULT_INCIDENT.lat],
      zoom: 14
    });
    mapRef.current = map;
    hoverPopupRef.current = new mapboxgl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 16
    });

    map.addControl(new mapboxgl.NavigationControl(), "top-right");
    map.on("load", () => {
      setMapLoaded(true);
    });

    return () => {
      homeMarkersRef.current.forEach((m) => m.remove());
      homeMarkersRef.current.clear();
      hoverPopupRef.current?.remove();
      hoverPopupRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!mapLoaded) return;
    if (!hasValidCoordinates(incident)) return;
    const incidentLat = Number(incident.lat);
    const incidentLng = Number(incident.lng);

    const radiusGeoJson = createCircleGeoJSON(incidentLng, incidentLat, radiusMiles);
    if (map.getSource("radius-circle")) {
      map.getSource("radius-circle").setData(radiusGeoJson);
    } else {
      map.addSource("radius-circle", {
        type: "geojson",
        data: radiusGeoJson
      });

      map.addLayer({
        id: "radius-fill",
        type: "fill",
        source: "radius-circle",
        paint: {
          "fill-color": "#8e24aa",
          "fill-opacity": 0.12
        }
      });

      map.addLayer({
        id: "radius-outline",
        type: "line",
        source: "radius-circle",
        paint: {
          "line-color": "#8e24aa",
          "line-width": 2
        }
      });
    }

    if (!incidentMarkerRef.current) {
      incidentMarkerRef.current = new mapboxgl.Marker({
        element: markerEl(INCIDENT_MARKER_COLOR, "I", "incident")
      });
      incidentMarkerRef.current.setLngLat([incidentLng, incidentLat]);
      incidentMarkerRef.current.addTo(map);
    }
    resetIncidentMarkerElement(incidentMarkerRef.current);
    incidentMarkerRef.current
      .setLngLat([incidentLng, incidentLat])
      .setPopup(
        new mapboxgl.Popup({ offset: 25 }).setHTML(
          `<strong>Incident</strong><br/>${incident.address || ""}`
        )
      );

    if (hasValidCoordinates(icp)) {
      let icpLat = Number(icp.lat);
      let icpLng = Number(icp.lng);
      if (areSameCoordinates(incident, icp)) {
        // If ICP and Incident are identical, nudge ICP slightly so both markers stay visible.
        icpLat += 0.00018;
        icpLng += 0.00018;
      }
      if (!icpMarkerRef.current) {
        icpMarkerRef.current = new mapboxgl.Marker({ element: markerEl("#1565c0", "C", "icp") });
        icpMarkerRef.current.setLngLat([icpLng, icpLat]);
        icpMarkerRef.current.addTo(map);
      }
      icpMarkerRef.current
        .setLngLat([icpLng, icpLat])
        .setPopup(new mapboxgl.Popup({ offset: 25 }).setHTML(`<strong>ICP</strong><br/>${icp.address || ""}`));
    }
  }, [incident, icp, radiusMiles, mapLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || locations.length === 0) return;
    if (homeMarkersRef.current.size > 0) return;

    locations.forEach((home) => {
      if (!hasValidCoordinates(home)) return;
      const rec = records[home.id] || { status: "NotStarted" };
      const color = STATUS_COLORS[rec.status] || STATUS_COLORS.NotStarted;
      const el = markerEl(color);
      const homeLat = Number(home.lat);
      const homeLng = Number(home.lng);
      const marker = new mapboxgl.Marker({ element: el })
        .setLngLat([homeLng, homeLat])
        .addTo(map);

      el.addEventListener("click", () => {
        setPhotoFile(null);
        setSelectedId(home.id);
      });

      el.addEventListener("mouseenter", () => {
        const popup = hoverPopupRef.current;
        if (!popup) return;
        popup
          .setLngLat([homeLng, homeLat])
          .setHTML(getHoverPopupHtml(home, recordsRef.current[home.id]))
          .addTo(map);
      });

      el.addEventListener("mouseleave", () => {
        hoverPopupRef.current?.remove();
      });

      homeMarkersRef.current.set(home.id, marker);
    });
  }, [locations]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || hasFittedBoundsRef.current) return;
    if (!hasValidCoordinates(incident)) return;

    const bounds = new mapboxgl.LngLatBounds().extend([Number(incident.lng), Number(incident.lat)]);
    if (hasValidCoordinates(icp)) {
      bounds.extend([Number(icp.lng), Number(icp.lat)]);
    }
    locations.forEach((home) => {
      if (hasValidCoordinates(home)) {
        bounds.extend([Number(home.lng), Number(home.lat)]);
      }
    });

    map.fitBounds(bounds, { padding: 60, duration: 0 });
    hasFittedBoundsRef.current = true;
  }, [mapLoaded, incident, icp, locations]);

  useEffect(() => {
    homeMarkersRef.current.forEach((marker, homeId) => {
      const status = records[homeId]?.status || "NotStarted";
      const color = STATUS_COLORS[status] || STATUS_COLORS.NotStarted;
      marker.getElement().style.background = color;
    });
  }, [records]);

  const counts = useMemo(() => {
    const base = { NotStarted: 0, Closed: 0, Purged: 0, Restored: 0, NA: 0 };
    locations.forEach((loc) => {
      const st = normalizeStatus(records[loc.id]?.status);
      if (base[st] !== undefined) base[st] += 1;
      else base.NotStarted += 1;
    });
    return base;
  }, [locations, records]);

  const isMapLoading = mapDataLoading || !mapLoaded;

  async function onSaveDrawerStatus() {
    if (!selectedLocation || !selectedRecord) return;
    const upcoming = drawerPendingStatus;
    if (upcoming == null || upcoming === selectedRecord.status) return;
    if (!canTransitionTo(selectedRecord.status, upcoming)) return;

    setStatusUpdating(true);
    setStatusError(null);

    const url = locationStatusUpdateUrl(selectedLocation.id);
    const formData = new FormData();
    formData.append("toStatus", upcoming);
    if (photoFile) {
      formData.append("photo", photoFile);
    }
    console.log('status url~~~~', url);
    try {
      const res = await fetch(url, {
        method: STATUS_UPDATE_METHOD,
        body: formData,
        credentials: "same-origin",
        headers: {
          Accept: "application/json"
        }
      });

      const text = await res.text();
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = null;
        }
      }

      if (!res.ok) {
        const msg =
          (payload && (payload.message || payload.title || payload.error)) ||
          text ||
          `Request failed (${res.status})`;
        throw new Error(typeof msg === "string" ? msg : "Request failed");
      }

      let merged = mergeStatusApiPayload(selectedRecord, upcoming, payload);

      const photoKey = statusToPhotoKey(upcoming);
      if (photoFile && photoKey && !merged.photos[photoKey]) {
        merged.photos[photoKey] = await toBase64(photoFile);
      }

      setRecords((prev) => ({ ...prev, [selectedLocation.id]: merged }));
      setLocations((prev) =>
        prev.map((loc) =>
          loc.id === selectedLocation.id
            ? {
                ...loc,
                status: merged.status,
                photos: { ...merged.photos },
                updatedAt: merged.updatedAt
              }
            : loc
        )
      );
      setPhotoFile(null);
      setDrawerPendingStatus(null);
    } catch (err) {
      console.error("Status update failed", err);
      setStatusError(err?.message || "Could not update status.");
    } finally {
      setStatusUpdating(false);
    }
  }

  return (
    <div className="layout">
      <main className="map-wrap">
        <div ref={mapContainerRef} className="map"></div>
        {isMapLoading && (
          <div className="map-loading-overlay" role="status" aria-live="polite">
            <div className="map-loading-spinner" aria-hidden></div>
            <p className="map-loading-text">Loading map data...</p>
          </div>
        )}

        <div className="command-overlay" aria-label="Map legend and status">
          {!import.meta.env.VITE_MAPBOX_TOKEN && (
            <div className="floating-card floating-card--warning">
              <p className="warning warning--overlay">
                Add <code>VITE_MAPBOX_TOKEN</code> in <code>.env</code> before running.
              </p>
            </div>
          )}

          <div className="floating-card">
            <h2 className="floating-card__title">Legend</h2>
            <div className="legend legend--overlay">
              <div><span className="dot incident"></span> Incident</div>
              <div><span className="dot icp"></span> ICP</div>
              <div><span className="dot not-started"></span> Not Started</div>
              <div><span className="dot closed"></span> Closed</div>
              <div><span className="dot purged"></span> Purged</div>
              <div><span className="dot restored"></span> Restored</div>
              <div><span className="dot na"></span> N/A</div>
            </div>
          </div>

          <div className="floating-card">
            <h2 className="floating-card__title">Status summary</h2>
            <dl className="stats-grid">
              <div className="stats-grid__row">
                <dt>Total Homes</dt>
                <dd>{locations.length}</dd>
              </div>
              <div className="stats-grid__row">
                <dt>Not Started</dt>
                <dd style={{ color: STATUS_COLORS.NotStarted }}>{counts.NotStarted}</dd>
              </div>
              <div className="stats-grid__row">
                <dt>Closed</dt>
                <dd style={{ color: STATUS_COLORS.Closed }}>{counts.Closed}</dd>
              </div>
              <div className="stats-grid__row">
                <dt>Purged</dt>
                <dd style={{ color: STATUS_COLORS.Purged }}>{counts.Purged}</dd>
              </div>
              <div className="stats-grid__row">
                <dt>Restored</dt>
                <dd style={{ color: STATUS_COLORS.Restored }}>{counts.Restored}</dd>
              </div>
              <div className="stats-grid__row">
                <dt>N/A</dt>
                <dd style={{ color: STATUS_COLORS.NA }}>{counts.NA}</dd>
              </div>
            </dl>
          </div>
        </div>
        {selectedLocation && selectedRecord && (
          <div className="drawer drawer--modal">
            <button
              type="button"
              className="drawer-close drawer-close--modal"
              onClick={() => setSelectedId(null)}
              aria-label="Close panel"
              title="Close"
            >
              &times;
            </button>

            <header className="drawer-head">
              <div className="drawer-title-row">
                <div className="drawer-head-icon" aria-hidden>
                  <FontAwesomeIcon icon={faHouse} className="drawer-head-icon__fa" />
                </div>
                <div className="drawer-title-block">
                  <h2 className="drawer-title">Home {selectedLocation.id}</h2>
                  <p className="drawer-coords">
                    Lat: {Number(selectedLocation.lat).toFixed(6)}, Lng:{" "}
                    {Number(selectedLocation.lng).toFixed(6)}
                  </p>
                </div>
              </div>
            </header>

            <section className="drawer-section">
              <h3 className="drawer-section__title">Update Status</h3>
              <div className="drawer-status-list" role="radiogroup" aria-label="Status">
                {DRAWER_STATUS_OPTIONS.map((opt) => {
                  const isCurrent = selectedRecord.status === opt;
                  const selectable = canTransitionTo(selectedRecord.status, opt);
                  const locked = !isCurrent && !selectable && opt === "Restored";
                  const checked =
                    drawerPendingStatus != null
                      ? drawerPendingStatus === opt
                      : isCurrent;
                  const disabled = isCurrent || !selectable;

                  return (
                    <label
                      key={opt}
                      className={`drawer-status-row ${isCurrent ? "drawer-status-row--current" : ""} ${!selectable && !isCurrent ? "drawer-status-row--locked" : ""}`}
                    >
                      <input
                        type="radio"
                        name="location-status"
                        className="drawer-status-input"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => {
                          if (!disabled) setDrawerPendingStatus(opt);
                        }}
                      />
                      <span className="drawer-status-check" aria-hidden />
                      <span className="drawer-status-label">{STATUS_LABELS[opt]}</span>
                      {locked && (
                        <span className="drawer-status-lock" title="Complete previous steps first" aria-hidden>
                          <FontAwesomeIcon icon={faLock} className="drawer-status-lock__fa" />
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </section>

            <section className="drawer-section">
              <h3 className="drawer-section__title">Photos</h3>
              <div className="drawer-photos">
                <div className="drawer-photo-thumb">
                  {selectedPhotoPreviewUrl ? (
                    <img src={selectedPhotoPreviewUrl} alt="" className="drawer-photo-thumb__img" />
                  ) : (
                    <FontAwesomeIcon icon={faImage} className="drawer-photo-thumb__fa" aria-hidden />
                  )}
                </div>
                <label className="drawer-add-photo" htmlFor="status-photo-upload">
                  <FontAwesomeIcon icon={faCamera} className="drawer-add-photo__fa" aria-hidden />
                  Add Photo
                </label>
                <input
                  id="status-photo-upload"
                  className="file-input-hidden"
                  type="file"
                  accept="image/*"
                  onChange={(e) => setPhotoFile(e.target.files?.[0] || null)}
                />
              </div>
              <div className="drawer-photo-history">
                {["Closed", "Purged", "Restored"].map((step) => {
                  const src = selectedRecord.photos?.[step.toLowerCase()];
                  if (!src) return null;
                  return (
                    <div key={step} className="drawer-photo-history__item">
                      <span className="drawer-photo-history__cap">{step}</span>
                      <img src={src} alt="" className="drawer-photo-history__img" />
                    </div>
                  );
                })}
              </div>
            </section>

            {statusError && <p className="drawer-error">{statusError}</p>}

            <button
              type="button"
              className="drawer-save"
              onClick={onSaveDrawerStatus}
              disabled={
                statusUpdating ||
                drawerPendingStatus == null ||
                drawerPendingStatus === selectedRecord.status ||
                !canTransitionTo(selectedRecord.status, drawerPendingStatus)
              }
            >
              <FontAwesomeIcon icon={faFloppyDisk} className="drawer-save__fa" aria-hidden />
              {statusUpdating ? "Saving…" : "Save Update"}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** Normalize API response after PATCH /api/locations/{id}/status */
function mergeStatusApiPayload(prevRecord, fallbackStatus, apiJson) {
  const root =
    apiJson?.data ??
    apiJson?.Data ??
    apiJson?.result ??
    apiJson?.location ??
    apiJson;

  let status = fallbackStatus;
  let photos = { ...(prevRecord.photos || {}) };
  let updatedAt = new Date().toISOString();

  if (root && typeof root === "object") {
    const st = root.status ?? root.Status ?? root.currentStatus;
    if (st != null) status = normalizeStatus(st);

    const p = root.photos ?? root.Photos;
    if (p && typeof p === "object") {
      photos = {
        closed: p.closed ?? p.Closed ?? photos.closed ?? null,
        purged: p.purged ?? p.Purged ?? photos.purged ?? null,
        restored: p.restored ?? p.Restored ?? photos.restored ?? null
      };
    }

    const ua = root.updatedAt ?? root.UpdatedAt;
    if (ua != null) updatedAt = ua;
  }

  return { status, photos, updatedAt };
}

function getPhotoForCurrentStatus(record) {
  if (!record?.photos || !record?.status) return null;
  if (record.status === "NA" || record.status === "NotStarted") return null;
  if (record.status === "Closed") return record.photos.closed || null;
  if (record.status === "Purged") return record.photos.purged || null;
  if (record.status === "Restored") return record.photos.restored || null;
  return null;
}

function getHoverPopupHtml(home, record) {
  const status = record?.status || "NotStarted";
  const photo = getPhotoForCurrentStatus(record);
  const imageHtml = photo
    ? `<img src="${photo}" alt="Latest status upload" style="width:180px;max-height:120px;object-fit:cover;border-radius:6px;border:1px solid #d1d5db;margin-top:6px;" />`
    : `<div style="margin-top:6px;color:#6b7280;font-size:12px;">No photo uploaded for current status</div>`;

  return `
    <div style="min-width:180px;">
      <div style="font-weight:700;">${home.name} <span style="opacity:.85">(ID ${home.id})</span></div>
      <div style="font-size:12px;color:#374151;">Status: ${STATUS_LABELS[status] || status}</div>
      ${imageHtml}
    </div>
  `;
}
