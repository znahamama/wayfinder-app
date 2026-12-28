-- CreateEnum
CREATE TYPE "ArrivedBy" AS ENUM ('gps', 'user');

-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "deadline_at" TIMESTAMPTZ(3),
ADD COLUMN     "ended_at" TIMESTAMPTZ(3),
ADD COLUMN     "last_reroute_at" TIMESTAMPTZ(3),
ADD COLUMN     "last_seq" INTEGER,
ADD COLUMN     "next_stop_seq" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "off_route_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reroute_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "route_revision" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "started_at" TIMESTAMPTZ(3),
ADD COLUMN     "stop_arrived" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "stops" ADD COLUMN     "arrived_by" "ArrivedBy";
