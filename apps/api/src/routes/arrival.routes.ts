
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "@dinesync/database";

import {
  estimateArrival,
  haversineDistanceMeters,
  resolveArrivalStatus,
  validateGpsSample,
  type ArrivalStatus,
} from "../services/gps.service.js";

import {
  getTomTomRoute,
  type TomTomRouteResult,
} from "../services/tomtom-routing.service.js";

import { predictCustomerArrival } from "../ml/arrival-predictor.js";

const idParams = z.object({ reservationId: z.string().uuid() });
const restaurantParams = z.object({ restaurantId: z.string().uuid() });
const consentSchema = z.object({ consent: z.literal(true) });

const locationSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().nonnegative(),
  speedMetersPerSecond: z.number().finite().nonnegative().optional(),
  headingDegrees: z.number().finite().min(0).max(359.999).optional(),
  recordedAt: z.string().datetime({ offset: true }).optional(),
});

type AuthenticatedRequest = FastifyRequest & {
  user: { sub: string; email: string };
};

const ROUTING_REFRESH_INTERVAL_MS = 30_000;

const userId = (request: FastifyRequest) =>
  (request as AuthenticatedRequest).user.sub;

async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send({
      success: false,
      message: "Authentication required.",
    });
  }
}

type StoredRoute = {
  roadDistanceMeters: number | null;
  trafficAwareDurationSeconds: number | null;
  noTrafficDurationSeconds: number | null;
  trafficDelaySeconds: number | null;
  trafficLevel: string | null;
  routingCalculatedAt: Date | null;
};

function toTomTomRoute(stored: StoredRoute): TomTomRouteResult | null {
  if (
    stored.roadDistanceMeters === null ||
    stored.trafficAwareDurationSeconds === null ||
    stored.noTrafficDurationSeconds === null ||
    stored.trafficDelaySeconds === null ||
    stored.trafficLevel === null ||
    !["low", "medium", "high"].includes(stored.trafficLevel) ||
    stored.noTrafficDurationSeconds <= 0
  ) {
    return null;
  }

  const distanceMeters = stored.roadDistanceMeters;
  const noTrafficDurationSeconds = stored.noTrafficDurationSeconds;

  return {
    distanceMeters,
    distanceKm: Number((distanceMeters / 1000).toFixed(3)),
    trafficAwareDurationSeconds: stored.trafficAwareDurationSeconds,
    noTrafficDurationSeconds,
    averageSpeedKmph: Number(
      ((distanceMeters / noTrafficDurationSeconds) * 3.6).toFixed(2),
    ),
    trafficDelaySeconds: stored.trafficDelaySeconds,
    trafficLevel: stored.trafficLevel as TomTomRouteResult["trafficLevel"],
  };
}

function routeFields(route: TomTomRouteResult | null) {
  if (!route) {
    return {
      roadDistanceMeters: null,
      trafficAwareDurationSeconds: null,
      noTrafficDurationSeconds: null,
      trafficDelaySeconds: null,
      trafficLevel: null,
      routingCalculatedAt: null,
    };
  }

  return {
    roadDistanceMeters: route.distanceMeters,
    trafficAwareDurationSeconds: route.trafficAwareDurationSeconds,
    noTrafficDurationSeconds: route.noTrafficDurationSeconds,
    trafficDelaySeconds: route.trafficDelaySeconds,
    trafficLevel: route.trafficLevel,
  };
}

const arrivalRoutes: FastifyPluginAsync = async (app) => {
  // Explicit consent is required for every tracking session.
  app.post(
    "/:reservationId/tracking/start",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      const body = consentSchema.safeParse(request.body);

      if (!params.success || !body.success) {
        return reply.code(400).send({
          success: false,
          message:
            "A valid reservation ID and explicit tracking consent are required.",
        });
      }

      const reservation = await prisma.reservation.findUnique({
        where: { id: params.data.reservationId },
        select: {
          id: true,
          userId: true,
          status: true,
          arrivalStatus: true,
          scheduledAt: true,
        },
      });

      if (!reservation || reservation.userId !== userId(request)) {
        return reply.code(404).send({
          success: false,
          message: "Reservation not found.",
        });
      }

      if (reservation.status !== "CONFIRMED") {
        return reply.code(409).send({
          success: false,
          message:
            "Only confirmed reservations can start location tracking.",
        });
      }

      if (reservation.arrivalStatus === "NOT_STARTED") {
        await prisma.reservation.update({
          where: { id: reservation.id },
          data: {
            arrivalStatus: "TRACKING",
            locationTrackingConsentAt: new Date(),
          },
        });
      }

      return reply.send({
        success: true,
        message: "Location tracking consent recorded. Tracking is enabled.",
        tracking: true,
        arrivalStatus:
          reservation.arrivalStatus === "NOT_STARTED"
            ? "TRACKING"
            : reservation.arrivalStatus,
      });
    },
  );

  // Customer submits a GPS sample. Derived values are calculated server-side.
  app.post(
    "/:reservationId/location",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      const body = locationSchema.safeParse(request.body);

      if (!params.success || !body.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid GPS update.",
          errors: body.success ? undefined : body.error.flatten(),
        });
      }

      const reservation = await prisma.reservation.findUnique({
        where: { id: params.data.reservationId },
        include: {
          restaurantLocation: {
            select: { latitude: true, longitude: true },
          },
        },
      });

      if (!reservation || reservation.userId !== userId(request)) {
        return reply.code(404).send({
          success: false,
          message: "Reservation not found.",
        });
      }

      if (
        reservation.status !== "CONFIRMED" ||
        reservation.arrivalStatus === "NOT_STARTED"
      ) {
        return reply.code(409).send({
          success: false,
          message: "Location tracking is not active for this reservation.",
        });
      }

      if (reservation.arrivalStatus === "ARRIVED") {
        return reply.code(409).send({
          success: false,
          message:
            "Arrival has already been recorded. Stop tracking to end the session.",
        });
      }

      const recordedAt = body.data.recordedAt
        ? new Date(body.data.recordedAt)
        : new Date();

      const validationError = validateGpsSample({
        ...body.data,
        recordedAt,
      });

      if (validationError) {
        return reply.code(422).send({
          success: false,
          message: validationError,
        });
      }

      const distanceMeters = haversineDistanceMeters(
        body.data.latitude,
        body.data.longitude,
        reservation.restaurantLocation.latitude,
        reservation.restaurantLocation.longitude,
      );

      const previous = await prisma.reservationLocationUpdate.findFirst({
        where: {
          reservationId: reservation.id,
          recordedAt: { gte: new Date(Date.now() - 120_000) },
        },
        orderBy: { recordedAt: "desc" },
        select: {
          distanceMeters: true,
          recordedAt: true,
          roadDistanceMeters: true,
          trafficAwareDurationSeconds: true,
          noTrafficDurationSeconds: true,
          trafficDelaySeconds: true,
          trafficLevel: true,
          routingCalculatedAt: true,
        },
      });

      // Reject samples older than the latest accepted sample.
      if (previous && previous.recordedAt.getTime() >= recordedAt.getTime()) {
        return reply.code(409).send({
          success: false,
          message:
            "GPS update is older than the latest accepted location.",
        });
      }

      const eta = estimateArrival(
        distanceMeters,
        body.data.speedMetersPerSecond,
      );

      const nextStatus = resolveArrivalStatus(
        distanceMeters,
        previous?.distanceMeters ?? null,
        reservation.arrivalStatus as ArrivalStatus,
      );

      // Reuse a recent route to avoid unnecessary TomTom API calls.
      let route: TomTomRouteResult | null = previous
        ? toTomTomRoute(previous)
        : null;

      let routingCalculatedAt: Date | null =
        previous?.routingCalculatedAt ?? null;

      const routeIsFresh =
        route !== null &&
        routingCalculatedAt !== null &&
        Date.now() - routingCalculatedAt.getTime() <
          ROUTING_REFRESH_INTERVAL_MS;

      if (!routeIsFresh) {
        try {
          const latestRoute = await getTomTomRoute(
            {
              latitude: body.data.latitude,
              longitude: body.data.longitude,
            },
            {
              latitude: reservation.restaurantLocation.latitude,
              longitude: reservation.restaurantLocation.longitude,
            },
          );

          if (latestRoute) {
            route = latestRoute;
            routingCalculatedAt = new Date();
          }
        } catch (error) {
          // Routing is supplementary. Never reject a valid GPS update
          // because an external routing provider is unavailable.
          app.log.warn(
            { err: error, reservationId: reservation.id },
            "TomTom routing failed; continuing with GPS update.",
          );
        }
      }

      // Recalculate the ML arrival time for every accepted GPS sample.
      // A previous route may be reused between routing refreshes.
      let mlPrediction: ReturnType<typeof predictCustomerArrival> | null =
        null;

      if (route) {
        try {
          mlPrediction = predictCustomerArrival({
            distanceKm: route.distanceKm,
            averageSpeedKmph: route.averageSpeedKmph,
            trafficLevel: route.trafficLevel,
            travelDate: recordedAt,
          });
        } catch (error) {
          app.log.error(
            { err: error, reservationId: reservation.id },
            "Arrival ML prediction failed.",
          );
        }
      }

      const saved = await prisma.$transaction(async (tx) => {
        const stillTrackable = await tx.reservation.updateMany({
          where: {
            id: reservation.id,
            status: "CONFIRMED",
            arrivalStatus: {
              in: ["TRACKING", "APPROACHING", "NEARBY"],
            },
          },
          data: { arrivalStatus: nextStatus },
        });

        if (stillTrackable.count !== 1) return null;

        const locationUpdate = await tx.reservationLocationUpdate.create({
          data: {
            reservationId: reservation.id,
            latitude: body.data.latitude,
            longitude: body.data.longitude,
            accuracyMeters: body.data.accuracyMeters,
            speedMetersPerSecond: body.data.speedMetersPerSecond,
            headingDegrees: body.data.headingDegrees,
            distanceMeters,
            estimatedTravelMinutes: eta.estimatedTravelMinutes,
            estimatedArrivalAt: eta.estimatedArrivalAt,
            ...routeFields(route),
            routingCalculatedAt,
            mlPredictedTravelMinutes:
              mlPrediction?.travelTimeMinutes ?? null,
            mlEstimatedArrivalAt:
              mlPrediction?.estimatedArrivalAt ?? null,
            mlModelUsesSyntheticData:
              mlPrediction?.modelUsesSyntheticData ?? null,
            recordedAt,
          },
        });

        return locationUpdate;
      });

      if (!saved) {
        return reply.code(409).send({
          success: false,
          message: "Reservation tracking is no longer active.",
        });
      }

      return reply.send({
        success: true,
        message: "GPS location updated.",
        location: {
          latitude: saved.latitude,
          longitude: saved.longitude,
          accuracyMeters: saved.accuracyMeters,
          distanceMeters: Math.round(distanceMeters),
          estimatedTravelMinutes: eta.estimatedTravelMinutes,
          estimatedArrivalAt: eta.estimatedArrivalAt,
          roadDistanceMeters: saved.roadDistanceMeters,
          trafficAwareDurationSeconds: saved.trafficAwareDurationSeconds,
          trafficLevel: saved.trafficLevel,
          routingCalculatedAt: saved.routingCalculatedAt,
          mlPredictedTravelMinutes: saved.mlPredictedTravelMinutes,
          mlEstimatedArrivalAt: saved.mlEstimatedArrivalAt,
          mlModelUsesSyntheticData: saved.mlModelUsesSyntheticData,
          recordedAt: saved.recordedAt,
        },
        arrivalStatus: nextStatus,
      });
    },
  );

  // Owner-only view of their own arrival information.
  app.get(
    "/:reservationId/arrival",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);

      if (!params.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid reservation ID.",
        });
      }

      const reservation = await prisma.reservation.findUnique({
        where: { id: params.data.reservationId },
        select: {
          id: true,
          userId: true,
          status: true,
          arrivalStatus: true,
          locationUpdates: {
            take: 1,
            orderBy: { recordedAt: "desc" },
            select: {
              latitude: true,
              longitude: true,
              accuracyMeters: true,
              distanceMeters: true,
              estimatedTravelMinutes: true,
              estimatedArrivalAt: true,
              roadDistanceMeters: true,
              trafficAwareDurationSeconds: true,
              trafficLevel: true,
              routingCalculatedAt: true,
              mlPredictedTravelMinutes: true,
              mlEstimatedArrivalAt: true,
              mlModelUsesSyntheticData: true,
              recordedAt: true,
            },
          },
        },
      });

      if (!reservation || reservation.userId !== userId(request)) {
        return reply.code(404).send({
          success: false,
          message: "Reservation not found.",
        });
      }

      return reply.send({
        success: true,
        reservationId: reservation.id,
        tracking:
          reservation.arrivalStatus !== "NOT_STARTED" &&
          reservation.status === "CONFIRMED",
        arrivalStatus: reservation.arrivalStatus,
        latestLocation: reservation.locationUpdates[0] ?? null,
      });
    },
  );

  app.post(
    "/:reservationId/tracking/stop",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);

      if (!params.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid reservation ID.",
        });
      }

      const reservation = await prisma.reservation.findUnique({
        where: { id: params.data.reservationId },
        select: { id: true, userId: true, status: true },
      });

      if (!reservation || reservation.userId !== userId(request)) {
        return reply.code(404).send({
          success: false,
          message: "Reservation not found.",
        });
      }

      // Stopping is always permitted for the owner, including after a
      // reservation is completed or cancelled.
      await prisma.reservation.update({
        where: { id: reservation.id },
        data: { arrivalStatus: "NOT_STARTED" },
      });

      return reply.send({
        success: true,
        message: "Location tracking stopped.",
        tracking: false,
        arrivalStatus: "NOT_STARTED",
      });
    },
  );

  // Restaurant members can see only reservations belonging to their restaurant.
  app.get(
    "/manager/:restaurantId/arrivals",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = restaurantParams.safeParse(request.params);

      if (!params.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid restaurant ID.",
        });
      }

      const membership = await prisma.restaurantMember.findUnique({
        where: {
          userId_restaurantId: {
            userId: userId(request),
            restaurantId: params.data.restaurantId,
          },
        },
        select: { id: true, role: true },
      });

      if (
        !membership ||
        (membership.role !== "OWNER" && membership.role !== "MANAGER")
      ) {
        return reply.code(403).send({
          success: false,
          message:
            "You are not authorized to monitor this restaurant.",
        });
      }

      const reservations = await prisma.reservation.findMany({
        where: {
          restaurantLocation: {
            restaurantId: params.data.restaurantId,
          },
          status: "CONFIRMED",
          arrivalStatus: {
            in: ["TRACKING", "APPROACHING", "NEARBY", "ARRIVED"],
          },
        },
        orderBy: { scheduledAt: "asc" },
        select: {
          id: true,
          scheduledAt: true,
          partySize: true,
          arrivalStatus: true,
          user: { select: { name: true } },
          restaurantLocation: { select: { name: true } },
          locationUpdates: {
            take: 1,
            orderBy: { recordedAt: "desc" },
            select: {
              distanceMeters: true,
              estimatedTravelMinutes: true,
              estimatedArrivalAt: true,
              roadDistanceMeters: true,
              trafficAwareDurationSeconds: true,
              trafficLevel: true,
              routingCalculatedAt: true,
              mlPredictedTravelMinutes: true,
              mlEstimatedArrivalAt: true,
              mlModelUsesSyntheticData: true,
              accuracyMeters: true,
              recordedAt: true,
            },
          },
        },
      });

      return reply.send({
        success: true,
        arrivals: reservations.map((reservation) => ({
          reservationId: reservation.id,
          customerName: reservation.user.name,
          locationName: reservation.restaurantLocation.name,
          scheduledAt: reservation.scheduledAt,
          partySize: reservation.partySize,
          arrivalStatus: reservation.arrivalStatus,
          latestLocation: reservation.locationUpdates[0] ?? null,
        })),
      });
    },
  );
};

export default arrivalRoutes;
