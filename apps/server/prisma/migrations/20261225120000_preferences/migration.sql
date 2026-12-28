-- CreateEnum
CREATE TYPE "PreferenceStrength" AS ENUM ('must', 'prefer');

-- AlterTable
ALTER TABLE "preferences" ADD COLUMN     "strength" "PreferenceStrength" NOT NULL DEFAULT 'prefer';
