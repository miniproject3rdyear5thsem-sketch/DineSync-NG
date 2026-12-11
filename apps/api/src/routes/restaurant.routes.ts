
import type {
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { z } from "zod";
import { prisma } from "@dinesync/database";

const restaurantParamsSchema = z.object({
  restaurantId: z.string().uuid(),
});

const locationParamsSchema = z.object({
  restaurantId: z.string().uuid(),
  locationId: z.string().uuid(),
});

const locationFields = {
  name: z.string().trim().min(2).max(100),
  address: z.string().trim().min(3).max(250),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  country: z.string().trim().min(2).max(100),
  postalCode: z.string().trim().max(20).optional(),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
};

const createLocationSchema = z.object({
  ...locationFields,
  isPrimary: z.boolean().optional().default(false),
});

const updateLocationSchema = z
  .object({
    ...locationFields,
    isPrimary: z.boolean().optional(),
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided.",
  });

type AuthenticatedRequest = FastifyRequest & {
  user: { sub: string; email: string };
};

const getUserId = (request: FastifyRequest) =>
  (request as AuthenticatedRequest).user.sub;

async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send({
      success: false,
      message: "Authentication required.",
    });
  }
}

async function authorizeRestaurantManager(
  request: FastifyRequest,
  reply: FastifyReply,
  restaurantId: string,
) {
  const membership = await prisma.restaurantMember.findUnique({
    where: {
      userId_restaurantId: {
        userId: getUserId(request),
        restaurantId,
      },
    },
    select: {
      role: true,
    },
  });

  if (
    !membership ||
    !["OWNER", "MANAGER"].includes(membership.role)
  ) {
    reply.code(403).send({
      success: false,
      message:
        "You are not authorized to manage this restaurant.",
    });

    return false;
  }

  return true;
}

const restaurantRoutes: FastifyPluginAsync = async (app) => {
  // List locations belonging to a restaurant.
  app.get(
    "/:restaurantId/locations",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = restaurantParamsSchema.safeParse(
        request.params,
      );

      if (!params.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid restaurant ID.",
        });
      }

      const authorized = await authorizeRestaurantManager(
        request,
        reply,
        params.data.restaurantId,
      );

      if (!authorized) return;

      const locations = await prisma.restaurantLocation.findMany({
        where: {
          restaurantId: params.data.restaurantId,
        },
        orderBy: [
          { isPrimary: "desc" },
          { createdAt: "asc" },
        ],
      });

      return reply.send({
        success: true,
        locations,
      });
    },
  );

  // Create a restaurant location.
  app.post(
    "/:restaurantId/locations",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = restaurantParamsSchema.safeParse(
        request.params,
      );

      const body = createLocationSchema.safeParse(
        request.body,
      );

      if (!params.success || !body.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid restaurant location details.",
          errors: body.success
            ? undefined
            : body.error.flatten(),
        });
      }

      const restaurantId = params.data.restaurantId;

      const authorized = await authorizeRestaurantManager(
        request,
        reply,
        restaurantId,
      );

      if (!authorized) return;

      const existingLocation =
        await prisma.restaurantLocation.findFirst({
          where: { restaurantId },
          select: { id: true },
        });

      // The first registered location automatically becomes primary.
      const isPrimary =
        body.data.isPrimary || !existingLocation;

      const location = await prisma.$transaction(async (tx) => {
        if (isPrimary) {
          await tx.restaurantLocation.updateMany({
            where: {
              restaurantId,
              isPrimary: true,
            },
            data: {
              isPrimary: false,
            },
          });
        }

        return tx.restaurantLocation.create({
          data: {
            restaurantId,
            name: body.data.name,
            address: body.data.address,
            city: body.data.city,
            state: body.data.state,
            country: body.data.country,
            postalCode: body.data.postalCode,
            latitude: body.data.latitude,
            longitude: body.data.longitude,
            isPrimary,
          },
        });
      });

      return reply.code(201).send({
        success: true,
        message: "Restaurant location created successfully.",
        location,
      });
    },
  );

  // Update a restaurant location.
  app.patch(
    "/:restaurantId/locations/:locationId",
    { preHandler: authenticate },
    async (request, reply) => {
      const params = locationParamsSchema.safeParse(
        request.params,
      );

      const body = updateLocationSchema.safeParse(
        request.body,
      );

      if (!params.success || !body.success) {
        return reply.code(400).send({
          success: false,
          message: "Invalid location update details.",
          errors: body.success
            ? undefined
            : body.error.flatten(),
        });
      }

      const { restaurantId, locationId } = params.data;

      const authorized = await authorizeRestaurantManager(
        request,
        reply,
        restaurantId,
      );

      if (!authorized) return;

      const existingLocation =
        await prisma.restaurantLocation.findFirst({
          where: {
            id: locationId,
            restaurantId,
          },
        });

      if (!existingLocation) {
        return reply.code(404).send({
          success: false,
          message: "Restaurant location not found.",
        });
      }

      const location = await prisma.$transaction(async (tx) => {
        if (body.data.isPrimary === true) {
          await tx.restaurantLocation.updateMany({
            where: {
              restaurantId,
              isPrimary: true,
              id: { not: locationId },
            },
            data: {
              isPrimary: false,
            },
          });
        }

        return tx.restaurantLocation.update({
          where: { id: locationId },
          data: body.data,
        });
      });

      return reply.send({
        success: true,
        message: "Restaurant location updated successfully.",
        location,
      });
    },
  );
};

export default restaurantRoutes;
