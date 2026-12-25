# Assistant semantic pipeline checks

Run from the repository root with Node.js 18 or newer:

```bash
node --test app/tests/assistant-semantic-pipeline.test.cjs
```

The test file uses only Node's built-in `node:test`, `assert`, and `fs` modules. No npm install or package manifest is required.

## What this currently checks

- 29 distinct Russian prompts are retained as separate cases, grouped by the function they are intended to exercise.
- The registered runtime contains the lexical, syntax, question, semantic, response-planning, and response-realization modules.
- The semantic core receives corrected text and constructs a structured semantic-analysis result.
- The turn runtime persists the complete semantic trace before optional claim extraction.
- The old undefined `words[index]` reference is not present in question polarity parsing.

## Important scope

This is a Node-based **static contract smoke test**, not a browser/runtime integration test. It does not submit the 29 prompts to the running assistant and does not claim that answers are generated correctly. The current semantic core is initialized inside the browser with the full GF/RGL, morphology, memory, and application runtime; invoking it in bare Node would require a browser-backed integration environment and the real application assets. The prompt corpus is kept intact for that next integration layer: no prompt rewriting, synonym substitution, or canned answer fixtures are used.
