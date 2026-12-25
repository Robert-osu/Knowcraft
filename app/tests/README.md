# Assistant semantic pipeline integration test

Run from the repository root with Node.js 18 or newer:

```bash
node --test app/tests/assistant-semantic-pipeline.test.cjs
```

This is an integration test, not a source-text/regular-expression smoke test. It loads the real assistant modules in the order declared by `assistant-module-registry.js`, initializes the real GF/RGL adapter, morphology engine, syntax parser and semantic core, then sends every original corpus prompt directly to `semanticCore.analyze()`.

For each of the 29 prompts it checks, before any answer is generated:

1. The exact prompt survives unchanged as the corrected canonical text.
2. The production morphology engine returns lexical tokens.
3. The production syntax parser is actually invoked. Its compact stage result is checked on `SemanticAnalysis.syntax`; normalized alternatives and diagnostics are checked on `SemanticMessage.syntax`.
4. The semantic core returns a valid semantic-analysis envelope, SemanticMessage, intent and semantic-role collection. A discourse act may remain explicitly unresolved (`speechAct: null`) when the available evidence is insufficient; the test does not convert that into a false success.

Each subtest prints a diagnostic record with lexical/syntax statuses, parser alternative counts, diagnostics, discourse act and semantic-role counts. A parser status such as `partial` or `unparsed` is reported as a result of that case; the test does not falsely treat module presence as successful parsing. Missing stages, malformed outputs, runtime exceptions and silent parser bypasses fail the test. Background maintenance timers are unreferenced so they cannot keep the Node test process alive after the assertions finish.

The suite deliberately stops at the semantic-analysis boundary and does not invent expected answers or canned fixtures. Full response planning, realization and multi-turn conversation are exercised separately by:

```bash
node --test tests/assistant-dialogue.integration.test.cjs
```

Run both integration suites together:

```bash
node --test app/tests/assistant-semantic-pipeline.test.cjs tests/assistant-dialogue.integration.test.cjs
```
