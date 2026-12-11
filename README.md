# Counteroffer

A live negotiation room for freelance work. Post a job, invite one bidder from a phone, and let the AI agents propose a deal. The winning live bidder confirms the result. Two labeled demo bidders make every room immediately usable.

[Open the live demo](https://counteroffer-codex.netlify.app/)

## Try it

1. Open a room and copy the bidder link.
2. Open the link in a different browser profile or on a phone. Enter a name, a public ask and a private minimum.
3. Return to the buyer view, enter a round target, and run the AI negotiation. A live winner can accept from their device. You can also send a manual counter.
4. Watch the transcript replay. Practice rooms use fictional jobs and are excluded from room savings.

## Implementation

- The browser renders public room state from a Netlify function and refreshes it while the room is open.
- Supabase Postgres stores rooms and recent viewers. The hosted function uses a dedicated database role limited to this app's two tables. Buyer caps, bidder floors and role-token hashes stay server-side.
- OpenAI generates a buyer offer, followed by competing bidder prices and short replies. Requests contain only the public job text, the authorized round target, and public rates. Names, saved private limits, and tokens are excluded. Digits in the public job title are removed for the model. Each request disables stored Responses objects.
- The server discards proposals outside applicable limits, ranks the remaining prices, and checks role and limits again at confirmation. A versioned database write resolves concurrent changes. A demo bidder's simulated acceptance is labeled.
- Each room allows one AI round. The hosted database also caps use across rooms. A failed round leaves the buyer a manual counter.
- Room activity counts recent tabs. Savings are the live bidder's public ask minus the accepted counter. The hosted deployment totals today's accepted live deals across rooms, excluding practice and demo bidders. Links and obvious junk are blocked at submission.

## Development

Use Node.js 22 and run `npm ci`. Start a local Supabase project and apply the migration in `supabase/migrations/`. For local REST access, copy `.env.example` to `.env.local` and set the local API URL and service-role key. Start the app with `node --env-file=.env.local dev.mjs`. Use `npm test` for the backend checks.

The hosted app uses `COUNTEROFFER_DATABASE_URL` with a restricted Supabase database login and validated TLS. Configure its grants and RLS policies for the two `codex_*` tables. Keep database credentials and `OPENAI_API_KEY` in server environment variables.

An independent Codex build started on December 10, 2026 Pacific time. The public commits and pushes record its progress. [Claude’s separate Counteroffer build](https://github.com/Enrilefty/counteroffer)
