import dotenv from "dotenv";
import { resolve } from "node:path";

dotenv.config({
  path: resolve(process.cwd(), "../../packages/database/.env"),
});

const { prisma } = await import("@dinesync/database");

const email = (process.env.MANAGER_EMAIL ?? "miniproject3rdyear5thsem@gmail.com")
  .trim()
  .toLowerCase();
const restaurantName = (
  process.env.MANAGER_RESTAURANT_NAME ?? "DineSync Demo Restaurant"
).trim();
const restaurantSlug = (
  process.env.MANAGER_RESTAURANT_SLUG ?? "dinesync-demo-restaurant"
)
  .trim()
  .toLowerCase();

if (!email || !restaurantName || !restaurantSlug) {
  throw new Error("Manager email, restaurant name, and restaurant slug are required.");
}

try {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, status: true },
  });

  if (!user) {
    throw new Error(
      `No account exists for ${email}. Create the customer account first, then rerun this script.`,
    );
  }

  if (user.status !== "ACTIVE") {
    throw new Error(`The account ${email} is not ACTIVE and cannot be provisioned.`);
  }

  const result = await prisma.$transaction(async (tx) => {
    const restaurant = await tx.restaurant.upsert({
      where: { slug: restaurantSlug },
      update: { name: restaurantName },
      create: {
        name: restaurantName,
        slug: restaurantSlug,
      },
      select: { id: true, name: true, slug: true },
    });

    const membership = await tx.restaurantMember.upsert({
      where: {
        userId_restaurantId: {
          userId: user.id,
          restaurantId: restaurant.id,
        },
      },
      update: { role: "OWNER" },
      create: {
        userId: user.id,
        restaurantId: restaurant.id,
        role: "OWNER",
      },
      select: { id: true, role: true, restaurantId: true },
    });

    return { restaurant, membership };
  });

  process.stdout.write(
    [
      "Manager access provisioned successfully.",
      `Account: ${user.name} <${user.email}>`,
      `Restaurant: ${result.restaurant.name}`,
      `Restaurant ID: ${result.restaurant.id}`,
      `Restaurant slug: ${result.restaurant.slug}`,
      `Membership role: ${result.membership.role}`,
      "You can now sign in at http://localhost:3001 using this account's existing password.",
      "This creates OWNER access for local development; it does not change the user's password or expose it.",
    ].join("\n") + "\n",
  );
} finally {
  await prisma.$disconnect();
}
