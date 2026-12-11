
import {
  beforeAll,
  beforeEach,
  afterAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { FastifyInstance } from "fastify";
import argon2 from "argon2";

const mocks = vi.hoisted(() => ({
  userCreate: vi.fn(),
  userFindUnique: vi.fn(),
  sessionCreate: vi.fn(),
  sessionFindUnique: vi.fn(),
  sessionUpdateMany: vi.fn(),
  transactionUpdateMany: vi.fn(),
  transactionCreate: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@dinesync/database", () => ({
  prisma: {
    user: {
      create: mocks.userCreate,
      findUnique: mocks.userFindUnique,
    },
    userSession: {
      create: mocks.sessionCreate,
      findUnique: mocks.sessionFindUnique,
      updateMany: mocks.sessionUpdateMany,
    },
    $transaction: mocks.transaction,
  },
}));

const testUser = {
  id: "test-user-001",
  name: "DineSync Test User",
  email: "test@dinesync.local",
  phone: null as string | null,
  passwordHash: "",
  status: "ACTIVE",
  createdAt: new Date(),
  updatedAt: new Date(),
  restaurantMemberships: [],
};

let app: FastifyInstance;

async function getRefreshCookie(
  response: Awaited<ReturnType<typeof app.inject>>,
): Promise<string> {
  const setCookie = response.headers["set-cookie"];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;

  if (!cookieHeader) {
    throw new Error("Refresh cookie was not returned.");
  }

  const match = cookieHeader.match(/refreshToken=([^;]+)/);

  if (!match) {
    throw new Error("Refresh token cookie was not found.");
  }

  return `refreshToken=${match[1]}`;
}

describe("DineSync Authentication API", () => {
  beforeAll(async () => {
    process.env.JWT_ACCESS_SECRET =
      "dinesync-test-secret-only-for-automated-tests-123456";
    process.env.JWT_ACCESS_TTL = "15m";
    process.env.REFRESH_TOKEN_TTL_DAYS = "7";
    process.env.COOKIE_SECURE = "false";

    testUser.passwordHash = await argon2.hash("CorrectPassword123!");

    const { buildApp } = await import("../src/app.js");
    app = await buildApp();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it("registers a new customer with a hashed password", async () => {
    mocks.userCreate.mockImplementation(async ({ data }) => ({
      ...testUser,
      ...data,
      createdAt: new Date(),
    }));

    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "New Customer",
        email: "new@dinesync.local",
        password: "StrongPassword123!",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().success).toBe(true);

    const createCall = mocks.userCreate.mock.calls[0][0];

    expect(createCall.data.passwordHash).not.toBe(
      "StrongPassword123!",
    );

    expect(
      await argon2.verify(
        createCall.data.passwordHash,
        "StrongPassword123!",
      ),
    ).toBe(true);
  });

  it("rejects invalid registration details", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "A",
        email: "invalid-email",
        password: "123",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(mocks.userCreate).not.toHaveBeenCalled();
  });

  it("rejects duplicate customer registration", async () => {
    mocks.userCreate.mockRejectedValue({
      code: "P2002",
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        name: "Existing Customer",
        email: "test@dinesync.local",
        password: "StrongPassword123!",
      },
    });

    expect(response.statusCode).toBe(409);
  });

  it("logs in with valid credentials and creates a session", async () => {
    mocks.userFindUnique.mockResolvedValue(testUser);
    mocks.sessionCreate.mockResolvedValue({ id: "session-001" });

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: testUser.email,
        password: "CorrectPassword123!",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().success).toBe(true);
    expect(response.json().accessToken).toBeDefined();
    expect(response.json().user.id).toBe(testUser.id);

    expect(mocks.sessionCreate).toHaveBeenCalledOnce();
    expect(response.headers["set-cookie"]).toBeDefined();
  });

  it("rejects incorrect login credentials", async () => {
    mocks.userFindUnique.mockResolvedValue(testUser);

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: testUser.email,
        password: "WrongPassword123!",
      },
    });

    expect(response.statusCode).toBe(401);
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it("rejects login for an unknown account", async () => {
    mocks.userFindUnique.mockResolvedValue(null);

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "unknown@dinesync.local",
        password: "CorrectPassword123!",
      },
    });

    expect(response.statusCode).toBe(401);
  });

  it("rejects access to /auth/me without an access token", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/auth/me",
    });

    expect(response.statusCode).toBe(401);
  });

  it("returns the authenticated user from /auth/me", async () => {
    mocks.userFindUnique.mockResolvedValue(testUser);

    const loginResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: testUser.email,
        password: "CorrectPassword123!",
      },
    });

    const accessToken = loginResponse.json().accessToken;

    const response = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: {
        authorization: `Bearer ${accessToken}`,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().user.id).toBe(testUser.id);
  });

  it("rotates a valid refresh token", async () => {
    mocks.userFindUnique.mockResolvedValue(testUser);
    mocks.sessionCreate.mockResolvedValue({ id: "session-001" });

    const loginResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: testUser.email,
        password: "CorrectPassword123!",
      },
    });

    const oldCookie = await getRefreshCookie(loginResponse);

    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-001",
      userId: testUser.id,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: testUser,
    });

    mocks.transactionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.transactionCreate.mockResolvedValue({ id: "session-002" });

    mocks.transaction.mockImplementation(async (callback) =>
      callback({
        userSession: {
          updateMany: mocks.transactionUpdateMany,
          create: mocks.transactionCreate,
        },
      }),
    );

    const response = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: {
        cookie: oldCookie,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().accessToken).toBeDefined();
    expect(mocks.transactionUpdateMany).toHaveBeenCalledOnce();
    expect(mocks.transactionCreate).toHaveBeenCalledOnce();
    expect(response.headers["set-cookie"]).toBeDefined();
  });

  it("rejects an already-used refresh token", async () => {
    mocks.sessionFindUnique.mockResolvedValue({
      id: "session-001",
      userId: testUser.id,
      revokedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      user: testUser,
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: {
        cookie: "refreshToken=already-used-token",
      },
    });

    expect(response.statusCode).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("revokes the current refresh session on logout", async () => {
    mocks.sessionUpdateMany.mockResolvedValue({ count: 1 });

    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: "refreshToken=test-refresh-token",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().success).toBe(true);
    expect(mocks.sessionUpdateMany).toHaveBeenCalledOnce();
  });
});
