# ConfiCel Universal Accounting Data Architecture

Status: provider-neutral browser contract added; QuickBooks remains the only connected accounting provider in the current implementation. Xero is not connected yet.

## Product rule

Every extracted document must be eligible for matching against both:
1. The authenticated customer's live records in every connected accounting company.
2. That same customer's previously extracted and uploaded ConfiCel documents.

The accounting provider is not selected by document type. Document type influences ranking and validation only; it must not prevent searching other useful record categories.

## Provider-neutral contract

`accounting-data-layer.js` exposes `window.ConfiCelAccounting`:
- `entityTypes`: common entity vocabulary across providers.
- `registerProvider(providerId, adapter)`: registers an adapter with `searchRecords({companyId, entityTypes, query, document})`.
- `normalizeRecord(provider, companyId, entityType, record)`: maps provider results into a common record envelope.
- `searchAll(options)`: searches registered providers and returns normalized records plus per-provider errors.

Normalized records retain source/provider/company identifiers, entity type, external ID, document number, party, dates, currency, total, balance, status, lines and raw provider data. Raw data must be handled as untrusted input and must never contain credentials.

## Required adapter behavior

- QuickBooks Online is the first adapter. Preserve its existing OAuth, token encryption, tenant checks, sandbox restrictions and explicit transfer controls.
- Xero will be a separate adapter implementing the same contract; it must use its own OAuth/token lifecycle and tenant/tenant-connection identity.
- Future accounting providers implement the same contract without changing matching rules.
- A provider adapter must search the connected company's relevant accounting categories, not just the currently visible ConfiCel dropdown or a small UI cache.
- Paginate results and expose partial failures. Never treat an incomplete search as a confirmed no-match.
- Keep every query scoped to the signed-in ConfiCel user and the specific connected company. Never combine records across tenants.

## Universal extraction workflow

1. Extract and review the document.
2. Preserve the original extracted data and customer edits.
3. Search all connected accounting providers for relevant entity categories and search the customer's ConfiCel document history.
4. Normalize candidates and rank by explicit document references, party identity, dates, line descriptions, quantities, unit rates and totals.
5. Show a confirmed match only when required checks pass. Ambiguous or incomplete results require review and must not show a green confirmation.
6. Keep transfer actions provider-specific and user-confirmed. Matching must never create or modify accounting records automatically.

## Source and status labels

Every candidate must identify its source: accounting provider + company, or ConfiCel document history. Distinguish exact matches, suggested matches, mismatches, incomplete searches and unavailable providers. A missing record is not a mismatch if the provider search failed or was incomplete.

## Rollout

1. Provider-neutral contract loaded by all regional application pages.
2. Implement QuickBooks read-only adapter and broad company-wide search, including estimates/quotations and all supported relevant record categories.
3. Add ConfiCel document-history search with strict owner scoping.
4. Route every extraction type through universal matching and validate candidate ranking.
5. Add Xero adapter and tenant connection lifecycle.
6. Add further providers without changing the common matching engine.

## Current implementation boundary

The provider-neutral contract is a foundation only. It does not itself connect Xero or expand the current QuickBooks API endpoints. Do not claim universal live search is complete until the QuickBooks adapter, ConfiCel history query, extraction event integration, pagination, tenant isolation and regression tests are implemented and verified.
