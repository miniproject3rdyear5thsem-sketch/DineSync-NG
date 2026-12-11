import type {
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { z } from "zod";
import { prisma } from "@dinesync/database";

const createReservationSchema = z.object({
  restaurantLocationId: z.string().uuid(),
  scheduledAt: z.string().min(1),
  partySize: z.number().int().min(1).max(20),
  specialRequest: z.string().trim().max(500).optional(),
});

const reservationIdSchema = z.object({
  reservationId: z.string().uuid(),
});

const restaurantIdSchema = z.object({
  restaurantId: z.string().uuid(),
});

const updateStatusSchema = z.object({
  status: z.enum(["CONFIRMED", "COMPLETED", "NO_SHOW"]),
});

type AuthenticatedRequest = FastifyRequest & {
  user: {
    sub: string;
    email: string;
  };
};

async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  try {
    await request.jwtVerify();
  } catch {
    await reply.code(401).send({
      success: false,
      message: "Authentication required.",
    });
  }
}

function getUserId(request: FastifyRequest): string {
  return (request as AuthenticatedRequest).user.sub;
}

function parseScheduledAt(value: string): Date | null {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date;
}

function isPrismaUniqueError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  );
}

const reservationRoutes: FastifyPluginAsync = async (app) => {
  /*
   * CREATE RESERVATION
   *
   * POST /reservations
   *
   * A customer can create a reservation only for an active restaurant.
   * The customer identity always comes from the verified JWT.
   */
  app.post(
    "/",
    {
      preHandler: authenticate,
    },
    async (request, reply) => {
      const parsed = createReservationSchema.safeParse(request.body);

      if (!parsed.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid reservation details.",
          errors: parsed.error.flatten(),
        });
      }

      const data = parsed.data;
      const scheduledAt = parseScheduledAt(data.scheduledAt);

      if (!scheduledAt) {
        return reply.code(400).send({
          success: false,
          message: "A valid reservation date and time are required.",
        });
      }

      if (scheduledAt.getTime() <= Date.now()) {
        return reply.code(400).send({
          success: false,
          message: "Reservation time must be in the future.",
        });
      }

      try {
        const location = await prisma.restaurantLocation.findUnique({
          where: {
            id: data.restaurantLocationId,
          },
          include: {
            restaurant: {
              select: {
                id: true,
                name: true,
                status: true,
              },
            },
          },
        });

        if (!location || location.restaurant.status !== "ACTIVE") {
          return reply.code(404).send({
            success: false,
            message: "The selected restaurant location is unavailable.",
          });
        }

        const reservation = await prisma.reservation.create({
          data: {
            userId: getUserId(request),
            restaurantLocationId: data.restaurantLocationId,
            scheduledAt,
            partySize: data.partySize,
            specialRequest: data.specialRequest || null,
          },
          include: {
            restaurantLocation: {
              select: {
                id: true,
                name: true,
                address: true,
                city: true,
                state: true,
                country: true,
                latitude: true,
                longitude: true,
                restaurant: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
          },
        });

        return reply.code(201).send({
          success: true,
          message: "Reservation created successfully.",
          reservation,
        });
      } catch (error) {
        request.log.error(
          { err: error },
          "Reservation creation failed",
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to create reservation.",
        });
      }
    },
  );

  /*
   * GET CUSTOMER RESERVATIONS
   *
   * GET /reservations
   *
   * Customers can only retrieve their own reservations.
   */
  app.get(
    "/",
    {
      preHandler: authenticate,
    },
    async (request, reply) => {
      try {
        const reservations = await prisma.reservation.findMany({
          where: {
            userId: getUserId(request),
          },
          orderBy: {
            scheduledAt: "desc",
          },
          take: 100,
          include: {
            restaurantLocation: {
              select: {
                id: true,
                name: true,
                address: true,
                city: true,
                state: true,
                country: true,
                latitude: true,
                longitude: true,
                restaurant: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
            locationUpdates: {
              orderBy: {
                recordedAt: "desc",
              },
              take: 1,
              select: {
                distanceMeters: true,
                estimatedTravelMinutes: true,
                estimatedArrivalAt: true,
                recordedAt: true,
              },
            },
          },
        });

        return reply.send({
          success: true,
          count: reservations.length,
          reservations,
        });
      } catch (error) {
        request.log.error(
          { err: error },
          "Customer reservation listing failed",
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to retrieve reservations.",
        });
      }
    },
  );

  /*
   * GET RESTAURANT RESERVATIONS
   *
   * GET /reservations/manager/:restaurantId
   *
   * Any authenticated member of the restaurant can view its reservations.
   */
  app.get(
    "/manager/:restaurantId",
    {
      preHandler: authenticate,
    },
    async (request, reply) => {
      const parsed = restaurantIdSchema.safeParse(request.params);

      if (!parsed.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid restaurant ID.",
        });
      }

      const { restaurantId } = parsed.data;

      try {
        const membership = await prisma.restaurantMember.findUnique({
          where: {
            userId_restaurantId: {
              userId: getUserId(request),
              restaurantId,
            },
          },
          select: {
            id: true,
            role: true,
          },
        });

        if (!membership) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access this restaurant.",
          });
        }

        const reservations = await prisma.reservation.findMany({
          where: {
            restaurantLocation: {
              restaurantId,
            },
          },
          orderBy: {
            scheduledAt: "asc",
          },
          take: 200,
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                phone: true,
              },
            },
            restaurantLocation: {
              select: {
                id: true,
                name: true,
                address: true,
                city: true,
              },
            },
            locationUpdates: {
              orderBy: {
                recordedAt: "desc",
              },
              take: 1,
              select: {
                distanceMeters: true,
                estimatedTravelMinutes: true,
                estimatedArrivalAt: true,
                recordedAt: true,
              },
            },
          },
        });

        return reply.send({
          success: true,
          restaurantId,
          count: reservations.length,
          reservations,
        });
      } catch (error) {
        request.log.error(
          { err: error },
          "Manager reservation listing failed",
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to retrieve restaurant reservations.",
        });
      }
    },
  );

  /*
   * GET A SINGLE RESERVATION
   *
   * GET /reservations/:reservationId
   *
   * Accessible to the reservation owner or a member of its restaurant.
   */
  app.get(
    "/:reservationId",
    {
      preHandler: authenticate,
    },
    async (request, reply) => {
      const parsed = reservationIdSchema.safeParse(request.params);

      if (!parsed.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid reservation ID.",
        });
      }

      try {
        const reservation = await prisma.reservation.findUnique({
          where: {
            id: parsed.data.reservationId,
          },
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                phone: true,
              },
            },
            restaurantLocation: {
              select: {
                id: true,
                restaurantId: true,
                name: true,
                address: true,
                city: true,
                state: true,
                country: true,
                latitude: true,
                longitude: true,
                restaurant: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
            locationUpdates: {
              orderBy: {
                recordedAt: "desc",
              },
              take: 10,
            },
          },
        });

        if (!reservation) {
          return reply.code(404).send({
            success: false,
            message: "Reservation not found.",
          });
        }

        const userId = getUserId(request);
        const isOwner = reservation.userId === userId;

        if (!isOwner) {
          const membership = await prisma.restaurantMember.findUnique({
            where: {
              userId_restaurantId: {
                userId,
                restaurantId: reservation.restaurantLocation.restaurantId,
              },
            },
            select: {
              id: true,
            },
          });

          if (!membership) {
            return reply.code(403).send({
              success: false,
              message: "You are not authorized to view this reservation.",
            });
          }
        }

        return reply.send({
          success: true,
          reservation,
        });
      } catch (error) {
        request.log.error(
          { err: error },
          "Reservation retrieval failed",
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to retrieve reservation.",
        });
      }
    },
  );

  /*
   * CANCEL RESERVATION
   *
   * PATCH /reservations/:reservationId/cancel
   *
   * Only the customer who owns the reservation can cancel it.
   * A reservation cannot be cancelled after it has started or completed.
   */
  app.patch(
    "/:reservationId/cancel",
    {
      preHandler: authenticate,
    },
    async (request, reply) => {
      const parsed = reservationIdSchema.safeParse(request.params);

      if (!parsed.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid reservation ID.",
        });
      }

      try {
        const reservation = await prisma.reservation.findFirst({
          where: {
            id: parsed.data.reservationId,
            userId: getUserId(request),
          },
        });

        if (!reservation) {
          return reply.code(404).send({
            success: false,
            message: "Reservation not found.",
          });
        }

        if (
          reservation.status !== "PENDING" &&
          reservation.status !== "CONFIRMED"
        ) {
          return reply.code(409).send({
            success: false,
            message: "This reservation can no longer be cancelled.",
          });
        }

        if (reservation.scheduledAt.getTime() <= Date.now()) {
          return reply.code(409).send({
            success: false,
            message: "A reservation cannot be cancelled after its scheduled time.",
          });
        }

        const cancelled = await prisma.reservation.update({
          where: {
            id: reservation.id,
          },
          data: {
            status: "CANCELLED",
            arrivalStatus: "NOT_STARTED",
            cancelledAt: new Date(),
          },
        });

        return reply.send({
          success: true,
          message: "Reservation cancelled successfully.",
          reservation: cancelled,
        });
      } catch (error) {
        request.log.error(
          { err: error },
          "Reservation cancellation failed",
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to cancel reservation.",
        });
      }
    },
  );

  /*
   * UPDATE RESERVATION STATUS
   *
   * PATCH /reservations/:reservationId/status
   *
   * Restaurant members can confirm reservations and mark them completed
   * or as no-show. The reservation must belong to their restaurant.
   */
  app.patch(
    "/:reservationId/status",
    {
      preHandler: authenticate,
    },
    async (request, reply) => {
      const params = reservationIdSchema.safeParse(request.params);
      const body = updateStatusSchema.safeParse(request.body);

      if (!params.success || !body.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid reservation status update.",
          errors: {
            params: params.success ? undefined : params.error.flatten(),
            body: body.success ? undefined : body.error.flatten(),
          },
        });
      }

      try {
        const reservation = await prisma.reservation.findUnique({
          where: {
            id: params.data.reservationId,
          },
          include: {
            restaurantLocation: {
              select: {
                restaurantId: true,
              },
            },
          },
        });

        if (!reservation) {
          return reply.code(404).send({
            success: false,
            message: "Reservation not found.",
          });
        }

        const membership = await prisma.restaurantMember.findUnique({
          where: {
            userId_restaurantId: {
              userId: getUserId(request),
              restaurantId: reservation.restaurantLocation.restaurantId,
            },
          },
          select: {
            id: true,
            role: true,
          },
        });

        if (!membership) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to update this reservation.",
          });
        }

        const nextStatus = body.data.status;

        const allowedTransitions: Record<string, string[]> = {
          PENDING: ["CONFIRMED"],
          CONFIRMED: ["COMPLETED", "NO_SHOW"],
        };

        if (!allowedTransitions[reservation.status]?.includes(nextStatus)) {
          return reply.code(409).send({
            success: false,
            message: `Cannot change reservation from ${reservation.status} to ${nextStatus}.`,
          });
        }

        const updated = await prisma.reservation.update({
          where: {
            id: reservation.id,
          },
          data: {
            status: nextStatus,
            ...(nextStatus === "CONFIRMED"
              ? { confirmedAt: new Date() }
              : {}),
          },
        });

        return reply.send({
          success: true,
          message: `Reservation marked as ${nextStatus.toLowerCase()}.`,
          reservation: updated,
        });
      } catch (error) {
        request.log.error(
          { err: error },
          "Reservation status update failed",
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to update reservation status.",
        });
      }
    },
  );
};

export default reservationRoutes;