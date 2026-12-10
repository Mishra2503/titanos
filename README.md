# TitanOS

TitanOS helps a creator team plan content, review account analytics, and schedule Instagram posts. The Next.js app in `apps/web` serves the dashboard, API, and publishing worker. Prisma manages its PostgreSQL schema and migrations.

Run `.\host.cmd local` from this folder on Windows. Open [the local app](http://127.0.0.1:3000) after Next.js reports Ready. [START-HERE.md](START-HERE.md) covers installation, creating the first owner, manual setup, and verification.

[Deploy to Railway](docs/RAILWAY-DEPLOYMENT.md) covers the GitHub branch, the web and worker services, and how to reuse the existing Supabase database. [Multiplatform publishing](docs/MULTIPLATFORM-PUBLISHING.md) covers provider setup and release checks.

## Project map

```text
titan-os/
├── README.md                    Project map and developer entry points
├── START-HERE.md                Setup, first owner, and verification
├── host.cmd / host.ps1          Windows local launcher
├── apps/
│   └── web/                     Next.js application and package lockfile
│       ├── app/                  Pages, layouts, and route handlers
│       │   ├── (app)/            Signed-in dashboard, board, scheduler, and settings
│       │   ├── login/            Sign-in page
│       │   └── api/              HTTP API, including auth, media, publishing, and MCP
│       ├── components/           Shared React UI
│       ├── context/              Browser auth state
│       ├── lib/                  Browser API client and shared helpers
│       │   └── server/           Database, auth, publishing, and provider logic
│       ├── prisma/              Database schema and migration history
│       └── scripts/             Offline contract suites and MCP smoke script
├── docs/                        Omnichannel research and roadmap
├── infra/cloudflare/            Optional scheduler worker and its config
├── .github/workflows/           GitHub Actions scheduler workflow
└── render.yaml                  Render deployment blueprint
```

Repository source excludes the generated install folders `.local-runtime/`, `apps/web/node_modules/`, and `apps/web/.next/`. The Windows launcher stores PostgreSQL data in `.local-runtime/pgdata`. `apps/web/.env.example` is the configuration template. `apps/web/.env.local` holds the actual local settings and secrets.

## Where to make changes

| Task | Start here |
| --- | --- |
| Change a page or endpoint | [`apps/web/app/`](apps/web/app/) |
| Change account access or sign-in | [`apps/web/middleware.ts`](apps/web/middleware.ts), [`apps/web/app/api/auth/`](apps/web/app/api/auth/), and [`apps/web/lib/server/auth.ts`](apps/web/lib/server/auth.ts) |
| Change a data model | [`apps/web/prisma/schema.prisma`](apps/web/prisma/schema.prisma) and [`apps/web/prisma/migrations/`](apps/web/prisma/migrations/) |
| Change publishing or integration behavior | [`apps/web/lib/server/`](apps/web/lib/server/), [MCP and OAuth](MCP.md), and [publishing safeguards](SAFETY.md) |
| Change design or product behavior | [Design](DESIGN.md), [product brief](PRODUCT.md), and [omnichannel roadmap](docs/TITANOS-OMNICHANNEL-RESEARCH.md) |

A signed-in board request goes from `app/(app)/board/page.tsx` through the browser API client in `lib/api.ts` to `app/api/board/route.ts`. `middleware.ts` checks the session and forwards its workspace identity. The route uses Prisma through `lib/server/db.ts` to read the workspace data from PostgreSQL.

Use the existing App Router filenames (`page.tsx`, `layout.tsx`, `route.ts`) and keep provider credentials and database access in `lib/server/`. Preserve applied Prisma migrations and add a new migration for schema changes.
