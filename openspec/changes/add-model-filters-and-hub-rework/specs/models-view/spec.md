# Spec Delta

## Purpose

Let the user control model availability in one list: write include and exclude rules for families once, see at a glance why each model is on or off, and make an exception on a single model by hand.

## ADDED Requirements

### Requirement: Models is one list grouped by provider
Models SHALL scroll vertically across providers. Each provider SHALL show a header with its name and `on/served` count, then its include and exclude rules as rows (`⊕ pattern` / `⊖ pattern` with a match count), then its models sorted by id. Aliases SHALL NOT appear on Models. The header SHALL stay visible when its rows scroll. One cursor (`❯`) moves over headers, rules and models; `←`/`→` (or Space/Enter on a header) fold and open a provider. `/` and `o` narrow rows without edits, `N`/`D` manage custom groups with explicit deletion confirmation. Empty provider, empty search, on-only with nothing on, first run and unavailable catalogue SHALL have distinct messages. Every line SHALL fit the given width; at 80×24 nothing is clipped mid-word.

#### Scenario: Two providers fit the same screen
- **WHEN** anthropic and openai each have a short group
- **THEN** both headers, anthropic's rule row and every model row appear at 80 columns without any alias block; moving to openai requires no tab or provider switch

#### Scenario: Empty provider
- **WHEN** valid discovery returns no models for a provider
- **THEN** its header stays focusable, a quiet line says no models are on the proxy yet, and `+`/`-` still add a rule for future models without inventing one

### Requirement: Each row shows on/off and its cause as icons
Each model row SHALL show `●` (on in `/model`) or `○` (off), the id, then its cause as theme-coloured icons: `⊕ pattern` on by an include, `⊖ pattern` off by an exclude, `✋` a hand mark followed by the dimmed rule it beats or agrees with, `← alias` an alias that currently picks this model, `⟲ kept · a running session uses it` for a kept-only version, `⚠ not on proxy` for a hand-marked id the proxy does not serve, and `⊘ reason` for a gate (provider off, unsupported or incompatible API, owned by another group). A row with no rule, mark, alias or gate SHALL show no cause. When the focused row's cause does not fit, one line under the list SHALL show it in full. `?` SHALL show the icon legend and keys at 80×24.

#### Scenario: Hand mark over a rule
- **WHEN** a hand mark disables a model an include matches
- **THEN** the row reads `○ id  ✋  ⊕ pattern` and the footer offers `space follow rules`

#### Scenario: Remembered id absent from proxy
- **WHEN** a manually enabled id is absent from a usable catalogue
- **THEN** its row reads `○ id  ✋  ⚠ not on proxy`; it is absent from registration and counts; Space can clear the mark

### Requirement: Space only sets or clears a manual mark
On an eligible unmarked model Space SHALL stage the opposite of effective availability for this provider and exact id. On any marked model (including implicit legacy on) Space SHALL clear the mark and follow rules, even if the resulting state stays the same. Space SHALL NOT create, edit, reorder or remove any include, exclude or alias, alter a `models` list, toggle a provider, or delete binding history; on a header or rule row Space SHALL NOT change the draft. Results including alias fallback recompute in the draft; only Save applies. A kept-only row SHALL say that a running session uses it before the user opts out. Availability and compatibility gates still apply.

#### Scenario: Two presses restore a rule-driven draft
- **WHEN** Space is pressed twice on an unmarked included id, without intervening edits
- **THEN** the first press stages manual-off, the second removes it, and both the original selection and original dirty count return

#### Scenario: Odd ids need no special pattern handling
- **WHEN** Space turns off a served included literal id `a*b` and the user saves and reopens
- **THEN** only that id is marked off, `ab` still follows the include, and the saved include, exclude and alias definitions equal their pre-flip values

#### Scenario: Clear a legacy member after a rule change
- **WHEN** Space clears a legacy implied hand-on for a model also enabled by an include
- **THEN** it stays on with only the rule as its cause; saving preserves its original list entry but not its selection priority

### Requirement: Rules are typed inline with a live preview
`+` SHALL open an include line and `-` an exclude line for the focused provider, directly under its rules, with an empty pattern. While typing, models of that provider matching the pattern SHALL be highlighted and drawn with the state they will have if the rule is added, and the line SHALL show the match count or one short `✗` reason (empty, spaces, over 128 characters, duplicate). `Tab` SHALL flip include/exclude. `Enter` SHALL stage valid input and focus the new rule; `Esc` SHALL drop it. `e` SHALL edit the focused rule in the same line and `d` delete it in the draft. Typing SHALL NOT change the draft or fetch data. A valid exact or zero-match pattern may stage.

#### Scenario: Add from a model row
- **WHEN** the user presses `+` on `claude-opus-4-8`, types `claude-opus-*` and two models match
- **THEN** the line reads `⊕ claude-opus-*  2 matches`, both rows are highlighted as on by that include, and neither config nor registrations changed

#### Scenario: Preview an exclusion with alias fallback
- **WHEN** a typed exclude pattern hits the newest alias target
- **THEN** the hit row is drawn off by the exclude and the alias marker moves to the next eligible version; `Esc` leaves the draft unchanged
