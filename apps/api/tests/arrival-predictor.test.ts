
import { describe, expect, it } from "vitest";
import {
  predictCustomerArrival,
  predictTravelTimeMinutes,
} from "../src/ml/arrival-predictor.js";

const travelDate = new Date(2026, 11, 11, 18, 0, 0);

const validInput = {
  distanceKm: 5,
  averageSpeedKmph: 30,
  trafficLevel: "medium" as const,
  travelDate,
};

describe("Arrival prediction model", () => {
  it("returns a finite, positive travel-time prediction", () => {
    const prediction = predictTravelTimeMinutes(validInput);

    expect(Number.isFinite(prediction)).toBe(true);
    expect(prediction).toBeGreaterThan(0);
  });

  it("produces deterministic predictions for identical inputs", () => {
    const first = predictTravelTimeMinutes(validInput);
    const second = predictTravelTimeMinutes(validInput);

    expect(first).toBe(second);
  });

  it("returns the expected arrival prediction metadata", () => {
    const result = predictCustomerArrival(validInput);

    expect(result.travelTimeMinutes).toBeGreaterThan(0);
    expect(result.modelAlgorithm).toBe("RandomForestRegressor");
    expect(result.modelUsesSyntheticData).toBe(true);
    expect(result.estimatedArrivalAt).toBeInstanceOf(Date);
  });

  it("calculates arrival time from the supplied travel date", () => {
    const result = predictCustomerArrival(validInput);

    const expectedArrival =
      travelDate.getTime() + result.travelTimeMinutes * 60_000;

    expect(result.estimatedArrivalAt.getTime()).toBe(expectedArrival);
  });

  it("rejects zero, negative, and non-finite distances", () => {
    expect(() =>
      predictTravelTimeMinutes({ ...validInput, distanceKm: 0 }),
    ).toThrow("Distance must be a positive finite number.");

    expect(() =>
      predictTravelTimeMinutes({ ...validInput, distanceKm: -5 }),
    ).toThrow("Distance must be a positive finite number.");

    expect(() =>
      predictTravelTimeMinutes({
        ...validInput,
        distanceKm: Number.NaN,
      }),
    ).toThrow("Distance must be a positive finite number.");
  });

  it("rejects invalid average speeds", () => {
    expect(() =>
      predictTravelTimeMinutes({
        ...validInput,
        averageSpeedKmph: 0,
      }),
    ).toThrow("Average speed must be a positive finite number.");

    expect(() =>
      predictTravelTimeMinutes({
        ...validInput,
        averageSpeedKmph: -10,
      }),
    ).toThrow("Average speed must be a positive finite number.");
  });

  it("rejects unsupported traffic levels", () => {
    expect(() =>
      predictTravelTimeMinutes({
        ...validInput,
        trafficLevel: "heavy" as "medium",
      }),
    ).toThrow("Invalid traffic level.");
  });

  it("rejects invalid travel dates", () => {
    expect(() =>
      predictTravelTimeMinutes({
        ...validInput,
        travelDate: new Date("invalid-date"),
      }),
    ).toThrow("Invalid travel date.");
  });
});
