-- CreateTable
CREATE TABLE "social_destination" (
    "id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "credential" TEXT,
    "connected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled_at" TIMESTAMP(3),
    "metrics" JSONB,
    "metrics_status" TEXT NOT NULL DEFAULT 'pending',
    "metrics_at" TIMESTAMP(3),
    "metrics_due_at" TIMESTAMP(3),

    CONSTRAINT "social_destination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_authorization" (
    "digest" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "verifier" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_authorization_pkey" PRIMARY KEY ("digest")
);

-- CreateTable
CREATE TABLE "social_publication" (
    "id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "destination_id" TEXT NOT NULL,
    "media_asset_id" TEXT,
    "request_key" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "has_media" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL,
    "run_at" TIMESTAMP(3) NOT NULL,
    "approved_by" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease" TEXT,
    "lease_until" TIMESTAMP(3),
    "commit_started" BOOLEAN NOT NULL DEFAULT false,
    "checkpoint" TEXT,
    "external_id" TEXT,
    "public_url" TEXT,
    "error" TEXT,
    "published_at" TIMESTAMP(3),
    "metrics" JSONB,
    "metrics_status" TEXT NOT NULL DEFAULT 'pending',
    "metrics_at" TIMESTAMP(3),
    "metrics_due_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_publication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_destination_metrics_due_at_idx" ON "social_destination"("metrics_due_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_destination_workspace_id_kind_external_id_key" ON "social_destination"("workspace_id", "kind", "external_id");

-- CreateIndex
CREATE INDEX "social_authorization_workspace_id_expires_at_idx" ON "social_authorization"("workspace_id", "expires_at");

-- CreateIndex
CREATE INDEX "social_publication_workspace_id_created_at_idx" ON "social_publication"("workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "social_publication_status_run_at_idx" ON "social_publication"("status", "run_at");

-- CreateIndex
CREATE INDEX "social_publication_status_lease_until_idx" ON "social_publication"("status", "lease_until");

-- CreateIndex
CREATE INDEX "social_publication_status_metrics_due_at_idx" ON "social_publication"("status", "metrics_due_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_publication_workspace_id_request_key_destination_id_key" ON "social_publication"("workspace_id", "request_key", "destination_id");

-- AddForeignKey
ALTER TABLE "social_destination" ADD CONSTRAINT "social_destination_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_authorization" ADD CONSTRAINT "social_authorization_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_publication" ADD CONSTRAINT "social_publication_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_publication" ADD CONSTRAINT "social_publication_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "social_destination"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_publication" ADD CONSTRAINT "social_publication_media_asset_id_fkey" FOREIGN KEY ("media_asset_id") REFERENCES "media_asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
