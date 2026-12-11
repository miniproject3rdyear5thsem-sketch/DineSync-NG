# DineSync-NG Module 3 Frontend

This patch implements the customer GPS arrival-tracking experience and restaurant manager arrival-monitoring dashboard using the existing Fastify API. It does not access PostgreSQL from either frontend.

## Files

- `apps/customer/src/app/page.tsx` — customer sign-in, reservation list, explicit GPS consent, browser geolocation watch, server-side distance/ETA display, and stop-tracking action.
- `apps/customer/src/app/globals.css` — customer UI.
- `apps/customer/src/app/layout.tsx` — customer metadata.
- `apps/customer/.env.example` — API URL.
- `apps/manager/src/app/page.tsx` — manager sign-in, restaurant selector, live arrivals table, and 12-second refresh.
- `apps/manager/src/app/globals.css` — manager UI.
- `apps/manager/src/app/layout.tsx` — manager metadata.
- `apps/manager/.env.example` — API URL.

## Configuration

Copy the example env file into each app as `.env.local`:

```bash
cp apps/customer/.env.example apps/customer/.env.local
cp apps/manager/.env.example apps/manager/.env.local
```

Set `NEXT_PUBLIC_API_URL` to the reachable Fastify API origin. Default local API origin is `http://localhost:4000`.

The API CORS allow-list currently permits `http://localhost:3000` and `http://localhost:3001`. Run the customer app on port 3000 and manager app on port 3001 unless the API CORS configuration is intentionally updated.

## Start

From the repository root, in separate terminals:

```bash
pnpm --filter @dinesync/api dev
pnpm --filter customer dev -- --port 3000
pnpm --filter manager dev -- --port 3001
```

GPS browser access requires a secure context: `localhost` is supported for local development; deployed environments must use HTTPS. The customer must sign in, select a confirmed reservation, explicitly check the consent box, and press **Enable arrival tracking**. Tracking is stopped by **Stop sharing**, or browser updates cease after the backend reports `ARRIVED`.

## Authentication

The UI uses the existing `/auth/login`, `/auth/refresh`, `/auth/me`, and `/auth/logout` endpoints. Access tokens remain in React memory; refresh sessions use the existing HTTP-only cookie. No long-lived token is written to localStorage.

## GPS behavior

The browser sends coordinates, accuracy, optional speed/heading, and sample timestamp to the existing reservation location endpoint. The backend remains authoritative for validation, Haversine distance, ETA, and arrival status. The UI does not trigger food preparation. The manager view consumes the privacy-filtered `/reservations/manager/:restaurantId/arrivals` response and never receives raw customer coordinates.
