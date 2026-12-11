
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import cookie from "@fastify/cookie";
import jwt from "@fastify/jwt";
import { prisma } from "@dinesync/database";

import authRoutes from "./routes/auth.routes.js";
import reservationRoutes from "./routes/reservation.routes.js";
import arrivalRoutes from "./routes/arrival.routes.js";
import restaurantRoutes from "./routes/restaurant.routes.js";

export async function buildApp() {
  const jwtSecret = process.env.JWT_ACCESS_SECRET;

  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
      "JWT_ACCESS_SECRET must be configured and at least 32 characters long.",
    );
  }

  const app = Fastify({
    logger: true,
    trustProxy: false,
  });

  await app.register(helmet);

  const allowedOrigins = new Set([
    "http://localhost:3000",
    "http://localhost:3001",
    ...(process.env.CORS_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  ]);

  await app.register(cors, {
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error("Origin is not allowed by CORS."), false);
    },
    credentials: true,
  });

  await app.register(rateLimit, {
    max: 100,
    timeWindow: "1 minute",
  });

  await app.register(cookie);

  await app.register(jwt, {
    secret: jwtSecret,
    sign: {
      expiresIn: process.env.JWT_ACCESS_TTL ?? "15m",
    },
  });

  app.get("/health", async () => ({
    success: true,
    service: "dinesync-api",
    status: "healthy",
    timestamp: new Date().toISOString(),
  }));

  app.get("/health/database", async (_request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;

      return {
        success: true,
        service: "dinesync-database",
        status: "connected",
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      app.log.error(
        { err: error },
        "Database health check failed",
      );

      return reply.code(503).send({
        success: false,
        service: "dinesync-database",
        status: "disconnected",
      });
    }
  });

  await app.register(authRoutes, {
    prefix: "/auth",
  });

  await app.register(restaurantRoutes, {
    prefix: "/restaurants",
  });

  await app.register(reservationRoutes, {
    prefix: "/reservations",
  });

  await app.register(arrivalRoutes, {
    prefix: "/reservations",
  });

  return app;
}
