function positiveConfig(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number.`);
  }
  return value;
}

const approachingMeters = positiveConfig("GPS_APPROACHING_METERS", 5000);
const nearbyMeters = positiveConfig("GPS_NEARBY_METERS", 500);
const arrivedMeters = positiveConfig("GPS_ARRIVED_METERS", 100);

if (!(approachingMeters > nearbyMeters && nearbyMeters > arrivedMeters)) {
  throw new Error("GPS thresholds must satisfy APPROACHING > NEARBY > ARRIVED.");
}

export const GPS_CONFIG = Object.freeze({
  approachingMeters,
  nearbyMeters,
  arrivedMeters,
  maxAccuracyMeters: positiveConfig("GPS_MAX_ACCURACY_METERS", 50),
  maxSampleAgeSeconds: positiveConfig("GPS_MAX_SAMPLE_AGE_SECONDS", 120),
  fallbackSpeedMetersPerSecond: positiveConfig("GPS_FALLBACK_SPEED_MPS", 8),
  hysteresisRatio: 1.2,
});

const earthRadiusMeters = 6_371_000;

export type ArrivalStatus =
  | "NOT_STARTED"
  | "TRACKING"
  | "APPROACHING"
  | "NEARBY"
  | "ARRIVED";

export interface GpsSample {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  speedMetersPerSecond?: number;
  headingDegrees?: number;
  recordedAt?: Date;
}

export function haversineDistanceMeters(
  latitude1: number,
  longitude1: number,
  latitude2: number,
  longitude2: number,
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRadians(latitude2 - latitude1);
  const dLon = toRadians(longitude2 - longitude1);
  const lat1 = toRadians(latitude1);
  const lat2 = toRadians(latitude2);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * earthRadiusMeters * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function validateGpsSample(
  sample: GpsSample,
  now = new Date(),
): string | null {
  if (
    !Number.isFinite(sample.latitude) ||
    sample.latitude < -90 ||
    sample.latitude > 90
  ) return "Latitude must be between -90 and 90.";

  if (
    !Number.isFinite(sample.longitude) ||
    sample.longitude < -180 ||
    sample.longitude > 180
  ) return "Longitude must be between -180 and 180.";

  if (
    sample.accuracyMeters !== undefined &&
    (!Number.isFinite(sample.accuracyMeters) ||
      sample.accuracyMeters < 0 ||
      sample.accuracyMeters > GPS_CONFIG.maxAccuracyMeters)
  ) return `GPS accuracy must be at most ${GPS_CONFIG.maxAccuracyMeters} metres.`;

  if (
    sample.speedMetersPerSecond !== undefined &&
    (!Number.isFinite(sample.speedMetersPerSecond) ||
      sample.speedMetersPerSecond < 0 ||
      sample.speedMetersPerSecond > 55)
  ) return "GPS speed is outside the accepted range.";

  if (
    sample.headingDegrees !== undefined &&
    (!Number.isFinite(sample.headingDegrees) ||
      sample.headingDegrees < 0 ||
      sample.headingDegrees >= 360)
  ) return "Heading must be between 0 and 359.999 degrees.";

  const recordedAt = sample.recordedAt ?? now;
  if (Number.isNaN(recordedAt.getTime())) return "Invalid GPS timestamp.";
  const ageSeconds = (now.getTime() - recordedAt.getTime()) / 1000;
  if (ageSeconds > GPS_CONFIG.maxSampleAgeSeconds || ageSeconds < -30) {
    return "GPS sample is stale or its timestamp is in the future.";
  }

  return null;
}

export function estimateArrival(
  distanceMeters: number,
  reportedSpeedMetersPerSecond?: number | null,
  now = new Date(),
): { estimatedTravelMinutes: number; estimatedArrivalAt: Date; speedMetersPerSecond: number } {
  const speed =
    reportedSpeedMetersPerSecond !== undefined &&
    reportedSpeedMetersPerSecond !== null &&
    reportedSpeedMetersPerSecond >= 1 &&
    reportedSpeedMetersPerSecond <= 40
      ? reportedSpeedMetersPerSecond
      : GPS_CONFIG.fallbackSpeedMetersPerSecond;

  const minutes = Math.max(0, Math.ceil(distanceMeters / speed / 60));
  return {
    estimatedTravelMinutes: minutes,
    estimatedArrivalAt: new Date(now.getTime() + minutes * 60_000),
    speedMetersPerSecond: speed,
  };
}

const statusRank: Record<ArrivalStatus, number> = {
  NOT_STARTED: 0,
  TRACKING: 1,
  APPROACHING: 2,
  NEARBY: 3,
  ARRIVED: 4,
};

/**
 * Requires two consecutive valid samples inside an entry threshold.
 * A 20% exit buffer prevents state flapping near each boundary.
 */
export function resolveArrivalStatus(
  distanceMeters: number,
  previousDistanceMeters: number | null,
  currentStatus: ArrivalStatus,
): ArrivalStatus {
  if (currentStatus === "ARRIVED") return "ARRIVED";

  const prior = previousDistanceMeters;
  const consecutiveWithin = (threshold: number) =>
    distanceMeters <= threshold && prior !== null && prior <= threshold;

  let candidate: ArrivalStatus = "TRACKING";
  if (consecutiveWithin(GPS_CONFIG.arrivedMeters)) candidate = "ARRIVED";
  else if (consecutiveWithin(GPS_CONFIG.nearbyMeters)) candidate = "NEARBY";
  else if (consecutiveWithin(GPS_CONFIG.approachingMeters)) candidate = "APPROACHING";

  if (statusRank[candidate] >= statusRank[currentStatus]) return candidate;

  const exitThreshold =
    currentStatus === "NEARBY"
      ? GPS_CONFIG.nearbyMeters * GPS_CONFIG.hysteresisRatio
      : currentStatus === "APPROACHING"
        ? GPS_CONFIG.approachingMeters * GPS_CONFIG.hysteresisRatio
        : GPS_CONFIG.arrivedMeters * GPS_CONFIG.hysteresisRatio;

  if (distanceMeters > exitThreshold && prior !== null && prior > exitThreshold) {
    return currentStatus === "NEARBY" ? "APPROACHING" : "TRACKING";
  }
  return currentStatus;
}
