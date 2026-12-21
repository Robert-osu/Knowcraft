# Assistant response generation contract

## Core rule

Do not implement conversational behavior by adding ready-made answer strings, phrase tables, or branches that map a detected intent/question pattern directly to a fixed natural-language sentence.

This prohibition applies to greetings, small talk, identity replies, explanations, factual answers, and follow-up dialogue. A new conversational case must be implemented in the semantic response-generation pipeline, not by adding another canned reply to `assistant.js` or `conversational-response-generator.js`.

Fixed strings remain acceptable only for strictly operational UI feedback: errors, progress/status notifications, confirmations of an executed action, and concise requests for a genuinely missing required argument. They must not become a substitute for conversational generation or factual reasoning.

## Required direction

Use the following responsibility boundaries:

1. **Corrected input only** — all downstream interpretation starts from the typo-corrected text. Do not create a parallel interpretation path from the original message.
2. **Semantic analysis** — `engine/semantic-core.js` determines lexical, grammatical, discourse, and intent representations. It must pass structured meaning onward rather than choose a response sentence.
3. **Knowledge retrieval** — use the existing knowledge service / knowledge graph to retrieve relevant entities, facts, and relations when the response requires information. Preserve fact provenance and epistemic status; do not invent facts to fill gaps.
4. **Response planning** — select the communicative goal and the supported content from semantic intent, dialogue context, and retrieved knowledge. Keep fact selection separate from wording.
5. **Utterance planning** — represent the intended sentence as structured grammatical content using `engine/utterance-planner.js` and the existing grammar interfaces.
6. **Surface realization** — generate Russian word forms and sentence structure through `engine/syntax-generator.js`, `engine/russian-grammar.js`, and `engine/gf-rgl-adapter.js` / GF-RGL coverage. If the required construction is unsupported, report the coverage gap and extend the grammar; do not silently replace generation with a memorized sentence.
7. **Delivery** — `assistant.js` should coordinate stages and deliver the realized text. It should not own a library of conversational answers.

For fact-grounded responses, reuse the existing graph-backed path and its components (knowledge service, response planner, fact realizer, and response realizer) rather than copying facts into conversational templates. The graph supplies meaning/content; GF/RGL supplies grammatical construction and realization.

## Current transitional locations

The following code still contains fixed conversational text and is not the target design:

- `app/static/assistant/assistant.js`
  - `respond_with_greeting` currently emits a hardcoded greeting. Keep it only as a temporary compatibility placeholder; migrate greeting handling into semantic response generation.
  - The `conversationalResponseGenerator.generate(...)` call is a transitional fallback. Do not add new fixed-answer branches around it.
- `app/static/assistant/engine/conversational-response-generator.js`
  - Existing greeting, small-talk, and other fixed-text branches are legacy transitional behavior. Replace them with structured response planning and grammatical realization; do not expand the phrase list.

## Implementation destination

The next implementation work belongs in the response-generation layer, integrating:

- `engine/semantic-core.js` — semantic act and structured intent;
- the existing knowledge service / graph — relevant facts and relations with provenance;
- `engine/utterance-planner.js` — structured sentence/utterance plan;
- `engine/syntax-generator.js` and `engine/gf-rgl-adapter.js` — grammatical realization;
- `assistant.js` — orchestration and delivery only.

This document records the architectural constraint; it does not claim that the complete pipeline is already implemented.
