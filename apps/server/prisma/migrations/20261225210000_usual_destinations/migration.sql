-- DropIndex
DROP INDEX "preferences_user_id_key_key";

-- AlterTable
ALTER TABLE "preferences" ADD COLUMN     "label" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE UNIQUE INDEX "preferences_user_id_key_label_key" ON "preferences"("user_id", "key", "label");
