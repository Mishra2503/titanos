# Publishing safeguards

The active Next.js app publishes connected Instagram content through the Graph API. Keep provider credentials on the server. The live publisher requires valid connected accounts and access to the media it will publish.

## Controls in the active app

| Control | Current behavior |
| --- | --- |
| Scheduling gap | The campaign creation and post reschedule routes enforce a per-account gap. `SAFETY_MIN_GAP_MINUTES` defaults to `90`. `SAFETY_ENABLED=false` disables this gap check. |
| Daily cap, hourly cap, and jitter | `/api/safety/health` reports these settings as advisory. |
| Automatic publishing | `ENABLE_PUBLISHER=false` stops the in-process publisher. If an external scheduler is configured, manage it separately. |
| Late jobs | The publisher marks overdue jobs outside `SCHEDULER_MAX_LATE_MINUTES` as failed for manual review. |

Use [`apps/web/.env.example`](apps/web/.env.example) for configuration. For the implementation, see [campaign creation](apps/web/app/api/campaigns/route.ts), the [safety health endpoint](apps/web/app/api/safety/health/route.ts), and the [publisher](apps/web/lib/server/publisher.ts).

For provider setup and callback URLs, see the [local setup guide](START-HERE.md) and [integration guide](MCP.md). Verify account connection and live publishing with a test account before relying on them operationally.
