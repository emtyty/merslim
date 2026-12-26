// End-to-end example: parse a mermaid-style source string, build a
// self-contained SVG **and** a Unicode-box-drawing ASCII rendering, and
// write both to disk. Run with:
//
//   npm install && npm start
//
// One `.svg` plus one `.txt` per diagram type lands in ./out/.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asciiFromIR, parseToIR, svgFromIR } from 'merslim/headless';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'out');

const SAMPLES: { name: string; source: string }[] = [
  {
    name: 'flowchart',
    source: `flowchart LR
      A[Receive<br/>order] --> B{Payment<br/>OK?}
      B -- yes --> C[Ship<br/>package]
      B -- no --> D[Cancel<br/>and refund]
      C --> E((Done))
      D --> E`,
  },
  {
    name: 'br-demo',
    source: `flowchart TB
      R[Rect line one<br/>rect line two] --> D{Diamond<br/>two lines?}
      D -- yes --> S((Start<br/>here))
      D -- no --> DB[(DB rows<br/>cached)]
      S --> Q[[Queue<br/>worker pool]]
      DB --> Q`,
  },
  {
    name: 'class',
    source: `classDiagram
      class Animal {
        <<abstract>>
        +String name
        +makeSound() void
      }
      class Dog { +bark() void }
      class Cat { +purr() void }
      Animal <|-- Dog
      Animal <|-- Cat`,
  },
  {
    name: 'er',
    source: `erDiagram
      CUSTOMER ||--o{ ORDER : places
      ORDER ||--|{ LINE_ITEM : contains
      CUSTOMER {
        string name
        string email PK
      }
      ORDER {
        int id PK
        int customer_id FK
      }
      LINE_ITEM {
        int order_id FK
        string sku
        int qty
      }`,
  },
  {
    name: 'er-br',
    source: `erDiagram
      TASK ||..o{ CROSS_TASK_REJECTION_RECORD : "captures from-task and<br/>to-task on every reject"
      TASK ||..o{ TASK_ASSET_LINK : "lists each task's<br/>input and output assets"
      TASK_ASSET_LINK }o..|| PER_ASSET_REJECTION_MARKER : "the marker<br/>lives on the asset"
      ASSET_LIFECYCLE ||--o{ PER_ASSET_REJECTION_MARKER : "one marker row<br/>per asset stage"
      WORK_UNIT ||--o{ TASK : "tasks belong<br/>to a work unit"
      WORK_UNIT ||--o{ REVIEWER_SELECTION_RECORD : "records the<br/>reviewer's per-asset picks"`,
  },
  {
    name: 'pie',
    source: `pie showData
      title Traffic sources
      "Search" : 62.5
      "Direct" : 22.3
      "Social" : 15.2`,
  },
  {
    name: 'quadrant',
    source: `quadrantChart
      title Reach vs Engagement
      x-axis Low Reach --> High Reach
      y-axis Low Engagement --> High Engagement
      quadrant-1 Stars
      quadrant-2 Niche
      quadrant-3 Underperformers
      quadrant-4 Mass appeal
      Campaign A: [0.8, 0.9]
      Campaign B: [0.2, 0.6]
      Campaign C: [0.7, 0.3]`,
  },
  {
    name: 'xychart',
    source: `xychart-beta
      title "Revenue and target"
      x-axis [Jan, Feb, Mar, Apr, May, Jun]
      y-axis "EUR (k)"
      bar "Online" [42, 48, 61, 58, 72, 85]
      bar "Stores" [55, 51, 49, 52, 47, 44]
      line "Target" [50, 52, 55, 58, 62, 66]`,
  },
  {
    name: 'journey',
    source: `journey
      title My morning
      section Wake up
        Open eyes: 5: Me
        Brew coffee: 4: Me, Cat
      section Get to work
        Commute: 2: Me
        Stand-up: 3: Me, Team`,
  },
  {
    name: 'gantt',
    source: `gantt
      title Project plan
      dateFormat YYYY-MM-DD
      section Design
        Wireframes :a1, 2026-01-01, 7d
        Mockups    :after a1, 5d
      section Build
        Backend    :crit, 2026-01-15, 14d
        Frontend   :active, 2026-01-15, 14d
      section Ship
        Launch     :milestone, 2026-02-01, 0d`,
  },
  {
    name: 'timeline',
    source: `timeline
      title History of the Web
      section Pre-2000
        1989 : Tim Berners-Lee invents the Web
        1993 : Mosaic browser
      section 2000s
        2003 : MySpace
        2004 : Facebook : Gmail
      section 2010s
        2010 : Instagram
        2016 : TikTok`,
  },
  {
    name: 'gitGraph',
    source: `gitGraph
      commit
      commit
      branch develop
      checkout develop
      commit id: "wip"
      commit tag: "alpha"
      checkout main
      merge develop tag: "v1.0"`,
  },
  {
    name: 'architecture',
    source: `architecture-beta
      group api(cloud)[API Cluster]
      service web(server)[Web] in api
      service api_svc(server)[API] in api
      service db(database)[Postgres]
      service cache(disk)[Redis]
      web:R --> L:api_svc
      api_svc:R --> L:db
      api_svc:B --> T:cache`,
  },
  {
    name: 'c4-context',
    source: `C4Context
      title System Context — Internet Banking
      Person(customer, "Customer", "A bank customer")
      System(banking, "Internet Banking", "Allows customers to view accounts")
      System_Ext(email, "Email System", "Sends notifications")
      Rel(customer, banking, "Uses", "HTTPS")
      Rel(banking, email, "Sends emails", "SMTP")`,
  },
  {
    name: 'sequence',
    source: `sequenceDiagram
      autonumber
      actor U as User
      participant A as API
      U->>+A: POST /orders
      alt in stock
        A-->>U: 201 Created
      else sold out
        A-->>-U: 409 Conflict
      end`,
  },
  {
    name: 'state',
    source: `stateDiagram-v2
      [*] --> Draft
      Draft --> check : submit
      state check <<choice>>
      check --> Published : approved
      check --> Draft : rejected
      Published --> [*]`,
  },
  {
    name: 'mindmap',
    source: `mindmap
      root((Product))
        Users
          Admins
        Billing`,
  },
];

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  for (const { name, source } of SAMPLES) {
    const parsed = await parseToIR(source);
    if (!parsed.ok) {
      console.error(`✗ ${name}: parse failed (${parsed.error})`);
      process.exitCode = 1;
      continue;
    }
    for (const w of parsed.warnings) console.warn(`! ${name}:${w.line}: ${w.message}`);
    const svg = svgFromIR(parsed.ir);
    const svgPath = join(OUT_DIR, `${name}.svg`);
    await writeFile(svgPath, svg, 'utf8');

    const ascii = asciiFromIR(parsed.ir);
    if (ascii !== null) {
      const txtPath = join(OUT_DIR, `${name}.txt`);
      await writeFile(txtPath, ascii, 'utf8');
      console.log(
        `✓ ${name}  →  ${svgPath} (${svg.length.toLocaleString()} bytes) + ${txtPath} (${ascii.length.toLocaleString()} chars)`
      );
    } else {
      console.log(`✓ ${name}  →  ${svgPath} (${svg.length.toLocaleString()} bytes) [no ASCII builder]`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
