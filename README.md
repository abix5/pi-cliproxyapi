```
██████╗ ██╗     ██████╗██╗     ██╗██████╗ ██████╗  ██████╗ ██╗  ██╗██╗   ██╗
██╔══██╗██║    ██╔════╝██║     ██║██╔══██╗██╔══██╗██╔═══██╗╚██╗██╔╝╚██╗ ██╔╝
██████╔╝██║    ██║     ██║     ██║██████╔╝██████╔╝██║   ██║ ╚███╔╝  ╚████╔╝
██╔═══╝ ██║    ██║     ██║     ██║██╔═══╝ ██╔══██╗██║   ██║ ██╔██╗   ╚██╔╝
██║     ██║    ╚██████╗███████╗██║██║     ██║  ██║╚██████╔╝██╔╝ ██╗   ██║
╚═╝     ╚═╝     ╚═════╝╚══════╝╚═╝╚═╝     ╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝   ╚═╝
```

# pi-cliproxyapi

[![npm](https://img.shields.io/npm/v/pi-cliproxyapi)](https://www.npmjs.com/package/pi-cliproxyapi)
[![GitHub](https://img.shields.io/github/license/abix5/pi-cliproxyapi)](https://github.com/abix5/pi-cliproxyapi)

Pi extension for corporate management of model providers via a single [CliProxyAPI](https://github.com/router-for-me/CLIProxyAPI) endpoint.

One `(endpoint, apiKey)` pair — every provider and model inherits it
automatically, including live quota.

## Quota in the status line

The footer shows how much of each provider window is left for the model you are
currently using, so a limit is visible before it bites rather than after:

```text
claude-sonnet-5   󰘧 5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч
claude-fable-5    󰘧 5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч  Fable ⣾91 ↻2д4ч
burning too fast  󰘧 5h ⣀31 ↻4:40 2.1x  7d ⣷81 ↻2д4ч
```

The segment uses at most half the terminal width and adjusts immediately on
resize. For example, at 80 columns it can keep a pace warning and all three
windows; at 50 columns two healthy windows fit without their countdowns:

```text
80 columns   󰘧 5h ⣤31 ↻4:40 2.1x  7d ⣷81  Fable ⣷81
50 columns   󰘧 5h ⣶69  7d ⣷81
```

Countdowns for windows without warnings go first, then all countdowns, then
the gauge icon. If necessary only the highest pace warning (or, without a
warning, the least remaining window) stays. If that cannot fit, the segment
is hidden. With an unknown terminal width, nothing is removed.

Each window shows what is left and the time until it resets: `↻4:40` under a
day, `↻2д4ч` (days and hours) beyond. Durations round down. When everything is
fine that is all you see. Only when the current pace would exhaust a window
before it resets does the pace multiplier appear after it — `2.1x` means quota
is going 2.1 times faster than would last until the reset; yellow from 1.0x,
red from 1.5x. The pace is computed by the bridge from its own history, so
every Pi instance sees the same number; an older bridge simply shows no
multiplier.

The figures are for the account your session is actually bound to when the
bridge knows it; otherwise they follow the router’s active tier, weighted by
share. Without routing information they show the maximum remaining per period.

Windows are read live, not guessed. Anthropic caps some models against a slice
of the weekly pool — Fable may draw down half of it, and draws faster than other
models — so that per-model window is shown **alongside** the weekly figure
rather than folded into it. Switching models switches the window on display.
Other models' windows never drag down the general figure.

Green ≥ 70%, yellow 30–69%, red < 30%. The **Usage** tab breaks the same data
down per account and answers "how fast and until when":

```text
▌ claude
  ● daniil@example.com  ✓12 ✗0  ◆ this session
    [██████░░░░░░░░░░░░]  31%  5h Session       ↻4:40    2.1x  20%/h  out 14:20
    [███████████████░░░]  81%  7d Weekly        ↻2д4ч    0.4x   2%/h  lasts
    [███████████████░░░]  81%  7d Fable         ↻2д4ч    pace: collecting
```

Per window: remaining, reset countdown, pace multiplier, burn per hour (percent
of the window) and the clock time it runs out — or `lasts` when the pace is
sustainable. `pace: collecting` means the bridge does not have enough history
yet (about 15 minutes). `◆ this session` marks the account serving the
current session.

## `latest/*` models

Model ids carry versions, so sessions and agent definitions keep pointing at
retired models. With pi-bridge 0.11.0 or newer, `/model` also lists aliases
that always mean the newest model of a family:

| Alias | Resolves to (example) |
| --- | --- |
| `latest/opus`, `latest/sonnet`, `latest/haiku`, `latest/fable` | `claude-opus-5-5`, … |
| `latest/gpt-astra`, `latest/gpt-sol`, `latest/gpt-terra`, `latest/gpt-luna` | `gpt-6.1-sol`, … |

Each is named after its current resolution, e.g. `Opus (latest: claude-opus-5-5)`,
and carries that model's context window, limits and cost. Only aliases whose
family is enabled in this extension are listed: when one model of a family is
in your whitelist (say `gpt-6.1-sol`), newer versions the proxy serves are
registered too, so the alias can point at them. A family pattern from the
bridge is only used if it is a plain version pattern like
`^claude-opus-(\d+)(?:-(\d+))?$`; anything else is ignored with a warning.

Selecting an alias — with `/model`, as the default model, or with
`model: latest/opus` in an agent definition — switches the session to the
concrete model straight away. The session records that model, so it keeps its
version for its whole lifetime: a resumed session stays on it after the alias
moves on, as long as the proxy still serves it, and the prompt cache is never
broken by a silent upgrade. The next new session picks up whatever is newest
then.

Resolutions are refreshed before a pin when they are older than 30 minutes,
waiting at most 8 seconds; if the bridge cannot answer (also when only
`/v1/models` does), the last known resolution is used. If an alias cannot be
resolved at all, a warning names it and the session stays on the alias
itself, unpinned: while `latest/<alias>` is still registered, requests go out
under the alias and the bridge resolves it per request, so the version can
change between turns; if it is no longer registered, Pi has no model to send
to.

## How the numbers get here

Quota and the model catalogue come from the
**[pi-bridge](https://github.com/abix5/pi-cliproxyapi-bridge)** plugin running
inside CliProxyAPI, authenticated with the same `apiKey` used for model calls
— no second credential, no extra container:

```text
Pi + extension  ──▶  CliProxyAPI
                       /v1/models, /v1/chat/…          model calls
                       /v0/resource/plugins/pi-bridge/
                           well-known  →  model catalogue
                           usage       →  per-account quota
```

The plugin caches quota server-side, so every Pi instance shares one upstream
poll and provider rate limits stay comfortable. It also knows where each
provider keeps its numbers — a description that lives in configuration, so a
provider reshuffling its API is answered by an edit rather than a release.

Without the plugin the extension still works: it falls back to raw `/v1/models`
with local heuristics, and the quota display is simply absent.

| | With pi-bridge | Without |
| --- | --- | --- |
| Quota in status line + Usage tab | Live per-account windows | Unavailable |
| Model discovery | Enriched from [models.dev](https://models.dev) — real context windows, costs, reasoning flags | Defaults: `contextWindow=128k`, `maxTokens=16k`, `cost=0` |
| Classification | Server-side | Local heuristics by `owned_by` |

See the [plugin's README](https://github.com/abix5/pi-cliproxyapi-bridge) for
installing it into CliProxyAPI.

## Features

- **Live quota** — status-line windows for the model in use with reset countdown and a pace warning, per-account bars with burn rate and forecast in the **Usage** tab, no LLM call
- **`latest/*` aliases** — pick a model family; each session pins the newest concrete model
- **Unified hub** — one `/cliproxy` overlay with **Models / Usage / Diagnostics** tabs (number hotkeys `1` `2` `3`) plus global actions: `r` refresh, `e` setup, `s` save
- **Built-in provider routing** — whitelist which Anthropic / OpenAI / etc. models are available through the proxy
- **Custom provider groups** — create named groups (e.g. `corp-glm`, `corp-gemini`) for proxy-only models with automatic metadata from [models.dev](https://models.dev)
- **Exclusive model pool** — a model assigned to one group automatically disappears from others, grouped by `owned_by` with type-to-filter (`/`)
- **Live save state** — the header shows `● unsaved` while you edit and `✓ settings saved` after `s`, no console noise
- **Model filters** — `include` / `exclude` glob patterns per provider register every served model that matches (e.g. `claude-opus-*`), with a live match preview in the hub
- **Reworked hub** — Models tab with providers, rules and models panels (flip a model on or off with one key), grouped Usage tab whose summary equals the footer, per-tab `?` key reference, and a footer that refits narrow terminals
- **Setup wizard** — `/cliproxy-setup` configures endpoint, API key, and provider prefix interactively

## Commands

Two commands; everything else lives inside the hub as tabs and actions.

| Command | Description |
| --- | --- |
| `/cliproxy` | Hub overlay — **Models** / **Usage** / **Diagnostics** tabs plus global actions |
| `/cliproxy-setup` | Configure endpoint, API key, provider prefix |

### The `/cliproxy` hub

Use `[` / `]` to cycle through tabs, or jump directly with `1` (Models), `2` (Usage), or `3` (Diagnostics). `Tab` / `Shift+Tab` cycle tabs outside Models; inside Models they move between panels.

Press `?` for all keys and markers on the current tab, including hints that did not fit in the footer. Any key returns to the same tab without firing its action. While typing a filter, `?` and `q` are text instead.

`s` saves the draft, `r` refreshes discovery and reapplies providers, and `e` opens setup. With unsaved edits, `r` reapplies the *saved* config: the draft is previewed against the fresh catalogue but nothing of it is registered, and it stays `● unsaved` until `s`. `q`, `Esc`, or `Ctrl+C` closes the hub. If the draft has unsaved changes, the first close warns instead: press `s` to save or `q` again to discard without writing the config.

If discovery fails, the hub opens with the last catalogue cached for the same proxy and API key. The header shows its age (for example, `4:40`). Without a matching cache, Models shows the error; Usage and Diagnostics still open. Press `r` to retry and replace the cached or missing catalogue.

**Models tab** — three panels: providers on the left, the rules of the selected provider top right, its models below. `Tab` / `Shift+Tab` or `←` / `→` (`h` / `l`) move between panels; `↑` / `↓` (`k` / `j`) move inside one, `PgUp` / `PgDn` (`b` / `f`) page.

- **providers** — every built-in provider the proxy offers and every custom group, `B` / `C`, with the number of models it would register (pins, pattern matches and family versions counted alike; `0` is dimmed). `⚠` before the count marks a provider whose API cannot be registered; its models read `unsupported API`. `Enter` opens its models; on `＋ new group…` it creates a custom group. `d` (or `Delete` / `Backspace`) removes the focused custom group after confirmation.
- **rules** — the provider's `include` (`+`) and `exclude` (`−`) patterns, each with how many of its candidates it matches; `0 match` is a warning. `i` adds an include and `x` an exclude pattern from any panel, `Enter` edits the focused one, `d` deletes it.
- **models** — every candidate (catalogue models of a built-in provider, the API-compatible pool of a custom group grouped by upstream `owned_by`) with `●` on / `○` off and the reason: `pinned`, `+ <pattern>`, `latest family`, `− <pattern>`, `in <group>` (owned by another group), `api mismatch`, `not on proxy`, `unsupported API`. The header counts `N on · M off`. `Space` or `Enter` flips a model with the smallest edit: an unmatched or wildcard-excluded model is pinned, a pattern-selected one gets its exact id added to `exclude` (flip again to remove it), and a model of another group moves here. Your own patterns are never rewritten. An id containing `*`, longer than 128 characters, or starting or ending with whitespace cannot be written as an exact `exclude` (patterns are trimmed on load), so turning it off that way is refused with a hint in the header (disable the provider or unpin it instead); the draft is left unchanged. A model of a provider whose API cannot be registered (`unsupported API`) cannot be turned on: `Space` is refused with a hint and no group's list changes. `/` filters by id or name, `o` shows only the models that are on; neither changes the draft.

While a pattern is typed, the list previews it after every key from the catalogue already loaded (no network): rows it would turn on read `newly on`, rows it would turn off read `turning off`, and the input shows `N match`. `Enter` commits, `Esc` cancels and restores the list; an empty pattern cancels, a duplicate is ignored, and one over 128 characters is refused with the input kept open. Every change marks the draft unsaved; nothing is registered until `s`. A `⚠` marks a pinned model whose API does not fit the group.

**Usage tab** — each provider header shows its account count, hidden disabled accounts, and the same account-wide 5h/7d quota summary as the footer. The session’s provider starts expanded; if there is only one group or the model has no quota provider, all groups start expanded. Each account shows its quota bars, reset countdown, pace, burn per hour and exhaustion forecast; `◆` marks the bound account.

Move between provider and account headers with `↑`/`↓` or `k`/`j`. Fold/open the current group with `←`/`→`, toggle a header with `Enter` or `Space`, or toggle all groups with `a`. Page with `PgUp`/`PgDn` or `b`/`f`; jump to the first or last header with `Home`/`End` or `g`/`G`. Use `d` to show disabled accounts, `v` for full errors and `?` for the marker legend. If usage fails to load, `r` retries and `e` opens setup.

**Diagnostics tab** — endpoint and key checks, discovery source, and conflicts. The filter report shows matches per pattern, warns on zero matches, names models owned by another group, and shows whether `discoveryExcludes` applied.

## Prerequisites

You need a running [CliProxyAPI](https://github.com/router-for-me/CLIProxyAPI) instance — this is the corporate LLM proxy that aggregates multiple providers behind a single OpenAI-compatible endpoint.

For full functionality — quota windows and enriched model metadata — also install the **[pi-bridge](https://github.com/abix5/pi-cliproxyapi-bridge)** plugin into that instance. See [How the numbers get here](#how-the-numbers-get-here) above.

## Install

```bash
pi install npm:pi-cliproxyapi
```

Then run `/cliproxy-setup` to configure your proxy endpoint.

### Taskflow child agents

Taskflow starts children with an extension allowlist, so add this package's entrypoint
there as well; otherwise the child cannot register the proxy-backed model catalog.
For a normal npm installation:

```jsonc
{
  "taskflow": {
    "piChild": {
      "resourceProfile": "allowlist",
      "extensions": [
        "/Users/your-user/.pi/agent/npm/node_modules/pi-cliproxyapi/index.ts"
      ]
    }
  }
}
```

Use a real **absolute** path: taskflow does not expand `~`, so replace
`/Users/your-user` with your home directory. Preserve any existing allowlisted
extensions (such as taskflow's path guard and MCP adapter). For a local checkout, use
its absolute `index.ts` path instead. A child running in JSON/print mode reads the
discovery cache and registers providers without discovery, usage, command, status, or
timer work. Start Pi once interactively after configuring the proxy to populate that
cache.

## Config

`~/.pi/agent/pi-cliproxyapi/config.json` — created by `/cliproxy-setup`, editable by hand. If only the legacy `~/.config/pi-cliproxyapi/config.json` exists, an installed plugin moves it here once; a local checkout copies it and retains the legacy file.

```jsonc
{
  "proxy": {
    "endpoint": "https://proxy.example.com/v1",
    "apiKey": "!cat ~/.pi/agent/pi-cliproxyapi/key",
    "providerPrefix": "corp"
  },
  "builtinProviders": {
    "anthropic": {
      "enabled": true,
      "models": ["claude-haiku-4-5"],
      "include": ["claude-opus-*", "claude-sonnet-*"],
      "exclude": ["*-preview"]
    },
    "openai": { "enabled": true, "models": ["gpt-5.2"] }
  },
  "customProviders": {
    "corp-glm": {
      "api": "openai-completions",
      "models": [{ "id": "glm-4.7", "name": "GLM 4.7", "input": ["text", "image"] }],
      "include": ["glm-*"]
    }
  }
}
```

`input` is optional per model and lists the input modalities the model
accepts (`"text"`, `"image"`). When the pi-bridge plugin is present this is
usually supplied automatically from models.dev; setting it by hand is useful
for proxies that cannot serve the enriched catalogue. Omitting it defaults to
`["text"]`.

### Model filters: `include` / `exclude`

Every entry of `builtinProviders` and `customProviders` may carry two optional
lists of glob patterns next to `models`, so a model enabled in CLIProxyAPI shows
up in Pi without being listed a second time:

- `include` — register every candidate model that matches at least one pattern.
  A built-in provider's candidates are the models the catalogue lists for that
  provider; a custom group's candidates are the custom-pool models whose API is
  compatible with the group's `api`.
- `exclude` — drop pattern-selected models that match any of these patterns.

Grammar: a pattern matches the **whole** model id; `*` matches any run of
characters (also an empty run, and across `/`, `:`, `.` and `-`); every other
character, including `.` and `?`, matches only itself, case-sensitively. There
is no other wildcard, no negation and no regular-expression syntax. A pattern
without `*` matches exactly one id. Patterns are trimmed and deduplicated;
entries that are not strings, are blank or are longer than 128 characters are
ignored with a warning. Ids longer than 256 characters never match.

Precedence: **explicit list > `exclude` > `include`**. A model in `models` is
always registered when the proxy serves it, even if an `exclude` pattern matches
it; `exclude` only removes models that `include` selected. With the example
above, `anthropic` registers `claude-haiku-4-5` plus every served
`claude-opus-*` and `claude-sonnet-*` model except the `*-preview` ones.

There is no default pattern: a provider without `include` registers exactly its
`models` list, as before, and saving the config never adds empty `include` /
`exclude` keys. Patterns are re-evaluated whenever a catalogue is applied, so a
new matching model appears after the next refresh without a config edit.

A model is registered under **one** custom group — any id a group lists in
`models`, whether or not it comes from the custom pool, and any pool model a
pattern selects. A group that lists it in `models` beats groups that only match
it by pattern; when several groups list it explicitly, the first one in config
order registers it and the others show it off as `in <group>` in the hub. Among
pattern-only matches the group whose name sorts first wins. A group whose API
cannot be registered owns nothing (its rows read `unsupported API`).

> **Changed since 0.5.0.** 0.5.0 registered a model listed explicitly in two
> custom groups under both of them. From 0.6.0 only the first group in config
> order registers it, also in configs without any pattern. A model listed twice
> in the same group's `models` is still sent as 0.5.0 sent it when the config
> has no pattern, and once when it has one.

`discoveryExcludes` (top level, default `["*:*"]`) is a different, earlier
stage and is not deprecated: it removes ids from the catalogue only when the
extension builds it from the plain `/v1/models` listing (fallback path; the
bridge catalogue applies its own server-side excludes). It uses the same glob
grammar. An id it removed is not a candidate, so no `include` can bring it back.

> **Also changed since 0.5.0.** `discoveryExcludes` uses the same glob grammar:
> `*` is the only wildcard and `?` is a literal character (0.5.0 treated it as a
> regular-expression quantifier). The default `*:*` and patterns such as
> `lproxy/*` behave as before.

> **Mixed versions.** Release 0.5.0 does not know these keys. If a 0.5.0
> instance shares this config file and saves it (for example from its hub), it
> can drop your `include` / `exclude` patterns. Explicit `models` lists keep
> working in both versions.

Values support `!command` (shell exec), `$ENV_VAR`, or literal strings. The `/cliproxy-setup` wizard also accepts bare `~/path` values and saves them as `!cat` commands; when editing the file by hand, write the `!cat ~/path` form explicitly.

## Setup

Run `/cliproxy-setup` in Pi and enter:

- **endpoint** — your public proxy URL ending with `/v1`
- **apiKey** — CliProxyAPI bearer key
- **providerPrefix** — short slug for custom provider names (e.g. `corp`)

## Migrating from the wellknown sidecar

Earlier versions read `/.well-known/pi` and `/api/usage` from a separate
`pi-cliproxyapi-wellknown` container, which needed its own `usageKey`. Version
0.4.0 reads both from the pi-bridge plugin instead.

1. Install pi-bridge into CliProxyAPI (see its README).
2. Update this extension to 0.4.0 or later.
3. Confirm the Usage tab still populates — it now says `source=plugin`.
4. Drop the sidecar's routes from your reverse proxy, then stop the container.
5. Remove `proxy.usageKey` from the config above; it is no longer read by the
   setup wizard and is only consulted as a fallback.

Steps 1–2 are safe in either order: until the plugin answers, the extension
keeps using the sidecar, and a version older than 0.4.0 keeps working against a
server that already runs the plugin.

## Layout

```
index.ts            ExtensionFactory entry point
src/
  config.ts         ~/.pi/agent/pi-cliproxyapi/config.json
  commands.ts       2 slash commands (hub + setup)
  apply.ts          pi.registerProvider calls
  fetch-models.ts   catalogue from pi-bridge, /v1/models fallback
  fetch-usage.ts    quota from pi-bridge, sidecar fallback, TTL cache
  compat.ts         baseUrl derivation, model classification
  conflicts.ts      read-only ~/.pi/{models,auth}.json scan
  ui-frame.ts       single source of truth for overlay frames
  ui-setup.ts       setup wizard
  ui-usage.ts       ANSI-coloured usage renderer
  ui-hub/           the /cliproxy hub overlay
    index.ts        public runHub entry
    hub.ts          tabs, status header, global actions
    types.ts        HubView contract
    shell.ts        tab bar, status header, scroll/slice helpers
    view-models.ts  three-panel picker (single pool ordering + filter)
    view-usage.ts   usage tab (lazy fetch + d/v toggles)
    view-diagnostics.ts  diagnostics tab
  ui-picker/        picker building blocks reused by the Models view
    types.ts        shared TS types
    catalog.ts      build a model lookup from discovery
    providers.ts    resolve the providers shown in the left panel
    mutate.ts       attach / detach / claim + pool grouping + display order
    render-text.ts  ANSI-aware pad / truncate
    rows.ts         per-row renderers for left / right panels
    prompt-confirm.ts    remove-group confirmation
    prompt-name.ts       new-group name prompt
  log.ts            tagged logger
```
