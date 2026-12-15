# Dashboard example

A project dashboard combining a pace-tracked bar, a weekly bar, and a
sorted group. All blocks are exercised by the repo's test gate.

## Thesis pace

```progress-bar
name: Thesis
total: 300
increment: 5
startDate: 2026-01-01
deadline: 2026-06-30
legend: "{current_progress}/{total} pages · {pace} · eta {eta}"
```

## Weekly quota

```progress-bar
name: Gym
cadence: weekly
total: 4
increment: 1
legend: Sessions this week {current_progress}/{total} · streak {streak}
```

## Sprint group

```progress-bars
title: Sprint 12
sort: desc
---
name: Frontend
total: 20
increment: 1
initialProgress: 15
legend: Frontend {current_progress}/{total}
---
name: Docs
total: 10
increment: 1
initialProgress: 2
legend: Docs {current_progress}/{total}
```
