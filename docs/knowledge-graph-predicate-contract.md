# Knowledge graph predicate contract v1

This contract defines the semantics required by the curated category-purpose inference rule.

## Predicates

- `is_a(entity, category)`: the entity is an instance of the category. It is a classification relation, not a claim that the entity has every possible property of every category member.
- `defines_function(category, function)`: the function is part of the category's defining role or intended function. This relation describes the category's meaning, not whether a particular instance can perform the function.
- `has_purpose(entity, function)`: the function is an intended purpose of the entity. It does not assert current capability, successful execution, reliability, or actual performance.

## Curated inference

Given:

- `is_a(X, Y)`
- `defines_function(Y, Z)`

the system may derive:

- `has_purpose(X, Z)`

The derived conclusion is limited to intended purpose. It must not be rewritten as a claim that X can perform Z or already performs Z.

The rule is valid only when both premise facts and the curated rule itself are active and verified. Its derivation must retain references to both premise fact IDs and the rule fact ID so later changes can invalidate or downgrade the conclusion.
