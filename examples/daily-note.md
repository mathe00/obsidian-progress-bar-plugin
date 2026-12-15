---
done: 3
total: 10
energy: 7
---
# Daily note example

Copy this file into your vault as a daily-note template (or paste the
blocks into any note). Every block below is exercised by the repo's
test gate — if one stops parsing, `bun run check` fails.

## Water (quoted legend, percent term)

```progress-bar
name: Water
total: 3000
increment: 250
legend: "Water drunk today {current_progress}ml/{total}ml ({percent}%)"
```

## Apostrophes are fine unquoted

```progress-bar
name: Reminder
total: 5
increment: 1
legend: don't forget to stretch {current_progress}/{total}
```

## Tasks in this note

```progress-bar
name: ShipTasks
source: tasks
taskFilter: Ship
legend: Tasks {current_progress}/{total}
```

- [x] Ship the fix
- [ ] Ship the docs
- [ ] Unrelated errand

## Frontmatter property

```progress-bar
name: Mood
source: property
property: energy
total: 10
legend: Energy {current_progress}/{total}
```
