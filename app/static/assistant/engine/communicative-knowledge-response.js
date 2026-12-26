/*
 * Планирование ответов на knowledge queries.
 * Преобразует answer/proof/evidence в communicative content plan,
 * сохраняя происхождение, эпистемический статус и context policy.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createCommunicativeKnowledgeResponse({resolveDialogueMove,proofTree,getFactRealizer}={}) {
    if(typeof resolveDialogueMove!=="function"||!proofTree
      ||typeof proofTree.collectProofClaims!=="function"
      ||typeof proofTree.buildTypedProofTree!=="function"
      ||typeof proofTree.collectTypedTreeFactIds!=="function"
      ||typeof proofTree.collectTypedRelations!=="function"
      ||typeof getFactRealizer!=="function") throw new Error("Communicative knowledge response dependencies are incomplete.");

      function planKnowledgeResponse(analysis, context = {}, result = null) {
        const factRealizer = getFactRealizer() || {};
        if (analysis?.discourse?.speechAct !== "Question"
          || analysis?.intent?.action !== "retrieve_knowledge") return null;
        const answer = result?.knowledgeAnswer || {};
        const dialogueMove = resolveDialogueMove(analysis, context);
        const answerPlan = answer.answerPlan || {};
        const verifiedEntrySelection = result?.entry
          ? factRealizer?.selectVerifiedEntryPropositions?.(
            analysis.source?.text || "", result.entry
          ) : null;
        const runtimeSelection = answerPlan.type === "live-world-snapshot"
          ? factRealizer?.selectLiveWorldQuantityPropositions?.(
            analysis.source?.text || "", answerPlan.snapshot
          ) : null;
        const hasDerivedMeasurement = verifiedEntrySelection?.kind
          === "verified-entry-derived-measurement";
        // knowledgeParts.text remains source material for explicit quotation,
        // but it is never promoted into ordinary answer propositions.
        const sourceParts = Array.isArray(answerPlan.sourceParts) ? answerPlan.sourceParts : [];
        const assertions = Array.isArray(answerPlan.assertions) ? answerPlan.assertions : [];
        const proofClaims = proofTree.collectProofClaims(answerPlan.proofTree);
        const comparisonPlan = answerPlan.type === "concept-comparison" ? answerPlan : null;
        const byFact = new Map();
        for (const claim of [...proofClaims, ...assertions.map(item => ({
          factId: item.factId || null,
          predicate: item.predicate || null,
          subjectNodeId: item.subjectNodeId || null,
          objectNodeId: item.objectNodeId || null,
          role: item.role || "primary",
          // Missing assertion status is unknown, never implicitly verified.
          epistemicStatus: item.epistemicStatus || item.status || "unknown",
          source: item.source || null
        }))]) {
          if (!claim.factId) continue;
          byFact.set(claim.factId, { ...(byFact.get(claim.factId) || {}), ...claim });
        }
        const provenance = [...new Set([
          ...(Array.isArray(answer.factProvenance)
            ? answer.factProvenance.filter(id => !(runtimeSelection
              && id === "KnowcraftGameAgent.getVisibleResources")
              && !(verifiedEntrySelection && id === result.entry?.id)) : []),
          ...(verifiedEntrySelection?.factIds || []),
          ...(runtimeSelection?.factIds || []),
        ])];
        const validHypotheses = (Array.isArray(answerPlan.hypotheses) ? answerPlan.hypotheses : [])
          .filter(item => typeof item.inferenceType === "string" && item.inferenceType.trim()
            && item.proposition?.kind === "relation-proposition"
            && item.proposition.factId === item.derivedFactId
            && item.proposition.predicate === item.predicate
            && item.proposition.subject?.id === item.subjectNodeId
            && item.proposition.object?.id === item.objectNodeId
            && typeof item.proposition.subject?.name === "string" && item.proposition.subject.name.trim()
            && typeof item.proposition.object?.name === "string" && item.proposition.object.name.trim()
            && Array.isArray(item.basisFactIds) && item.basisFactIds.length > 0
            && item.basisFactIds.every(id => provenance.includes(id))
            && (!item.ruleFactId || (item.ruleFactVerified === true
              && item.ruleFactSource?.channel === "preloaded_knowledge"
              && item.ruleFactSource?.id === item.ruleFactId
              && provenance.includes(item.ruleFactId)
              && item.basisFactIds.includes(item.ruleFactId)))
            && (!item.derivedFactId || !provenance.includes(item.derivedFactId)));
        const hasHypotheses = validHypotheses.length > 0;
        const validConflicts = (Array.isArray(answerPlan.conflicts) ? answerPlan.conflicts : [])
          .filter(item => {
            const factIds = Array.isArray(item.factIds) ? item.factIds
              : [item.leftFactId, item.rightFactId].filter(Boolean);
            return factIds.length > 0 && factIds.every(id => provenance.includes(id));
          });
        const hasConflicts = validConflicts.length > 0;
        const provenanceStatus = answer.validation?.status === "verified" ? "verified"
          : answer.validation?.status === "conflicted" ? "conflicting"
            : answer.epistemicStatus || "supported";
        for (const factId of provenance) {
          if (!byFact.has(factId)) byFact.set(factId, {
            factId, structure: "source-fact-reference", epistemicStatus: provenanceStatus
          });
        }
        for (const conflict of validConflicts) {
          for (const claim of Array.isArray(conflict.claims) ? conflict.claims : []) {
            if (!claim.factId) continue;
            const existing = byFact.get(claim.factId) || {
              factId: claim.factId,
              structure: "source-fact-reference",
              epistemicStatus: "conflicting"
            };
            byFact.set(claim.factId, {
              ...existing,
              source: claim.source || existing.source || null,
              sourceEntryId: claim.sourceEntryId || existing.sourceEntryId || null
            });
          }
        }
        if (answerPlan.type === "verified-entry" && result?.entry?.verification?.status === "verified") {
          const sourceId = answerPlan.sourceEntryId || result.entry.id;
          if (sourceId === result.entry.id) {
            byFact.set(sourceId, {
              factId: sourceId,
              structure: "verified-knowledge-entry",
              epistemicStatus: "verified",
              sourceEntryId: sourceId,
              source: {
                channel: "preloaded_knowledge",
                kind: "verified-entry",
                id: sourceId
              },
              sourceChannel: "preloaded_knowledge",
              sourceType: "verified-entry",
              sourceId
            });
          }
        }
        for (const proposition of verifiedEntrySelection?.propositions || []) {
          const lineageIds = [...new Set([
            proposition.factId,
            ...(proposition.supportFactIds || []),
            proposition.ruleFactId
          ].filter(Boolean))];
          for (const factId of lineageIds) {
            const isConclusion = factId === proposition.factId;
            const isRule = factId === proposition.ruleFactId;
            byFact.set(factId, {
              factId,
              predicate: isConclusion ? (proposition.predicate || proposition.label || null) : null,
              subject: isConclusion ? proposition.subject || null : null,
              object: isConclusion ? (proposition.object || (proposition.value ?? null)) : null,
              structure: isConclusion && proposition.epistemicStatus === "inferred"
                ? "derived-measurement-conclusion" : isRule ? "verified-rule" : "entry-proposition",
              epistemicStatus: isConclusion
                ? (proposition.epistemicStatus || result?.entry?.verification?.status || "unknown")
                : (result?.entry?.verification?.status || "unknown"),
              sourceEntryId: verifiedEntrySelection.sourceEntryId,
              source: {
                channel: "preloaded_knowledge",
                kind: isConclusion && proposition.epistemicStatus === "inferred"
                  ? "derived-conclusion" : isRule ? "verified-rule"
                    : result?.entry?.verification?.status === "verified" ? "verified-fact" : "preloaded-claim",
                id: verifiedEntrySelection.sourceEntryId
              },
              sourceChannel: "preloaded_knowledge",
              sourceType: isConclusion && proposition.epistemicStatus === "inferred"
                ? "derived-conclusion" : isRule ? "verified-rule"
                  : result?.entry?.verification?.status === "verified" ? "verified-fact" : "preloaded-claim",
              sourceId: verifiedEntrySelection.sourceEntryId
            });
          }
        }
        for (const proposition of verifiedEntrySelection?.propositions || []) {
          if (proposition.kind !== "attribute-proposition") continue;
          byFact.set(proposition.factId, {
            factId: proposition.factId,
            predicate: "attribute",
            subject: result?.entry?.facts?.subject || result?.entry?.facts?.name || null,
            value: proposition.value,
            propertyLabel: proposition.label,
            epistemicStatus: proposition.epistemicStatus || result?.entry?.verification?.status || "unknown",
            source: {
              channel: "preloaded_knowledge",
              kind: "preloaded-claim",
              id: verifiedEntrySelection.sourceEntryId
            },
            sourceChannel: "preloaded_knowledge",
            sourceType: "preloaded-claim",
            sourceId: verifiedEntrySelection.sourceEntryId
          });
        }
        for (const proposition of runtimeSelection?.propositions || []) {
          byFact.set(proposition.factId, {
            factId: proposition.factId,
            predicate: "quantity",
            value: proposition.value,
            epistemicStatus: "observed",
            source: runtimeSelection.source,
            sourceChannel: runtimeSelection.source.channel,
            sourceType: runtimeSelection.source.kind,
            sourceId: runtimeSelection.source.id
          });
        }
        // Preserve source lineage for stored knowledge-part references without
        // copying their text into propositions or spoken content.
        for (const part of sourceParts) {
          if (!part?.sourceEntryId || !Number.isInteger(part.partIndex) || part.partIndex < 0) continue;
          const factId = part.sourceEntryId + ":knowledgeParts:" + part.partIndex;
          if (!provenance.includes(factId)) continue;
          byFact.set(factId, {
            factId,
            structure: "source-fact-reference",
            epistemicStatus: part.status === "known" ? "supported" : "unknown",
            sourceEntryId: part.sourceEntryId,
            source: {
              channel: "preloaded_knowledge",
              kind: "knowledge-part-reference",
              id: part.sourceEntryId
            },
            sourceChannel: "preloaded_knowledge",
            sourceType: "knowledge-part-reference",
            sourceId: part.sourceEntryId
          });
        }
        const claims = [...byFact.values()];
        // Every retained claim participates in communicative coverage;
        // verification is metadata and is not an admission requirement.
        const verifiedProofFactIds = [...new Set(proofClaims
          .map(claim => claim.factId).filter(Boolean))];
        const claimsById = new Map(proofClaims.map(claim => [claim.factId, claim]));
        const propositionTree = proofTree.buildTypedProofTree(answerPlan.proofTree, claimsById);
        const answerableClaimStatuses = new Set([
          "verified", "supported", "attributed", "unverified", "unknown",
          "hypothesis", "derived", "inferred", "observed"
        ]);
        const propositions = [
          ...proofClaims
          .filter(claim => answerableClaimStatuses.has(claim.epistemicStatus || "unknown")
            && claim.factId
            && !claim.causalLink
            && claim.subject && typeof claim.subject === "object"
            && claim.object && typeof claim.object === "object"
            && claim.subject.id && claim.subject.name
            && claim.object.id && claim.object.name
            && typeof claim.predicate === "string" && claim.predicate)
          .map(claim => ({
            kind: "relation-proposition",
            predicate: claim.predicate,
            subject: { id: claim.subject.id, name: claim.subject.name },
            object: { id: claim.object.id, name: claim.object.name },
            polarity: claim.polarity === "negative" ? "negative" : "positive",
            epistemicStatus: claim.epistemicStatus || "unknown",
            factId: claim.factId
          })),
          ...(verifiedEntrySelection?.propositions || []),
          ...(runtimeSelection?.propositions || []),
        ];
        // Construct an explicit, evidence-bound thought before producing language.
        // Facts remain independent unless the proof tree supplies a logical relation.
        const thoughtParts = propositions.map((proposition, index) => ({
          id: "part-" + index,
          kind: "grounded-proposition",
          role: index === 0 ? "primary" : "supporting",
          proposition,
          factIds: [...new Set([
            proposition.factId,
            ...(Array.isArray(proposition.supportFactIds) ? proposition.supportFactIds : []),
            proposition.ruleFactId
          ].filter(Boolean))],
          epistemicStatus: proposition.epistemicStatus
            || (verifiedEntrySelection
              ? result?.entry?.verification?.status || "unknown"
              : runtimeSelection ? "observed" : "verified")
        }));
        const proofFactIds = proofTree.collectTypedTreeFactIds(propositionTree);
        const ruleSourceByFact = new Map(validHypotheses
          .filter(item => item.ruleFactId && item.ruleFactSource)
          .map(item => [item.ruleFactId, item.ruleFactSource]));
        const thought = {
          schema: "knowcraft.thought",
          version: 1,
          goal: "answer-information-request",
          status: propositionTree ? "proof-grounded" : thoughtParts.length ? "fact-grounded"
            : (hasHypotheses || hasConflicts) ? "epistemic-grounded" : "insufficient-grounding",
          question: {
            speechAct: analysis.discourse.speechAct,
            predicate: analysis.intent.predicate || null,
            correctedText: analysis.source?.text || null
          },
          premises: claims.map(claim => {
            const ruleSource = ruleSourceByFact.get(claim.factId);
            const sourceChannel = ruleSource?.channel || claim.source?.channel
              || claim.source?.sourceChannel || null;
            const sourceType = ruleSource?.kind || claim.source?.kind || claim.source?.type || null;
            const sourceId = ruleSource?.id || claim.source?.id || claim.source?.sourceId || null;
            return {
              factId: claim.factId || null,
              epistemicStatus: claim.epistemicStatus || "unknown",
              sourceEntryId: claim.sourceEntryId || claim.source?.entryId || null,
              source: claim.source || null,
              ...(sourceChannel ? { sourceChannel } : {}),
              ...(sourceType ? { sourceType } : {}),
              ...(sourceId ? { sourceId } : {})
            };
          }).filter(item => item.factId),
          parts: thoughtParts,
          logicalStructure: propositionTree ? {
            kind: propositionTree.kind,
            tree: propositionTree,
            factIds: proofFactIds
          } : null,
          relations: proofTree.collectTypedRelations(propositionTree),
          inferences: [
            ...validHypotheses
              .map((item, index) => ({
              id: "inference-" + index,
              statement: typeof item.text === "string" ? item.text : null,
              type: item.inferenceType || "unspecified",
              subjectNodeId: item.subjectNodeId || null,
              predicate: item.predicate || null,
              objectNodeId: item.objectNodeId || null,
              proposition: item.proposition || null,
              status: "hypothesis",
              basisFactIds: [...new Set(item.basisFactIds)],
              ruleFactId: item.ruleFactId || null,
              ruleFactVerified: item.ruleFactVerified === true,
              ruleFactSource: item.ruleFactSource || null,
              derivedFactId: item.derivedFactId || null,
              derivationId: item.derivationId || null,
              verificationPromptId: item.verificationPromptId || null,
              mechanism: item.mechanism || null,
              scope: item.scope || null,
              conditions: Array.isArray(item.conditions) ? item.conditions : [],
              exceptions: Array.isArray(item.exceptions) ? item.exceptions : [],
              limitations: Array.isArray(item.limitations) ? item.limitations : [],
              verificationQuestion: item.verificationQuestion || null,
              verificationRequirements: Array.isArray(item.verificationRequirements)
                ? item.verificationRequirements : [],
              alternativeGroup: item.alternativeGroup || null
            })),
            ...(verifiedEntrySelection?.propositions || [])
              .filter(item => item.epistemicStatus === "inferred")
              .map(item => ({
                id: "derived-" + item.factId,
                statement: null,
                type: item.inferenceType || "verified-numeric-rule",
                proposition: item,
                status: "derived",
                basisFactIds: item.supportFactIds || [],
                ruleFactId: item.ruleFactId || null,
                ruleFactVerified: true,
                ruleFactSource: "preloaded-knowledge",
                derivedFactId: item.factId,
                formula: item.formula || null
              }))
          ],
          conflicts: validConflicts
            .map((item, index) => ({
              ...item,
              id: "conflict-" + index,
              factIds: Array.isArray(item.factIds) ? item.factIds : [],
              values: Array.isArray(item.values) ? item.values : [],
              reason: item.reason || "incompatible-claims"
            })),
          conclusion: propositionTree || (thoughtParts.length === 1 ? thoughtParts[0].proposition : null),
          limitations: [
            ...(answer.unknownParts > 0 ? ["incomplete-evidence"] : []),
            ...(hasConflicts ? ["conflicting-evidence"] : []),
            ...(hasHypotheses
              ? ["inferences-are-hypotheses-until-conclusion-is-verified"] : []),
            ...(hasDerivedMeasurement ? ["derived-measurement-is-calculated-from-verified-inputs-and-rule"] : []),
            ...(runtimeSelection ? ["live-runtime-observation"] : []),
            ...(!propositionTree && thoughtParts.length > 1
              ? ["no-proven-logical-relation-between-facts"] : [])
          ]
        };
        const discoursePlan = {
          schema: "knowcraft.discourse-plan",
          version: 1,
          move: dialogueMove.move,
          purpose: dialogueMove.responsePurpose,
          segments: thought.parts.map((part, index) => ({
            partId: part.id,
            role: part.role,
            order: index,
            function: index === 0 ? "answer-core" : "supporting-evidence",
            factIds: part.factIds
          })),
          epistemicSegments: [
            ...thought.inferences
              .filter(inference => inference.status === "hypothesis")
              .map((inference, index) => ({
                id: "inference-" + index,
                inferenceId: "inference-" + index,
                kind: "hypothesis",
                order: thought.parts.length + index,
                function: "qualified-inference",
                status: inference.status,
                factIds: inference.basisFactIds
              })),
            ...thought.conflicts
              .filter(conflict => conflict.factIds.length > 0
                && conflict.factIds.every(id => provenance.includes(id)))
              .map((conflict, index) => ({
                id: "conflict-" + index,
                conflictId: conflict.id,
                kind: "conflicting-evidence",
                order: thought.parts.length + thought.inferences.length + index,
                function: "present-evidence-conflict",
                status: "conflicting",
                factIds: conflict.factIds
              }))
          ],
          derivedSegments: thought.inferences
            .filter(inference => inference.status === "derived")
            .map((inference, index) => ({
              id: "derived-" + index,
              inferenceId: inference.id,
              kind: "derived-measurement",
              order: thought.parts.length + index,
              function: "state-calculated-value",
              factIds: [inference.derivedFactId, inference.ruleFactId, ...inference.basisFactIds]
            })),
          relation: thought.relations[0]?.kind || "independent-facts",
          conclusionFactIds: thought.conclusion?.factId ? [thought.conclusion.factId] : proofFactIds,
          followUpSegments: (Array.isArray(answerPlan.verification?.followUpQuestions)
            ? answerPlan.verification.followUpQuestions : [])
            .filter(item => typeof item === "string" && item.trim())
            .slice(0, 1)
            .map((question, index) => ({
              id: "verification-" + index,
              kind: "verification-question",
              order: thought.parts.length + thought.inferences.length
                + thought.conflicts.length + index,
              function: "request-verification",
              text: question,
              source: "preloaded-knowledge"
            }))
        };
        const representedFactIds = proofTree.collectTypedTreeFactIds(propositionTree);
        const propositionCoverage = {
          expectedFactIds: verifiedProofFactIds,
          representedFactIds,
          complete: Boolean(propositionTree)
            && verifiedProofFactIds.length > 0
            && verifiedProofFactIds.length === representedFactIds.length
            && verifiedProofFactIds.every(id => representedFactIds.includes(id))
        };
        if (comparisonPlan) {
          for (const item of [...(comparisonPlan.shared || []), ...(comparisonPlan.different || [])]) {
            for (const factId of item.factIds || []) byFact.set(factId, {
              ...(byFact.get(factId) || {}),
              factId, structure: "paired-comparison-assertion", propertyKey: item.key, epistemicStatus: "verified"
            });
          }
          claims.splice(0, claims.length, ...byFact.values());
        }
        const dialogueClaim = result?.dialogueClaim || null;
        const unverified = answer.unverified === true
          || answer.epistemicStatus === "unverified"
          || answer.epistemicStatus === "unknown"
          || answer.epistemicStatus === "unverified-dialogue-claim"
          || (answerPlan.type === "unverified-entry"
            && result?.entry?.verification?.status !== "verified");
        const epistemicCounts = claims.reduce((counts, claim) => {
          const status = claim.epistemicStatus || "unknown";
          counts[status] = (counts[status] || 0) + 1;
          return counts;
        }, {});
        if (!claims.length && !dialogueClaim && !answerPlan.proofTree) return null;
        if (dialogueClaim && answerPlan.type === "dialogue-claim") {
          claims.push({
            kind: "attributed-source-statement",
            text: answerPlan.sourceText || null,
            sourceRecordId: answerPlan.sourceRecordId || dialogueClaim.id,
            sourceType: answerPlan.sourceType || dialogueClaim.source?.type || "dialogue-user-claim",
            epistemicStatus: "unverified"
          });
        }
    
        const allClaimsVerified = claims.length > 0 && claims.every(claim =>
          claim.epistemicStatus === "verified" || claim.epistemicStatus === "true"
        );
        const verifiedEntrySource = answerPlan.type === "verified-entry"
          && result?.entry?.verification?.status === "verified"
          && answerPlan.sourceEntryId === result.entry.id;
        const verifiedRuntimeSource = answerPlan.type === "live-world-snapshot"
          && result?.knowledgeEvidence?.decision === "answer"
          && answerPlan.snapshot?.ready === true;
        const contentKind = dialogueClaim ? "attributed-dialogue-claim"
          : comparisonPlan ? "verified-concept-comparison"
            : verifiedRuntimeSource ? "verified-runtime-snapshot"
              : verifiedEntrySelection
                ? (result?.entry?.verification?.status === "verified"
                  ? "verified-entry-typed-facts" : "unverified-entry-typed-facts")
                  : answerPlan.type === "verified-entry" ? "verified-knowledge-entry"
              : claims.some(claim => claim.predicate || claim.subject || claim.subjectNodeId)
                ? "grounded-proposition-set" : "source-fact-reference-set";
        const factIds = [...new Set([
          ...claims.map(claim => claim.factId).filter(Boolean),
          ...provenance
        ])];
        const policyProvenance = [
          ...claims.map(claim => claim.provenance || claim.source).filter(Boolean),
          ...(dialogueClaim ? [{ channel: "dialogue" }] : []),
          ...(verifiedEntrySource ? [{ channel: "preloaded_knowledge" }] : []),
          ...(verifiedRuntimeSource || runtimeSelection ? [{ channel: "game_observation" }] : [])
        ];
        const responseEpistemicStatus = unverified ? "unverified"
          : hasConflicts || epistemicCounts.conflicting ? "conflicting"
            : hasHypotheses ? "hypothesis"
              : epistemicCounts.attributed ? "attributed"
                : epistemicCounts.supported ? "supported"
                  : hasDerivedMeasurement ? "derived"
                    : allClaimsVerified ? "verified"
                      : runtimeSelection ? "observed"
                        : epistemicCounts.unverified ? "unverified"
                          : epistemicCounts.unknown ? "unknown"
                            : (answer.epistemicStatus || "unknown");
        const epistemicPolicy = root.knowledgeSchema?.epistemicPolicy?.(
          responseEpistemicStatus, policyProvenance
        ) || {
          status: responseEpistemicStatus,
          mayAssertAsFact: responseEpistemicStatus === "verified",
          requiresAttribution: Boolean(dialogueClaim),
          requiresUncertaintyFraming: responseEpistemicStatus !== "verified"
        };
        return {
          schema: "knowcraft.communicative-content-plan",
          version: 1,
          communicativeGoal: "answer-information-request",
          responseAct: "answer",
          sourceSpeechAct: analysis.discourse.speechAct,
          intent: {
            id: analysis.intent.id || "knowledge-query",
            action: analysis.intent.action,
            predicate: analysis.intent.predicate || null
          },
          context: {
            topic: context?.topic || null,
            hasDialogueHistory: Boolean(context?.recent?.length),
            previousAssistantAct: context?.lastAssistant?.act || null,
            dialogue: dialogueMove
          },
          content: {
            kind: contentKind,
            dialogueMove: dialogueMove.move,
            claims,
            propositions,
            propositionTree,
            propositionCoverage,
            thought,
            discoursePlan,
            sourceType: dialogueClaim ? (dialogueClaim.source?.type || "dialogue-user-claim")
              : verifiedEntrySource ? "verified-knowledge-entry"
                : verifiedRuntimeSource ? "live-runtime-snapshot" : "knowledge-graph-or-registry",
            selectedFactIds: [
              ...(verifiedEntrySelection?.factIds || []),
              ...(runtimeSelection?.factIds || []),
            ],
            answerPlanType: runtimeSelection?.kind || verifiedEntrySelection?.kind || answerPlan.type || (answerPlan.proofTree ? "logical-proof"
              : assertions.length ? "graph-assertions"
                : answerPlan.epistemicStatus ? "epistemic-claim" : "fact-references"),
            comparison: comparisonPlan ? {
              entities: comparisonPlan.entities, shared: comparisonPlan.shared || [],
              different: comparisonPlan.different || [], unknown: comparisonPlan.unknown || []
            } : null,
            epistemicStatus: responseEpistemicStatus,
            epistemicCounts,
            hypotheses: hasHypotheses ? validHypotheses.map(item => ({
              inferenceType: item.inferenceType || null,
              ruleFactId: item.ruleFactId || null,
              ruleFactVerified: item.ruleFactVerified === true,
              ruleFactSource: item.ruleFactSource || null,
              basisFactIds: Array.isArray(item.basisFactIds) ? item.basisFactIds : [],
              limitations: Array.isArray(item.limitations) ? item.limitations : [],
              verificationQuestion: item.verificationQuestion || null,
              verificationRequirements: Array.isArray(item.verificationRequirements)
                ? item.verificationRequirements : [],
              alternativeGroup: item.alternativeGroup || null
            })) : [],
            verification: answerPlan.verification || null,
            conflicts: validConflicts,
            sourceRecordId: dialogueClaim?.id || null,
            recordedAt: dialogueClaim?.recorded_at || answerPlan.recordedAt || null
          },
          grounding: {
            status: unverified ? "unverified"
              : hasConflicts ? "conflicted"
                : hasHypotheses ? "hypothesis-grounded"
                  : hasDerivedMeasurement ? "derived"
                    : runtimeSelection ? "runtime-observed"
                      : (allClaimsVerified || verifiedEntrySource || verifiedRuntimeSource) ? "verified"
                      : factIds.length ? "referenced-only" : "not-available",
            factIds,
            provenance: provenance.slice(),
            validation: answer.validation || null
          },
          contextPolicy: {
            // The verification workflow is deferred. Knowledge availability
            // and response realization do not depend on epistemic status.
            mayPresentAsFact: true,
            requiresUserAttribution: false,
            requiresUncertaintyFraming: false,
            doNotInferMotives: true
          }
        };
      }

    return Object.freeze({planKnowledgeResponse});
  }
  root.CommunicativeKnowledgeResponse=Object.freeze({create:createCommunicativeKnowledgeResponse});
})();
