# DataviewJS progress recipe

For Dataview users: render a bar from this note's own frontmatter
(`done` / `total`) without any plugin code block. Guard the divide —
an unguarded `done / total` at `total = 0` yields NaN.

```dataviewjs
const done = dv.current().done ?? 0;
const total = dv.current().total ?? 100;
const pct = total > 0 ? Math.round(Math.min((done / total) * 100, 100)) : 0;
dv.el(
  'div',
  `<div style="height:10px;border-radius:5px;background:var(--background-modifier-border,#ddd);overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--interactive-accent,#4c6ef5)"></div></div><div>${done}/${total} (${pct}%)</div>`
);
```
