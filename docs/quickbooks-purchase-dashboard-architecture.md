# ConfiCel QuickBooks Purchase Dashboard — Architecture & Sandbox Plan

Status: planning branch; no production application code or database has been changed.

## Product decision

- First dashboard: Purchase only.
- Historical data: both QuickBooks history and user-uploaded Excel/PDF records.
- First accounting connector: QuickBooks Online.
- Second connector: Xero, after the connector abstraction is proven.
- ConfiCel remains the extraction, review, matching and supplier-intelligence layer. QuickBooks remains the accounting system of record.

## MVP workflow

1. A signed-in ConfiCel user connects their QuickBooks Online company using Intuit OAuth 2.0.
2. ConfiCel records the QuickBooks realm/company identifier and granted scope for that tenant.
3. Initial read-only sync imports vendors, purchase orders, bills and bill-payment history, with pagination, rate-limit handling and incremental sync checkpoints.
4. User uploads historical Excel/PDF records; ConfiCel extracts or parses them, marks them as imported/unverified, and offers supplier/document matching. Imported files do not silently create or alter accounting transactions.
5. A new invoice is extracted and reviewed in ConfiCel. Supplier matching uses QuickBooks vendor ID when known, then tax identifier (where available), normalized name plus address as a suggestion only. Ambiguous matches require user confirmation.
6. ConfiCel compares invoice details with a selected PO and shows differences; no automatic approval or payment.
7. After explicit confirmation, ConfiCel may create a QuickBooks Bill. The UI must describe this accurately as posting/creating a Bill, not promise a native QuickBooks draft. Sandbox validation is required before release.
8. ConfiCel stores the QuickBooks transaction ID and sync metadata to prevent duplicate submissions and support reconciliation.
9. Payment state and outstanding balances are read from QuickBooks Bill and BillPayment data; extraction alone never marks an invoice paid.

## Architecture boundaries

### Existing platform
- Preserve the tested extraction engine, auth, billing, trial-token logic and current production routes.
- No changes to existing production code as part of this planning commit.

### Integration service (Cloudflare Worker / Pages Functions)
- OAuth start and callback endpoints; validate one-time state and CSRF.
- Exchange authorization code and refresh tokens server-side.
- Use the sandbox API base URL in development and production API base URL only after explicit release configuration.
- Encrypt refresh/access tokens at rest using a server-side secret; never expose secrets or tokens to browser code or logs.
- Refresh using the latest refresh token returned by Intuit; handle revocation and reconnect states.
- Scope: QuickBooks Online Accounting only for this MVP; do not request QuickBooks Payments scope.

### Supabase tenant model (proposed; migration not yet created)
- accounting_connections: id, owner_user_id, provider, environment, external_company_id/realm_id, encrypted token material, granted scopes, token expiry, connection status, created_at, updated_at.
- accounting_sync_runs: connection_id, entity_type, cursor/checkpoint, started_at, completed_at, status, error summary.
- accounting_external_records: connection_id, entity_type, external_id, supplier/vendor reference, transaction date, currency, amount, status, last_synced_at, raw payload reference or normalized fields as appropriate.
- supplier_links: owner_user_id, connection_id, local supplier key, QuickBooks vendor ID, match method, confidence, confirmed_by_user_at.
- document_accounting_links: owner_user_id, document/job ID, provider, realm_id, external transaction type/id, idempotency key, transfer status, error summary.
- historical_imports: owner_user_id, source file metadata, import status, parser version, reconciliation status; original file retention must follow ConfiCel's existing retention policy.
- Every tenant-owned table must have RLS scoped to auth.uid(); service-role operations must verify the connection owner and tenant before any external API call.

## Data sync and matching

- Start read-only: CompanyInfo, Vendor, PurchaseOrder, Bill and BillPayment, subject to supported API access and sandbox data.
- Use Intuit query pagination and incremental checkpoints; store last successful sync separately per entity.
- Do not assume all purchase orders are linked to bills or that vendor names are unique.
- Bill payment status is derived from QuickBooks accounting records (amount due / linked payments); partial payments are supported.
- Uploaded legacy records remain a separate evidence layer until a user confirms a match. They must not be counted as QuickBooks balances.
- Use stable IDs and explicit source labels: QuickBooks, ConfiCel extraction, or historical upload.

## Dashboard MVP

- Connection/company status.
- Purchase summary: bills/invoices, unpaid amount, paid amount, active suppliers.
- Supplier list and supplier profile.
- Supplier history: purchase orders, bills, payments, imported historical evidence.
- Invoice review and PO comparison.
- Transfer history with success/failure and QuickBooks transaction link.
- Status vocabulary: Awaiting review, Pending/unpaid, Partially paid, Paid, Draft/unposted (ConfiCel only), Exception/disputed.

## Security and operational controls

- OAuth state is single-use, time-limited and tied to the signed-in ConfiCel user.
- Store only necessary scopes and fields; no QuickBooks Payments permission in MVP.
- Encrypt tokens; rotate encryption key through a planned migration procedure.
- Audit connect, disconnect, sync, import, match confirmation and bill creation events.
- Idempotency key and duplicate detection before Bill creation.
- Retry transient errors with bounded backoff; do not retry invalid grants or validation failures blindly.
- Tenant isolation tests are release blockers.
- Disconnect/revoke flow must stop sync and securely remove or invalidate credentials.

## Sandbox implementation milestones

1. User creates an Intuit developer app and sandbox company; obtains Development Client ID and Client Secret.
2. Configure the HTTPS redirect URI for the ConfiCel sandbox integration environment and store secrets as Cloudflare secrets, never in GitHub or chat.
3. Implement OAuth connect/callback/token refresh in an isolated integration branch.
4. Verify CompanyInfo and read-only Vendor/PurchaseOrder/Bill/BillPayment retrieval against the sandbox.
5. Add Supabase migration and tenant isolation tests after inspecting the live schema and existing RLS conventions.
6. Test historical CSV/XLSX/PDF import and supplier matching with synthetic data.
7. Create one reviewed Bill in sandbox, verify it in QuickBooks, and test duplicate prevention.
8. Only then build the customer-facing Purchase Dashboard and request production credentials/review.

## Acceptance criteria

- Two separate ConfiCel test users cannot read each other's connections, suppliers, imports, sync runs or transfer history.
- Disconnecting one tenant does not affect another tenant.
- No token or secret appears in browser responses, logs, source files or client-side bundles.
- Sync can be resumed without duplicating records.
- Imported legacy records are clearly distinguished from QuickBooks accounting records.
- A reviewed invoice creates at most one QuickBooks Bill, with a stored external transaction ID.
- Payment status reflects QuickBooks bill/payment records and supports partial payments.
- Existing extraction, login, plans, payments and production site pass regression checks.

## Current blocker / required setup

The user must create or open an Intuit Developer account, create a QuickBooks Online app with the Accounting scope, and provide the Development Client ID only through a secure Cloudflare secret setup workflow. Never ask the user to paste the Client Secret or OAuth tokens into chat. Need the actual Cloudflare Pages project and Supabase project configuration confirmed before writing migrations or deploying functions.
