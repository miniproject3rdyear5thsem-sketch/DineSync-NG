
import dotenv from "dotenv";
import { resolve } from "node:path";

// Load the shared local database environment.
dotenv.config({
  path: resolve(process.cwd(), "../../packages/database/.env"),
});

// Import the app only after environment variables are loaded.
const { buildApp } = await import("./app.js");

const start = async () => {
  const app = await buildApp();

  try {
    const port = Number(process.env.PORT ?? 4000);
    // Listen on all interfaces so the phone can reach the API via the hotspot.
    const host = process.env.HOST ?? "0.0.0.0";

    await app.listen({ port, host });
  } catch (error) {
    app.log.error(error);
    await app.close();
    process.exit(1);
  }
};

void start();
