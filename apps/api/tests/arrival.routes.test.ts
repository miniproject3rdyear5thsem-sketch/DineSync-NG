
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import jwt from "@fastify/jwt";

type TransactionMock = {
  reservationLocationUpdate: {
    create: ReturnType<typeof vi.fn>;
  };
  reservation: {
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
};

const { prismaMock, txMock } = vi.hoisted(() => {
  const tx = {
    reservationLocationUpdate: { create: vi.fn() },
    reservation: {
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  };

  return {
    txMock: tx,
    prismaMock: {
      reservation: {
        findUnique: vi.fn(),
        update: vi.fn(),
        findMany: vi.fn(),
      },
      reservationLocationUpdate: {
        findFirst: vi.fn(),
      },
      restaurantMember: {
        findUnique: vi.fn(),
      },
      $transaction: vi.fn(
        async (callback: (transaction: TransactionMock) => unknown) =>
          callback(tx),
      ),
    },
  };
});

vi.mock("@dinesync/database", () => ({
  prisma: prismaMock,
}));

import arrivalRoutes from "../src/routes/arrival.routes.js";

const JWT_SECRET = "dinesync-test-secret-at-least-32-characters";

const customerId = "11111111-1111-4111-8111-111111111111";
const managerId = "22222222-2222-4222-8222-222222222222";
const restaurantId = "33333333-3333-4333-8333-333333333333";
const reservationId = "44444444-4444-4444-8444-444444444444";

describe("GPS arrival routes", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    vi.clearAllMocks();

    prismaMock.$transaction.mockImplementation(
      async (callback: (transaction: TransactionMock) => unknown) =>
        callback(txMock),
    );

    app = Fastify({ logger: false });

    await app.register(jwt, { secret: JWT_SECRET });
    await app.register(arrivalRoutes, { prefix: "/reservations" });
    await app.ready();
  });

  afterEach(async () => app.close());

  async function token(id = customerId) {
    return app.jwt.sign(
      { email: "test@example.com" },
      { sub: id },
    );
  }

  const auth = (value: string) => ({
    authorization: `Bearer ${value}`,
  });

  it("requires authentication to start tracking", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/reservations/${reservationId}/tracking/start`,
      payload: { consent: true },
    });

    expect(response.statusCode).toBe(401);
  });

  it("requires explicit consent and a confirmed reservation", async () => {
    const jwtToken = await token();

    const response = await app.inject({
      method: "POST",
      url: `/reservations/${reservationId}/tracking/start`,
      headers: auth(jwtToken),
      payload: { consent: false },
    });

    expect(response.statusCode).toBe(400);
  });

  it("starts tracking only for the reservation owner with consent", async () => {
    prismaMock.reservation.findUnique.mockResolvedValue({
      id: reservationId,
      userId: customerId,
      status: "CONFIRMED",
      arrivalStatus: "NOT_STARTED",
      scheduledAt: new Date(),
    });

    prismaMock.reservation.update.mockResolvedValue({});

    const response = await app.inject({
      method: "POST",
      url: `/reservations/${reservationId}/tracking/start`,
      headers: auth(await token()),
      payload: { consent: true },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().tracking).toBe(true);

    expect(prismaMock.reservation.update).toHaveBeenCalledWith({
      where: { id: reservationId },
      data: {
        arrivalStatus: "TRACKING",
        locationTrackingConsentAt: expect.any(Date),
      },
    });
  });

  it("does not reveal another customer's reservation", async () => {
    prismaMock.reservation.findUnique.mockResolvedValue({
      id: reservationId,
      userId: customerId,
      status: "CONFIRMED",
      arrivalStatus: "TRACKING",
    });

    const response = await app.inject({
      method: "GET",
      url: `/reservations/${reservationId}/arrival`,
      headers: auth(await token(managerId)),
    });

    expect(response.statusCode).toBe(404);
  });

  it("rejects inaccurate GPS readings", async () => {
    prismaMock.reservation.findUnique.mockResolvedValue({
      id: reservationId,
      userId: customerId,
      status: "CONFIRMED",
      arrivalStatus: "TRACKING",
      restaurantLocation: {
        latitude: 12.9716,
        longitude: 77.5946,
      },
    });

    const response = await app.inject({
      method: "POST",
      url: `/reservations/${reservationId}/location`,
      headers: auth(await token()),
      payload: {
        latitude: 12.97,
        longitude: 77.59,
        accuracyMeters: 120,
      },
    });

    expect(response.statusCode).toBe(422);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("calculates distance and stores server-derived ETA for valid GPS updates", async () => {
    prismaMock.reservation.findUnique.mockResolvedValue({
      id: reservationId,
      userId: customerId,
      status: "CONFIRMED",
      arrivalStatus: "TRACKING",
      restaurantLocation: {
        latitude: 12.9716,
        longitude: 77.5946,
      },
    });

    prismaMock.reservationLocationUpdate.findFirst.mockResolvedValue(null);

    txMock.reservation.updateMany.mockResolvedValue({ count: 1 });

    txMock.reservationLocationUpdate.create.mockResolvedValue({
      latitude: 12.9716,
      longitude: 77.5946,
      accuracyMeters: 5,
      recordedAt: new Date(),
    });

    const response = await app.inject({
      method: "POST",
      url: `/reservations/${reservationId}/location`,
      headers: auth(await token()),
      payload: {
        latitude: 12.9716,
        longitude: 77.5946,
        accuracyMeters: 5,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().location.distanceMeters).toBe(0);
    expect(response.json().location.estimatedTravelMinutes).toBe(0);
    expect(prismaMock.$transaction).toHaveBeenCalledOnce();
  });

  it("restricts manager monitoring to restaurant members", async () => {
    prismaMock.restaurantMember.findUnique.mockResolvedValue(null);

    const response = await app.inject({
      method: "GET",
      url: `/reservations/manager/${restaurantId}/arrivals`,
      headers: auth(await token(managerId)),
    });

    expect(response.statusCode).toBe(403);
  });

  it("allows authorized restaurant members to monitor arrivals", async () => {
    prismaMock.restaurantMember.findUnique.mockResolvedValue({
      id: "membership-id",
      role: "MANAGER",
    });

    prismaMock.reservation.findMany.mockResolvedValue([]);

    const response = await app.inject({
      method: "GET",
      url: `/reservations/manager/${restaurantId}/arrivals`,
      headers: auth(await token(managerId)),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().arrivals).toEqual([]);
  });

  it("does not allow staff-only membership to monitor arrivals", async () => {
    prismaMock.restaurantMember.findUnique.mockResolvedValue({
      id: "membership-id",
      role: "STAFF",
    });

    const response = await app.inject({
      method: "GET",
      url: `/reservations/manager/${restaurantId}/arrivals`,
      headers: auth(await token(managerId)),
    });

    expect(response.statusCode).toBe(403);
  });

  it("allows the reservation owner to stop tracking", async () => {
    prismaMock.reservation.findUnique.mockResolvedValue({
      id: reservationId,
      userId: customerId,
      status: "COMPLETED",
    });

    prismaMock.reservation.update.mockResolvedValue({});

    const response = await app.inject({
      method: "POST",
      url: `/reservations/${reservationId}/tracking/stop`,
      headers: auth(await token()),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().tracking).toBe(false);

    expect(prismaMock.reservation.update).toHaveBeenCalledWith({
      where: { id: reservationId },
      data: { arrivalStatus: "NOT_STARTED" },
    });
  });

  it("rejects GPS updates for cancelled or completed reservations", async () => {
    prismaMock.reservation.findUnique.mockResolvedValue({
      id: reservationId,
      userId: customerId,
      status: "CANCELLED",
      arrivalStatus: "TRACKING",
      restaurantLocation: {
        latitude: 12.9716,
        longitude: 77.5946,
      },
    });

    const response = await app.inject({
      method: "POST",
      url: `/reservations/${reservationId}/location`,
      headers: auth(await token()),
      payload: {
        latitude: 12.9716,
        longitude: 77.5946,
        accuracyMeters: 5,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});
