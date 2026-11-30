# Spec Delta

## MODIFIED Requirements

### Requirement: Usage tab shows pace per account window
For each expanded account window Usage SHALL show its label, remaining bar and percent and reset countdown. Only when the quota will not last until reset SHALL it show a warning multiplier and projected exhaustion time if available. The selected warning SHALL explain remaining quota, exhaustion and reset. No healthy, idle or collecting multiplier/message SHALL clutter the list. Mark the bound session account with ◆ and explain the marker in the header.

#### Scenario: Window running out
- **WHEN** a 5h window has 31% left, resets in 4:40 and is forecast to run out at 14:20 at 2.1 times sustainable pace
- **THEN** the row shows a bar, 31%, ↻4:40 and ⚠ 2.1x · out 14:20

#### Scenario: Window that lasts
- **WHEN** the multiplier is 0.4 or consumption is idle
- **THEN** the row has neither multiplier nor lasts text

#### Scenario: Not enough history
- **WHEN** a window has no pace estimate
- **THEN** only the measured quota and countdown appear, without pace: collecting

#### Scenario: Session account marked
- **WHEN** the session is bound to one account
- **THEN** that account has ◆, independently of who serves new requests

### Requirement: Usage tab shows routing priority and weight
Accounts within a group SHALL remain ordered by descending priority. Mark the active tier with `serves new requests` instead of a cursor symbol. Preserve shares for a shared tier and routing weight when relevant. Move priority, request successes/failures, last request time and applicable weight to Selected; `v details` SHALL show details for all accounts, including disabled ones. Compact rows SHALL NOT repeat routine counters.

#### Scenario: Active account marked
- **WHEN** codex A (priority 100) is active and B (priority 50) is not
- **THEN** A precedes B and says serves new requests; selecting A shows its priority, counters and last request

#### Scenario: Shared tier
- **WHEN** two priority-100 accounts share 75% / 25% under weighted routing
- **THEN** both are labelled as serving new requests and their respective shares and weights are available in details

## ADDED Requirements

### Requirement: Usage groups accounts and their quota windows
Usage SHALL show the snapshot time and one summary per provider with account count, bar, percent, countdown and only shortage warnings using the same account precedence as the Pi footer. Put the session provider first and open, others folded (if no provider matches, preserve the all-open fallback). `←→` folds/opens a group and `f` folds/opens all. Cursor navigation over groups and accounts SHALL keep Selected visible. Collapsed groups SHALL hide all account/window rows; `v` combines detailed and disabled accounts. Render `4:40` and `2д4ч` without altering the external footer.

#### Scenario: Session on Anthropic
- **WHEN** quota is reported for claude and codex
- **THEN** claude appears first, open with windows; codex is folded but shows its quota summary

#### Scenario: Fold from an account
- **WHEN** the cursor is on an account and the user presses left
- **THEN** the group folds and takes focus; right reveals the accounts again

#### Scenario: Details
- **WHEN** a disabled account is hidden and v is pressed
- **THEN** it appears with the detailed routing and request fields; another v restores the compact view

### Requirement: Usage states explain missing data
Usage SHALL distinguish fetching, failed fetch, no accounts, unsupported provider, account quota error and no active windows. After failure show a safe cause, `r` retry and `4` Settings. Details SHALL wrap long per-account errors within the frame. At 80×24 summary, warning and Selected SHALL fit without a separate legend panel.

#### Scenario: Fetch failed
- **WHEN** the usage endpoint returns 401
- **THEN** the tab shows the failure and offers retry or Settings

#### Scenario: No accounts
- **WHEN** the snapshot contains no accounts
- **THEN** the tab says the proxy reports no accounts

#### Scenario: Long quota error
- **WHEN** the selected account has a 200-character quota failure
- **THEN** it carries a warning and the complete redacted error can be read in details without horizontal overflow
