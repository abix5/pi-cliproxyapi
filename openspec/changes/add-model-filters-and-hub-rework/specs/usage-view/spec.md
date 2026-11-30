# Spec Delta

## MODIFIED Requirements

### Requirement: Usage tab shows pace per account window
For every account window of an expanded provider group the Usage tab SHALL show a remaining bar and percent, the reset countdown, and — when the bridge provides `pace` — the multiplier, burn per hour (percent of the window) and the projected exhaustion clock time, or `lasts` when the multiplier is below 1.0. The account the session is bound to SHALL be marked. A collapsed provider group SHALL show no account or window rows.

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

#### Scenario: Collapsed group
- **WHEN** the `codex` group is collapsed
- **THEN** none of its account headers or window rows are shown

## ADDED Requirements

### Requirement: Usage tab groups accounts by provider
The Usage tab SHALL present the accounts as one group per provider. Each group SHALL have a header line with the provider name, the number of accounts shown, the number of disabled accounts that are hidden (when there are any), and — for the 5h and the 7d window — the remaining percent, the reset countdown and the pace multiplier (only when it is 1.0 or more) that the footer would show for a session on that provider. A group SHALL be collapsible to its header line and expandable again (`←` / `→`, or `Enter` / `Space` on the header), and one key (`a`) SHALL expand or collapse all groups. When the tab is first shown, the group of the provider that serves the session's current model SHALL be expanded and the other groups collapsed; when the current model's provider has no quota windows, or there is only one group, all groups SHALL be expanded. A cursor SHALL move over group headers and account headers, and the view SHALL scroll so that the cursor row and, for an account, its window rows are visible.

#### Scenario: Session on Anthropic
- **WHEN** the session's model is served by `anthropic` and the proxy reports `claude` and `codex` accounts
- **THEN** the `claude` group is expanded with its accounts and windows, and the `codex` group shows only its header line

#### Scenario: Summary matches the footer
- **WHEN** the footer shows `5h ⣤31 ↻4:40 2.1x  7d ⣷81 ↻2д4ч` for the session's provider
- **THEN** that provider's group header shows 31% with `↻4:40` and `2.1x` for 5h, and 81% with `↻2д4ч` and no multiplier for 7d

#### Scenario: Model without quota windows
- **WHEN** the session's model belongs to a custom group
- **THEN** every provider group is expanded

#### Scenario: Collapse and expand
- **WHEN** the cursor is on an account of the expanded `claude` group and the user presses `←`, then `→`
- **THEN** the group collapses to its header with the cursor on it, then expands again

#### Scenario: Hidden disabled accounts
- **WHEN** `codex` has two enabled accounts and one disabled account, and disabled accounts are hidden
- **THEN** the `codex` header reports 2 accounts and 1 disabled account hidden

### Requirement: Usage tab states are explicit
While the usage document is being fetched the Usage tab SHALL show a single loading line. When the fetch fails it SHALL show the failure message on one line, cut to the width, and name the key that retries and the key that opens setup. When the document lists no accounts it SHALL say so on one line. Providers the proxy cannot report quota for SHALL be listed on one dim line. An account whose quota lookup failed SHALL carry a warning marker, and in verbose mode its error text SHALL be wrapped to the available width rather than cut. An account of a provider without quota support, and an account without active windows, SHALL each say so on one dim line.

#### Scenario: Fetch failed
- **WHEN** the usage request fails with `usage endpoint returned 401`
- **THEN** the tab shows that message on one line and names the retry key and the setup key

#### Scenario: No accounts
- **WHEN** the usage document has an empty account list
- **THEN** the tab shows one line saying the proxy reports no accounts

#### Scenario: Verbose error at 80 columns
- **WHEN** an account's error text is 200 characters long, verbose mode is on and the hub is 80 columns wide
- **THEN** the whole error text is shown, wrapped over several lines inside the frame

### Requirement: Usage tab fits 80 columns
At a hub width of 80 columns every line of the Usage tab SHALL stay inside the frame. A window row SHALL show the bar, the percent, at least four cells of the window label, the countdown and the pace columns; a group header SHALL show the provider name and the 5h and 7d summary; an account header SHALL show the account label (shortened with `…` when needed), the routing information and the request counters. The tab body SHALL NOT contain a legend; the markers SHALL be explained in the hub's key reference.

#### Scenario: Window row at 80 columns
- **WHEN** a window labelled `7d Weekly (all models)` with pace data is rendered at a hub width of 80
- **THEN** the row is inside the frame, the label is shortened, and the multiplier, burn per hour and forecast are shown in full

#### Scenario: Group header at 80 columns
- **WHEN** a group header with a 5h and a 7d summary, both with pace multipliers, is rendered at a hub width of 80
- **THEN** the line is inside the frame and shows the provider name and both summaries

#### Scenario: Legend moved
- **WHEN** the Usage tab is shown
- **THEN** its body has no legend lines and `?` shows the meaning of `●`, `⚠`, `⊘`, `▶`, `◆`, `↻` and the pace columns
