# QuickBooks OAuth foundation

This branch adds an isolated QuickBooks Online OAuth foundation. It does not modify the extraction engine, authentication UI, billing, token consumption, or production database schema.

## Routes

- `GET /api/quickbooks/connect`: requires a signed-in ConfiCel user via Bearer token; starts Intuit OAuth with the QuickBooks Online Accounting scope and an HttpOnly, Secure, SameSite=Lax state cookie.
- `GET /api/quickbooks/callback`: validates the state cookie and signed state, exchanges the authorization code once, encrypts both OAuth tokens with AES-256-GCM, and stores them using the Supabase service role.
- `GET /api/quickbooks/status`: requires a signed-in ConfiCel user and returns connection metadata only. It never returns tokens.
- `POST /api/quickbooks/refresh`: requires a signed-in ConfiCel user and a JSON body containing `realm_id`; atomically acquires a short refresh lease, exchanges the stored refresh token with Intuit, and saves the rotated token pair encrypted. It never returns OAuth tokens.

## Intuit Development Redirect URI

`https://conficel.com/api/quickbooks/callback` (Production) or the exact Cloudflare Pages branch-preview URL plus `/api/quickbooks/callback` (Preview).

Set `INTUIT_REDIRECT_URI` separately in Cloudflare Pages Production and Preview environments. Production should be `https://conficel.com/api/quickbooks/callback`; Preview should be the exact branch-preview origin plus `/api/quickbooks/callback`. Register both exact URLs under Intuit Developer → Settings → Redirect URIs → Development. Keep the existing Intuit OAuth Playground URI. The authorization request and token exchange both use the configured value; the callback rejects non-HTTPS or malformed paths.

## Required Cloudflare Pages environment variables and secrets

Configure these in **both** Cloudflare Pages environments, with the redirect URI differing by environment:

- Preview `INTUIT_REDIRECT_URI`: `https://integration-quickbooks-oauth.conficel.pages.dev/api/quickbooks/callback`
- Production `INTUIT_REDIRECT_URI`: `https://conficel.com/api/quickbooks/callback`
- `INTUIT_CLIENT_ID` and `INTUIT_CLIENT_SECRET`: Intuit **Development** credentials only while sandbox testing.
- `INTUIT_TOKEN_ENCRYPTION_KEY`: a strong 32-byte Base64 key stored as a Secret in each environment.

 Generate a fresh 32-byte random key locally and Base64-encode it. Do not commit it, put it in source code, or send it in chat. The secret must decode to exactly 32 bytes. The Functions derive separate HMAC state-signing and AES-GCM token-encryption keys from it using HKDF-SHA-256 with distinct context labels.

Existing Supabase bindings must also be present in the Preview environment (and Production where the integration is eventually enabled):
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

## Database prerequisite

Review and apply these migrations only to the confirmed ConfiCel Supabase project, in order:
1. `supabase/migrations/202612050001_quickbooks_connections.sql`
2. `supabase/migrations/202612050002_quickbooks_oauth_states.sql`
3. `supabase/migrations/202612050003_quickbooks_refresh_lock.sql`

The tables deny access to anon/authenticated roles; Cloudflare Functions use the service role only after verifying the ConfiCel user.

## Current scope and safety

- Accounting scope only: `com.intuit.quickbooks.accounting`.
- Development/sandbox only. No payments scope and no production Intuit credentials.
- Tokens are encrypted server-side using AES-256-GCM before storage.
- State is signed with a dedicated HKDF-derived HMAC key, checked against the HttpOnly/Secure/SameSite=Lax cookie, and backed by a server-side nonce consumed once before code exchange.
- Refresh requests use a database lease to prevent concurrent use of a rotating refresh token. If Intuit rotates successfully but the database write cannot be confirmed, the route intentionally does not release the lease; inspect/recover the connection rather than repeatedly retrying.
- The callback URI is read from the environment-specific `INTUIT_REDIRECT_URI`; it is validated as HTTPS with the exact callback path. The initiating regional page is carried inside the signed OAuth state and restricted to the known ConfiCel regional paths, so a successful connection returns the user to the region where they started.
- No QuickBooks API data sync or Bill creation is included yet.
- Do not deploy or enable for customers until the redirect URI, encryption secret, database migration, sandbox authorization, token refresh, and tenant isolation have been tested.

## Important next implementation items

1. Add a customer-facing Connect QuickBooks action that calls the connect route with the current Supabase access token.
2. Test refresh-token rotation and lease recovery in the Intuit sandbox.
3. Add CompanyInfo smoke test, then read-only Vendor, PurchaseOrder, Bill and BillPayment sync.
4. Add disconnect/revocation and audit events.
5. Add integration tests and only then consider production credentials.
