
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    restaurantMember: {
      findUnique: vi.fn(),
    },
    restaurantLocation: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@dinesync/database", () => ({
  prisma: prismaMock,
}));

import restaurantRoutes from "../src/routes/restaurant.routes.js";

const RESTAURANT_ID = "11111111-1111-4111-8111-111111111111";
const LOCATION_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "44444444-4444-4444-8444-444444444444";

const JWT_SECRET =
  "restaurant-route-tests-secret-at-least-32-characters";

let app: FastifyInstance;

const validLocation = {
  name: "Main Branch",
  address: "123 Main Road",
  city: "Mysuru",
  state: "Karnataka",
  country: "India",
  postalCode: "570001",
  latitude: 12.2958,
  longitude: 76.6394,
};

const existingLocation = {
  id: LOCATION_ID,
  restaurantId: RESTAURANT_ID,
  ...validLocation,
  isPrimary: true,
  createdAt: new Date("2026-01-01T10:00:00.000Z"),
  updatedAt: new Date("2026-01-01T10:00:00.000Z"),
};

async function createToken() {
  return app.jwt.sign({
    sub: USER_ID,
    email: "manager@dinesync.test",
  });
}

async function authenticatedRequest(
  method: "GET" | "POST" | "PATCH",
  url: string,
  payload?: Record<string, unknown>,
) {
  const token = await createToken();

  return app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
    },
    payload,
  });
}

beforeEach(async () => {
  vi.clearAllMocks();

  app = Fastify();

  await app.register(jwt, {
    secret: JWT_SECRET,
  });

  await app.register(restaurantRoutes, {
    prefix: "/restaurants",
  });

  prismaMock.restaurantMember.findUnique.mockResolvedValue({
    role: "OWNER",
  });

  prismaMock.restaurantLocation.findMany.mockResolvedValue([]);

  prismaMock.restaurantLocation.findFirst.mockResolvedValue(null);

  prismaMock.restaurantLocation.create.mockResolvedValue({
    id: LOCATION_ID,
    restaurantId: RESTAURANT_ID,
    ...validLocation,
    isPrimary: true,
  });

  prismaMock.restaurantLocation.updateMany.mockResolvedValue({
    count: 1,
  });

  prismaMock.restaurantLocation.update.mockResolvedValue({
    ...existingLocation,
    name: "Updated Branch",
  });

  prismaMock.$transaction.mockImplementation(
    async (callback: (tx: never) => Promise<unknown>) =>
      callback({
        restaurantLocation: {
          updateMany: prismaMock.restaurantLocation.updateMany,
          create: prismaMock.restaurantLocation.create,
          update: prismaMock.restaurantLocation.update,
        },
      } as never),
  );

  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe("Restaurant location routes", () => {
  it("rejects requests without authentication", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/restaurants/${RESTAURANT_ID}/locations`,
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().success).toBe(false);
    expect(prismaMock.restaurantMember.findUnique).not.toHaveBeenCalled();
  });

  it("rejects users who are not restaurant members", async () => {
    prismaMock.restaurantMember.findUnique.mockResolvedValue(null);

    const response = await authenticatedRequest(
      "GET",
      `/restaurants/${RESTAURANT_ID}/locations`,
    );

    expect(response.statusCode).toBe(403);
    expect(response.json().success).toBe(false);
  });

  it("rejects STAFF members from managing restaurant locations", async () => {
    prismaMock.restaurantMember.findUnique.mockResolvedValue({
      role: "STAFF",
    });

    const response = await authenticatedRequest(
      "GET",
      `/restaurants/${RESTAURANT_ID}/locations`,
    );

    expect(response.statusCode).toBe(403);
    expect(response.json().success).toBe(false);
  });

  it("allows OWNER members to list restaurant locations", async () => {
    prismaMock.restaurantLocation.findMany.mockResolvedValue([
      existingLocation,
    ]);

    const response = await authenticatedRequest(
      "GET",
      `/restaurants/${RESTAURANT_ID}/locations`,
    );

    expect(response.statusCode).toBe(200);
    expect(response.json().success).toBe(true);
    expect(response.json().locations).toHaveLength(1);
    expect(prismaMock.restaurantLocation.findMany).toHaveBeenCalledWith({
      where: {
        restaurantId: RESTAURANT_ID,
      },
      orderBy: [
        { isPrimary: "desc" },
        { createdAt: "asc" },
      ],
    });
  });

  it("allows MANAGER members to list restaurant locations", async () => {
    prismaMock.restaurantMember.findUnique.mockResolvedValue({
      role: "MANAGER",
    });

    const response = await authenticatedRequest(
      "GET",
      `/restaurants/${RESTAURANT_ID}/locations`,
    );

    expect(response.statusCode).toBe(200);
    expect(response.json().success).toBe(true);
  });

  it("rejects an invalid restaurant ID", async () => {
    const response = await authenticatedRequest(
      "GET",
      "/restaurants/not-a-uuid/locations",
    );

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe("Invalid restaurant ID.");
  });

  it("rejects invalid location details when creating a location", async () => {
    const response = await authenticatedRequest(
      "POST",
      `/restaurants/${RESTAURANT_ID}/locations`,
      {
        name: "A",
        latitude: 200,
        longitude: 500,
      },
    );

    expect(response.statusCode).toBe(400);
    expect(response.json().success).toBe(false);
    expect(prismaMock.restaurantLocation.create).not.toHaveBeenCalled();
  });

  it("makes the first restaurant location primary automatically", async () => {
    prismaMock.restaurantLocation.findFirst.mockResolvedValue(null);

    const response = await authenticatedRequest(
      "POST",
      `/restaurants/${RESTAURANT_ID}/locations`,
      validLocation,
    );

    expect(response.statusCode).toBe(201);
    expect(response.json().success).toBe(true);
    expect(prismaMock.restaurantLocation.create).toHaveBeenCalledWith({
      data: {
        restaurantId: RESTAURANT_ID,
        ...validLocation,
        isPrimary: true,
      },
    });
  });

  it("demotes the previous primary location when creating a new primary location", async () => {
    prismaMock.restaurantLocation.findFirst.mockResolvedValue({
      id: LOCATION_ID,
    });

    const response = await authenticatedRequest(
      "POST",
      `/restaurants/${RESTAURANT_ID}/locations`,
      {
        ...validLocation,
        name: "New Primary Branch",
        isPrimary: true,
      },
    );

    expect(response.statusCode).toBe(201);

    expect(prismaMock.restaurantLocation.updateMany).toHaveBeenCalledWith({
      where: {
        restaurantId: RESTAURANT_ID,
        isPrimary: true,
      },
      data: {
        isPrimary: false,
      },
    });

    expect(prismaMock.restaurantLocation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        restaurantId: RESTAURANT_ID,
        isPrimary: true,
      }),
    });
  });

  it("allows a MANAGER to update a restaurant location", async () => {
    prismaMock.restaurantMember.findUnique.mockResolvedValue({
      role: "MANAGER",
    });

    // The location must exist for this update to succeed.
    prismaMock.restaurantLocation.findFirst.mockResolvedValue(
      existingLocation,
    );

    const response = await authenticatedRequest(
      "PATCH",
      `/restaurants/${RESTAURANT_ID}/locations/${LOCATION_ID}`,
      {
        name: "Updated Branch",
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json().success).toBe(true);

    expect(prismaMock.restaurantLocation.update).toHaveBeenCalledWith({
      where: {
        id: LOCATION_ID,
      },
      data: {
        name: "Updated Branch",
      },
    });
  });

  it("returns 404 when the location does not belong to the restaurant", async () => {
    prismaMock.restaurantLocation.findFirst.mockResolvedValue(null);

    const response = await authenticatedRequest(
      "PATCH",
      `/restaurants/${RESTAURANT_ID}/locations/${LOCATION_ID}`,
      {
        name: "Updated Branch",
      },
    );

    expect(response.statusCode).toBe(404);
    expect(response.json().message).toBe(
      "Restaurant location not found.",
    );
    expect(prismaMock.restaurantLocation.update).not.toHaveBeenCalled();
  });

  it("rejects an empty location update", async () => {
    const response = await authenticatedRequest(
      "PATCH",
      `/restaurants/${RESTAURANT_ID}/locations/${LOCATION_ID}`,
      {},
    );

    expect(response.statusCode).toBe(400);
    expect(response.json().success).toBe(false);
    expect(prismaMock.restaurantLocation.findFirst).not.toHaveBeenCalled();
  });

  it("makes a location primary and demotes the previous primary location", async () => {
    prismaMock.restaurantLocation.findFirst.mockResolvedValue(
      existingLocation,
    );

    const response = await authenticatedRequest(
      "PATCH",
      `/restaurants/${RESTAURANT_ID}/locations/${LOCATION_ID}`,
      {
        isPrimary: true,
      },
    );

    expect(response.statusCode).toBe(200);

    expect(prismaMock.restaurantLocation.updateMany).toHaveBeenCalledWith({
      where: {
        restaurantId: RESTAURANT_ID,
        isPrimary: true,
        id: {
          not: LOCATION_ID,
        },
      },
      data: {
        isPrimary: false,
      },
    });

    expect(prismaMock.restaurantLocation.update).toHaveBeenCalledWith({
      where: {
        id: LOCATION_ID,
      },
      data: {
        isPrimary: true,
      },
    });
  });
});
