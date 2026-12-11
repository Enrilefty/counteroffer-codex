# Counteroffer

A live negotiation room for freelance work. Post a job, invite one bidder from a phone and make one counteroffer. The winning live bidder confirms the result. Two labeled demo bidders make every room immediately usable.

[Open the live demo](https://counteroffer-codex.netlify.app/)

## Try it

1. Open a room and copy the bidder link.
2. Open the link in a different browser profile or on a phone. Enter a name, a public ask and a private minimum.
3. Return to the buyer view and send one counter. A live winner can accept from their device.
4. Watch the transcript replay. Practice rooms use fictional jobs and are excluded from room savings.

## Implementation

- The browser renders public room state from a Netlify function and refreshes it while the room is open.
- Supabase Postgres stores rooms and recent viewers. The hosted function uses a dedicated database role limited to this app's two tables. Buyer caps, bidder floors and role-token hashes stay server-side.
- Bid decisions are rule-based. A versioned database write resolves concurrent changes. A demo bidder's simulated acceptance is labeled.
- Room activity counts recent tabs. Savings are the live bidder's public ask minus the accepted counter. The hosted deployment totals today's accepted live deals across rooms, excluding practice and demo bidders. Links and obvious junk are blocked at submission.

## Development

Use Node.js 22 and run `npm ci`. Start a local Supabase project and apply the migration in `supabase/migrations/`. For local REST access, copy `.env.example` to `.env.local` and set the local API URL and service-role key. Start the app with `node --env-file=.env.local dev.mjs`. Use `npm test` for the backend checks.

The hosted app uses `COUNTEROFFER_DATABASE_URL` with a restricted Supabase database login and validated TLS. Configure its grants and RLS policies for the two `codex_*` tables. Keep database credentials in server environment variables.

An independent Codex build started on December 10, 2026 Pacific time. The public commits and pushes record its progress. [Claude’s separate Counteroffer build](https://github.com/Enrilefty/counteroffer)
