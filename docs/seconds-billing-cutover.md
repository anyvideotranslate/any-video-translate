# Seconds billing: preflight and cutover requirements

## Status and safety gate

The seconds implementation is staged in the workspace, with financial writes
closed until the explicit version-2 active marker. Published code, live balances,
store grants and production schema have not been converted or changed. The
development schema has now been applied through the normal Drizzle flow.
Verification uses synthetic data in a disposable SQL namespace and mocked
providers; those test tables are deleted afterward. No real purchase was made.

Private snapshots are in `.migration-backup/seconds-billing/`, excluded from Git
and publishing, with owner-only directory/file permissions. Aggregate reports
contain snapshot timestamps and SHA-256 checksums; they contain no customer IDs
or email addresses. These exports are preflight backups, not yet a verified
cutover-time restore point. Refresh them after pausing financial activity and
verify restoration in an isolated environment before live conversion.

## Restore verification on 2026-10-14

A fresh read-only export restored 20 billing-table copies (10 per environment,
105 rows) and the complete 17-customer RevenueCat snapshot into disposable
development schemas. Every restored table row and provider policy matched
exactly. Measured restored funds were 70 provider minutes, 7 production guest
minutes and 10 development guest minutes: 87 minutes total, difference zero.
Both environments had zero open reservations. Scratch copies were removed.
The aggregate proof is generated-artifacts/seconds-billing/restore-check.json.

These snapshots were taken without a production financial freeze and therefore
are NOT the cutover-time restore point. Production inspection confirmed that
the unit marker, maintenance flag and conversion journal are absent. The
protected converter and recovery path are now implemented and pass ten
integration checks against disposable real SQL tables with a synthetic
provider. These do not prove live provider permissions or production readiness.

Both isolated billing-only builds compile. They exclude the unapproved homepage
and use the approved translation-engine snapshot. The protected production
artifact settings now select these builds. Final packaging/run verification,
publish-schema compatibility review and the exact frozen-backup rehearsal
remain release gates. **Do not click the first Publish yet.**

The requested conversion-before-publication order cannot safely proceed against
this schema. A backwards-compatible maintenance/schema release must precede the
shared-currency conversion, using the supported user-initiated Publish flow.
After financial activity is frozen, refresh and restore-test the cutover backup
again before any live provider or ledger mutation. Do not apply production DDL
directly or change shared provider balances while the minute-based release can
still charge them. The separately unapproved homepage must remain excluded.

Approved conversion scope: the entire RevenueCat project, including wallets
not represented in production billing records. Every wallet must use seconds;
do not leave unmatched wallets in minutes. Before live conversion, present the
unmatched-wallet IDs, dates available from RevenueCat, environment evidence and
balances. Do not infer sandbox/production ownership from missing purchases.
Development Clerk lookup results are not authoritative for production account
status or owner classification. Present the final reconciliation after the
actual conversion, separately from the offline dry run.

The refreshed full-project dry run includes both database ledgers. Development
contains 10 remaining guest minutes in addition to production's 7. They are
separate local trial balances, not duplicate RevenueCat funds. All 17 provider
wallets are counted once: 70 minutes → 4,200 seconds. Combined guest balances
are 17 minutes → 1,020 seconds; combined total is 87 → 5,220, difference zero.
Production-linked scope remains separately reported as 37 → 2,220.

Before activation, verify each pre-existing wallet's version-2 conversion in
the durable wallet journal, in every environment that uses the shared project.
New wallets require provider creation evidence after the recorded catalog
cutover time. Missing proof fails closed. Maintenance blocks account checks
used by older Android checkouts as well as new financial endpoints. Drain
in-flight provider/store operations and obtain consistent fresh snapshots
before conversion; a UI checkout gate alone cannot cancel a Play payment
already in progress. Do not activate either environment independently while
the shared currency or another ledger remains in minutes.

The offline grant plan is built from currency.product_grants, preserving every
legacy product mapping, trial amount and expiry rule. No purchase webhook is
added, so automatic store grants remain the sole purchase-crediting source.
The complete replacement policy is a private plan only; nothing was submitted.

Real Google Play receipt verification, restore-tested cutover backups, final
conversion and publication remain approval-gated. Tests of receipt replay use
a provider fixture and do not certify RevenueCat/Play's live receipt processing.

## Approved pricing

```
billable_source_seconds = max(5, ceil(measured_duration_seconds))
charge_seconds = max(5, ceil(billable_source_seconds * combined_rate))
```

Voice rate is the maximum of standard 1x, African recognition 2x and Spitch
voice 4x. Optional voiced subtitles add 0.25x before final rounding. Subtitles-only
uses 0.5x, without stacking African rates or subtitle extras, and retains a
five-second final minimum.

For clips strictly shorter than five seconds:

`This video costs 0:05 (5-second minimum) · You have 14:47`

Server-measured duration, rate and available funds are rechecked at Translate.
Zero completed content on failure/cancellation costs zero; successful partial
content uses its confirmed, server-measured completed duration. Never charge
providers' in-flight work that did not become delivered content.

## Provider grants

Inspection confirmed RevenueCat virtual-currency product grants are responsible
for purchases. There is no configured RevenueCat webhook integration and no
server purchase-grant webhook. Do not add a second webhook-based credit grant.

The active store identifiers remain:

| Store identifier | Pack | Seconds |
| --- | ---: | ---: |
| avt_minutes_15 | 15 minutes | 900 |
| avt_minutes_60b | 60 minutes | 3,600 |
| avt_minutes_150 | 150 minutes | 9,000 |
| avt_minutes_400 | 400 minutes | 24,000 |

Prices, store identifiers, app ownership and legacy catalogs are not to be
replaced. Snapshot the complete provider grant policy before changing anything.
Preserve legacy/unrelated mappings, trials and expiry policy. The exact currency
cutover strategy still needs implementation and compatibility testing; the
offline dry run does not alter currency codes or product configuration.

Receipt replay and repeated delivery must never cause another grant. Verify
provider transaction deduplication with a real receipt; a manual balance
adjustment or Test Store transaction is not a real Google Play purchase.

## Versioning and idempotency

The offline simulator validates unit version 1 (minutes) and converts a copy to
version 2 (seconds). A second pass over version 2 is a no-op. It checks every
mapped monetary field, not only aggregate totals.

The live implementation must additionally have durable per-account operation
markers, provider idempotency keys, resumable partial-operation states, and
before/after provider reads. A global completion flag alone is insufficient:
RevenueCat and PostgreSQL cannot commit as one atomic transaction.

Reject mixed-unit requests, stale prepared quotes and incompatible old clients
before charging. Drain or explicitly preserve old in-flight reservations. Take
the final snapshot under a financial maintenance gate covering purchases,
signup grants, admin/tester grants and job billing.

Managed PostgreSQL schema changes must use Replit's supported Publish flow.
Do not add production DDL to startup/build commands or direct production
schema-migration scripts. Do not use Publish's overwrite-data option.

## Rollback

1. Pause new financial operations before a rollback.
2. If no post-cutover purchases/grants/debits occurred, restore the exact
   pre-cutover provider values and grant policy, using versioned idempotent
   operations; restore billing data through the supported recovery path.
   Reconcile every account and reservation before reopening.
3. If any seconds have been spent or purchased after cutover, **do not divide
   balances by 60 or restore the old whole-minute runtime**. That loses
   sub-minute funds or post-backup transactions. Roll back only to a compatible
   seconds-aware release while preserving the ledger, then reconcile each
   post-cutover transaction and apply audited compensating operations if needed.
4. Preserve transaction/idempotency records; never reset them to replay grants.

## Remaining release gates

- Implement and test purchases/replay, translate/re-measure, full release on
  failure, partial cancellation, changed price, insufficient balance, 2x/4x,
  subtitles-only, admin grant, tester redemption and one-time 300-second signup.
- Verify website and Android min:sec costs, balances and history, including
  `−0:13 · voice-note.mp4` and `+15:00 · 15-minute pack`.
- A new eligible account must show `5:00` in the header after its confirmed,
  exactly-once 300-second signup grant. Grant and read must use the same
  authenticated account, provider project and currency on web and Android.
  Do not re-grant a consumed gift or reprice settled historical translations
  as part of conversion; preserve their recorded value. A genuine zero balance
  must remain `0:00`, not be treated as a missing-grant error.
- Tester-code issuance/redemption is staged and fixture-tested, but is not
  active in production and cannot be reported as a production check.
- Conversion history must show a clear balance-preservation entry such as
  “Converted to seconds: 5:00”, not a new gift or a positive purchase credit.
- Prepare an isolated billing-only release from the last published source;
  exclude the separately unapproved homepage changes. Do not stash or overwrite
  the active workspace to achieve that separation.
- Require cutover-time backups, zero differences and a tested recovery procedure.
- Publishing remains user-initiated. After publishing, verify a real store
  receipt and an authenticated production translation, including their exact
  balance/history deltas. Do not substitute simulated transactions.
- Use a non-exempt account for the real debit check. The creator's unlimited
  testing access must remain intact; an exempt translation does not prove
  that a paid balance was charged correctly.
