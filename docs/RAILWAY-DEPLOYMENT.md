# Deploy TitanOS to Railway

Use the existing Supabase project and bucket. Before applying migrations, verify that the Supabase dashboard shows a recent backup or take a logical backup. Keep the original `FERNET_KEY` so TitanOS can decrypt the existing provider connections. Retain the original `JWT_SECRET` for the same installation.

## Set up the Railway project

Use Node.js 24 and the current Railway CLI. In Railway, create an empty project named **TitanOS** and grant the Railway GitHub app access to `Mishra2503/titanos`. Run these commands and select the new project and its production environment when prompted.

```sh
git clone --branch codex/multiplatform-publishing https://github.com/Mishra2503/titanos.git
cd titanos
npm ci --prefix .railway
railway login
railway link
railway config plan
railway config apply
```

The checked-in configuration creates `titanos-web` and `titanos-social-worker` and points both services at the GitHub branch. Service variables are managed in Railway. Generate a domain for the web service under **Settings → Networking**, add the variables below, and apply the staged changes. If Railway attempts a first deploy before you enter the variables, the database preflight stops it. Redeploy after the variables are in place.

### Dashboard setup without the CLI

Connect the two services to the GitHub branch in the Railway dashboard. The configuration above supplies these settings automatically.

| Setting | Value |
| --- | --- |
| Branch | `codex/multiplatform-publishing` |
| Root directory | `/apps/web` |
| Build command | `npm run build:railway` |
| Pre-deploy command | `npm run migrate:railway` |
| Start command | `npm run start:railway` |
| Health check path | `/api/healthz` |

For the worker, select the same branch and root. Use `npx prisma generate && npm run build:social-worker` to build and `npm run start:social-worker:railway` to start. The worker has no pre-deploy command or public domain.

## Add the private variables

Set `TITANOS_SUPABASE_PROJECT_REF` to the project reference shown in Supabase. Supply its existing PostgreSQL `DATABASE_URL` with TLS and the original `JWT_SECRET` and `FERNET_KEY` as private Railway variables. Use the Supabase session pooler if the direct host is unreachable. The pre-deploy command verifies the reference and checks for the existing TitanOS tables and migration history before Prisma applies pending migrations. It uses no reset or seed commands.

Set `NEXT_PUBLIC_APP_URL` and `SOCIAL_PUBLIC_ORIGIN` on the web service to its Railway HTTPS origin. Set the following initial web flags before deploying.

```dotenv
NEXT_PUBLIC_SOCIAL_PUBLISH_ENABLED=true
SOCIAL_PUBLISH_ENABLED=true
ENABLE_PUBLISHER=false
ENABLE_EXTERNAL_SCHEDULER=false
ENABLE_VIDEO_ANALYZER=false
```

Copy the existing object storage settings and the relevant provider app settings from your current host using [the environment variable reference](../apps/web/.env.example). Web and worker need the same `DATABASE_URL`, `JWT_SECRET`, `FERNET_KEY`, and object storage and social provider settings for live publishing. Start with the old Instagram scheduler still in charge. Move that scheduler separately once the Railway callbacks have been verified and the old scheduler is stopped.

## Load selected accounts and start the worker

Verify `/api/healthz` on the generated domain and sign in to the existing TitanOS workspace. The signed-in `/api/workspace` endpoint shows the workspace ID. Obtain the private roster JSON from the workspace owner and set it as `TITANOS_SOCIAL_ROSTER_JSON` on the web service. The owner can use the account roster saved under `.local-runtime/social-roster.json` from the Windows setup. If the roster is already loaded in Supabase, verify it in **Multiplatform Publishing**.

To load the roster, apply the variable and open a shell on the web service with `railway ssh --service titanos-web`. From the service's application directory, run this command with its actual workspace ID.

```sh
npm run roster:apply -- <workspace-id> --env
```

After confirming the roster in TitanOS, remove the temporary JSON variable and apply that change. The roster is stored in the database. Set `SOCIAL_PUBLISH_ENABLED=true` and `TITANOS_START_SOCIAL_WORKER=true` on the worker, then deploy the worker. Check its logs for `polling PostgreSQL` before authorizing providers and testing uploads, publishing, and analytics.

Railway and Supabase references [Railway Infrastructure as Code](https://docs.railway.com/infrastructure-as-code), [Railway monorepo settings](https://docs.railway.com/deployments/monorepo), [Railway pre-deploy commands](https://docs.railway.com/deployments/pre-deploy-command), [Supabase PostgreSQL connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres), and [Supabase backups](https://supabase.com/docs/guides/platform/backups).
