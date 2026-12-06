# hub-shell Specification

## Purpose
Give all five hub tabs a shared keyboard, draft and frame so that setup, discovery, changes and recovery work in one compact overlay.

## Requirements

### Requirement: Five tabs share one frame
The hub SHALL show Models (1), Aliases (2), Usage (3), Settings (4), Diag (5), with the active tab bracketed independently of colour. Tab/Shift+Tab cycle and 1–5 jump in browse mode. The tab bar SHALL show the saved `/model` counts, or the after-save delta (`save: …`, only counts that change) when the draft is dirty, without truncation at 80 columns. At 80×24 the overlay SHALL use 18 lines: top border, tabs, divider, 14 body lines, bottom border. Every line SHALL be exactly the supplied width at 60 columns or more. At 60–79 shorten details before controls; below 60 show a bounded `Need 60 columns` notice and a close key.

#### Scenario: Navigation at 80 columns
- **WHEN** the user cycles from Diag back to Models and presses 4
- **THEN** Settings is bracketed; tab names fit on one line without clipping and no draft is lost

#### Scenario: Narrow render
- **WHEN** the width changes from 120 to 60 then 50
- **THEN** the first two frames fit exactly; at 50 the notice fits

### Requirement: The frame explains state and available actions
The upper border SHALL show save state, counted unsaved changes or actionable failure/cache age. Counts and previews SHALL distinguish saved availability from draft changes. Endpoint and credentials SHALL NOT occupy the header. The footer SHALL show keys applicable to the cursor as key caps (the key drawn as an inverse accent cap, or `[key]` where the theme cannot draw inverse) followed by a dim label, on every tab, form, help and modal; at narrow widths it SHALL drop hints from the lowest priority up and SHALL always keep `?` outside text entry. Browse help explains close and navigation; during input only form controls apply. `?` SHALL show the common mental model (selection, rule precedence, aliases, session pinning and save boundary) plus current/global keys, fitting at 80×24. `?`, q or Esc SHALL dismiss help without acting on the underlying tab.

#### Scenario: Dirty draft
- **WHEN** adding a rule would enable three models
- **THEN** the frame shows the counted unsaved state and after-save projection; a successful save shows the actual picker delta

#### Scenario: Input owns keys
- **WHEN** q, s, ?, a digit and Tab are typed in a form
- **THEN** printable keys enter text, Tab acts inside the form (next alias field, or include/exclude on a rule line), and no global close, save, help or tab switch occurs

#### Scenario: Key caps fit
- **WHEN** the Models footer is rendered at 60 and 80 columns with a dirty draft
- **THEN** each hint reads as a key cap plus label within the width, `[?] help` is present, and lower-priority hints such as close are dropped first

#### Scenario: Contextual keys
- **WHEN** a user opens help on Usage and presses q
- **THEN** the help shows Usage and global keys and the unchanged Usage tab returns

### Requirement: Only explicit discard abandons the shared draft
Models, rules, aliases, Settings and group changes SHALL share one draft. Only global `s` persists and applies it. Closing a dirty draft with q or Esc SHALL list up to five concrete changes, an overflow count, and `s save and close`, `d discard and close`, `esc keep editing`. A second q SHALL NOT discard; failed validation or apply SHALL NOT be reported as success. Refresh uses saved settings and preserves all pending edits.

#### Scenario: Close with six edits
- **WHEN** a user presses q then q on six pending edits
- **THEN** the modal still shows five redacted changes and one more; Esc returns to editing, d discards, s saves and closes on success

#### Scenario: Clean close
- **WHEN** the saved draft is unchanged
- **THEN** q closes immediately

### Requirement: Settings owns connection setup
First run without usable config SHALL open Settings inside the hub without requiring a successful discovery call. `/cliproxy settings` (argument trimmed, case-insensitive) SHALL open the hub on this same tab, not a wizard, and there SHALL be no separate setup slash command; any other argument SHALL open the hub as plain `/cliproxy` does; there SHALL be no global `c` flow. Settings SHALL edit endpoint (URL ending in /v1), API key, custom provider prefix (slug), refresh interval in minutes (0 disables automatic refresh) and optional legacy usage key. Preserve existing key expression/path semantics and unrelated config. `e`/Enter opens a field in-place; Enter keeps a valid value in the draft, Esc cancels. Required/invalid values SHALL explain the correction without saving. Secret values SHALL be masked during editing and never included in summaries, errors or logs.

#### Scenario: First connection
- **WHEN** there is no config and /cliproxy opens
- **THEN** Settings names the required endpoint, API key and prefix, explains testing and saving and points to Models as the next step; cancel does not create a config

#### Scenario: Invalid endpoint
- **WHEN** editing a literal endpoint without /v1 and pressing Enter
- **THEN** the field stays open with a /v1 hint; the saved value is unchanged

#### Scenario: Shared draft
- **WHEN** a user edits a rule, changes a valid field, then switches tabs
- **THEN** both edits remain unsaved; s persists them together and uses the saved connection, not stale discovery from the old one

### Requirement: Connection tests are non-mutating
On Settings `t` SHALL test the draft endpoint and key and show a redacted success, failure or validation message in the same tab. A test SHALL NOT save settings, register models, change session state or substitute a draft catalogue for the active saved connection.

#### Scenario: Test before saving
- **WHEN** a draft key works at a new endpoint
- **THEN** the result says the catalogue answered; existing registrations and on-disk config remain unchanged

#### Scenario: Failed test
- **WHEN** a test returns 401
- **THEN** the result advises checking the key without echoing it and the user can edit and retry

### Requirement: Offline and diagnostic states explain recovery
On discovery failure the hub SHALL use a matching cached catalogue with its age, or replace the Models body with the failure, saved configuration counts and `r` retry, `4` Settings, `5` Diag. Settings, Usage and Diag SHALL remain accessible. Diag SHALL list proxy, API/usage key status, catalogue source and counts, picker registrations, rule matches, alias resolution failures, ownership conflicts, discovery excludes and extension version/config path. Each check SHALL carry a status (fine, warning, broken, unused, or informational), and Selected SHALL explain its significance and remedy. Refresh SHALL retry without applying the draft. Ages/countdowns use `h:mm` below a day, `NдNч` thereafter.

#### Scenario: No catalogue
- **WHEN** the proxy refuses a connection and no matching cache exists
- **THEN** Models says the saved setup is untouched rather than reporting zero registered models; Diag identifies the failed check

#### Scenario: Cache then recovery
- **WHEN** only a cache aged 4h40m exists, then retry succeeds
- **THEN** the warning shows 4:40 while browsing the cached data and clears for the live catalogue

#### Scenario: Diagnostic warning
- **WHEN** latest/gemini has no matches
- **THEN** the Aliases check identifies the definition, explains why it is hidden and Enter opens tab 2 Aliases with that alias focused
