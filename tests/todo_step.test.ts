import { expect, it } from "vite-plus/test";
import { quoteStep } from "../src/todoStep.ts";

const BEFORE = "The steps before it, named here, not quoted (each is its own todo):";

it("a number names one whole label, on a heading or a bold paragraph, never one inside a fence", () => {
  const doc = `# Run
## 4. Deploy
  ~~~
## 5. In a fence
  ~~~

**4.1 Build,** then wait
**6 Not** a paragraph of its own

**4a, Check**

**3rd party** keys

**9**

#### 8ab

####### 7.1`;
  const text = (key: string) => quoteStep(doc, key).text?.split("The step:\n\n")[1];
  expect(text("4")).toBe(doc.slice(doc.indexOf("## 4.")));
  expect(text("4.1")).toBe("**4.1 Build,** then wait\n**6 Not** a paragraph of its own");
  expect(text("4a")).toBe("**4a, Check**\n\n**3rd party** keys");
  expect(text("9")).toBe("**9**");
  expect(text("7.1")).toBe("####### 7.1");
  for (const key of ["5", "6", "8", "8a", "7", "4.", "4.1 Build", "3rd-party-keys"])
    expect(quoteStep(doc, key)).toEqual({ found: [] });
});

it("a step carries its nearest section's lead and only the first paragraph of each step before it there", () => {
  const doc = `## 1 Old

### 1.1 Elsewhere

## 2 New
From the main checkout.
\t
### 2.1 Build
now

Not quoted.

#### 2.1.1 Deeper

### 2.2 Probe
### 2.3 Start

Whole,

#### with what is under it
\x20
## 3 After`;
  expect(quoteStep(doc, "2.3").text).toBe(`Its section:

## 2 New
From the main checkout.

${BEFORE}

### 2.1 Build
now

### 2.2 Probe

The step:

### 2.3 Start

Whole,

#### with what is under it`);
});

it("a heading's anchor keeps its letters in any script, and one that several share names none", () => {
  const doc = "# Vérifier l'accès (été_1-a)\n\ntext\n\n# Same\n\n# Same!";
  expect(quoteStep(doc, "vérifier-laccès-été_1-a").text).toBe("The step:\n\n# Vérifier l'accès (été_1-a)\n\ntext");
  expect(quoteStep(doc, "same")).toEqual({ found: ["5: # Same", "7: # Same!"] });
});
