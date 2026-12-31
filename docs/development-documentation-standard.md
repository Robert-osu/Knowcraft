# Knowcraft Development Documentation Standard

Status: **Active project-wide development rule**  
Scope: all Knowcraft subsystems, not only the server runtime.

Documentation and source comments are part of implementation. They must describe the current repository state and accepted decisions, not an aspirational or historical version of the system.

## 1. Documentation layers

| Layer | Purpose | Expected location |
|---|---|---|
| Project architecture | Product/system boundaries, accepted global decisions, major dependencies | Relevant architecture documents under `docs/` |
| Subsystem contract | Responsibilities, data flow, invariants, interfaces, failure behavior | Focused subsystem design/contract documents |
| Module responsibility | Why a module exists, what it owns, dependencies, status, next boundary | Module docstring using ROLE/FLOW/LEVELS/STATUS/NEXT/LIMITS where useful |
| Mechanism comment | Explain a non-obvious invariant, ordering constraint, safety boundary, or failure mode | Beside the enforcing code |
| Roadmap | Ordered work, dependencies, acceptance criteria, and open decisions | The owning subsystem roadmap |
| Verification record | What was actually inspected or executed, where, and with what result | Audit/verification document or task record |

Do not create duplicate sources of truth. A focused document owns the detailed contract; higher-level documents summarize it and link to it.

## 2. Status vocabulary

Use status labels precisely and consistently:

- **DESIGNED** — an accepted contract or design exists; implementation may not exist.
- **PARTIAL** — some implementation exists, but an explicitly listed integration or guarantee remains incomplete.
- **IMPLEMENTED IN SOURCE** — the relevant code path exists in the repository; this alone does not prove it works in the target environment.
- **VERIFIED** — the named check was actually executed against the stated code/environment and passed. Always record the scope and date.
- **DEPLOYED** — the change is present in the named target environment. Deployment must not be inferred from a source commit.
- **DEFERRED** — intentionally excluded until a stated condition is met.
- **RETIRED** — no longer active; identify the replacement and migration/removal status.

Avoid an unqualified “done”, “complete”, or “working” when the evidence only establishes source implementation.

## 3. Required synchronization on every change

Before finishing a code or architecture task:

1. Update the owning module's responsibility/status comment when its role, flow, dependencies, guarantees, or next task changed.
2. Update the subsystem contract when data shapes, API, event schema, transaction boundary, ownership, lifecycle, or failure behavior changed.
3. Update higher-level architecture summaries when an accepted decision or system boundary changed.
4. Update the roadmap and acceptance criteria when progress, dependencies, ordering, or open work changed.
5. Update examples, diagrams, tables, and cross-links affected by the change.
6. Search the repository for old terminology, stale statuses, duplicated claims, and references to the previous behavior.
7. Record verification honestly: static inspection, tests, runtime checks, database/migration checks, and deployment are separate evidence classes.

A documentation-only correction must not be described as a code change. A source-only change must not leave affected contracts and status comments stale.

## 4. Module comment format

For substantial modules, use concise metadata:

- **ROLE:** the module's single responsibility.
- **FLOW:** the normal path through the module.
- **LEVELS:** the architecture and subsystem contracts it implements.
- **STATUS:** what exists in source and what remains incomplete.
- **NEXT:** the next concrete integration or guarantee, not a generic improvement wish.
- **LIMITS:** what the module does not guarantee, trust boundaries, and deployment/runtime caveats.

Use local comments for non-obvious behavior only. Do not turn comments into a copy of the roadmap or retain obsolete implementation history in source.

## 5. Evidence and honesty rules

- Source code present is not deployment evidence.
- A migration file present is not evidence that the migration ran.
- A privilege guard present is not evidence that effective privileges were checked on the target database.
- A test file present is not evidence that tests passed.
- Static inspection must be labeled static inspection.
- If a check was not run, say so; do not imply success.
- Do not run tests, CI, migrations, or runtime operations without the project's explicit authorization for that task.

## 6. Definition of Done

A task is not documentation-complete until the implementation and all affected documentation layers agree. Before closing the task, report:

- files/code areas changed;
- architecture or contract decisions changed, if any;
- remaining gaps and deferred work;
- checks actually performed and checks not performed.

The rule applies to gameplay, server runtime, assistant/semantic systems, persistence, rendering, UI, tools, and operational scripts alike.
