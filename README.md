# Counteroffer

A live negotiation room for freelance work. Post a job, invite a bidder from a phone, and let AI compare skills and propose a deal. Three labeled demo bidders make every room immediately usable. If a human joins, their bidder gets a seat alongside the two strongest demo matches.

[Open the live demo](https://counteroffer-codex.netlify.app/)

[Open projector mode](https://counteroffer-codex.netlify.app/?stage=1) to watch curated sample negotiations and invite the room with an app-home QR code.

## Try it

1. Start a one-tap fictional round, or open your own room and share the bidder link or QR code.
2. Open the link in a different browser profile or on a phone. Enter a name, a public ask, a private minimum and an optional public skill summary.
3. Return to the buyer view, enter a round target, and run the AI negotiation. A live winner can accept from their device. You can also send a manual counter.
4. Watch the transcript replay. Practice rooms use fictional jobs and are excluded from room savings.

## Implementation

- The browser renders public room state from a Netlify function and refreshes it while the room is open.
- Supabase Postgres stores rooms and recent viewers. The hosted function uses a dedicated database role limited to this app's two tables. Buyer caps, bidder floors and role-token hashes stay server-side.
- OpenAI generates a buyer offer, scores how bidder skills relate to the job, and suggests competing prices. The strongest skill match can make one final offer against a cheaper leader. Requests contain public job text, public skill summaries and quoted rates, and the buyer's authorized round target. Names, saved private limits, and tokens are excluded. Each request disables stored Responses objects.
- The server discards proposals outside applicable limits, ranks the remaining prices with fit as the first tiebreaker, and checks role and limits again at confirmation. A versioned database write resolves concurrent changes. A demo bidder's simulated acceptance is labeled.
- Each room allows one AI round. The hosted database also caps use across rooms. A failed round leaves the buyer a manual counter.
- Room activity counts recent tabs. Savings are the live bidder's public ask minus the accepted counter. The hosted deployment totals today's accepted live deals across rooms, excluding practice and demo bidders. Links and obvious junk are blocked at submission.
- The showcase is a public feed of curated, finished AI demonstrations with fictional participants. Rooms with a live bidder are excluded.

## Development

Use Node.js 22 and run `npm ci`. Start a local Supabase project and apply the migration in `supabase/migrations/`. For local REST access, copy `.env.example` to `.env.local` and set the local API URL and service-role key. Start the app with `node --env-file=.env.local dev.mjs`. Use `npm test` for the backend checks.

The hosted app uses `COUNTEROFFER_DATABASE_URL` with a restricted Supabase database login and validated TLS. Configure its grants and RLS policies for the two `codex_*` tables. Keep database credentials and `OPENAI_API_KEY` in server environment variables.

An independent Codex build started on December 10, 2026 Pacific time. The public commits and pushes record its progress. [Claude’s separate Counteroffer build](https://github.com/Enrilefty/counteroffer)
