-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "ArrivalStatus" AS ENUM ('NOT_STARTED', 'TRACKING', 'APPROACHING', 'NEARBY', 'ARRIVED');

-- CreateTable
CREATE TABLE "reservations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "restaurantLocationId" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "partySize" INTEGER NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'PENDING',
    "arrivalStatus" "ArrivalStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "specialRequest" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservation_location_updates" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracyMeters" DOUBLE PRECISION,
    "speedMetersPerSecond" DOUBLE PRECISION,
    "headingDegrees" DOUBLE PRECISION,
    "distanceMeters" DOUBLE PRECISION,
    "estimatedTravelMinutes" INTEGER,
    "estimatedArrivalAt" TIMESTAMP(3),
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservation_location_updates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reservations_userId_scheduledAt_idx" ON "reservations"("userId", "scheduledAt");

-- CreateIndex
CREATE INDEX "reservations_restaurantLocationId_scheduledAt_idx" ON "reservations"("restaurantLocationId", "scheduledAt");

-- CreateIndex
CREATE INDEX "reservations_status_scheduledAt_idx" ON "reservations"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "reservations_arrivalStatus_updatedAt_idx" ON "reservations"("arrivalStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "reservation_location_updates_reservationId_recordedAt_idx" ON "reservation_location_updates"("reservationId", "recordedAt");

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_restaurantLocationId_fkey" FOREIGN KEY ("restaurantLocationId") REFERENCES "restaurant_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservation_location_updates" ADD CONSTRAINT "reservation_location_updates_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "reservations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
