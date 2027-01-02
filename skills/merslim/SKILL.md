---
name: merslim
description: Draw a diagram as an SVG or PNG file or as plain text from mermaid syntax, without a browser. Use when asked to draw, visualize or update a flowchart, architecture, sequence, class, ER, state, C4, circuit breaker, cycle, gantt, timeline, mindmap, pie, quadrant, journey or git graph diagram, a bar, stacked bar or line chart, or a stage timeline (time to triage, ticket, merge), or to render or check a .mmd file.
---

# Drawing diagrams with merslim

merslim turns mermaid source into a standalone SVG, a PNG or text. It tells you
which lines it could not read, so you can fix them before anyone sees the result.

## Running it

merslim runs from its GitHub release and needs Node.js 20 or newer. The `merslim`
package on npm is an old version without this command, so do not use
`npx merslim` or install it from npm. Wherever this page says `merslim`, run:

```bash
npx -y --allow-remote=root https://github.com/emtyty/merslim/releases/download/v0.7.0/merslim-0.7.0.tgz
```

The first run downloads it, which takes a few seconds. The source code is at
https://github.com/emtyty/merslim.

## Workflow

1. Write the source to a `.mmd` file and keep it next to the SVG, so the diagram can be edited later.
2. Render it:

   ```bash
   npx -y --allow-remote=root https://github.com/emtyty/merslim/releases/download/v0.7.0/merslim-0.7.0.tgz render diagram.mmd -o diagram.svg
   ```

   For a chat message, a slide or anywhere else that needs an image, use `-o diagram.png`.

3. Read stderr. `diagram.mmd:7: warning: ...` means line 7 was skipped or only partly drawn. Fix that line and render again until there are no warnings.
4. Check the result. If you can view images, render a PNG and look at it. Otherwise preview the structure as text:

   ```bash
   merslim render diagram.mmd -f ascii
   ```

5. Tell the user where the file is, and mention any warning you could not fix.

| Command | Does |
|---|---|
| `merslim check file.mmd` | Reports problems, draws nothing |
| `merslim render file.mmd -o out.svg` | Draws; warnings go to stderr |
| `merslim render file.mmd -o out.txt` | Draws as text |
| `merslim render file.mmd -o out.png` | Draws as an image |
| `--scale 3` | Resolution of a PNG, default 2 |
| `--font path/to/font.ttf` | Font for a PNG, if it fails with "No fonts found" |
| `--dark` | Dark colors |
| `--look modern` | Pastel fills and strong outlines, see below |
| `--look nova` | Gray layers with one purple accent, see below |
| `--look sketch` | Hand-drawn, see below |
| `--look technical` | Grayscale with right-angled lines, see below |
| `--look presentation` | Solid brand colors for slides, see below |
| `--accent "#0b6e4f"` | Brand color for `presentation` |
| `--highlight "Ship"` | What to stress, by label or as a path `"A --> B --> C"`; the rest fades. Repeatable |
| `--strict` | Writes nothing if there are warnings |
| `-` as the file | Reads stdin |

Exit codes: 0 ok, 1 could not read, parse or write, 2 wrong usage, 3 warnings (`check` or `--strict`).

## Choosing a look

| Look | Use for |
|---|---|
| `default` | Most diagrams: READMEs and docs |
| `modern` | Blog posts, product docs and slides that should look polished in color |
| `nova` | App docs and dark pages in a quiet, gray style. Purple marks only what `--highlight` names |
| `sketch` | Drafts and ideas still open for discussion |
| `technical` | Specs, papers and black-and-white print. Colors turn gray, so do not rely on them |
| `presentation` | Slides and reports for sales, marketing, finance or management. Pass their brand color as `--accent`; the default is navy |

Use `default` unless the user or the purpose calls for another. To fix the look
in the source, so that every render uses it, put it in the frontmatter:

```yaml
---
config:
  look: sketch
---
```

For `presentation`, `accent: "#0b6e4f"` goes next to `look`. By default
it highlights the largest bar of a single series or the largest pie slice. If
the user wants to make another point, name that label with `highlight: Won`, or
turn it off with `highlight: none`.

In every look, `highlight` fades all but what it names: a node, participant,
task, branch or section. For critical paths in a flowchart, state, class, ER,
architecture, C4 or cycle diagram, list them:

```yaml
---
config:
  highlight:
    - Order --> Pay --> Ship
    - Order --> Reserve --> Ship
---
```

In a sequence diagram, `highlight` can also name a message, by its text or its
number: `highlight: "#4"` is the fourth one. To point at a bug, highlight the
wrong message and add a note such as `Note over L: error: lookup.ts:42 compares
the index`. Notes that start with `error:` are red and never fade.

Flowcharts, XY charts and git graphs take notes too, from the config. Name a
node, a category (`Feb`) or value (`Online, Feb`), or a commit id or tag:

```yaml
---
config:
  notes:
    - "Match: error: lookup.ts:42 compares the index"
---
```

Highlight only what the user wants to stress; if most of it is, nothing is.

Looks change SVG and PNG only, not text output.

## Making it readable

- One idea per diagram. Above about 15 nodes, group with `subgraph` or split it.
- Use `LR` for pipelines and `TB` for hierarchies and decisions.
- Keep labels to a few words. Break long ones with `<br/>`.
- Quote labels that contain brackets, quotes or `|`: `A["Call f(x)"]`.
- Label the branches of every decision.
- Let shape carry meaning (cylinder for storage, diamond for decisions) and use color for one distinction only.

## Syntax by type

### Flowchart

```mermaid
---
title: Checkout
---
flowchart LR
  user([Customer]) --> api[API]
  subgraph backend [Backend]
    api --> ok{Paid?}
    ok -->|yes| db[(Orders)] & mail[[Mailer]]
    ok -.->|no, retry| api
  end
  db ==> done((Done))
  classDef warn fill:#fef3c7,stroke:#d97706
  class ok warn
```

Shapes: `[rect]` `(rounded)` `([stadium])` `[[subroutine]]` `[(database)]` `((circle))` `(((double circle)))` `{decision}` `{{hexagon}}` `[/parallelogram/]` `[/trapezoid\]`.
Links: `-->` `---` `-.->` `==>` `--o` `--x` `<-->`, and `~~~` for an invisible one. More dashes make a longer link.
Color with `classDef` plus `class` or `:::name`, or with `style id fill:#hex`.

### Sequence

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant A as API
  U->>+A: POST /orders
  alt in stock
    A-->>U: 201 Created
  else sold out
    A-->>-U: 409 Conflict
  end
  Note over U,A: Retries are safe
```

Blocks: `loop`, `alt`/`else`, `opt`, `par`/`and`. Activate with `->>+` and `-->>-`.
Notes wrap at about 60 characters; `noteWidth: 40` under `config:` changes that.

### Architecture

```mermaid
architecture-beta
  group cloud(cloud)[Cloud]
  service web(server)[Web] in cloud
  service db(database)[Postgres] in cloud
  web:R --> L:db
```

### C4

```mermaid
C4Context
  title Banking
  Person(customer, "Customer", "Has an account")
  System(bank, "Internet Banking", "Shows balances")
  System_Ext(mail, "Email", "Sends notifications")
  Rel(customer, bank, "Uses", "HTTPS")
  Rel(bank, mail, "Sends mail", "SMTP")
```

### Class

```mermaid
classDiagram
  class Repo~T~ {
    <<interface>>
    +find(id: string) T
  }
  Repo <|.. UserRepo
  UserRepo "1" --> "0..*" User : returns
```

### ER

```mermaid
erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER {
    int id PK
    int customer_id FK
  }
```

### State

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> check : submit
  state check <<choice>>
  check --> Published : approved
  check --> Draft : rejected
  Published --> [*]
```

### Circuit breaker and other cycles

States on a ring, clockwise from the top. Flowchart syntax without subgraphs.
`circuitBreaker` colors Closed, Open and Half-open by meaning; on its own, without
any lines below it, it draws the standard diagram.

```mermaid
circuitBreaker
  HalfOpen[Half-open] -->|Success| Closed
  Closed -->|Too many failures| Open
  Open -->|Timeout elapsed| HalfOpen
  HalfOpen -.->|Failure| Open
```

For any other loop, use `cycle`. Best with 3 to 8 states:

```mermaid
cycle
  Plan --> Build --> Measure --> Learn --> Plan
```

### Gantt

```mermaid
gantt
  title Launch
  dateFormat YYYY-MM-DD
  section Build
    API :a1, 2026-01-05, 10d
    UI  :after a1, 5d
  section Ship
    Release :milestone, 2026-01-26, 0d
```

### Mindmap

Indentation sets the level. Exactly one root.

```mermaid
mindmap
  root((Product))
    Users
      Admins
    Billing
```

### Bar and line chart

One value per category. Name the series to get a legend. Leave the range off
`y-axis` to fit it to the values. Add `horizontal` after `xychart-beta` for
long category names.

```mermaid
xychart-beta
  title "Revenue"
  x-axis [Jan, Feb, Mar]
  y-axis "EUR (k)"
  bar "Actual" [42, 48, 61]
  line "Target" [50, 52, 55]
```

Add `stacked` after `xychart-beta` to show what a total is made of. `marker` draws
a line at one category, such as a release. For a value that was not measured,
write `null`, never `0` or a guess: it is listed under the chart. Text in quotes
after a value is drawn next to it, instead of the number.

```mermaid
xychart-beta stacked
  title "Errors: real vs noise"
  x-axis ["28 Dec", "29 Dec", "30 Dec"]
  y-axis "errors"
  bar "Real" [25, 120, 60]
  bar "Noise" [220, 180, null "log export failed"]
  marker "29 Dec" "Release 2.4"
```

### Stage timeline

How long each row took to reach each stage, on a log scale. Every value counts
from the start, not from the stage before. One value per stage; `null` if it was
not reached or not measured.

```mermaid
stageTimeline
  title "Time from first alert to each stage"
  unit minutes
  stages [Triage, "Human response", Ticket, Merge]
  row channel-a [2, 25, 60, 480]
  row channel-b [3, 90, 270, null]
```

### Timeline, pie, quadrant, journey, git graph

```mermaid
timeline
  title Releases
  2024 : v1
  2025 : v2 : Plugins
```

```mermaid
pie title Traffic
  "Search" : 62
  "Direct" : 38
```

```mermaid
quadrantChart
  title Effort and value
  x-axis Low effort --> High effort
  y-axis Low value --> High value
  Search: [0.3, 0.8]
```

```mermaid
journey
  title Sign-up
  section Start
    Open page: 5: User
    Fill form: 2: User
```

```mermaid
gitGraph
  commit
  branch feature
  commit id: "wip"
  checkout main
  merge feature tag: "v1.0"
```

## Not drawn

These give a warning, so leave them out: flowchart `click` and `linkStyle`,
sequence `rect` and `box` backgrounds,
class `namespace` frames, parallel state regions (`--`), mermaid themes and
any frontmatter or `%%{init}%%` setting other than `title`, `look`, `accent`, `highlight`, `notes` and `noteWidth`. For colors, use `--dark`, `classDef` and `style`.
Diagram types not shown above are not supported.
