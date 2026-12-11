
import { randomBytes, createHash } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import argon2 from "argon2";
import { prisma } from "@dinesync/database";

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(128),
  phone: z.string().trim().min(7).max(20).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});

const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

const createRefreshToken = (): string =>
  randomBytes(32).toString("base64url");

const refreshDays = Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 7);

if (!Number.isInteger(refreshDays) || refreshDays < 1 || refreshDays > 90) {
  throw new Error("REFRESH_TOKEN_TTL_DAYS must be an integer between 1 and 90.");
}

const refreshCookieName = "refreshToken";

const cookieOptions = {
  path: "/auth",
  httpOnly: true,
  secure: process.env.COOKIE_SECURE === "true",
  sameSite: "lax" as const,
};

function setRefreshCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(refreshCookieName, token, {
    ...cookieOptions,
    maxAge: refreshDays * 24 * 60 * 60,
  });
}

function clearRefreshCookie(reply: FastifyReply): void {
  reply.clearCookie(refreshCookieName, cookieOptions);
}

const authRoutes: FastifyPluginAsync = async (app) => {
  // CUSTOMER REGISTRATION
  app.post("/register", async (request, reply) => {
    const parsed = registerSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        success: false,
        message: "Invalid registration details.",
        errors: parsed.error.flatten(),
      });
    }

    const data = parsed.data;
    const email = data.email.toLowerCase();

    try {
      const passwordHash = await argon2.hash(data.password, {
        type: argon2.argon2id,
      });

      const user = await prisma.user.create({
        data: {
          name: data.name,
          email,
          passwordHash,
          ...(data.phone ? { phone: data.phone } : {}),
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          createdAt: true,
        },
      });

      return reply.code(201).send({
        success: true,
        message: "Customer account created successfully.",
        user,
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        return reply.code(409).send({
          success: false,
          message: "An account with those details already exists.",
        });
      }

      request.log.error({ err: error }, "Registration failed");

      return reply.code(500).send({
        success: false,
        message: "Unable to create account.",
      });
    }
  });

  // LOGIN
  app.post("/login", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        success: false,
        message: "Invalid login details.",
      });
    }

    const email = parsed.data.email.toLowerCase();

    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        restaurantMemberships: {
          select: {
            restaurantId: true,
            role: true,
            restaurant: {
              select: {
                id: true,
                name: true,
                slug: true,
                status: true,
              },
            },
          },
        },
      },
    });

    if (
      !user ||
      !user.passwordHash ||
      user.status !== "ACTIVE" ||
      !(await argon2.verify(user.passwordHash, parsed.data.password))
    ) {
      return reply.code(401).send({
        success: false,
        message: "Invalid email or password.",
      });
    }

    const refreshToken = createRefreshToken();
    const expiresAt = new Date(
      Date.now() + refreshDays * 24 * 60 * 60 * 1000,
    );

    await prisma.userSession.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(refreshToken),
        expiresAt,
        userAgent: request.headers["user-agent"]?.slice(0, 500),
        ipAddress: request.ip,
      },
    });

    setRefreshCookie(reply, refreshToken);

    const accessToken = app.jwt.sign(
      { email: user.email },
      { sub: user.id },
    );

    return reply.send({
      success: true,
      accessToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        memberships: user.restaurantMemberships,
      },
    });
  });

  // REFRESH ACCESS TOKEN AND ROTATE REFRESH TOKEN
  app.post("/refresh", async (request, reply) => {
    const oldToken = request.cookies[refreshCookieName];

    if (!oldToken) {
      return reply.code(401).send({
        success: false,
        message: "Refresh session is missing.",
      });
    }

    const session = await prisma.userSession.findUnique({
      where: {
        tokenHash: hashToken(oldToken),
      },
      include: {
        user: true,
      },
    });

    const now = new Date();

    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= now ||
      session.user.status !== "ACTIVE"
    ) {
      clearRefreshCookie(reply);

      return reply.code(401).send({
        success: false,
        message: "Refresh session is invalid or expired.",
      });
    }

    const newRefreshToken = createRefreshToken();
    const newExpiresAt = new Date(
      now.getTime() + refreshDays * 24 * 60 * 60 * 1000,
    );

    const rotated = await prisma.$transaction(async (tx) => {
      const revoked = await tx.userSession.updateMany({
        where: {
          id: session.id,
          revokedAt: null,
          expiresAt: {
            gt: now,
          },
        },
        data: {
          revokedAt: now,
        },
      });

      if (revoked.count !== 1) {
        return false;
      }

      await tx.userSession.create({
        data: {
          userId: session.userId,
          tokenHash: hashToken(newRefreshToken),
          expiresAt: newExpiresAt,
          userAgent: request.headers["user-agent"]?.slice(0, 500),
          ipAddress: request.ip,
        },
      });

      return true;
    });

    if (!rotated) {
      clearRefreshCookie(reply);

      return reply.code(401).send({
        success: false,
        message: "Refresh session has already been used.",
      });
    }

    setRefreshCookie(reply, newRefreshToken);

    const accessToken = app.jwt.sign(
      { email: session.user.email },
      { sub: session.user.id },
    );

    return reply.send({
      success: true,
      accessToken,
    });
  });

  // LOGOUT
  app.post("/logout", async (request, reply) => {
    const refreshToken = request.cookies[refreshCookieName];

    if (refreshToken) {
      await prisma.userSession.updateMany({
        where: {
          tokenHash: hashToken(refreshToken),
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
        },
      });
    }

    clearRefreshCookie(reply);

    return reply.send({
      success: true,
      message: "Logged out successfully.",
    });
  });

  // PROTECTED CURRENT USER ENDPOINT
  app.get(
    "/me",
    {
      preHandler: async (request, reply) => {
        try {
          await request.jwtVerify();
        } catch {
          return reply.code(401).send({
            success: false,
            message: "Authentication required.",
          });
        }
      },
    },
    async (request, reply) => {
      const user = await prisma.user.findUnique({
        where: {
          id: request.user.sub,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          restaurantMemberships: {
            select: {
              restaurantId: true,
              role: true,
              restaurant: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  status: true,
                },
              },
            },
          },
        },
      });

      if (!user || user.status !== "ACTIVE") {
        return reply.code(401).send({
          success: false,
          message: "User account is unavailable.",
        });
      }

      return reply.send({
        success: true,
        user,
      });
    },
  );
};

export default authRoutes;
