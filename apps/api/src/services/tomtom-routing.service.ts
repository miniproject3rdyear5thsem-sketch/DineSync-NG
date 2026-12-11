
export type TrafficLevel = "low" | "medium" | "high";

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface TomTomRouteResult {
  distanceMeters: number;
  distanceKm: number;
  trafficAwareDurationSeconds: number;
  noTrafficDurationSeconds: number;
  averageSpeedKmph: number;
  trafficDelaySeconds: number;
  trafficLevel: TrafficLevel;
}

interface TomTomResponse {
  routes?: Array<{
    summary?: {
      lengthInMeters?: number;
      travelTimeInSeconds?: number;
      trafficDelayInSeconds?: number;
      noTrafficTravelTimeInSeconds?: number;
    };
  }>;
}

const TOMTOM_ROUTING_URL =
  "https://api.tomtom.com/routing/1/calculateRoute";

const REQUEST_TIMEOUT_MS = 10_000;

function validateCoordinates(point: Coordinates): void {
  if (
    !Number.isFinite(point.latitude) ||
    !Number.isFinite(point.longitude) ||
    point.latitude < -90 ||
    point.latitude > 90 ||
    point.longitude < -180 ||
    point.longitude > 180
  ) {
    throw new Error("Invalid route coordinates.");
  }
}

function resolveTrafficLevel(
  trafficDelaySeconds: number,
  noTrafficDurationSeconds: number,
): TrafficLevel {
  if (noTrafficDurationSeconds <= 0) {
    return "low";
  }

  const trafficRatio =
    trafficDelaySeconds / noTrafficDurationSeconds;

  if (trafficRatio >= 0.3) {
    return "high";
  }

  if (trafficRatio >= 0.1) {
    return "medium";
  }

  return "low";
}

export async function getTomTomRoute(
  origin: Coordinates,
  destination: Coordinates,
): Promise<TomTomRouteResult | null> {
  validateCoordinates(origin);
  validateCoordinates(destination);

  const apiKey = process.env.TOMTOM_API_KEY;

  if (!apiKey) {
    return null;
  }

  const routeCoordinates =
    `${origin.latitude},${origin.longitude}:` +
    `${destination.latitude},${destination.longitude}`;

  const url = new URL(
    `${TOMTOM_ROUTING_URL}/${routeCoordinates}/json`,
  );

  url.searchParams.set("traffic", "true");
  url.searchParams.set("computeTravelTimeFor", "all");
  url.searchParams.set("key", apiKey);

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `TomTom routing request failed with status ${response.status}.`,
    );
  }

  const data = (await response.json()) as TomTomResponse;
  const summary = data.routes?.[0]?.summary;

  const distanceMeters = summary?.lengthInMeters;
  const trafficAwareDurationSeconds =
    summary?.travelTimeInSeconds;
  const noTrafficDurationSeconds =
    summary?.noTrafficTravelTimeInSeconds;
  const trafficDelaySeconds =
    summary?.trafficDelayInSeconds;

  if (
    !Number.isFinite(distanceMeters) ||
    !Number.isFinite(trafficAwareDurationSeconds) ||
    !Number.isFinite(noTrafficDurationSeconds) ||
    !Number.isFinite(trafficDelaySeconds) ||
    distanceMeters! <= 0 ||
    trafficAwareDurationSeconds! <= 0 ||
    noTrafficDurationSeconds! <= 0
  ) {
    throw new Error("TomTom returned an invalid route summary.");
  }

  const distance = distanceMeters as number;
  const noTrafficDuration =
    noTrafficDurationSeconds as number;
  const trafficDelay = Math.max(
    0,
    trafficDelaySeconds as number,
  );

  const averageSpeedKmph =
    (distance / noTrafficDuration) * 3.6;

  if (
    !Number.isFinite(averageSpeedKmph) ||
    averageSpeedKmph <= 0
  ) {
    throw new Error("TomTom returned an invalid average speed.");
  }

  return {
    distanceMeters: Math.round(distance),
    distanceKm: Number((distance / 1000).toFixed(3)),
    trafficAwareDurationSeconds: Math.round(
      trafficAwareDurationSeconds as number,
    ),
    noTrafficDurationSeconds: Math.round(noTrafficDuration),
    averageSpeedKmph: Number(averageSpeedKmph.toFixed(2)),
    trafficDelaySeconds: Math.round(trafficDelay),
    trafficLevel: resolveTrafficLevel(
      trafficDelay,
      noTrafficDuration,
    ),
  };
}
