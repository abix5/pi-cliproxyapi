# Spec Delta

## Purpose

Define the frame of the /cliproxy hub that every tab shares: a layout that fits an 80-column terminal, a status header that always shows the save state, a key-hint footer, a key reference, uniform empty and error states, and a hub that still opens when discovery fails.

## ADDED Requirements

### Requirement: The hub never renders wider than its frame
Every line the hub renders, including the top and bottom borders, SHALL be exactly as wide as the width Pi gives the overlay, for any width of 60 columns or more. Below 60 columns the hub SHALL render a notice that the terminal is too narrow, naming the 60-column minimum and the key that closes the hub, and that notice SHALL also stay inside the given width. On a terminal of 80 columns by 24 rows the whole hub, with its borders, SHALL fit the screen.

#### Scenario: 80 columns
- **WHEN** the hub is rendered at a width of 80 with any tab active
- **THEN** every rendered line is exactly 80 columns wide

#### Scenario: Wide terminal
- **WHEN** the hub is rendered at a width of 120 or 170
- **THEN** every rendered line is exactly that wide

#### Scenario: Too narrow
- **WHEN** the hub is rendered at a width of 50
- **THEN** it shows the too-narrow notice with the 60-column minimum and the close key, and no line is wider than 50 columns

#### Scenario: 80 by 24
- **WHEN** the terminal is 80 columns by 24 rows
- **THEN** the hub's frame, tab bar, body and footer are all visible without overflowing the screen

### Requirement: The status header always shows the save state
The hub's status header SHALL show, in this order: the save state (`● unsaved`, `✓ saved`, or the result of the last save, refresh or setup action), the number of providers and models the draft would register, the proxy endpoint, and whether the API key resolves. When the header does not fit the width, the endpoint SHALL be shortened first, then dropped, then the key check, then the counts; the save state SHALL never be dropped and SHALL be the first item.

#### Scenario: Unsaved draft at 80 columns
- **WHEN** the draft has unsaved changes, the endpoint is 40 characters long and the hub is 80 columns wide
- **THEN** the header starts with `● unsaved` and shows it in full

#### Scenario: Action result
- **WHEN** a save registers 3 providers and skips 1
- **THEN** the header's first item reports the save with `3 registered, 1 skipped` until the next edit or action

#### Scenario: Counts follow the patterns
- **WHEN** the draft's patterns select 9 models across 2 providers and 1 model is pinned
- **THEN** the header shows 2 providers and 10 models

### Requirement: A key-hint footer that fits the frame
The hub SHALL show, in its footer, key hints for the active tab in its current mode and for the global actions, each as a key followed by a short action name. The footer SHALL never be wider than the frame: when the hints do not fit, the hints with the lowest priority SHALL be left out first. The hints for the key reference and for closing the hub SHALL always be present, and the hint for saving SHALL always be present while the draft is unsaved. While a text input is active (text filter, pattern, group name) the footer SHALL show only the keys of that input.

#### Scenario: Models tab at 80 columns
- **WHEN** the Models tab is active with an unsaved draft at a width of 80
- **THEN** the footer is exactly 80 columns wide and contains the hints for saving, the key reference and closing

#### Scenario: Wide terminal shows more
- **WHEN** the same tab is rendered at a width of 120
- **THEN** the footer additionally shows the lower-priority hints, including refresh and setup

#### Scenario: Typing a pattern
- **WHEN** the user is typing an include pattern
- **THEN** the footer shows only the keys that apply and cancel the input

#### Scenario: Hints follow the focus
- **WHEN** the focus moves from the model list to the rules panel
- **THEN** the footer's hints change to the rules panel's keys

### Requirement: A key reference lists every key
Pressing `?` in any tab SHALL replace the tab body with a reference that lists every key of the active tab, every global key, and the meaning of the markers the tab uses. Any key SHALL close the reference and restore the tab as it was, without performing that key's action, except that when the reference does not fit the body the arrow and page keys SHALL scroll it; its first line and the footer SHALL then say that the arrows scroll and any other key returns.

#### Scenario: Open and close
- **WHEN** the user presses `?` on the Usage tab and then presses `q`
- **THEN** the reference with the Usage keys, the global keys and the marker legend is shown, then the Usage tab is restored and the hub stays open

#### Scenario: Reference taller than the body
- **WHEN** the user presses `?` on the Models tab of a 60×24 hub, whose reference does not fit, and then presses `↓`
- **THEN** the reference scrolls, its first line reads `Models keys · ↑↓ scroll · any other key returns`, and the next other key restores the tab

#### Scenario: Hint omitted from the footer
- **WHEN** a hint was left out of an 80-column footer
- **THEN** its key is listed in the key reference

### Requirement: Empty and error states are explicit
Wherever a tab or panel has nothing to show, the hub SHALL show one line that says why, in dim text, instead of a blank area. An error SHALL be shown as one line with the failure message cut to the width, followed by the key that retries or fixes it. Loading SHALL be shown as a single dim line. No state SHALL leave a tab body empty.

#### Scenario: Error with recovery key
- **WHEN** a refresh fails with `connect ECONNREFUSED 127.0.0.1:8317`
- **THEN** the header's first item shows the failure message and the affected tab names the refresh key

#### Scenario: Nothing to show
- **WHEN** the Diagnostics tab has no conflicts and no patterns to report
- **THEN** each of those sections shows a one-line "none" instead of being omitted or blank

### Requirement: The hub opens when discovery fails
When `/cliproxy` cannot fetch the catalogue, the hub SHALL still open. If a cached catalogue exists for the configured proxy and key, the hub SHALL use it and the status header SHALL say the catalogue comes from the cache and how old it is. Without a cached catalogue the Models tab SHALL show the discovery error and the key that retries, and the Usage and Diagnostics tabs SHALL remain usable. A successful refresh from inside the hub SHALL replace the cached or empty catalogue.

#### Scenario: Discovery down, cache present
- **WHEN** discovery fails and a catalogue cached 4 hours 40 minutes ago exists
- **THEN** the hub opens with that catalogue and the header reports the cache age as `4:40`

#### Scenario: Discovery down, no cache
- **WHEN** discovery fails and no catalogue is cached
- **THEN** the hub opens, the Models tab shows the discovery error with the refresh key, and the Diagnostics tab shows the endpoint and key checks

#### Scenario: Recovery
- **WHEN** the user presses the refresh key and discovery succeeds
- **THEN** the Models tab shows the fresh catalogue and the cache notice disappears

### Requirement: Unsaved changes are not discarded silently
When the user closes the hub while the draft has unsaved changes, the hub SHALL stay open and show that there are unsaved changes together with the keys that save or discard them. Pressing the close key a second time SHALL discard the draft and close; saving SHALL clear the warning. A hub without unsaved changes SHALL close on the first key press.

#### Scenario: First close with unsaved edits
- **WHEN** the user added a pattern and presses `q`
- **THEN** the hub stays open and shows that unsaved changes would be lost, with the save and discard keys

#### Scenario: Confirmed discard
- **WHEN** the user presses `q` again
- **THEN** the hub closes and the config file is unchanged

#### Scenario: Nothing to lose
- **WHEN** the draft has no unsaved changes and the user presses `q`
- **THEN** the hub closes at once

### Requirement: Durations in the hub use the established formats
Every duration the hub shows (countdowns and ages) SHALL be written as `h:mm` when it is under 24 hours and as `NдNч` from 24 hours up, rounded down to the minute.

#### Scenario: Under a day
- **WHEN** a duration of 4 hours 40 minutes is shown
- **THEN** it reads `4:40`

#### Scenario: A day or more
- **WHEN** a duration of 2 days 4 hours is shown
- **THEN** it reads `2д4ч`
