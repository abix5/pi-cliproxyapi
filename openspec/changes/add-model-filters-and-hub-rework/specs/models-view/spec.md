# Spec Delta

## Purpose

Let the user control model availability in one list: write include and exclude rules for families once, see at a glance why each model is on or off, and pin a single model on by hand.

## ADDED Requirements

### Requirement: Models is one list grouped by provider
Models SHALL scroll vertically across providers. Each provider SHALL show a header with its name, its rule count (or `no rules`) and `on/served` count; then, if it has rules, a rules block set apart from the models: a dim `rules` label on the first rule, the include and exclude rules as indented rows (`⊕ pattern` / `⊖ pattern` with a match count), closed by a thin divider; then its models sorted by id. Aliases SHALL NOT appear on Models. The header SHALL stay visible when its rows scroll. One cursor (`❯`) moves over headers, rules and models; `←`/`→` (or Space/Enter on a header) fold and open a provider. `/` and `o` narrow rows without edits, `N`/`D` manage custom groups with explicit deletion confirmation. Empty provider, empty search, on-only with nothing on, first run and unavailable catalogue SHALL have distinct messages. Every line SHALL fit the given width; at 80×24 nothing is clipped mid-word.

#### Scenario: Two providers fit the same screen
- **WHEN** anthropic and openai each have a short group
- **THEN** both headers, anthropic's rules block with its divider and every model row appear at 80 columns without any alias block; openai's header says `no rules`; moving to openai requires no tab or provider switch

#### Scenario: Empty provider
- **WHEN** valid discovery returns no models for a provider
- **THEN** its header stays focusable, a quiet line says no models are on the proxy yet, and `+`/`-` still add a rule for future models without inventing one

### Requirement: Each row shows on/off and its cause as icons
Each model row SHALL show `●` (on in `/model`) or `○` (off), the id, then its cause as theme-coloured icons: `⊕ pattern` on by an include, `⊖ pattern` off by an exclude, `✋` a pin (on by hand) followed by the dimmed rule it beats or agrees with, `← alias` an alias that currently picks this model, `⟲ kept · a running session uses it` for a kept-only version, `⚠ not on proxy` for a hand-marked id the proxy does not serve, and `⊘ reason` for a gate (provider off, unsupported or incompatible API, owned by another group). A row with no rule, mark, alias or gate SHALL show no cause. When the focused row's cause does not fit, one line under the list SHALL show it in full. `?` SHALL show the icon legend and keys at 80×24.

#### Scenario: Pin over an exclude
- **WHEN** a model an exclude matches is pinned on by hand
- **THEN** the row reads `● id  ✋  ⊖ pattern` and the footer offers `space unpin`

#### Scenario: Remembered id absent from proxy
- **WHEN** a manually enabled id is absent from a usable catalogue
- **THEN** its row reads `○ id  ✋  ⚠ not on proxy`; it is absent from registration and counts; Space can clear the mark

### Requirement: Space only pins or unpins a model
A hand mark SHALL be on only. On an eligible unmarked model that is off, Space SHALL stage a pin (`on`) for this provider and exact id. On a pinned model (including implicit legacy on) Space SHALL remove the pin and the model follows rules again, even if a rule keeps it on. On an unmarked model that is on because of an include, an alias or retention, Space SHALL NOT change the draft and SHALL show one line naming what to edit, e.g. `on by ⊕ claude-* — edit the rule to change`; the hint SHALL disappear on the next key. Space SHALL NOT create, edit, reorder or remove any include, exclude or alias, alter a `models` list, toggle a provider, or delete binding history; on a header or rule row Space SHALL NOT change the draft. Results including alias fallback recompute in the draft; only Save applies. Availability and compatibility gates still apply.

#### Scenario: Two presses restore the draft
- **WHEN** Space is pressed twice on an unmarked off id, without intervening edits
- **THEN** the first press stages a pin, the second removes it, and both the original selection and original dirty count return; saving after each press restores the original config bytes

#### Scenario: A rule-on model cannot be turned off by hand
- **WHEN** Space is pressed on an unmarked model an include turns on
- **THEN** the draft is unchanged and the list shows `on by ⊕ pattern — edit the rule to change`

#### Scenario: Odd ids need no special pattern handling
- **WHEN** Space pins a served literal id `a*b` and the user saves and reopens
- **THEN** only that id is pinned, `ab` still follows the rules, and the saved include, exclude and alias definitions equal their pre-pin values

#### Scenario: Clear a legacy member after a rule change
- **WHEN** Space clears a legacy implied pin for a model also enabled by an include
- **THEN** it stays on with only the rule as its cause; saving preserves its original list entry but not its selection priority

### Requirement: Rules are typed inline with a live preview
`+` SHALL open an include line and `-` an exclude line for the focused provider, inside its rules block (opening the block when the provider has no rules), with an empty pattern. While typing, models of that provider matching the pattern SHALL be highlighted and drawn with the state they will have if the rule is added, and the line SHALL show the match count or one short `✗` reason (empty, spaces, over 128 characters, duplicate). `Tab` SHALL flip include/exclude. `Enter` SHALL stage valid input and focus the new rule; `Esc` SHALL drop it. `e` SHALL edit the focused rule in the same line and `d` delete it in the draft. Typing SHALL NOT change the draft or fetch data. A valid exact or zero-match pattern may stage.

#### Scenario: Add from a model row
- **WHEN** the user presses `+` on `claude-opus-4-8`, types `claude-opus-*` and two models match
- **THEN** the line reads `⊕ claude-opus-*  2 matches`, both rows are highlighted as on by that include, and neither config nor registrations changed

#### Scenario: Preview an exclusion with alias fallback
- **WHEN** a typed exclude pattern hits the newest alias target
- **THEN** the hit row is drawn off by the exclude and the alias marker moves to the next eligible version; `Esc` leaves the draft unchanged
