# DineSync-NG — Module 3 GPS implementation

This patch adds GPS proximity tracking to the existing monorepo. It does not replace the reservation or authentication modules.

## Files in this patch

- `apps/api/src/app.ts` — registers the new arrival routes.
- `apps/api/src/routes/arrival.routes.ts` — customer and manager GPS endpoints.
- `apps/api/src/services/gps.service.ts` — Haversine, validation, baseline ETA and stable arrival-state logic.
- `apps/api/tests/arrival.routes.test.ts` — route authorization and workflow tests.
- `apps/api/tests/gps.service.test.ts` — GPS calculation and transition tests.
- `packages/database/prisma/schema.prisma` — records the time at which tracking consent was granted.
- `packages/database/prisma/migrations/20261211220000_add_location_tracking_consent/migration.sql` — adds the consent timestamp column.

## Apply the patch

From the local DineSync-NG checkout:

```bash
tar -xzf ~/Downloads/DineSync-NG-Module3-Implementation.tar.gz -C ~/Projects/DineSync-NG
cd ~/Projects/DineSync-NG
```

The archive contains complete files at their exact repository paths. It does not contain environment files or secrets.

## Generate Prisma client and apply migration

Ensure PostgreSQL is running and `packages/database/.env` contains the existing `DATABASE_URL`.

```bash
pnpm --filter @dinesync/database db:generate
pnpm --filter @dinesync/database db:migrate
pnpm --filter @dinesync/database build
```

The migration adds nullable `locationTrackingConsentAt` to `reservations`. Existing reservations remain valid and retain their existing arrival state. The database package build is required after Prisma generation because the API resolves the compiled package from `packages/database/dist`; generation alone updates the source client, not that compiled output.

## Verify

```bash
pnpm --filter @dinesync/database build
pnpm --filter @dinesync/api typecheck
pnpm --filter @dinesync/api test
pnpm --filter @dinesync/api build
```

Expected: typecheck succeeds, the existing authentication/reservation tests remain passing, the new GPS service and route tests pass, and the API build succeeds.

## API workflow

All endpoints require the existing JWT bearer token.

1. Start tracking after explicit customer consent:

   `POST /reservations/:reservationId/tracking/start`

   ```json
   { "consent": true }
   ```

2. Submit a GPS sample:

   `POST /reservations/:reservationId/location`

   ```json
   {
     "latitude": 12.9716,
     "longitude": 77.5946,
     "accuracyMeters": 8,
     "speedMetersPerSecond": 5.5,
     "headingDegrees": 90,
     "recordedAt": "2026-12-11T16:30:00.000Z"
   }
   ```

   `accuracyMeters` is required. `speedMetersPerSecond`, `headingDegrees`, and `recordedAt` are optional. When no timestamp is sent, the API uses server time.

3. Retrieve the customer's own arrival information:

   `GET /reservations/:reservationId/arrival`

4. Stop tracking:

   `POST /reservations/:reservationId/tracking/stop`

5. Manager arrival monitoring:

   `GET /reservations/manager/:restaurantId/arrivals`

   Only OWNER and MANAGER memberships for that restaurant are authorized. The response deliberately omits the customer's raw latitude and longitude; it exposes the derived distance and ETA.

## GPS defaults

These are centralized in `gps.service.ts` and can be overridden through API environment variables:

```dotenv
GPS_APPROACHING_METERS=5000
GPS_NEARBY_METERS=500
GPS_ARRIVED_METERS=100
GPS_MAX_ACCURACY_METERS=50
GPS_MAX_SAMPLE_AGE_SECONDS=120
GPS_FALLBACK_SPEED_MPS=8
```

The fallback speed is 8 m/s (28.8 km/h). A reliable reported speed between 1 and 40 m/s is used instead. ETA is a transparent baseline calculation, not an ML prediction.

Two consecutive valid readings are required to enter a proximity state. A 20% exit buffer provides hysteresis. Samples with accuracy worse than 50 metres, stale timestamps, invalid coordinates, implausible speed, or out-of-order timestamps are rejected. A GPS sample alone never triggers kitchen preparation.

## Privacy and state guarantees

- Only the reservation owner can start, update, view, or stop their own tracking.
- Tracking can start only for CONFIRMED reservations and requires `{ "consent": true }`.
- Consent grant time is persisted in `locationTrackingConsentAt`; stopping tracking resets the active arrival state but retains the consent audit timestamp.
- Managers must have OWNER or MANAGER membership in the reservation's restaurant.
- Manager responses do not contain raw customer coordinates.
- Updates are transactionally guarded against a reservation being cancelled or completed while the sample is being saved.
- GPS does not change reservation status and does not initiate kitchen preparation.
- The customer client should request browser/device geolocation permission only after the customer explicitly chooses to start tracking. It should stop its watch when the stop endpoint is called.
