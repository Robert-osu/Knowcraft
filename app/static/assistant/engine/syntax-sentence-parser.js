/*
 * Основной sentence parser: LexicalLattice -> NP/VP alternatives -> SyntaxParse.
 * Сохраняет альтернативы, роли, coverage, score и unconsumed token indexes.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSyntaxSentenceParser({tokenCandidates,nounPhrases,finiteVerbReading,agreementScore,parseVerbFrames,buildVerb,collectParticipleAdverbials,selectTenseName,parseWhQuestion,getGrammar,getMorphology,realizeStructure,normalize,projectAdverbialRoles}={}) {
    const required=[tokenCandidates,nounPhrases,finiteVerbReading,agreementScore,parseVerbFrames,buildVerb,collectParticipleAdverbials,selectTenseName,parseWhQuestion,getGrammar,getMorphology,normalize,projectAdverbialRoles];
    if(required.some(value=>typeof value!=="function")||typeof realizeStructure!=="function") throw new Error("Syntax sentence parser dependencies are incomplete.");

      function coordinatedVerbReadings(candidateSets, tokens) {
        const readings = [];
        for (let index = 0; index < candidateSets.length; index++) {
          const finite = candidateSets[index].filter(finiteVerbReading);
          if (finite.length > 1) return null;
          if (finite.length === 1) readings.push({ index, reading: finite[0] });
        }
        if (readings.length < 2) return null;
        for (let index = 1; index < readings.length; index++) {
          const connectorIndex = readings[index].index - 1;
          const connector = normalize(tokens[connectorIndex]?.normalized || tokens[connectorIndex]?.surface);
          if (connector !== "и") return null;
          readings[index].connectorIndex = connectorIndex;
        }
        return readings;
      }

      async function parseCoordinatedVerbGroup(lattice, tokens, candidateSets, nps, grammar, morphology, options) {
        if (typeof grammar.mkConjVP !== "function") return [];
        const chain = coordinatedVerbReadings(candidateSets, tokens);
        if (!chain) return [];
        const first = chain[0];
        const subjects = nps.filter(np => np.grammaticalCase === "nominative"
          && (np.end < first.index || np.start > first.index))
          .map(np => ({ ...np, agreement: agreementScore(np, first.reading.features),
            positionScore: np.end < first.index ? 0.15 : 0 }))
          .filter(np => np.agreement > -1)
          .sort((left, right) => right.agreement + right.positionScore - left.agreement - left.positionScore
            || Math.abs(left.start - first.index) - Math.abs(right.start - first.index)
            || right.score - left.score);
        if (!subjects.length && first.reading.features?.person === 2 && first.reading.features?.tense !== "past") {
          const tree = grammar.mkImplicitSubject?.(first.reading.features);
          if (tree?.pronoun?.lemma) subjects.push({
            tree, start: -1, end: -1, grammaticalCase: "nominative", implicit: true,
            agreement: agreementScore({ tree }, first.reading.features), positionScore: 0, score: 0
          });
        }
        const results = [];
        for (const subject of subjects) {
          const segmentAlternatives = [];
          let valid = true;
          for (let memberIndex = 0; memberIndex < chain.length; memberIndex++) {
            const member = chain[memberIndex];
            if (agreementScore(subject, member.reading.features) <= -1) { valid = false; break; }
            const start = member.index;
            const end = memberIndex + 1 < chain.length
              ? chain[memberIndex + 1].connectorIndex : tokens.length;
            if (end <= start) { valid = false; break; }
            const segmentTokens = tokens.slice(start, end);
            const segmentCandidates = candidateSets.slice(start, end);
            const segmentNps = nps.filter(np => np.start >= start && np.end < end
              && !(np.start <= subject.end && np.end >= subject.start))
              .map(np => ({ ...np, start: np.start - start, end: np.end - start }));
            const implicitSubject = { ...subject, start: -1, end: -1, implicit: true };
            const segmentLattice = {
              ...lattice,
              tokens: segmentTokens,
              source: segmentTokens.map(token => token.surface || token.normalized || "").join(" ")
            };
            const alternatives = await parseVerbFrames(
              member.reading, 0, segmentLattice, segmentTokens, segmentCandidates,
              segmentNps, implicitSubject, grammar, morphology, options
            );
            if (!alternatives.length) { valid = false; break; }
            segmentAlternatives.push(alternatives.slice(0, 8).map(item => ({
              ...item,
              globalConsumed: new Set([...item.consumed].map(index => index + start)),
              globalVerbIndex: member.index,
              reading: member.reading,
              segmentStart: start,
              segmentEnd: end
            })));
          }
          if (!valid || segmentAlternatives.length !== chain.length) continue;
          const chosen = [];
          const build = async memberIndex => {
            if (results.length >= 32) return;
            if (memberIndex < segmentAlternatives.length) {
              for (const alternative of segmentAlternatives[memberIndex]) {
                chosen.push(alternative);
                await build(memberIndex + 1);
                chosen.pop();
                if (results.length >= 32) break;
              }
              return;
            }
            const ownership = new Set();
            for (const item of chosen) {
              for (const index of item.globalConsumed) {
                if (ownership.has(index)) return;
                ownership.add(index);
              }
            }
            for (const item of chain) {
              if (ownership.has(item.connectorIndex)) return;
              ownership.add(item.connectorIndex);
            }
            if (!subject.implicit) {
              for (let index = subject.start; index <= subject.end; index++) ownership.add(index);
            }
            const coordinated = grammar.mkConjVP(chosen.map(item => item.tree), "и");
            if (!coordinated) return;
            const subjectTree = first.reading.features?.tense !== "past"
              && ["я", "ты"].includes(subject.tree.pronoun?.lemma)
              ? { ...subject.tree, agreement: { ...subject.tree.agreement, gender: null },
                  features: { ...subject.tree.features, gender: null }, animate: true }
              : subject.tree;
            const clause = grammar.mkCl(subjectTree, coordinated, {
              features: first.reading.features, punctuation: /[?？]\s*$/u.test(lattice.source)
                ? "?" : "."
            });
            if (!clause) return;
            const tense = grammar.mkTense(selectTenseName(first.reading.features?.tense));
            const anteriority = grammar.mkAnteriority("ASimul");
            const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
            const polarity = grammar.mkPolarity("PPos");
            const tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
            if (!tree) return;
            const roles = [{
              role: subject.implicit ? "implicit-subject" : "subject",
              tokenStart: subject.start, tokenEnd: subject.end,
              lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null
            }];
            const argumentRoles = [], adverbialRoles = [];
            const findNominalHead = (value, seen = new Set()) => {
              if (!value || typeof value !== "object" || seen.has(value)) return null;
              seen.add(value);
              if (["N", "Pron", "PN"].includes(value.category) && value.lemma) return value.lemma;
              for (const child of Object.values(value)) {
                const found = findNominalHead(child, seen);
                if (found) return found;
              }
              return null;
            };
            for (const item of chosen) {
              const globalConsumed = [...item.globalConsumed];
              roles.push({
                role: "predicate", tokenStart: item.globalVerbIndex, tokenEnd: item.globalVerbIndex,
                lemma: item.reading.lemma
              });
              for (let frameIndex = 0; frameIndex < (item.verb?.complements || []).length; frameIndex++) {
                const frame = item.verb.complements[frameIndex];
                if (!frame?.role) continue;
                const complement = item.tree?.complements?.[frameIndex];
                const phrase = complement?.category === "PP" ? complement.phrase : complement;
                const lemma = findNominalHead(phrase);
                if (!lemma) continue;
                const np = nps.find(candidate => candidate.tree === phrase);
                const headIndexes = globalConsumed.filter(tokenIndex =>
                  candidateSets[tokenIndex]?.some(candidate =>
                    ["noun", "pronoun"].includes(candidate.partOfSpeech)
                    && normalize(candidate.lemma) === normalize(lemma)
                  )
                ).sort((left, right) => left - right);
                const headIndex = headIndexes[headIndexes.length - 1];
                if (!Number.isInteger(headIndex)) continue;
                const prepMatch = frame.preposition
                  ? grammar.matchPrepositionBefore(tokens, np?.start ?? headIndex, frame.case, frame.preposition)
                  : null;
                argumentRoles.push({
                  role: frame.role,
                  tokenStart: prepMatch?.start ?? np?.start ?? headIndex,
                  tokenEnd: np?.end ?? headIndex,
                  lemma, grammaticalCase: frame.case || null,
                  predicateTokenStart: item.globalVerbIndex,
                  predicateLemma: item.reading.lemma
                });
              }
              adverbialRoles.push(...projectAdverbialRoles(item, tokens, candidateSets, grammar, nps)
                .map(role => ({ ...role, predicateTokenStart: item.globalVerbIndex, predicateLemma: item.reading.lemma })));
            }
            roles.push(...argumentRoles, ...adverbialRoles);
            const coveredRoles = [...argumentRoles, ...adverbialRoles];
            for (const index of ownership) {
              if ((index >= subject.start && index <= subject.end)
                || coveredRoles.some(role => index >= role.tokenStart && index <= role.tokenEnd)
                || roles.some(role => role.role === "predicate" && role.tokenStart === index)) continue;
              roles.push({ role: "complement-or-adverbial", tokenStart: index, tokenEnd: index });
            }
            const surface = await realizeStructure?.(tree);
            const consumed = [...ownership].sort((left, right) => left - right);
            results.push({
              id: "coordinated-" + chain.map(item => item.index + "-" + item.reading.lemma).join("-")
                + "-s" + subject.start + "-a" + chosen.map(item => [...item.globalConsumed].sort((a,b)=>a-b).join(".")).join("_"),
              score: Math.round((consumed.length / tokens.length * 0.75
                + Math.min(1, subject.agreement / 2.3) * 0.25) * 1000) / 1000,
              tree, surface: surface || null, roles,
              consumedTokenIndexes: consumed,
              unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !ownership.has(index)),
              verbGroups: chosen.map(item => ({
                lemma: item.reading.lemma, tokenIndex: item.globalVerbIndex,
                consumedTokenIndexes: [...item.globalConsumed].sort((a,b)=>a-b)
              }))
            });
          };
          await build(0);
        }
        return results;
      }

      function coordinatedImperativeReadings(candidateSets, tokens) {
        const readings = [];
        for (let index = 0; index < candidateSets.length; index++) {
          const imperative = candidateSets[index].filter(candidate =>
            candidate.partOfSpeech === "verb" && candidate.features?.form === "imperative");
          if (imperative.length > 1) return null;
          if (imperative.length === 1) readings.push({ index, reading: imperative[0] });
        }
        if (readings.length < 2 || readings[0].index !== 0) return null;
        for (let index = 1; index < readings.length; index++) {
          const connectorIndex = readings[index].index - 1;
          const connector = candidateSets[connectorIndex].filter(candidate =>
            candidate.partOfSpeech === "conjunction"
            && normalize(candidate.lemma || tokens[connectorIndex]?.normalized
              || tokens[connectorIndex]?.surface) === "и");
          if (connector.length !== 1) return null;
          readings[index].connectorIndex = connectorIndex;
        }
        return readings;
      }

      async function parseCoordinatedImperativeGroup(lattice, tokens, candidateSets, nps, grammar, morphology, options) {
        if (typeof grammar.mkConjVP !== "function" || typeof grammar.mkImpVP !== "function") return [];
        const chain = coordinatedImperativeReadings(candidateSets, tokens);
        if (!chain) return [];
        const segments = [];
        for (let memberIndex = 0; memberIndex < chain.length; memberIndex++) {
          const member = chain[memberIndex];
          const end = memberIndex + 1 < chain.length ? chain[memberIndex + 1].connectorIndex : tokens.length;
          const indexes = Array.from({ length: end - member.index }, (_, offset) => member.index + offset)
            .filter(index => !/^[.!?？！…,:;]+$/u.test(String(tokens[index]?.surface || "")));
          if (!indexes.length || indexes[0] !== member.index) return [];
          const segmentTokens = indexes.map(index => tokens[index]);
          const segmentCandidates = indexes.map(index => candidateSets[index]);
          const segmentNps = nps.filter(np => indexes.includes(np.start) && indexes.includes(np.end))
            .map(np => ({
              ...np,
              start: indexes.indexOf(np.start),
              end: indexes.indexOf(np.end),
              headIndex: indexes.indexOf(np.headIndex)
            }));
          const segmentLattice = {
            ...lattice,
            tokens: segmentTokens,
            source: segmentTokens.map(token => token.surface || token.normalized || "").join(" ")
          };
          const alternatives = await parseVerbFrames(
            member.reading, 0, segmentLattice, segmentTokens, segmentCandidates,
            segmentNps, null, grammar, morphology, options
          );
          const complete = alternatives.filter(item => indexes.every((_, localIndex) => item.consumed.has(localIndex)));
          if (!complete.length) return [];
          segments.push(complete.slice(0, 8).map(item => ({
            ...item,
            globalConsumed: new Set([...item.consumed].map(localIndex => indexes[localIndex])),
            globalVerbIndex: member.index,
            reading: member.reading,
            segmentIndexes: indexes
          })));
        }
        const results = [];
        const chosen = [];
        const build = async memberIndex => {
          if (results.length >= 32) return;
          if (memberIndex < segments.length) {
            for (const alternative of segments[memberIndex]) {
              chosen.push(alternative);
              await build(memberIndex + 1);
              chosen.pop();
              if (results.length >= 32) break;
            }
            return;
          }
          const ownership = new Set();
          for (const item of chosen) {
            for (const index of item.globalConsumed) {
              if (ownership.has(index)) return;
              ownership.add(index);
            }
          }
          for (const member of chain) {
            if (ownership.has(member.connectorIndex)) return;
            ownership.add(member.connectorIndex);
          }
          for (let index = 0; index < tokens.length; index++) {
            if (/^[.!?？！…,:;]+$/u.test(String(tokens[index]?.surface || ""))) ownership.add(index);
          }
          if (ownership.size !== tokens.length) return;
          const coordinated = grammar.mkConjVP(chosen.map(item => item.tree), "и");
          const imperative = coordinated && grammar.mkImpVP(coordinated, {
            polarity: "positive",
            number: chosen[0].reading.features?.number || "singular"
          });
          if (!imperative) return;
          const roles = [], verbGroups = [];
          const findNominalHead = (value, seen = new Set()) => {
            if (!value || typeof value !== "object" || seen.has(value)) return null;
            seen.add(value);
            if (["N", "Pron", "PN"].includes(value.category) && value.lemma) return value.lemma;
            for (const child of Object.values(value)) {
              const found = findNominalHead(child, seen);
              if (found) return found;
            }
            return null;
          };
          for (const item of chosen) {
            roles.push({
              role: "predicate",
              tokenStart: item.globalVerbIndex,
              tokenEnd: item.globalVerbIndex,
              lemma: item.reading.lemma
            });
            const groupArguments = [];
            for (let frameIndex = 0; frameIndex < (item.verb?.complements || []).length; frameIndex++) {
              const frame = item.verb.complements[frameIndex];
              if (!frame?.role) continue;
              const complement = item.tree?.complements?.[frameIndex];
              const phrase = complement?.category === "PP" ? complement.phrase : complement;
              const lemma = findNominalHead(phrase);
              if (!lemma) continue;
              const headIndex = [...item.globalConsumed].filter(tokenIndex =>
                candidateSets[tokenIndex]?.some(candidate =>
                  ["noun", "pronoun"].includes(candidate.partOfSpeech)
                  && normalize(candidate.lemma) === normalize(lemma)))
                .sort((left, right) => left - right).pop();
              if (!Number.isInteger(headIndex)) continue;
              const role = {
                role: frame.role,
                tokenStart: headIndex,
                tokenEnd: headIndex,
                lemma,
                grammaticalCase: frame.case || null,
                predicateTokenStart: item.globalVerbIndex,
                predicateLemma: item.reading.lemma
              };
              roles.push(role);
              groupArguments.push(role);
            }
            const adverbials = projectAdverbialRoles(item, tokens, candidateSets, grammar, nps)
              .map(role => ({ ...role, predicateTokenStart: item.globalVerbIndex,
                predicateLemma: item.reading.lemma }));
            roles.push(...adverbials);
            verbGroups.push({
              lemma: item.reading.lemma,
              tokenIndex: item.globalVerbIndex,
              consumedTokenIndexes: [...item.globalConsumed].sort((a, b) => a - b),
              arguments: groupArguments,
              adverbials
            });
          }
          const covered = new Set(roles.filter(role => role.role !== "predicate")
            .flatMap(role => Array.from({ length: role.tokenEnd - role.tokenStart + 1 },
              (_, offset) => role.tokenStart + offset)));
          for (const item of chosen) {
            for (const index of item.globalConsumed) {
              if (index === item.globalVerbIndex || covered.has(index)) continue;
              roles.push({
                role: "complement-or-adverbial",
                tokenStart: index,
                tokenEnd: index,
                predicateTokenStart: item.globalVerbIndex,
                predicateLemma: item.reading.lemma
              });
            }
          }
          const surface = await realizeStructure?.(imperative);
          const consumed = [...ownership].sort((a, b) => a - b);
          results.push({
            id: "coordinated-imperative-" + chain.map(item =>
              item.index + "-" + item.reading.lemma).join("-"),
            score: Math.round(consumed.length / tokens.length * 1000) / 1000,
            tree: imperative,
            surface: surface || null,
            roles,
            consumedTokenIndexes: consumed,
            unconsumedTokenIndexes: [],
            verbGroups
          });
        };
        await build(0);
        return results;
      }

      async function parseAgentImperative(lattice, tokens, candidateSets, nps, grammar, morphology) {
        if (!tokens.length || typeof grammar.mkAgentVP !== "function" || typeof grammar.mkImpVP !== "function") return [];
        const imperativeReadings = candidateSets[0].filter(candidate =>
          candidate.partOfSpeech === "verb" && candidate.features?.form === "imperative");
        if (imperativeReadings.length !== 1) return [];
        const reading = imperativeReadings[0];
        const lexical = await morphology.getLexicalEntry(reading.lemma, "verb");
        const descriptor = lexical?.agentAction;
        if (!descriptor || !["navigate", "save_location"].includes(descriptor.action)) return [];
        const contentIndexes = tokens.map((token, index) => ({ token, index }))
          .filter(({ token }) => !/^[.!?？！…,:;]+$/u.test(String(token?.surface || "")))
          .map(({ index }) => index);
        if (contentIndexes[0] !== 0) return [];
        const argumentIndexes = contentIndexes.slice(1);
        let complement = null, role = null, action = descriptor.action === "save_location" ? "save_location" : "move_to";
        let value = null, lemma = null, argumentStart = null, argumentEnd = null;
        let construction = descriptor.action === "save_location"
          ? "imperative.location.save-awaiting-name" : "imperative.navigation.awaiting-destination";
        if (argumentIndexes.length && descriptor.action === "navigate") {
          const coordinateStart = normalize(tokens[argumentIndexes[0]]?.normalized || tokens[argumentIndexes[0]]?.surface) === "в"
            ? 1 : 0;
          const coordinateIndexes = argumentIndexes.slice(coordinateStart);
          if (coordinateIndexes.length === 2 && coordinateIndexes.every(index =>
            candidateSets[index].filter(candidate => candidate.partOfSpeech === "numeral"
              && candidate.features?.numericType === "integer").length === 1)) {
            const first = candidateSets[coordinateIndexes[0]].find(candidate =>
              candidate.partOfSpeech === "numeral" && candidate.features?.numericType === "integer");
            const second = candidateSets[coordinateIndexes[1]].find(candidate =>
              candidate.partOfSpeech === "numeral" && candidate.features?.numericType === "integer");
            const xCard = grammar.mkNumDigits(first.features.value);
            const yCard = grammar.mkNumDigits(second.features.value);
            complement = xCard && yCard ? grammar.mkCoordinatePair(xCard, yCard, coordinateStart ? "в" : null) : null;
            if (!complement) return [];
            role = "destination";
            value = { x: complement.x, y: complement.y };
            argumentStart = argumentIndexes[0];
            argumentEnd = coordinateIndexes[1];
            action = "move_to";
            construction = "imperative.navigation.coordinate-pair";
          } else if (argumentIndexes.length === 1
            && normalize(tokens[argumentIndexes[0]]?.normalized || tokens[argumentIndexes[0]]?.surface) === "домой") {
            complement = grammar.mkAdv("домой");
            if (!complement) return [];
            role = "location";
            value = "дом";
            argumentStart = argumentEnd = argumentIndexes[0];
            action = "go_to_location";
            construction = "imperative.navigation.saved-home";
          } else {
            const finalIndex = argumentIndexes[argumentIndexes.length - 1];
            const candidates = nps.filter(np => np.start > 0 && np.end === finalIndex
              && np.tree?.category === "NP" && np.tree?.cn?.head?.lemma);
            const matches = candidates.map(np => ({
              np,
              prep: grammar.matchPrepositionBefore(tokens, np.start, np.grammaticalCase, ["к", "в", "на"])
            })).filter(item => item.prep && item.prep.start === argumentIndexes[0]
              && item.prep.end + 1 === item.np.start);
            if (matches.length !== 1) return [];
            const { np, prep } = matches[0];
            const preposition = grammar.mkPrep(prep.text, np.grammaticalCase);
            complement = preposition && grammar.mkPP(preposition, np.tree);
            if (!complement) return [];
            role = "location";
            value = tokens.slice(np.start, np.end + 1)
              .map(token => String(token.surface || token.normalized || "")).join(" ").trim();
            lemma = np.tree.cn.head.lemma;
            argumentStart = prep.start;
            argumentEnd = np.end;
            action = "go_to_location";
            construction = "imperative.navigation.saved-location-pp";
          }
        } else if (argumentIndexes.length && descriptor.action === "save_location") {
          const markerIndexes = argumentIndexes.filter(index =>
            candidateSets[index].some(candidate => candidate.partOfSpeech === "name-marker"
              && candidate.lemma === "как"));
          if (markerIndexes.length !== 1) return [];
          const markerIndex = markerIndexes[0];
          const finalIndex = argumentIndexes[argumentIndexes.length - 1];
          const nameCandidates = nps.filter(np => np.start === markerIndex + 1
            && np.end === finalIndex && np.tree?.category === "NP" && np.tree?.cn?.head?.lemma);
          if (nameCandidates.length !== 1) return [];
          const objectCandidates = nps.filter(np => np.start === argumentIndexes[0]
            && np.end === markerIndex - 1 && np.tree?.category === "NP");
          if (objectCandidates.length > 1) return [];
          const namePhrase = nameCandidates[0];
          complement = grammar.mkAgentName(objectCandidates[0]?.tree || null, namePhrase.tree, "как");
          if (!complement) return [];
          role = "name";
          value = tokens.slice(namePhrase.start, namePhrase.end + 1)
            .map(token => String(token.surface || token.normalized || "")).join(" ").trim();
          lemma = namePhrase.tree.cn.head.lemma;
          argumentStart = markerIndex + 1;
          argumentEnd = namePhrase.end;
          action = "save_location";
          construction = "imperative.location.save-named";
        }
        const verb = grammar.mkV(reading.lemma, {
          aspect: reading.features?.aspect || lexical?.aspect || "unknown",
          voice: "active",
          features: reading.features
        });
        const vp = verb && grammar.mkAgentVP(verb, complement, role);
        const tree = vp && grammar.mkImpVP(vp, {
          polarity: "positive",
          number: reading.features?.number || "singular"
        });
        if (!tree) return [];
        const consumed = [...contentIndexes];
        const roles = [{
          role: "predicate", tokenStart: 0, tokenEnd: 0, lemma: reading.lemma
        }];
        const argumentsList = [];
        if (role && Number.isInteger(argumentStart) && Number.isInteger(argumentEnd)) {
          const argument = { role, tokenStart: argumentStart, tokenEnd: argumentEnd, value, lemma };
          roles.push(argument);
          argumentsList.push({
            role, value, lemma, tokenStart: argumentStart, tokenEnd: argumentEnd,
            source: "syntax-grammar-role"
          });
        }
        for (let index = 0; index < tokens.length; index++) {
          if (consumed.includes(index)) continue;
          if (/^[.!?？！…,:;]+$/u.test(String(tokens[index]?.surface || ""))) consumed.push(index);
        }
        if (consumed.length !== tokens.length) return [];
        const requiredRole = action === "move_to" ? "destination"
          : action === "go_to_location" ? "location" : "name";
        const missingArguments = role ? [] : [{ role: requiredRole, required: true }];
        const surface = await realizeStructure?.(tree);
        return [{
          id: "agent-imperative-" + reading.lemma + "-" + action + "-" + consumed.join("."),
          score: 1,
          tree, surface: surface || null, roles,
          consumedTokenIndexes: consumed.sort((left, right) => left - right),
          unconsumedTokenIndexes: [],
          verbGroups: [{
            lemma: reading.lemma, tokenIndex: 0,
            consumedTokenIndexes: consumed.slice(),
            arguments: argumentsList, adverbials: []
          }],
          agentDirective: {
            lexicalAction: descriptor.action,
            action,
            arguments: argumentsList,
            missingArguments,
            construction
          }
        }];
      }

      async function parseSingle(lattice, options = {}) {
        if (lattice?.type !== "LexicalLattice" || !Array.isArray(lattice.tokens)) {
          return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["invalid-lexical-lattice"] };
        }
        const grammar = getGrammar(), morphology = getMorphology();
        if (!grammar || !morphology) {
          return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["grammar-engine-unavailable"] };
        }
        const tokens = lattice.tokens;
        if (!tokens.length) return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["empty-token-sequence"] };
        const candidateSets = tokens.map(tokenCandidates);
        const nps=await nounPhrases(tokens,candidateSets,grammar,morphology,options);
        if(options.syntheticSubject?.tree?.category==="NP")nps.push(options.syntheticSubject);
        const whParse=await parseWhQuestion(lattice,candidateSets,nps,grammar,morphology,options);
        if (whParse) return whParse;
        const parses = [];
        parses.push(...await parseAgentImperative(lattice, tokens, candidateSets, nps, grammar, morphology));
        parses.push(...await parseCoordinatedImperativeGroup(lattice, tokens, candidateSets, nps, grammar, morphology, options));
        parses.push(...await parseCoordinatedVerbGroup(lattice, tokens, candidateSets, nps, grammar, morphology, options));
        for (let verbIndex = 0; verbIndex < tokens.length; verbIndex++) {
          for (const reading of candidateSets[verbIndex]) {
            if (!finiteVerbReading(reading)) continue;
            const subjects = nps.filter(np => np.grammaticalCase === "nominative"
              && (np.end < verbIndex || np.start > verbIndex))
              .map(np => ({ ...np, agreement: agreementScore(np, reading.features),
                positionScore: np.end < verbIndex ? 0.15 : 0 }))
              .filter(np => np.agreement > -1)
              .sort((left, right) => right.agreement + right.positionScore - left.agreement - left.positionScore
                || Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex)
                || right.score - left.score);
            // Russian conversational polar questions commonly omit the second-person subject,
            // even when the user leaves off the question mark.
            if (!subjects.length && reading.features?.person === 2 && reading.features?.tense !== "past") {
              const tree = grammar.mkImplicitSubject?.(reading.features);
              if (tree?.pronoun?.lemma) subjects.push({
                tree, start: -1, end: -1, grammaticalCase: "nominative",
                implicit: true, agreement: agreementScore({ tree }, reading.features),
                positionScore: 0, score: 0
              });
            }
            for (const subject of subjects) {
              const polarQuestion = Boolean(subject.implicit) || /[?？]\s*$/u.test(lattice.source);
              const vpResults = await parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options);
              for (let complementIndex = 0; complementIndex < vpResults.length; complementIndex++) {
                const vpResult = vpResults[complementIndex];
                const subjectTree = reading.features?.tense !== "past"
                  && ["я", "ты"].includes(subject.tree.pronoun?.lemma)
                  ? { ...subject.tree, agreement: { ...subject.tree.agreement, gender: null },
                      features: { ...subject.tree.features, gender: null }, animate: true }
                  : subject.tree;
                const clause = grammar.mkCl(subjectTree, vpResult.tree, { features: reading.features, punctuation: polarQuestion ? "?" : "." });
                if (!clause) continue;
                const tense = grammar.mkTense(selectTenseName(reading.features?.tense));
                const anteriority = grammar.mkAnteriority("ASimul");
                const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
                const polarity = grammar.mkPolarity("PPos");
                let tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
                if (!tree) continue;
                if (polarQuestion) {
                  const question = grammar.mkQuestCl(clause);
                  tree = question && temp && polarity ? grammar.mkUseQCl(temp, polarity, question) : null;
                  if (!tree) continue;
                }
                const consumed = new Set(vpResult.consumed);
                const argumentRoles = [];
                for (let frameIndex = 0; frameIndex < (vpResult.verb?.complements || []).length; frameIndex++) {
                  const frame = vpResult.verb.complements[frameIndex];
                  if (!frame?.role) continue;
                  const complement = vpResult.tree?.complements?.[frameIndex];
                  const findNominalHead = (value, seen = new Set()) => {
                    if (!value || typeof value !== "object" || seen.has(value)) return null;
                    seen.add(value);
                    if (["N", "Pron", "PN"].includes(value.category) && value.lemma) return value.lemma;
                    for (const child of Object.values(value)) {
                      const found = findNominalHead(child, seen);
                      if (found) return found;
                    }
                    return null;
                  };
                  const lemma = findNominalHead(complement);
                  if (!lemma) continue;
                  const headIndexes = [...consumed].filter(tokenIndex =>
                    candidateSets[tokenIndex]?.some(candidate =>
                      ["noun", "pronoun"].includes(candidate.partOfSpeech)
                      && normalize(candidate.lemma) === normalize(lemma)
                    )
                  ).sort((left, right) => left - right);
                  const headIndex = headIndexes[headIndexes.length - 1];
                  if (!Number.isInteger(headIndex)) continue;
                  const prepMatch = frame.preposition
                    ? grammar.matchPrepositionBefore(tokens, headIndex, frame.case, frame.preposition)
                    : null;
                  argumentRoles.push({
                    role: frame.role,
                    tokenStart: prepMatch?.start ?? headIndex,
                    tokenEnd: headIndex,
                    lemma,
                    grammaticalCase: frame.case || null
                  });
                }
                const adverbialRoles = projectAdverbialRoles(vpResult, tokens, candidateSets, grammar, nps);
                const surface = await realizeStructure?.(tree);
                const coverage = consumed.size / tokens.length;
                const score = Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25) * 1000) / 1000;
                parses.push({
                  id: "parse-" + verbIndex + "-" + reading.lemma + "-" + subject.start + "-" + subject.end + "-c" + complementIndex,
                  score, tree, surface: surface || null,
                  roles: [
                    { role: subject.implicit ? "implicit-subject" : "subject", tokenStart: subject.start, tokenEnd: subject.end, lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                    ...(polarQuestion ? [{ role: "polar-question", tokenStart: verbIndex, tokenEnd: verbIndex }] : []),
                    { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex, lemma: reading.lemma },
                    ...argumentRoles,
                    ...adverbialRoles,
                    ...[...vpResult.consumed].filter(index => index !== verbIndex
                      && !(Number.isInteger(subject.start) && Number.isInteger(subject.end)
                        && index >= subject.start && index <= subject.end)
                      && ![...argumentRoles, ...adverbialRoles].some(role =>
                        index >= role.tokenStart && index <= role.tokenEnd))
                      .map(index => ({ role: "complement-or-adverbial", tokenStart: index, tokenEnd: index }))
                  ],
                  consumedTokenIndexes: [...consumed].sort((x, y) => x - y),
                  unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
                });
              }
            }
          }
        }
        // Short passive participles are predicative complements. They may
        // occur alone in the present or with finite быть in the past.
        for (let participleIndex = 0; participleIndex < tokens.length; participleIndex++) {
          for (const reading of candidateSets[participleIndex]) {
            const features = reading?.features || {};
            if (reading.partOfSpeech !== "verb" || features.form !== "participle" || !features.short) continue;
            const verb = await buildVerb(reading.lemma, grammar, morphology, features);
            if (!verb) continue;
            const auxiliaryOptions = [];
            for (let auxiliaryIndex = Math.max(0, participleIndex - 2); auxiliaryIndex < participleIndex; auxiliaryIndex++) {
              for (const auxiliaryReading of candidateSets[auxiliaryIndex]) {
                const auxiliaryFeatures = auxiliaryReading?.features || {};
                if (auxiliaryReading.partOfSpeech !== "verb" || auxiliaryReading.lemma !== "быть"
                  || auxiliaryFeatures.tense !== "past") continue;
                auxiliaryOptions.push({ index: auxiliaryIndex, reading: auxiliaryReading, features: auxiliaryFeatures });
              }
            }
            // Keep the bare present predicate and each licensed past auxiliary
            // as separate alternatives; the grammar validates agreement.
            const constructions = [{ auxiliary: null, tense: "present" },
              ...auxiliaryOptions.map(auxiliary => ({ auxiliary, tense: "past" }))];
            for (const construction of constructions) {
              const auxiliary = construction.auxiliary;
              const auxiliaryGender = auxiliary?.features.gender
                || (auxiliary ? ({
                  "был": "masculine", "была": "feminine", "было": "neuter"
                })[normalize(tokens[auxiliary.index]?.normalized || tokens[auxiliary.index]?.surface)] : null);
              const auxiliaryNumber = auxiliary?.features.number
                || (auxiliary && normalize(tokens[auxiliary.index]?.normalized || tokens[auxiliary.index]?.surface) === "были" ? "plural" : null);
              const predicateAgreement = {
                tense: construction.tense,
                ...(auxiliaryGender ? { gender: auxiliaryGender } : {}),
                ...(auxiliaryNumber ? { number: auxiliaryNumber } : {})
              };
              const subjects = nps.filter(np => np.grammaticalCase === "nominative"
                && (np.end < participleIndex || np.start > participleIndex)
                && (!auxiliary || !(
                  np.start <= auxiliary.index && np.end >= auxiliary.index
                )))
                .map(np => ({ ...np, agreement: agreementScore(np, {
                  // Short participles are morphologically past even when the
                  // Russian copula is omitted in the present tense.
                  tense: "past",
                  number: features.number || auxiliaryNumber,
                  gender: features.gender || auxiliaryGender
                }) }))
                .filter(np => np.agreement > -1)
                .sort((left, right) => right.agreement - left.agreement || right.score - left.score);
              for (const subject of subjects) {
                const baseBlocked=new Set([participleIndex]);
                for(let index=subject.start;index<=subject.end;index++)baseBlocked.add(index);
                if(auxiliary)baseBlocked.add(auxiliary.index);
                const dependents=[],dependentSpans=[];
                const dependentFrames=(verb.complements||[]).filter(frame=>
                  !(features.participleForm?.startsWith("passive")&&frame?.case==="accusative"));
                let dependentAssignments=[{dependents:[],dependentSpans:[],blocked:new Set(baseBlocked)}];
                for(const frame of dependentFrames){
                  if(!["NP","PP",undefined].includes(frame.category||"NP"))continue;
                  const requiredCase=frame.case||(frame.category==="PP"?"prepositional":"accusative");
                  const nextAssignments=[];
                  for(const assignment of dependentAssignments){
                    nextAssignments.push(assignment);
                    const candidates=nps.filter(np=>np.grammaticalCase===requiredCase
                      &&(frame.preposition||frame.category==="PP"
                        ||!grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length)
                      &&!Array.from({length:np.end-np.start+1},(_,offset)=>np.start+offset).some(index=>assignment.blocked.has(index)))
                      .sort((left,right)=>Math.abs(left.start-participleIndex)-Math.abs(right.start-participleIndex)||right.score-left.score);
                    for(const candidate of candidates){
                      const prepIndex=candidate.start-1;
                      const requiresPreposition=Boolean(frame.preposition)||frame.category==="PP";
                      const prepText=requiresPreposition?normalize(tokens[prepIndex]?.normalized||tokens[prepIndex]?.surface):null;
                      let phrase=candidate.tree;
                      if(requiresPreposition){
                        const expected=(Array.isArray(frame.preposition)?frame.preposition:[frame.preposition]).filter(Boolean);
                        if(prepIndex<0||!grammar.matchesPreposition(prepText,requiredCase)
                          ||(expected.length&&!grammar.matchesPrepositionForm(expected,prepText)))continue;
                        const prep=grammar.mkPrep(String(tokens[prepIndex]?.surface||prepText),requiredCase);
                        phrase=prep&&grammar.mkPP(prep,candidate.tree);
                      }
                      if(!phrase||!grammar.matchesVerbComplementFrame(frame,phrase.category==="PP"?phrase.phrase:phrase,prepText))continue;
                      const blocked=new Set(assignment.blocked);
                      if(requiresPreposition)blocked.add(prepIndex);
                      for(let index=candidate.start;index<=candidate.end;index++)blocked.add(index);
                      nextAssignments.push({
                        dependents:[...assignment.dependents,phrase],
                        dependentSpans:[...assignment.dependentSpans,{start:requiresPreposition?prepIndex:candidate.start,end:candidate.end}],
                        blocked
                      });
                    }
                  }
                  dependentAssignments=nextAssignments;
                }
                for(const assignment of dependentAssignments){
                  const dependents=assignment.dependents,dependentSpans=assignment.dependentSpans;
                  const baseBlocked=new Set(assignment.blocked);
                for(const adjuncts of collectParticipleAdverbials(tokens,candidateSets,nps,grammar,baseBlocked)){
                const blockedAfterAdjuncts=new Set(adjuncts.consumed);
                const agentCandidates = reading.features?.participleForm?.startsWith("passive")
                  ? nps.filter(np => np.grammaticalCase === "instrumental"
                    && !grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length
                    && grammar.matchesParticipleAgent(np.tree)
                    && Math.abs(np.start - participleIndex) <= 4
                    && !Array.from({length:np.end-np.start+1},(_,offset)=>np.start+offset).some(index=>blockedAfterAdjuncts.has(index)))
                    .sort((left, right) => Math.abs(left.start - participleIndex) - Math.abs(right.start - participleIndex)
                      || right.score - left.score)
                  : [];
                const agents = [null, ...agentCandidates];
                for (const agent of agents) {
                  const participle = grammar.mkParticiple(verb, {
                    form: features.participleForm,
                    short: true,
                    agreement: { number: features.number, gender: features.gender },
                    dependents,
                    adverbials: adjuncts.adverbials,
                    ...(agent ? { agent: agent.tree } : {})
                  });
                  const ap = participle && grammar.mkAP(participle);
                  const complement = ap && grammar.mkComp(ap);
                  const vp = complement && grammar.mkUseComp(complement);
                  const clause = vp && grammar.mkCl(subject.tree, vp, { features: predicateAgreement });
                  if (!clause) continue;
                  const tense = grammar.mkTense(construction.tense === "past" ? "TPast" : "TPres");
                  const anteriority = grammar.mkAnteriority("ASimul");
                  const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
                  const polarity = grammar.mkPolarity("PPos");
                  const tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
                  if (!tree) continue;
                  const consumed = new Set(blockedAfterAdjuncts);
                  if (agent) for (let index = agent.start; index <= agent.end; index++) consumed.add(index);
                  const surface = await realizeStructure?.(tree);
                  const coverage = consumed.size / tokens.length;
                  parses.push({
                    id: "participle-" + participleIndex + "-" + reading.lemma + "-" + subject.start
                      + (auxiliary ? "-aux-" + auxiliary.index : "")
                      + "-deps-" + dependentSpans.map(span=>span.start+"-"+span.end).join("_")
                      + (agent ? "-agent-" + agent.start : ""),
                    score: Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25
                      + (auxiliary ? 0.08 : 0) + (agent ? 0.06 : 0)) * 1000) / 1000,
                    tree, surface: surface || null,
                    roles: [
                      { role: "subject", tokenStart: subject.start, tokenEnd: subject.end,
                        lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                      ...(auxiliary ? [{ role: "auxiliary", tokenStart: auxiliary.index, tokenEnd: auxiliary.index, lemma: "быть" }] : []),
                      { role: "predicative-participle", tokenStart: participleIndex, tokenEnd: participleIndex, lemma: reading.lemma },
                      ...dependentSpans.map(span=>({role:"participle-complement",tokenStart:span.start,tokenEnd:span.end})),
                      ...[...adjuncts.consumed].filter(index=>!baseBlocked.has(index)).map(index=>({role:"participle-adverbial",tokenStart:index,tokenEnd:index})),
                      ...(agent ? [{ role: "passive-agent", tokenStart: agent.start, tokenEnd: agent.end,
                        lemma: agent.tree.cn?.head?.lemma || agent.tree.pronoun?.lemma || null }] : [])
                    ],
                    consumedTokenIndexes: [...consumed].sort((left, right) => left - right),
                    unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
                  });
                }
                }
              }
            }
          }
        }
                }
        parses.sort((left, right) => right.score - left.score);
        const best = parses;
        const chosen = best[0];
        const status = !chosen ? "unparsed" : chosen.unconsumedTokenIndexes.length ? "partial" : "parsed";
        return {
          type: "SyntaxParse", version: 1, status,
          parses: best,
          diagnostics: chosen ? (status === "parsed" ? [] : ["some-tokens-unattached"]) : ["no-supported-subject-predicate-frame"],
          latticeVersion: lattice.version
        };
      }

    return Object.freeze({parseSingle});
  }
  root.SyntaxSentenceParser=Object.freeze({create:createSyntaxSentenceParser});
})();
