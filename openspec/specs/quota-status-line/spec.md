# quota-status-line Specification

## Purpose
Show in Pi's footer the quota of the account that routes the current session: remaining per window, time to reset, and a pace multiplier only when the current burn rate would exhaust the window before it resets.

## Requirements

### Requirement: Footer shows time to reset per window
The footer quota segment SHALL show, after each window's gauge and remaining percent, the time until that window resets as `↻h:mm` when under 24 hours and `↻NдNч` otherwise. A window without a reset time SHALL show no countdown.

#### Scenario: Five-hour window
- **WHEN** the 5h window resets in 4 hours 40 minutes
- **THEN** the segment for it reads `5h ⣶69 ↻4:40`

#### Scenario: Weekly window
- **WHEN** the 7d window resets in 2 days 4 hours
- **THEN** the segment for it reads `7d ⣷81 ↻2д4ч`

### Requirement: Footer warns only when the pace will not last
The footer SHALL append the pace multiplier (one decimal, suffix `x`) to a window only when the bridge reports `pace.multiplier >= 1.0` for it, coloured yellow below 1.5 and red from 1.5. Otherwise the segment SHALL show no pace information.

#### Scenario: Sustainable pace
- **WHEN** the window's multiplier is 0.6
- **THEN** no multiplier is shown

#### Scenario: Burning too fast
- **WHEN** the window's multiplier is 2.14
- **THEN** the segment reads `5h ⣤31 ↻4:40 2.1x` with `2.1x` in red

#### Scenario: Old bridge
- **WHEN** the bridge publishes no `pace` fields
- **THEN** the footer shows remaining and reset countdown only

### Requirement: Footer reflects the account that routes the session
The extension SHALL send its Pi session id and current model to the `usage` endpoint and SHALL pick the footer's account in this order: the `session` affinity account when `status = "bound"` and the binding is fresh; else the provider's active routing tier (`routing.active`), combined as the share-weighted average of remaining and the share-weighted pace over the accounts with a share above 0 (evenly only when no active account has a positive share); else the maximum remaining across live accounts (old bridge). Individual requests served by another account (`session.lastServed`) SHALL NOT change the footer. The footer SHALL NOT mark which account is shown or that routing moved; when the host rebinds the session, the footer simply follows the new account.

#### Scenario: Bound session
- **WHEN** the session is bound to the account with 31% left while another account has 90% left
- **THEN** the footer shows 31

#### Scenario: Unbound session uses the routing tier, not the fullest account
- **WHEN** codex account A (priority 100, 30% left) is active and B (priority 50, 90% left) is not
- **THEN** a new session's footer shows 30

#### Scenario: Fill-first spare accounts do not count
- **WHEN** fill-first marks accounts A (share 1) and B (share 0) active, and only B reports a weekly window
- **THEN** the footer shows no weekly figure from B

#### Scenario: Host moves the session
- **WHEN** A goes into cooldown and the host rebinds the session to B (90% left)
- **THEN** the footer shows 90 with no account label or arrow

#### Scenario: One request elsewhere
- **WHEN** the session is bound to A but its last request was served by B
- **THEN** the footer keeps showing A

#### Scenario: Old bridge
- **WHEN** the bridge publishes neither `routing` nor `session`
- **THEN** the footer shows the maximum remaining across live accounts, as before
