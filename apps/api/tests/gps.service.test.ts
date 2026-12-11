import { describe, expect, it } from "vitest";
import {
  estimateArrival,
  haversineDistanceMeters,
  resolveArrivalStatus,
  validateGpsSample,
} from "../src/services/gps.service.js";

describe("GPS service", () => {
  it("calculates zero distance for identical coordinates", () => {
    expect(haversineDistanceMeters(12.9716, 77.5946, 12.9716, 77.5946)).toBe(0);
  });

  it("calculates a realistic distance between two coordinates", () => {
    const distance = haversineDistanceMeters(12.9716, 77.5946, 12.2958, 76.6394);
    expect(distance).toBeGreaterThan(125_000);
    expect(distance).toBeLessThan(135_000);
  });

  it("rejects invalid coordinates and inaccurate readings", () => {
    expect(validateGpsSample({ latitude: 91, longitude: 0, accuracyMeters: 5 })).toContain("Latitude");
    expect(validateGpsSample({ latitude: 0, longitude: 181, accuracyMeters: 5 })).toContain("Longitude");
    expect(validateGpsSample({ latitude: 0, longitude: 0, accuracyMeters: 80 })).toContain("accuracy");
  });

  it("rejects stale timestamps", () => {
    const now = new Date("2026-12-11T12:00:00.000Z");
    expect(validateGpsSample({
      latitude: 0,
      longitude: 0,
      accuracyMeters: 5,
      recordedAt: new Date("2026-12-11T11:55:00.000Z"),
    }, now)).toContain("stale");
  });

  it("uses reported speed when reliable and fallback speed otherwise", () => {
    const now = new Date("2026-12-11T12:00:00.000Z");
    const reported = estimateArrival(6000, 10, now);
    const fallback = estimateArrival(6000, 0.2, now);
    expect(reported.estimatedTravelMinutes).toBe(10);
    expect(fallback.estimatedTravelMinutes).toBe(13);
    expect(reported.estimatedArrivalAt.getTime()).toBeGreaterThan(now.getTime());
  });

  it("requires two consecutive readings to enter proximity states", () => {
    expect(resolveArrivalStatus(4000, null, "TRACKING")).toBe("TRACKING");
    expect(resolveArrivalStatus(4000, 4500, "TRACKING")).toBe("APPROACHING");
    expect(resolveArrivalStatus(400, 450, "APPROACHING")).toBe("NEARBY");
    expect(resolveArrivalStatus(80, 90, "NEARBY")).toBe("ARRIVED");
  });

  it("retains state within the hysteresis buffer and keeps ARRIVED stable", () => {
    expect(resolveArrivalStatus(550, 540, "NEARBY")).toBe("NEARBY");
    expect(resolveArrivalStatus(700, 750, "NEARBY")).toBe("APPROACHING");
    expect(resolveArrivalStatus(5000, 5100, "ARRIVED")).toBe("ARRIVED");
  });
});
