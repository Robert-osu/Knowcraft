# Social interaction rules

Knowcraft stores social interaction rules in the existing SQLite knowledge graph.
The runtime does not maintain a second social-rule database.

## Storage contract

A social rule is a current `GraphFact` with:

- `predicate = "logical_rule"`
- `value.schema = "knowcraft.social-interaction-rule"`
- `value.version = 1`
- a source channel from `pre-entered-knowledge`, `dialogue`, or `game-observation`
- a normal graph fact status and evidence history

The fact's `source` is authoritative for provenance. The runtime does not trust a
channel or author embedded in the rule value. Only rules returned by
`KnowledgeService.loadVerifiedLogicalRules()` are eligible for behavior.

## Rule shape

A one-step rule contains `id`, `priority`, `when.speechActs`, `goal`,
`action`, `responseAct`, and `rationale`.

A multi-step rule also contains `steps` (2–12 entries). Every step has a stable
`id`, its own `when.speechActs`, `goal`, `action`, and `responseAct`.
Every step after the first must declare `when.afterAssistantStep`, referencing
the immediately preceding step. Optional context conditions and exclusions use
the same safe path/operator contract as the baseline social catalog.

Example:

```json
{
  "schema": "knowcraft.social-interaction-rule",
  "version": 1,
  "id": "meeting-greeting",
  "priority": 20,
  "when": { "speechActs": ["Greeting"] },
  "goal": "establish-social-contact",
  "action": "return-greeting",
  "responseAct": "reciprocal-greeting",
  "rationale": "At the start of a meeting, a greeting is a common way to acknowledge the other person.",
  "steps": [
    {
      "id": "greet",
      "when": { "speechActs": ["Greeting"] },
      "goal": "establish-social-contact",
      "action": "return-greeting",
      "responseAct": "reciprocal-greeting"
    },
    {
      "id": "continue",
      "when": {
        "speechActs": ["Statement"],
        "afterAssistantStep": "greet"
      },
      "goal": "continue-social-contact",
      "action": "acknowledge-and-continue",
      "responseAct": "acknowledgement-response"
    }
  ]
}
```

The next step is selected only after the previous assistant response was recorded
with the same rule ID and step ID, and the next user speech act satisfies that
step's conditions. A completed sequence does not restart automatically.
The step metadata is persisted with dialogue turns and restored with the active
dialogue session.

## Verification gate

The memory editor creates social rules as `unverified` claims. It does not set
`verified` directly. A reviewer must:

1. Add supporting evidence with a source reference and independence group.
2. Explicitly accept or reject each evidence record.
3. Request fact verification.

The server recomputes direct evidence assessment. Verification is refused unless
there are at least two independent accepted supporting groups, the evidence
assessment is `supported`, the reliability level is at least 3, and no review is
due. This is an explicit review decision, not automatic promotion.

## Behavioral constraints

- Social rules describe typical conventions, not universal obligations.
- A rule may guide the next response but must not override a conflicting or
  higher-priority dialogue obligation.
- Equal-priority rules with incompatible outcomes remain ambiguous.
- A missing or unmatched next step does not cause repeated greetings or force
  the conversation to continue.
- The runtime preserves rule provenance and dialogue-step metadata.
- The current chat trigger is a recognized speech act (for example, the user
  says hello). Detecting a meeting from an external scene/game event requires
  that environment to provide an explicit social-situation event.
- This implementation executes explicit structured sequences. Automatic
  composition of a new sequence from several separate atomic social facts is a
  later reasoning capability, not claimed by this contract.

## Check

Run from the repository root:

```bash
node checks/assistant/social-interaction-sequence.check.cjs
```
