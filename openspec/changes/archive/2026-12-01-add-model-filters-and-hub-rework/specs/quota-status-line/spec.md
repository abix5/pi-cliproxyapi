# Spec Delta

## ADDED Requirements

### Requirement: Footer segment fits narrow terminals
When the terminal width is known, the footer quota segment SHALL NOT be wider than half of the terminal's columns, rounded down. When the full segment exceeds that budget, detail SHALL be removed in this order, stopping at the first form that fits:

1. the reset countdown of every window that shows no pace multiplier;
2. every reset countdown;
3. the gauge icon;
4. every window but one — the window with the highest shown pace multiplier, or, when none shows a multiplier, the window with the least remaining.

If even that form does not fit, the segment SHALL be hidden. A shown pace multiplier SHALL never be removed while its window is shown, and the segment SHALL never be cut in the middle of a window. When the terminal width is unknown the full segment SHALL be shown. When the terminal is resized the segment SHALL be fitted again to the new width without waiting for the next quota poll.

#### Scenario: Wide terminal
- **WHEN** the terminal is 120 columns wide and the full segment is `5h ⣤31 ↻4:40 2.1x  7d ⣷81 ↻2д4ч  Fable ⣷81 ↻2д4ч` after the gauge icon
- **THEN** the full segment is shown

#### Scenario: 80 columns with a pace warning
- **WHEN** the terminal is 80 columns wide and the full segment is the same as above
- **THEN** the segment reads `5h ⣤31 ↻4:40 2.1x  7d ⣷81  Fable ⣷81` after the gauge icon

#### Scenario: 80 columns, all well
- **WHEN** the terminal is 80 columns wide and the full segment is `5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч` after the gauge icon
- **THEN** the full segment is shown

#### Scenario: 50 columns
- **WHEN** the terminal is 50 columns wide and the full segment is `5h ⣶69 ↻4:40  7d ⣷81 ↻2д4ч` after the gauge icon
- **THEN** the segment reads `5h ⣶69  7d ⣷81` after the gauge icon

#### Scenario: 30 columns with a pace warning
- **WHEN** the terminal is 30 columns wide and the full segment is `5h ⣤31 ↻4:40 2.1x  7d ⣷81 ↻2д4ч` after the gauge icon
- **THEN** the segment reads `5h ⣤31 2.1x` with no gauge icon

#### Scenario: Unknown width
- **WHEN** the terminal width cannot be determined
- **THEN** the full segment is shown

#### Scenario: Terminal resized
- **WHEN** the terminal is narrowed from 120 to 50 columns while the session is idle
- **THEN** the segment is refitted to the 50-column budget without a new usage request
