# Deploy TitanOS to Railway

Use the existing Supabase project and bucket. Before applying migrations, verify that the Supabase dashboard shows a recent backup or take a logical backup. Keep the original `FERNET_KEY` so TitanOS can decrypt the existing provider connections. Retain the original `JWT_SECRET` for the same installation.

## Web service

Connect the GitHub repository to a new Railway project. Set the following values in the web service settings before the first deployment.

| Setting | Value |
| --- | --- |
| Branch | `codex/multiplatform-publishing` |
| Root directory | `/apps/web` |
| Build command | `npm run build:railway` |
| Pre-deploy command | `npm run migrate:railway` |
| Start command | `npm run start:railway` |
| Health check path | `/api/healthz` |

Set `TITANOS_SUPABASE_PROJECT_REF` to the project reference shown in Supabase. Supply its existing PostgreSQL `DATABASE_URL` with TLS and the original `JWT_SECRET` and `FERNET_KEY` as private Railway variables. Use the Supabase session pooler if the direct host is unreachable. The pre-deploy command verifies the reference and checks for the existing TitanOS tables and migration history before Prisma applies pending migrations. It uses no reset or seed commands.

Set `NEXT_PUBLIC_APP_URL` and `SOCIAL_PUBLIC_ORIGIN` to the generated Railway HTTPS origin. Set `NEXT_PUBLIC_SOCIAL_PUBLISH_ENABLED=true` before building and `SOCIAL_PUBLISH_ENABLED=true` for runtime. Set `ENABLE_PUBLISHER=false`, `ENABLE_EXTERNAL_SCHEDULER=false`, and `ENABLE_VIDEO_ANALYZER=false` for the initial Railway deployment while the old host is active. Move the existing Instagram scheduler to Railway separately once the new service and callbacks have been verified and the old scheduler is stopped.

## Social publishing worker

Use the same branch and root for a background service with `npx prisma generate && npm run build:social-worker` as its build command and `npm run start:social-worker` as its start command. Give it the same database, encryption key, object storage settings, and social OAuth variables as the web service. The web service applies migrations. Start the worker after verifying the schema and the workspace's selected destinations. It requires no public domain.

Apply the private account roster to the exact existing workspace using the roster command in [Multiplatform Publishing](MULTIPLATFORM-PUBLISHING.md#selected-accounts-and-local-uploads). Keep the selected accounts file out of Git. Verify the live site at `/api/healthz`, sign in to the existing workspace, and check the account list and publishing panel. Authorize each provider, upload test media, and confirm permission before sending any externally visible test post.

References [Railway monorepo settings](https://docs.railway.com/deployments/monorepo), [Railway pre-deploy commands](https://docs.railway.com/deployments/pre-deploy-command), [Supabase PostgreSQL connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres), and [Supabase backups](https://supabase.com/docs/guides/platform/backups).
