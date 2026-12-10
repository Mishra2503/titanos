# Multiplatform publishing

Open **Multiplatform Publishing** in the workspace. Owners can connect accounts, draft or reuse a saved script, upload MP4, JPEG, or PNG media, choose a caption and asset for each destination, and approve each preview. The Content Library remains available. The app converts a local schedule to UTC before queuing. Personal Facebook posts remain manual. The worker checks the YouTube channel ID again at send time.

Instagram keeps its existing routes, connections, database records, and publisher. The new workflow is off unless SOCIAL_PUBLISH_ENABLED is true. Set NEXT_PUBLIC_SOCIAL_PUBLISH_ENABLED to true at build time to show the sidebar entry. The publishing worker must run separately. A scheduled post will stay queued until the worker is available.

## Selected accounts and local uploads

Keep the selected-account JSON in `.local-runtime/social-roster.json` for the Windows launcher. The first owner registration saves the roster to that workspace in PostgreSQL. The page lists accounts waiting for OAuth, and only authorized destinations and the manual Facebook profile can be selected in the composer. The first LinkedIn member authorization must match the selected profile name and include admin access to the selected organization Pages. TitanOS keeps the LinkedIn member ID and the X user ID returned on authorization for later reconnects.

Each entry has `kind`, `label`, and `profileUrl`. Add `externalId` for YouTube, LinkedIn organizations (use `urn:li:organization:<id>`), and Facebook Pages and profiles. LinkedIn member and X IDs can be filled by OAuth. Facebook Pages may list verified alternate IDs from Meta. Protect this JSON like other private workspace configuration.

If the workspace already exists, apply the selected roster by explicit workspace ID from `apps/web`. Applying a roster disconnects omitted destinations and preserves publication history.

```powershell
npm run build:social-worker
node --env-file=.env.local dist-social/scripts/apply-social-roster.js <workspace-id> <absolute-roster-path>
```

Without an S3 endpoint, the local launcher saves publishing uploads under `.local-runtime/social-media` and allows videos up to 100 MB. Back up this directory with the PostgreSQL data and local encryption settings. Hosted publishing uses S3-compatible storage. Copy or re-upload local-only files to hosted storage before relying on them in hosted jobs.

## Staging and setup

For Railway with the existing Supabase database, use the [Railway deployment guide](RAILWAY-DEPLOYMENT.md).

1. Use a disposable staging database and bucket. Apply the Prisma migrations to staging before starting the worker. Keep the existing Instagram publisher and external scheduler disabled in staging.
2. Configure the web service and the background worker with the same staging database, keys, provider application credentials and object storage settings. The optional render.social.yaml describes those services. Creating them on Render is a separate, billable action.
3. Set NEXT_PUBLIC_APP_URL and SOCIAL_PUBLIC_ORIGIN to the staging HTTPS origin. SOCIAL_PUBLIC_ORIGIN is read at runtime and controls social callback URLs and same-origin write checks. Register its exact callback paths:
   - /api/social/connect/youtube/callback
   - /api/social/connect/linkedin/callback
   - /api/social/connect/facebook/callback
   - /api/social/connect/x/callback
4. Put secrets directly into Render environment settings or the owner's secret store. Keep provider access in the owner's developer accounts. For staged uploads, allow that origin to PUT to the bucket with Content-Type and If-None-Match headers.
5. Deploy and check /api/healthz, then check that the worker is polling and drains a controlled staging queue. Local commands from apps/web are npm run build:social-worker and npm run start:social-worker with the same environment.

## What the owner needs to provide for live verification

| Provider | Access and setup |
| --- | --- |
| YouTube | A Google OAuth client, YouTube Data and Analytics APIs, suitable OAuth consent or verification, and a channel owner who can authorize the selected channel. Confirm permitted test visibility. YouTube Studio delegated permissions alone may not authorize the API. |
| LinkedIn | App credentials and Share on LinkedIn access for the member. Enable SOCIAL_LINKEDIN_PAGES only after Community Management access is available and an eligible Page admin can authorize it. Enable SOCIAL_LINKEDIN_MEMBER_ANALYTICS only after the analytics scope is approved. |
| Facebook | A separate Meta app or separate reviewed configuration for Facebook Pages, Page IDs, eligible Page roles and relevant publishing and insights permissions. For the personal profile, TitanOS provides media and caption and the owner finishes the post in Facebook. |
| X | X developer app and user consent, billing credits and a Console spending cap. Enable SOCIAL_X_API_ENABLED after confirming the cap and separately enable SOCIAL_X_ANALYTICS_ENABLED for reporting. Use distinct versions for different accounts. |
| Render and storage | Scoped access to staging project, the final HTTPS hostname, an isolated PostgreSQL database and bucket, and approval of hosting costs. |
| Publication tests | Media that you have rights to post, the selected test destinations, and explicit approval of any test post that will be visible. |

## Release checks

Run typecheck, test:social, test:social-db (on a local PostgreSQL server), the existing scheduler/upload/OAuth/MCP contracts, and the Next.js build. Then verify OAuth identity, an approved media upload and post for every included connector, a visible provider URL or ID, and available metrics. Verify YouTube on each intended channel. Test stale consent, partial failure, and worker restart, then release the supported connectors together. Feature permissions, supported formats, media processing, billing, and provider review can only be verified with live entitled accounts.

A provider acknowledgement can precede video processing or visibility. Check the external result before assuming it is public. If a provider did not confirm a publish response, TitanOS marks the job uncertain and does not automatically send another post. Find the post on the provider and enter its native ID under **Verify existing post**. TitanOS checks that it belongs to the selected destination. The owner can disable the new feature and stop its worker without changing Instagram's queue.

Reporting covers native metrics for connected accounts and posts published through this workspace. Provider scopes, retention windows, and delayed reporting can produce unavailable or pending states. There is no automated personal Facebook profile reporting or competitor monitoring in this release.

Provider references: [YouTube resumable uploads](https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol), [LinkedIn Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [Facebook Reels](https://developers.facebook.com/documentation/video-api/guides/reels-publishing), [X media upload](https://docs.x.com/x-api/media/quickstart/media-upload-chunked), [Render background workers](https://render.com/docs/background-workers).
