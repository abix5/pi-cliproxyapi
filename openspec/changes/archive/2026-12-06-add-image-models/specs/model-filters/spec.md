# Spec Delta

## MODIFIED Requirements

### Requirement: Explicit lists and absent pattern keys remain compatible
When no provider has manual exceptions or `include` or `exclude` patterns, the registered providers, their models, the model order and the model metadata SHALL be identical to those of release 0.5.0 for the same config and catalogue, with three exceptions:
- local current and kept targets (`alias-models`) replace server family auto-allow;
- single ownership: a model listed explicitly in more than one custom group SHALL be registered only under the first of them in config order whose API can be registered (see "A model belongs to at most one custom group"), where 0.5.0 registered it under each. This holds for any listed id, whether or not the catalogue lists it in the custom pool;
- image classification: a selected model classified `image` (see `image-models`) SHALL be registered as an image model instead of a chat model. The chat models of the provider keep their 0.5.0 order and metadata.

The extension SHALL NOT introduce a default pattern: not when loading a config, not when creating one in the Settings tab, and not when saving from the hub. Saving the config SHALL NOT add `include` or `exclude` keys to a provider that has no patterns.

#### Scenario: Existing config
- **WHEN** a 0.5.0 config with `"anthropic": { "enabled": true, "models": ["claude-opus-5-5"] }` is loaded and applied against a catalogue that also lists `claude-opus-5-4` and `claude-sonnet-5-5`
- **THEN** in the absence of effective aliases, only the listed 5-5 is registered, with unchanged metadata and order

#### Scenario: Listed image model
- **WHEN** a 0.5.0 config lists `gpt-6.2-sol` and `gpt-image-2.5` under `openai.models`
- **THEN** `gpt-6.2-sol` is registered as a chat model exactly as in 0.5.0, and `gpt-image-2.5` is registered as an image model only

#### Scenario: Save does not add keys
- **WHEN** that config is opened in the hub, a model is marked on by hand, and the config is saved
- **THEN** the saved file contains no `include` and no `exclude` key

#### Scenario: Fresh setup
- **WHEN** the Settings tab creates a new config
- **THEN** no provider has any pattern and nothing is registered until the user selects models, adds a matching include or defines a resolving local alias
