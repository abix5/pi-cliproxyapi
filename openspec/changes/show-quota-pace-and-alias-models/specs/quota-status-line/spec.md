## ADDED Requirements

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

### Requirement: Footer reflects the session's account
The extension SHALL send its Pi session id and current model to the `usage` endpoint and, when the bridge reports `session.status = "bound"`, SHALL render the footer from that account's windows. When unbound or unknown it SHALL fall back to the maximum remaining across live accounts.

#### Scenario: Bound session
- **WHEN** the session is bound to the account with 31% left while another account has 90% left
- **THEN** the footer shows 31
