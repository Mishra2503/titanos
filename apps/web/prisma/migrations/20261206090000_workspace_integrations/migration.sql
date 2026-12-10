CREATE TABLE "workspace_integration" (
    "workspace_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "account_label" TEXT,
    "credentials_enc" TEXT NOT NULL,
    "allow_mcp" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "workspace_integration_pkey" PRIMARY KEY ("workspace_id", "user_id", "provider"),
    CONSTRAINT "workspace_integration_workspace_id_fkey"
        FOREIGN KEY ("workspace_id") REFERENCES "workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "workspace_integration_user_id_fkey"
        FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "workspace_integration_user_id_idx" ON "workspace_integration"("user_id");
