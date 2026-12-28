-- CreateEnum
CREATE TYPE "TripEndReason" AS ENUM ('abandoned');

-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "end_reason" "TripEndReason",
ADD COLUMN     "last_sample_at" TIMESTAMPTZ(3);
