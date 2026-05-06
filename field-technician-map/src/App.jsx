import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faCamera,
  faFloppyDisk,
  faHouse,
  faImage,
  faLocationArrow,
  faLock
} from "@fortawesome/free-solid-svg-icons";
import mapboxgl from "mapbox-gl";

const DEFAULT_INCIDENT = {
  name: "Incident",
  address: "7748 Crossway Dr, Pico Rivera, CA 90660",
  lat: 33.9734461,
  lng: -118.1080521
};

const STORAGE_KEY = "emergency-map-statuses-v2";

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

function resolveMapDataUrl() {
  const configured = import.meta.env.VITE_MAP_DATA_URL;
  const defaultTemplate =
    "https://scg-api.eztraksoftware.com/api/incidents/{incidentId}/map-data";
  let raw =
    configured && String(configured).trim() !== "" ? String(configured).trim() : defaultTemplate;

  if (raw.includes("{incidentId}") || raw.includes("{id}")) {
    const id = encodeURIComponent(getRuntimeIncidentId());
    raw = raw.replaceAll("{incidentId}", id).replaceAll("{id}", id);
  }

  return devProxyPath(raw);
}

function locationStatusUpdateUrl(locationId) {
  const template =
    import.meta.env.VITE_LOCATION_STATUS_URL_TEMPLATE || "/api/locations/{id}/status";
  let path = String(template)
    .trim()
    .replace("{id}", String(locationId))
    .replace("{locationId}", String(locationId));
  return devProxyPath(path);
}

const STATUS_UPDATE_METHOD = import.meta.env.VITE_LOCATION_STATUS_METHOD || "PATCH";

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

function markerEl(color) {
  const el = document.createElement("div");
  el.className = "marker marker-home";
  el.style.background = color;
  return el;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371008.8;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestPendingHome(userLat, userLng, pendingHomes) {
  let best = null;
  let bestD = Infinity;
  for (const h of pendingHomes) {
    const d = haversineMeters(userLat, userLng, Number(h.lat), Number(h.lng));
    if (d < bestD) {
      bestD = d;
      best = h;
    }
  }
  return best;
}

function openDrivingDirections(fromLat, fromLng, toLat, toLng) {
  const o = `${fromLat},${fromLng}`;
  const d = `${toLat},${toLng}`;
  const url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(o)}&destination=${encodeURIComponent(d)}&travelmode=driving`;
  window.open(url, "_blank", "noopener,noreferrer");
}

export default function App() {
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const homeMarkersRef = useRef(new Map());
  const hasFittedBoundsRef = useRef(false);

  const [records, setRecords] = useState(() => readStoredRecords());
  const [incident, setIncident] = useState(DEFAULT_INCIDENT);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [mapDataLoading, setMapDataLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [locations, setLocations] = useState([]);
  const [photoFile, setPhotoFile] = useState(null);
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [statusError, setStatusError] = useState(null);
  const [drawerPendingStatus, setDrawerPendingStatus] = useState(null);
  const [navHint, setNavHint] = useState(null);

  useEffect(() => {
    setStatusError(null);
    setDrawerPendingStatus(null);
  }, [selectedId]);

  const pendingHomes = useMemo(
    () =>
      locations.filter((loc) => normalizeStatus(records[loc.id]?.status) === "NotStarted"),
    [locations, records]
  );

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
      })
      .catch((err) => {
        console.error("Failed loading API map data", err);
      })
      .finally(() => {
        setMapDataLoading(false);
      });
  }, []);

  useEffect(() => {
    if (selectedId == null) return;
    const st = normalizeStatus(records[selectedId]?.status);
    if (st !== "NotStarted") {
      setSelectedId(null);
    }
  }, [selectedId, records]);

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

    map.addControl(new mapboxgl.NavigationControl(), "top-right");
    map.on("load", () => {
      setMapLoaded(true);
    });

    return () => {
      homeMarkersRef.current.forEach((m) => m.remove());
      homeMarkersRef.current.clear();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;

    const pendingIds = new Set(pendingHomes.map((h) => h.id));

    homeMarkersRef.current.forEach((marker, id) => {
      if (!pendingIds.has(id)) {
        marker.remove();
        homeMarkersRef.current.delete(id);
      }
    });

    pendingHomes.forEach((home) => {
      if (homeMarkersRef.current.has(home.id)) return;
      const el = markerEl(STATUS_COLORS.NotStarted);
      const homeLng = Number(home.lng);
      const homeLat = Number(home.lat);
      const marker = new mapboxgl.Marker({ element: el }).setLngLat([homeLng, homeLat]).addTo(map);

      el.addEventListener("click", () => {
        setPhotoFile(null);
        setSelectedId(home.id);
      });

      homeMarkersRef.current.set(home.id, marker);
    });
  }, [mapLoaded, pendingHomes]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || hasFittedBoundsRef.current) return;

    if (pendingHomes.length === 0) {
      if (hasValidCoordinates(incident)) {
        map.jumpTo({ center: [Number(incident.lng), Number(incident.lat)], zoom: 14 });
      }
      hasFittedBoundsRef.current = true;
      return;
    }

    const bounds = new mapboxgl.LngLatBounds();
    pendingHomes.forEach((h) => {
      bounds.extend([Number(h.lng), Number(h.lat)]);
    });
    map.fitBounds(bounds, { padding: { top: 100, bottom: 120, left: 40, right: 40 }, duration: 0 });
    hasFittedBoundsRef.current = true;
  }, [mapLoaded, incident, pendingHomes]);

  const onNearestPendingDirections = useCallback(() => {
    setNavHint(null);
    if (pendingHomes.length === 0) {
      setNavHint("No pending (red) homes on this incident.");
      return;
    }
    if (!navigator.geolocation) {
      setNavHint("Location is not available on this device.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        const nearest = findNearestPendingHome(latitude, longitude, pendingHomes);
        if (!nearest) {
          setNavHint("Could not pick a nearest home.");
          return;
        }
        openDrivingDirections(latitude, longitude, Number(nearest.lat), Number(nearest.lng));
        setSelectedId(nearest.id);
        mapRef.current?.flyTo({
          center: [Number(nearest.lng), Number(nearest.lat)],
          zoom: 16,
          essential: true
        });
      },
      (err) => {
        setNavHint(
          err.code === 1 ? "Location permission denied." : "Could not read your location."
        );
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }, [pendingHomes]);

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
    <div className="field-layout">
      <main className="field-map-wrap">
        <div ref={mapContainerRef} className="field-map" />

        {isMapLoading && (
          <div className="map-loading-overlay" role="status" aria-live="polite">
            <div className="map-loading-spinner" aria-hidden></div>
            <p className="map-loading-text">Loading…</p>
          </div>
        )}

        {!import.meta.env.VITE_MAPBOX_TOKEN && (
          <div className="field-token-banner" role="status">
            Add <code>VITE_MAPBOX_TOKEN</code> to the project <code>.env</code> (repo root).
          </div>
        )}

        {!mapDataLoading && pendingHomes.length === 0 && (
          <div className="field-empty-banner" role="status">
            No pending homes — everything here is past &quot;Not Started&quot;.
          </div>
        )}

        <div className="field-actions" aria-label="Field actions">
          <button
            type="button"
            className="field-action-btn"
            onClick={onNearestPendingDirections}
            disabled={pendingHomes.length === 0}
          >
            <FontAwesomeIcon icon={faLocationArrow} className="field-action-btn__icon" aria-hidden />
            Directions to nearest pending
          </button>
          {navHint && (
            <p className="field-action-hint" role="status">
              {navHint}
            </p>
          )}
        </div>

        {selectedLocation && selectedRecord && (
          <div className="drawer drawer--modal field-drawer">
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
                  <h2 className="drawer-title">{selectedLocation.name}</h2>
                  <p className="drawer-coords">
                    Home {selectedLocation.id}
                    {selectedLocation.address ? ` · ${selectedLocation.address}` : ""}
                  </p>
                </div>
              </div>
            </header>

            <section className="drawer-section">
              <h3 className="drawer-section__title">Status</h3>
              <p className="field-status-pill">
                Current:{" "}
                <strong style={{ color: STATUS_COLORS[selectedRecord.status] }}>
                  {STATUS_LABELS[selectedRecord.status] || selectedRecord.status}
                </strong>
              </p>
              <div className="drawer-status-list" role="radiogroup" aria-label="Update status">
                {DRAWER_STATUS_OPTIONS.map((opt) => {
                  const isCurrent = selectedRecord.status === opt;
                  const selectable = canTransitionTo(selectedRecord.status, opt);
                  const locked = !isCurrent && !selectable && opt === "Restored";
                  const checked =
                    drawerPendingStatus != null ? drawerPendingStatus === opt : isCurrent;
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
                        <span
                          className="drawer-status-lock"
                          title="Complete previous steps first"
                          aria-hidden
                        >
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
                  Add photo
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
              {statusUpdating ? "Saving…" : "Save update"}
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
