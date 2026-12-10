# TitanOS developer handoff

This source snapshot is based on GitHub commit `301371c` and includes the work from `feat/workspace-integrations` for Google Calendar, Slack, Notion, MCP, and the calendar overlay. Prepared on 7 December 2026.

See the [project map](README.md#project-map) for the source layout and developer entry points.

## Windows quick start

From the extracted `titan-os` folder in PowerShell:

```powershell
.\host.cmd local
```

The launcher uses Node.js 20.19+ (20.x). It can download a workspace copy if another Node version and npm are installed. On 64-bit Windows, it installs the pinned PostgreSQL 16 binaries through npm, creates a local database on `127.0.0.1:55432`, applies the Prisma migrations, and starts TitanOS at [127.0.0.1:3000](http://127.0.0.1:3000). Allow time and internet access for the first install. If Windows policy blocks the native Next.js compiler, Next.js can download its WebAssembly compiler. Wait for Next.js to report **Ready**, then use [the health endpoint](http://127.0.0.1:3000/api/healthz) to confirm it is responding.

Next.js compiles pages on their first visit in local development, so the first dashboard load can take longer. Press Ctrl+C to stop the app. If Windows asks whether to terminate the batch job, enter `Y`. Run the same command again to reuse the database, packages, and generated keys. Keep `apps/web/.env.local` and `.local-runtime/pgdata` together to preserve access to the local database and any encrypted data. This PostgreSQL instance only accepts local connections.

### Create the first local owner

With the app running, run this once from another PowerShell window, then sign in at [127.0.0.1:3000/login](http://127.0.0.1:3000/login). This bootstrap endpoint accepts registrations only while the database has no workspace.

```powershell
$email = Read-Host 'Owner email'
$password = Read-Host 'Owner password (at least 8 characters)' -AsSecureString
$body = @{
    email = $email
    password = [Net.NetworkCredential]::new('', $password).Password
    workspace_name = 'TitanOS Local'
} | ConvertTo-Json
try {
    Invoke-RestMethod 'http://127.0.0.1:3000/api/auth/register' -Method Post -ContentType 'application/json' -Body $body
} finally {
    Remove-Variable password, body
}
```

If `.local-runtime/social-roster.json` is present, the launcher loads it when the first owner signs up. Open [Multiplatform Publishing](http://127.0.0.1:3000/publishing) after sign-in to see the selected accounts, save scripts, and upload local media. See [Multiplatform publishing](docs/MULTIPLATFORM-PUBLISHING.md#selected-accounts-and-local-uploads) for applying the roster to an existing workspace.

### Integrations

The launcher creates the settings required for local core features. For Instagram, Google Calendar, Slack, Notion, AI features, or object storage, add the corresponding development settings from `apps/web/.env.example` to `apps/web/.env.local` and restart the app. See [MCP.md](MCP.md) for OAuth scopes and callbacks. The command leaves the external scheduler disabled. Local publishing can run when you configure a live provider, so use test accounts for integration verification.

## Manual local setup

1. Use Node.js 20.19+ within the Node.js 20 release line. The active app is in `apps/web`.
2. Use a PostgreSQL database for development. From `apps/web`, copy `.env.example` to `.env.local` and replace the sample values for `DATABASE_URL`, `JWT_SECRET`, `FERNET_KEY`, and `NEXT_PUBLIC_APP_URL`. For a local PostgreSQL instance without TLS, add `?sslmode=disable` to its URL. Set `DIRECT_URL` for migrations if needed or remove the sample entry.
3. Run these commands from `apps/web`.

   ```bash
   npm ci
   node --env-file=.env.local node_modules/prisma/build/index.js generate
   node --env-file=.env.local node_modules/prisma/build/index.js migrate deploy
   npm run dev
   ```

4. Open `/settings/integrations` to connect services. Scopes and callback URLs are in [MCP.md](MCP.md) under **Calendar, Slack, and Notion**. Select a connected calendar in **Post & Schedule → Calendar** to see Google events alongside posts.
5. For verification, run `npm run typecheck`, `npm run build`, `npm run test:mcp`, `npm run test:scheduler`, `npm run test:oauth`, and `npm run test:upload`.

The [omnichannel roadmap](docs/TITANOS-OMNICHANNEL-RESEARCH.md) covers the broader product direction. The original handoff used mocked OAuth and calendar providers and a disposable PostgreSQL database. Live provider verification requires development credentials and an account you can test with.
