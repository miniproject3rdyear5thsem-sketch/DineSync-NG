
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getTomTomRoute,
  type Coordinates,
} from "../src/services/tomtom-routing.service.js";

const origin: Coordinates = {
  latitude: 12.2958,
  longitude: 76.6394,
};

const destination: Coordinates = {
  latitude: 12.9716,
  longitude: 77.5946,
};

const fetchMock = vi.fn<typeof fetch>();

function createTomTomResponse(
  trafficDelaySeconds = 150,
  distanceMeters = 10_000,
  noTrafficDurationSeconds = 1_000,
): Response {
  return new Response(
    JSON.stringify({
      routes: [
        {
          summary: {
            lengthInMeters: distanceMeters,
            travelTimeInSeconds:
              noTrafficDurationSeconds + trafficDelaySeconds,
            noTrafficTravelTimeInSeconds:
              noTrafficDurationSeconds,
            trafficDelayInSeconds: trafficDelaySeconds,
          },
        },
      ],
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
      },
    },
  );
}

describe("TomTom Routing Service", () => {
  beforeEach(() => {
    vi.stubEnv("TOMTOM_API_KEY", "test-tomtom-api-key");
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns null when the TomTom API key is missing", async () => {
    vi.stubEnv("TOMTOM_API_KEY", "");

    const result = await getTomTomRoute(origin, destination);

    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calculates road distance, speed and traffic information", async () => {
    fetchMock.mockResolvedValue(createTomTomResponse());

    const result = await getTomTomRoute(origin, destination);

    expect(result).toEqual({
      distanceMeters: 10_000,
      distanceKm: 10,
      trafficAwareDurationSeconds: 1_150,
      noTrafficDurationSeconds: 1_000,
      averageSpeedKmph: 36,
      trafficDelaySeconds: 150,
      trafficLevel: "medium",
    });
  });

  it("sends the expected TomTom routing request", async () => {
    fetchMock.mockResolvedValue(createTomTomResponse());

    await getTomTomRoute(origin, destination);

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const requestedUrl = new URL(
      String(fetchMock.mock.calls[0]?.[0]),
    );

    expect(requestedUrl.hostname).toBe("api.tomtom.com");
    expect(requestedUrl.searchParams.get("traffic")).toBe("true");
    expect(
      requestedUrl.searchParams.get("computeTravelTimeFor"),
    ).toBe("all");
    expect(requestedUrl.searchParams.get("key")).toBe(
      "test-tomtom-api-key",
    );
  });

  it.each([
    { delay: 50, expected: "low" },
    { delay: 150, expected: "medium" },
    { delay: 400, expected: "high" },
  ] as const)(
    "classifies traffic delay of $delay seconds as $expected",
    async ({ delay, expected }) => {
      fetchMock.mockResolvedValue(createTomTomResponse(delay));

      const result = await getTomTomRoute(origin, destination);

      expect(result?.trafficLevel).toBe(expected);
    },
  );

  it("rejects invalid origin coordinates", async () => {
    const invalidOrigin: Coordinates = {
      latitude: 100,
      longitude: 76.6394,
    };

    await expect(
      getTomTomRoute(invalidOrigin, destination),
    ).rejects.toThrow("Invalid route coordinates.");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid destination coordinates", async () => {
    const invalidDestination: Coordinates = {
      latitude: 12.9716,
      longitude: 200,
    };

    await expect(
      getTomTomRoute(origin, invalidDestination),
    ).rejects.toThrow("Invalid route coordinates.");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws an error when TomTom returns an unsuccessful response", async () => {
    fetchMock.mockResolvedValue(
      new Response("Service unavailable", {
        status: 503,
      }),
    );

    await expect(
      getTomTomRoute(origin, destination),
    ).rejects.toThrow(
      "TomTom routing request failed with status 503.",
    );
  });

  it("rejects an invalid TomTom route response", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          routes: [],
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
          },
        },
      ),
    );

    await expect(
      getTomTomRoute(origin, destination),
    ).rejects.toThrow(
      "TomTom returned an invalid route summary.",
    );
  });
});
