# Maintenance-first seconds billing checklist

**Status: ready for Publish 1.** The actual production packaging commands passed,
and the packaged maintenance API and worker reached fully-ready status against
an isolated billing schema. The packaged homepage, pricing and sign-in routes
returned successfully. One preflight backup restore matched every exported row
and provider policy: 70 + 7 + 10 = 87 free minutes, with zero differences.
Scratch copies were removed. No live funds were changed or release published.
You will do the signed-in visual check after publishing.

This rehearsal used preflight backups, not a frozen cutover restore point.
The exact fresh maintenance backup must still be restored before conversion.

Target: under 15 minutes from maintenance becoming live to reopening billing.
Publishing/build delays can exceed that target. At ten minutes, if a step remains
unresolved, stop forward work and select the safe recovery below.

| Step | Your action | Agent's work / required evidence |
|---|---|---|
| 0 — before maintenance | Stay signed in as the verified primary owner. Publish 1 is now cleared. | Production packaging/startup and the one scratch restore rehearsal are complete. The selected release phase remains maintenance. |
| 1 — first Publish | Click Publish for the maintenance release. Never overwrite production data. Do the signed-in visual check once it is live. | Confirm the approved homepage, pricing and sign-in work. Verify translations, cost checks and purchases show “We’re upgrading billing. Translations will be back in a few minutes.” Confirm unit version 1 and paused state; record the maintenance start time. |
| 2 — freeze and fresh backup | Keep a signed-in website tab open. Confirm no store checkout is pending. When instructed, click Prepare in the private console at /api/admin/billing-cutover using the fresh development backup hash supplied by the Agent. | Confirm zero pending jobs/holds, freeze development financial activity and export fresh production/development/provider snapshots. Save run ID and backup hash. Preparing must not alter funds. |
| 3 — restore proof | Wait. Do not click Convert. | Physically restore this exact run into disposable schemas; compare every row and provider policy. Measure 70 provider + 7 production guest + 10 development guest = **87 minutes**. STOP on any mismatch. Save proof and remove scratch copies. |
| 4 — conversion, still paused | Only when instructed, confirm the exact restored run/hash and click Convert once. If the browser disconnects, refresh status rather than blindly repeat. | Reconcile every provider wallet and monetary field. Convert development once and copy verified shared-wallet evidence. Measure 4,200 provider + 420 production guest + 600 development guest = **5,220 seconds**, with zero differences per type and record. |
| 5 — development proof | Attach the Agent's verified after-conversion hash and confirmation in the private console. | Confirm both environments are version 2 and paused. Preserve consumed gifts, prices/SKUs and grant mappings; verify pack grants 900/3,600/9,000/24,000. |
| 6 — second Publish | Only after reconciliation is confirmed and the Agent says the seconds release is selected, click Publish again. Keep billing paused. You check the signed-in balance/history and private owner console visually. | Select the compatible seconds release; verify release identity and repeat reconciliation before activation. Balances/history must show min:sec, conversion entries must be neutral, and private owner access must work. |
| 7 — reopen | Only when instructed, click Open billing in the private console. | Require complete restore, development and wallet evidence. Reject any mismatch before activation. Confirm maintenance is removed in both environments. |
| 8 — production checks | Use the instructed non-exempt account and approved sample. | Verify signup grants 300 once and header 5:00. Quote a standard six-second clip at exactly 0:06, translate and verify a six-second debit/history delta. Verify repeated requests do not debit/grant again. Real Play receipt verification requires a real approved purchase, not a simulation. |

## Recovery when a step fails

- **Console sign-in failure before conversion:** stop financial actions. If the
  console needs a code repair, republish the maintenance phase only on the
  Agent's instruction; this is not the seconds-release Publish. Once the repair
  is verified, continue the existing prepared run. Do not click Prepare again.

- **Before conversion:** do not change funds. Keep the backup and pause.
  Restore the previous approved minute-compatible release only after proving
  balances and store grants are unchanged and still in minutes.
- **Partial conversion, before activation:** remain paused. Read durable status
  and authoritative balances. A timeout does not prove failure. On the Agent's
  instruction, recover only after *all* wallets and ledgers match known values.
  Restore development too; reconcile the exact 87 minutes and original grant
  policy before publishing the previous minute release. Never erase journals
  or reuse a recovered run's keys.
- **Second Publish fails:** keep the maintenance release with version-2 data
  paused. Prefer a compatible seconds release. Never charge converted wallets
  using the minute runtime.
- **After activation or any new seconds transaction:** click Pause, not Recover
  old data. Preserve current balances and transactions. Publish only a compatible
  seconds build, then reconcile/repair forward. Never divide by 60, reset gifts
  or overwrite production with an old snapshot.
- **Uncertain provider operation or unexpected checkout:** stay paused. Do not
  blindly retry, force a backup restore or guess the outcome. Confirm the
  provider result before choosing resume or recovery.
