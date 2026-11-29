# usage-view Specification

## Purpose
Present, in the /cliproxy Usage tab, every account's quota windows with remaining, reset countdown, pace, burn per hour and exhaustion forecast, plus routing priority, weight and the active routing tier.

## Requirements

### Requirement: Usage tab shows pace per account window
For every account window the Usage tab SHALL show a remaining bar and percent, the reset countdown, and — when the bridge provides `pace` — the multiplier, burn per hour (percent of the window) and the projected exhaustion clock time, or `lasts` when the multiplier is below 1.0. The account the session is bound to SHALL be marked.

#### Scenario: Window running out
- **WHEN** an account's 5h window has 31% left, resets in 4:40 and has multiplier 2.1 with exhaustion at 14:20
- **THEN** its row shows the bar, `31%`, `↻4:40`, `2.1x`, the burn per hour and `out 14:20`

#### Scenario: Window that lasts
- **WHEN** the multiplier is 0.4
- **THEN** the row shows `0.4x` and `lasts` instead of an exhaustion time

#### Scenario: Not enough history
- **WHEN** a window has no `pace`
- **THEN** the row shows `pace: collecting` in dim text

#### Scenario: Session account marked
- **WHEN** the session is bound to account `daniil…`
- **THEN** that account's header carries a marker that it serves this session

### Requirement: Usage tab shows routing priority and weight
Each account header SHALL show `prio N` and, when the strategy is weighted or the weight differs from 1, `w N`, and SHALL mark the accounts of the active routing tier with `▶` and their share as a percentage when the tier has more than one account. Accounts SHALL be ordered by provider, then priority descending.

#### Scenario: Active account marked
- **WHEN** codex A (priority 100) is active and B (priority 50) is not
- **THEN** A's header reads `▶ A … prio 100` and is listed before `B … prio 50`

#### Scenario: Shared tier
- **WHEN** two priority-100 accounts share 75% / 25% under weighted round robin
- **THEN** both are marked `▶` with `75%` and `25%`
