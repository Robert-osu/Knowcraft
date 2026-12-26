/*
 * Разрешение конкурирующих синтаксических интерпретаций.
 * Сопоставляет core-role signatures, проверенные факты и прошлые реплики,
 * не превращая обычные диалоговые упоминания в доказательства.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticParseResolution({ morphologyEngine } = {}) {
    if (!morphologyEngine || typeof morphologyEngine.analyzeSentence !== "function") {
      throw new Error("Semantic parse resolution requires morphology analysis.");
    }

      function normalizeCoreRoleAssignment(parse, sourceTokens) {
        const roles = [];
        const canonicalRole = role => ({
          "wh-subject": "subject",
          "implicit-subject": "subject",
          "wh-object": "object",
          "relative-object": "object"
        }[role] || role);
        for (const raw of parse?.roles || []) {
          const role = canonicalRole(raw.role);
          if (!["subject", "predicate", "object", "topic", "location", "source", "goal", "recipient", "instrument", "manner", "cause", "agent",
            "reference", "theme", "action", "effect_event", "proposition", "ability", "question"].includes(role)) continue;
          const start = Number(raw.tokenStart), end = Number(raw.tokenEnd);
          if (raw.role === "implicit-subject" && start === -1 && end === -1) {
            const lemma = raw.lemma
              ? String(raw.lemma).toLocaleLowerCase("ru").replace(/ё/g, "е") : null;
            if (lemma) roles.push({
              role: "subject", lemma, tokenStart: -1, tokenEnd: -1,
              grammaticalCase: "nominative", surface: null, sourceSpan: null, implicit: true
            });
            continue;
          }
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) continue;
          const indexes = [];
          for (let index = start; index <= end; index++) indexes.push(index);
          const isVerb = role === "predicate";
          const allowed = isVerb ? ["verb"] : ["noun", "pronoun"];
          const searchIndexes = isVerb ? indexes : [...indexes].reverse();
          let head = null, reading = null;
          for (const index of searchIndexes) {
            head = sourceTokens.find(token => Number(token.index) === index) || null;
            const readings = head?.candidates || head?.readings || [];
            const matches = readings.filter(item => allowed.includes(item.partOfSpeech));
            if (!matches.length) continue;
            const exact = raw.lemma
              ? matches.filter(item => String(item.lemma || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
                === String(raw.lemma).toLocaleLowerCase("ru").replace(/ё/g, "е"))
              : matches;
            if (exact.length === 1) { reading = exact[0]; break; }
            if (!raw.lemma && matches.length === 1) { reading = matches[0]; break; }
          }
          const lemma = raw.lemma || reading?.lemma || null;
          roles.push({
            role,
            lemma: lemma ? String(lemma).toLocaleLowerCase("ru").replace(/ё/g, "е") : null,
            tokenStart: start,
            tokenEnd: end,
            grammaticalCase: raw.grammaticalCase || reading?.features?.case || null,
            surface: head?.surface || null,
            sourceSpan: head?.span ? { ...head.span } : null,
            ...(Number.isInteger(raw.predicateTokenStart) ? { predicateTokenStart: raw.predicateTokenStart } : {}),
            ...(raw.predicateLemma ? { predicateLemma: String(raw.predicateLemma).toLocaleLowerCase("ru").replace(/ё/g, "е") } : {})
          });
        }
        const unique = new Map();
        for (const role of roles) {
          const key = role.role + ":" + role.tokenStart + ":" + role.tokenEnd + ":" + (role.predicateTokenStart ?? "");
          if (!unique.has(key)) unique.set(key, role);
        }
        const roleOrder = ["subject", "predicate", "object", "topic", "location", "source", "goal",
          "recipient", "instrument", "manner", "cause", "agent", "reference", "theme", "action",
          "effect_event", "proposition", "ability", "question"];
        return [...unique.values()].sort((a, b) =>
          (roleOrder.indexOf(a.role) < 0 ? roleOrder.length : roleOrder.indexOf(a.role))
          - (roleOrder.indexOf(b.role) < 0 ? roleOrder.length : roleOrder.indexOf(b.role)));
      }
    
      function coreRoleSignature(roles) {
        const subjects = (roles || []).filter(role => role.role === "subject" && role.lemma)
          .map(role => ({ lemma: role.lemma, tokenStart: role.tokenStart }));
        const predicates = (roles || []).filter(role => role.role === "predicate" && role.lemma)
          .map(role => ({ lemma: role.lemma, tokenStart: role.tokenStart }))
          .sort((left, right) => left.tokenStart - right.tokenStart);
        const argumentsList = (roles || []).filter(role =>
          ["object", "location", "source", "goal", "recipient", "instrument", "manner", "cause", "agent", "theme"].includes(role.role)
          && role.lemma
        ).map(role => ({
          role: role.role, lemma: role.lemma, tokenStart: role.tokenStart,
          predicateTokenStart: role.predicateTokenStart ?? null
        })).sort((left, right) => left.tokenStart - right.tokenStart || left.role.localeCompare(right.role));
        if (!predicates.length) return null;
        return JSON.stringify({ subjects, predicates, arguments: argumentsList });
      }
    
      async function resolveContextualParseAlternatives(parses, tokens, correctedText, context) {
        if (!Array.isArray(parses) || parses.length < 2) {
          return { parses, status: "not-needed", method: null, alternatives: [], evidence: [] };
        }
        const candidates = parses.map(parse => {
          const roles = normalizeCoreRoleAssignment(parse, tokens);
          return { parse, roles, signature: coreRoleSignature(roles) };
        }).filter(item => item.signature);
        const signatures = [...new Set(candidates.map(item => item.signature))];
        if (signatures.length < 2) {
          return { parses, status: "not-needed", method: null, alternatives: [], evidence: [] };
        }
    
        const normalizeText = value => String(value || "").toLocaleLowerCase("ru")
          .replace(/ё/g, "е").replace(/[^\p{L}\p{N}-]+/gu, " ").trim().replace(/\s+/gu, " ");
        const current = normalizeText(correctedText);
        const recentTurns = [...(context?.recent || [])];
        // The current corrected message is already in memory by the time the
        // semantic event runs. Remove only its newest matching turn; an older
        // identical utterance remains legitimate dialogue evidence.
        for (let index = recentTurns.length - 1; index >= 0; index--) {
          if (normalizeText(recentTurns[index]?.text) === current) {
            recentTurns.splice(index, 1);
            break;
          }
        }
        const recent = recentTurns.filter(turn =>
          typeof turn?.text === "string" && normalizeText(turn.text)
        ).slice(-6);
        const support = new Map(signatures.map(signature => [signature, []]));
        // Only explicitly verified, structured relations may contribute direct
        // fact evidence. Ordinary dialogue-memory summaries are not proof.
        for (const fact of context?.facts || []) {
          const relation = fact?.semanticRelation || fact?.relation
            || (fact?.subject && fact?.predicate && fact?.object ? fact : null);
          const status = relation?.status || fact?.epistemicStatus || fact?.status;
          if (status !== "verified" || !relation?.subject || !relation?.predicate || !relation?.object) continue;
          const signature = JSON.stringify([
            { role: "subject", lemma: normalizeText(relation.subject) },
            { role: "predicate", lemma: normalizeText(relation.predicate) },
            { role: "object", lemma: normalizeText(relation.object) }
          ]);
          if (support.has(signature)) support.get(signature).push({
            role: "verified-memory-fact",
            timestamp: fact.sourceTurn || relation.sourceTurn || null,
            basis: "explicit-verified-subject-predicate-object"
          });
        }
        for (const turn of recent) {
          try {
            const previous = await morphologyEngine.analyzeSentence(turn.text, { parse: true });
            const previousParses = Array.isArray(previous?.syntax?.parses) ? previous.syntax.parses : [];
            const full = previousParses.filter(parse => !(parse.unconsumedTokenIndexes || []).length);
            const pool = full.length ? full : previousParses;
            if (!pool.length) continue;
            const score = Math.max(...pool.map(parse => Number(parse.score) || 0));
            const top = pool.filter(parse => (Number(parse.score) || 0) === score);
            const previousSignatures = new Set(top.map(parse =>
              coreRoleSignature(normalizeCoreRoleAssignment(parse, previous.tokens || []))
            ).filter(Boolean));
            for (const signature of previousSignatures) {
              if (support.has(signature)) support.get(signature).push({
                role: turn.role || "dialogue",
                timestamp: turn.timestamp || null,
                basis: "matching-subject-predicate-object"
              });
            }
          } catch (error) {
            // A prior turn that cannot be parsed is not evidence for either reading.
          }
        }
    
        const alternatives = signatures.map(signature => ({
          signature,
          roles: candidates.find(item => item.signature === signature)?.roles || [],
          supportingTurns: (support.get(signature) || []).length
        })).sort((a, b) => b.supportingTurns - a.supportingTurns);
        const best = alternatives[0], second = alternatives[1];
        if (best?.supportingTurns > 0
          && (!second || best.supportingTurns > second.supportingTurns)) {
          const selected = candidates.filter(item => item.signature === best.signature);
          return {
            parses: selected.map(item => item.parse),
            status: "resolved",
            method: "matching-prior-dialogue-role-assignment",
            selectedRoles: best.roles,
            selectedSignature: best.signature,
            alternatives,
            topicContext: context?.topic || null,
            evidence: support.get(best.signature) || []
          };
        }
        return {
          parses,
          status: "unresolved",
          method: "dialogue-evidence-insufficient-or-tied",
          alternatives,
          topicContext: context?.topic || null,
          evidence: []
        };
      }
    

    return Object.freeze({
      normalizeCoreRoleAssignment, coreRoleSignature, resolveContextualParseAlternatives
    });
  }
  root.SemanticParseResolution = Object.freeze({ create: createSemanticParseResolution });
})();
