import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import jwt from "@fastify/jwt";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    restaurantLocation: {
      findUnique: vi.fn(),
    },
    reservation: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    restaurantMember: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@dinesync/database", () => ({
  prisma: prismaMock,
}));

import reservationRoutes from "../src/routes/reservation.routes.js";

const JWT_SECRET = "dinesync-test-secret-at-least-32-characters";

const customerId = "11111111-1111-4111-8111-111111111111";
const restaurantId = "22222222-2222-4222-8222-222222222222";
const locationId = "33333333-3333-4333-8333-333333333333";
const reservationId = "44444444-4444-4444-8444-444444444444";

describe("Reservation routes", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    vi.clearAllMocks();

    app = Fastify({
      logger: false,
    });

    await app.register(jwt, {
      secret: JWT_SECRET,
    });

    await app.register(reservationRoutes, {
      prefix: "/reservations",
    });

    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  async function createToken(userId = customerId): Promise<string> {
    return app.jwt.sign(
      {
        email: "customer@example.com",
      },
      {
        sub: userId,
      },
    );
  }

  function authorization(token: string) {
    return {
      authorization: `Bearer ${token}`,
    };
  }

  it("rejects reservation requests without authentication", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/reservations",
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().success).toBe(false);
  });

  it("rejects reservation creation with invalid details", async () => {
    const token = await createToken();

    const response = await app.inject({
      method: "POST",
      url: "/reservations",
      headers: authorization(token),
      payload: {
        restaurantLocationId: "invalid-id",
        scheduledAt: "not-a-date",
        partySize: 0,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().success).toBe(false);
    expect(prismaMock.reservation.create).not.toHaveBeenCalled();
  });

  it("rejects reservation times in the past", async () => {
    const token = await createToken();

    const response = await app.inject({
      method: "POST",
      url: "/reservations",
      headers: authorization(token),
      payload: {
        restaurantLocationId: locationId,
        scheduledAt: "2020-01-01T10:00:00.000Z",
        partySize: 2,
      },
    });

    expect(response.statusCode).toBe(400);
    expect(prismaMock.restaurantLocation.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.reservation.create).not.toHaveBeenCalled();
  });

  it("creates a reservation for the authenticated customer", async () => {
    const token = await createToken();

    const location = {
      id: locationId,
      restaurantId,
      name: "Main Branch",
      address: "Test Street",
      city: "Mysuru",
      state: "Karnataka",
      country: "India",
      latitude: 12.2958,
      longitude: 76.6394,
      restaurant: {
        id: restaurantId,
        name: "DineSync Restaurant",
        status: "ACTIVE",
      },
    };

    const createdReservation = {
      id: reservationId,
      userId: customerId,
      restaurantLocationId: locationId,
      scheduledAt: new Date("2030-01-01T18:00:00.000Z"),
      partySize: 2,
      status: "PENDING",
      arrivalStatus: "NOT_STARTED",
    };

    prismaMock.restaurantLocation.findUnique.mockResolvedValue(location);
    prismaMock.reservation.create.mockResolvedValue(createdReservation);

    const response = await app.inject({
      method: "POST",
      url: "/reservations",
      headers: authorization(token),
      payload: {
        restaurantLocationId: locationId,
        scheduledAt: "2030-01-01T18:00:00.000Z",
        partySize: 2,
        specialRequest: "Window seat preferred",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().success).toBe(true);
    expect(prismaMock.reservation.create).toHaveBeenCalledTimes(1);

    const createCall = prismaMock.reservation.create.mock.calls[0]?.[0];

    expect(createCall.data.userId).toBe(customerId);
    expect(createCall.data.restaurantLocationId).toBe(locationId);
    expect(createCall.data.partySize).toBe(2);
    expect(createCall.data.status).toBeUndefined();
  });

  it("does not create reservations for inactive restaurants", async () => {
    const token = await createToken();

    prismaMock.restaurantLocation.findUnique.mockResolvedValue({
      id: locationId,
      restaurantId,
      restaurant: {
        id: restaurantId,
        name: "Inactive Restaurant",
        status: "INACTIVE",
      },
    });

    const response = await app.inject({
      method: "POST",
      url: "/reservations",
      headers: authorization(token),
      payload: {
        restaurantLocationId: locationId,
        scheduledAt: "2030-01-01T18:00:00.000Z",
        partySize: 2,
      },
    });

    expect(response.statusCode).toBe(404);
    expect(prismaMock.reservation.create).not.toHaveBeenCalled();
  });

  it("lists only the authenticated customer's reservations", async () => {
    const token = await createToken();

    prismaMock.reservation.findMany.mockResolvedValue([]);

    const response = await app.inject({
      method: "GET",
      url: "/reservations",
      headers: authorization(token),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().success).toBe(true);

    const query = prismaMock.reservation.findMany.mock.calls[0]?.[0];

    expect(query.where.userId).toBe(customerId);
  });

  it("prevents a non-member from viewing restaurant reservations", async () => {
    const token = await createToken();

    prismaMock.restaurantMember.findUnique.mockResolvedValue(null);

    const response = await app.inject({
      method: "GET",
      url: `/reservations/manager/${restaurantId}`,
      headers: authorization(token),
    });

    expect(response.statusCode).toBe(403);
    expect(prismaMock.reservation.findMany).not.toHaveBeenCalled();
  });
});