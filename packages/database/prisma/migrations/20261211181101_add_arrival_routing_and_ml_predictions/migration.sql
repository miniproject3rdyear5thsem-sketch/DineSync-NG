-- AlterTable
ALTER TABLE "reservation_location_updates" ADD COLUMN     "mlEstimatedArrivalAt" TIMESTAMP(3),
ADD COLUMN     "mlModelUsesSyntheticData" BOOLEAN,
ADD COLUMN     "mlPredictedTravelMinutes" DOUBLE PRECISION,
ADD COLUMN     "noTrafficDurationSeconds" INTEGER,
ADD COLUMN     "roadDistanceMeters" INTEGER,
ADD COLUMN     "routingCalculatedAt" TIMESTAMP(3),
ADD COLUMN     "trafficAwareDurationSeconds" INTEGER,
ADD COLUMN     "trafficDelaySeconds" INTEGER,
ADD COLUMN     "trafficLevel" TEXT;
