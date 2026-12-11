import dotenv from "dotenv";
import argon2 from "argon2";

dotenv.config({ path: "../../packages/database/.env" });

const email = process.env.DINESYNC_TARGET_EMAIL?.trim().toLowerCase();
const password = process.env.DINESYNC_TEMP_PASSWORD;

if (!email || !password) {
  throw new Error("DINESYNC_TARGET_EMAIL and DINESYNC_TEMP_PASSWORD are required.");
}

if (password.length < 8) {
  throw new Error("Temporary password must contain at least 8 characters.");
}

async function main() {
  // Import Prisma only after loading the database environment.
  const { prisma } = await import("@dinesync/database");

  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        name: true,
        email: true,
        passwordHash: true,
      },
    });

    if (!user) {
      throw new Error(`No account found for ${email}. No database changes made.`);
    }

    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    const now = new Date();

    const result = await prisma.$transaction(async (tx) => {
      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: { passwordHash },
        select: {
          id: true,
          name: true,
          email: true,
          passwordHash: true,
        },
      });

      const revokedSessions = await tx.userSession.updateMany({
        where: {
          userId: user.id,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });

      return { updatedUser, revokedSessions };
    });

    const verified = await argon2.verify(
      result.updatedUser.passwordHash!,
      password,
    );

    if (!verified) {
      throw new Error("Password hash verification failed.");
    }

    console.log("Password reset completed and verified.");
    console.log(`Account: ${result.updatedUser.name} <${result.updatedUser.email}>`);
    console.log(`User ID: ${result.updatedUser.id}`);
    console.log(`Active sessions revoked: ${result.revokedSessions.count}`);
    console.log("Restaurant memberships were not modified.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("Password reset failed:", error);
  process.exitCode = 1;
});
