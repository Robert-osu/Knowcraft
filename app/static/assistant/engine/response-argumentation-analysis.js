(() => { "use strict"; const root=window.KnowcraftAssistant=window.KnowcraftAssistant||{}; function createResponseArgumentationAnalysis({uniqueIds}={}) { if(typeof uniqueIds!=="function")throw new Error("Argumentation analysis requires uniqueIds.");
      function analyzeArgumentationMap(argumentationMap) {
        if (argumentationMap?.schema !== "knowcraft.argumentation-map") return null;
        const nodes = Array.isArray(argumentationMap.nodes) ? argumentationMap.nodes : [];
        const edges = Array.isArray(argumentationMap.edges) ? argumentationMap.edges : [];
        const nodeById = new Map(nodes.map(node => [node.id, node]));
        const explanations = {
          "answer-claim-missing-from-map": {
            impact: "blocks-trace-validation",
            why: "Нельзя проверить, какой именно узел графа соответствует утверждению, использованному в ответе.",
            needed: "Нужно восстановить запись факта и её идентификатор в карте."
          },
          "answer-claim-not-marked-verified": {
            impact: "blocks-factual-presentation",
            why: "Карта не подтверждает, что использованное утверждение имеет статус verified; поэтому его нельзя считать надёжной опорой для категоричного вывода.",
            needed: "Нужно проверить статус исходного факта и его основания."
          },
          "answer-claim-outside-proof-tree": {
            impact: "weakens-proof-trace",
            why: "Не удаётся проследить, как это утверждение участвует в логической структуре ответа.",
            needed: "Нужно связать утверждение с соответствующей предпосылкой или явно исключить его из доказательного вывода."
          },
          "logical-operator-without-premises": {
            impact: "blocks-logical-step",
            why: "Логический оператор не показывает, из каких посылок получен следующий шаг; переход нельзя проверить.",
            needed: "Нужно восстановить входящие посылки и их связи с оператором."
          },
          "hypothesis-insufficient-premises": {
            impact: "blocks-hypothesis-derivation",
            why: "В карте меньше двух различных оснований. Нельзя проверить заявленное правило-выведение или отличить его от догадки.",
            needed: "Нужно добавить недостающие проверенные посылки и применённое правило."
          },
          "hypothesis-premise-not-verified": {
            impact: "blocks-hypothesis-derivation",
            why: "Хотя бы одна посылка гипотезы отсутствует или не имеет подтверждённого статуса; вывод не наследует надёжность от таких оснований.",
            needed: "Нужно подтвердить посылку либо оставить гипотезу неподтверждённой."
          },
          "causal-chain-incomplete": {
            impact: "blocks-causal-conclusion",
            why: "Не показаны одновременно событие-причина и событие-следствие. Поэтому карта не обосновывает именно причинную связь.",
            needed: "Нужно установить обе стороны связи и источник, подтверждающий причинное отношение."
          },
          "causal-link-node-missing": {
            impact: "blocks-causal-conclusion",
            why: "События связаны как причина и следствие, но отдельный проверяемый факт причинной связи отсутствует.",
            needed: "Нужно добавить явный факт причинной связи; временной порядок или соседство событий его не заменяют."
          },
          "dangling-map-edge": {
            impact: "blocks-path-reconstruction",
            why: "Один конец связи отсутствует, поэтому соответствующий участок аргументации невозможно восстановить.",
            needed: "Нужно восстановить целевой узел либо удалить ошибочную ссылку."
          }
        };
        const gaps = [];
        const addGap = (kind, severity, nodeIds, detail) => {
          const ids = [...new Set((nodeIds || []).filter(Boolean))];
          const explanation = explanations[kind] || {};
          const id = kind + ":" + ids.join(":");
          if (gaps.some(gap => gap.id === id)) return;
          gaps.push({
            id, kind, severity, nodeIds: ids, detail,
            impact: explanation.impact || "review-structure",
            whyItMatters: explanation.why || detail,
            requiredToResolve: explanation.needed || "Требуется уточнить структуру и происхождение связи."
          });
        };
        const answerIds = [...new Set(argumentationMap.answerFactIds || [])];
        for (const factId of answerIds) {
          const claim = nodeById.get("claim:" + factId);
          if (!claim) {
            addGap("answer-claim-missing-from-map", "high", ["claim:" + factId],
              "Факт из provenance отсутствует среди узлов карты.");
          } else if (claim.status !== "verified") {
            addGap("answer-claim-not-marked-verified", "high", [claim.id],
              "Утверждение ответа не помечено как подтверждённое в текущем графе.");
          }
        }
    
        const operators = nodes.filter(node => node.type === "logical-operator");
        if (operators.length) {
          const proofEdges = edges.filter(edge =>
            edge.type === "proof-premise" || edge.type === "cause-premise"
            || edge.type === "effect-premise"
          );
          const reachableClaims = new Set();
          for (const edge of proofEdges) {
            const from = nodeById.get(edge.from);
            if (from?.type === "claim") reachableClaims.add(from.factId);
            const to = nodeById.get(edge.to);
            if (to?.type === "claim" && to.factId) reachableClaims.add(to.factId);
          }
          for (const factId of answerIds) {
            if (!reachableClaims.has(factId)) {
              addGap("answer-claim-outside-proof-tree", "medium", ["claim:" + factId],
                "Утверждение включено в ответ, но не связано с отображёнными логическими предпосылками.");
            }
          }
          for (const operator of operators) {
            if (!proofEdges.some(edge => edge.to === operator.id)) {
              addGap("logical-operator-without-premises", "high", [operator.id],
                "У логического узла нет входящих связей-предпосылок.");
            }
          }
        }
    
        for (const hypothesis of nodes.filter(node => node.type === "hypothesis")) {
          const premiseEdges = edges.filter(edge => edge.type === "premise" && edge.to === hypothesis.id);
          const premiseIds = [...new Set(premiseEdges.map(edge => edge.from))];
          if (premiseIds.length < 2) {
            addGap("hypothesis-insufficient-premises", "high", [hypothesis.id, ...premiseIds],
              "Для гипотезы в карте отображено меньше двух различных оснований.");
          }
          for (const premiseId of premiseIds) {
            const premise = nodeById.get(premiseId);
            if (!premise || premise.type !== "claim" || premise.status !== "verified") {
              addGap("hypothesis-premise-not-verified", "high", [hypothesis.id, premiseId],
                "Одно из оснований гипотезы отсутствует или не помечено как подтверждённое.");
            }
          }
        }
    
        const causalEdges = edges.filter(edge =>
          edge.type === "cause-premise" || edge.type === "effect-premise"
        );
        for (const targetId of [...new Set(causalEdges.map(edge => edge.to))]) {
          const target = nodeById.get(targetId);
          const related = causalEdges.filter(edge => edge.to === targetId);
          if (!related.some(edge => edge.type === "cause-premise")
            || !related.some(edge => edge.type === "effect-premise")) {
            addGap("causal-chain-incomplete", "high", [targetId, ...related.map(edge => edge.from)],
              "В причинной структуре не отображена одна из обязательных сторон: причина или следствие.");
          }
          if (!target || target.type !== "claim") {
            addGap("causal-link-node-missing", "high", [targetId],
              "У причинных предпосылок отсутствует узел факта причинной связи.");
          }
        }
    
        for (const edge of edges.filter(item => !nodeById.has(item.from) || !nodeById.has(item.to)).slice(0, 10)) {
          addGap("dangling-map-edge", "medium", [edge.from, edge.to],
            "Связь ссылается на отсутствующий узел карты.");
        }
    
        const traceEdgeTypes = new Set([
          "proof-premise", "cause-premise", "effect-premise", "premise",
          "support", "refutation", "contradiction", "alternative"
        ]);
        const adjacency = new Map();
        for (const edge of edges) {
          if (!traceEdgeTypes.has(edge.type) || !nodeById.has(edge.from) || !nodeById.has(edge.to)) continue;
          for (const [from, to] of [[edge.from, edge.to], [edge.to, edge.from]]) {
            if (!adjacency.has(from)) adjacency.set(from, []);
            adjacency.get(from).push({ edge, nodeId: to });
          }
        }
        const paths = [];
        const pathKeys = new Set();
        for (const factId of answerIds) {
          const rootId = "claim:" + factId;
          if (!nodeById.has(rootId)) continue;
          const queue = [{ nodeId: rootId, nodeIds: [rootId], edgeIds: [] }];
          const visitedDepth = new Map([[rootId, 0]]);
          while (queue.length && paths.length < 40) {
            const current = queue.shift();
            if (current.edgeIds.length >= 6) continue;
            for (const next of adjacency.get(current.nodeId) || []) {
              if (current.nodeIds.includes(next.nodeId)) continue;
              const node = nodeById.get(next.nodeId);
              const nodeIds = [...current.nodeIds, next.nodeId];
              const edgeIds = [...current.edgeIds, next.edge.id];
              if (node && ["evidence", "hypothesis", "logical-operator"].includes(node.type)) {
                const key = edgeIds.join("|");
                if (!pathKeys.has(key)) {
                  pathKeys.add(key);
                  paths.push({
                    answerFactId: factId,
                    nodeIds,
                    edges: edgeIds.map(id => {
                      const edge = edges.find(item => item.id === id);
                      return { id, type: edge?.type || "unknown" };
                    })
                  });
                }
              }
              const depth = edgeIds.length;
              if ((visitedDepth.get(next.nodeId) ?? Infinity) <= depth) continue;
              visitedDepth.set(next.nodeId, depth);
              queue.push({ nodeId: next.nodeId, nodeIds, edgeIds });
            }
          }
        }
        const recoveredPaths = paths.slice(0, 30).map(path => ({
          ...path,
          nodes: path.nodeIds.map(id => {
            const node = nodeById.get(id);
            return { id, type: node?.type || "missing", label: node?.label || id, status: node?.status || null };
          })
        }));
        const severityCounts = gaps.reduce((counts, gap) => {
          counts[gap.severity] = (counts[gap.severity] || 0) + 1;
          return counts;
        }, {});
        const primaryGap = gaps.slice().sort((left, right) =>
          ({ high: 0, medium: 1, low: 2 }[left.severity] - { high: 0, medium: 1, low: 2 }[right.severity])
        )[0] || null;
        return {
          schema: "knowcraft.argumentation-gaps",
          version: 2,
          status: gaps.length ? "gaps-detected" : "no-structural-gaps-detected",
          gaps,
          severityCounts,
          recoveredPaths,
          primaryExplanation: primaryGap ? {
            gapId: primaryGap.id,
            whyItMatters: primaryGap.whyItMatters,
            impact: primaryGap.impact,
            requiredToResolve: primaryGap.requiredToResolve
          } : null,
          scope: "Восстановленные пути показывают только явные связи карты. Они не доказывают истинность вывода, а отсутствие пути может быть следствием ограничений карты."
        };
      }
    
      function describeArgumentation(evidenceQuality) {
        if (!evidenceQuality) return "";
        const parts = [];
        const comparisons = Array.isArray(evidenceQuality.comparisons)
          ? evidenceQuality.comparisons : [];
        for (const item of comparisons) {
          const support = item.support || {};
          const refutation = item.refutation || {};
          if (support.independentGroups || refutation.independentGroups) {
            parts.push("по одному из оснований учтено групп, заявленных как независимые: "
              + (support.independentGroups || 0) + " в поддержку и "
              + (refutation.independentGroups || 0) + " против; "
              + "оценённая сила: " + (support.assessedStrength || 0)
              + " против " + (refutation.assessedStrength || 0));
          }
          if (item.reviewDue || item.freshness === "stale") {
            parts.push("для одного из оснований требуется пересмотр актуальности");
          }
        }
        const weaknessLabels = {
          no_accepted_support: "нет принятых подтверждающих свидетельств",
          review_or_freshness_due: "наступил срок пересмотра свидетельств",
          expired_evidence: "есть свидетельства с истёкшим сроком действия",
          evidence_not_yet_valid: "часть свидетельств ещё не вступила в силу",
          assessment_unavailable: "оценка свидетельств недоступна"
        };
        const weaknesses = [...new Set((evidenceQuality.weaknesses || [])
          .map(item => weaknessLabels[item.kind]).filter(Boolean))];
        if (weaknesses.length) parts.push("слабые места: " + weaknesses.join(", "));
        const missingLabels = {
          no_accepted_counterevidence_found: "в доступной базе не найдено принятых контрсвидетельств",
          pending_evidence_requires_review: "есть свидетельства, ожидающие проверки",
          directness_not_documented: "не описана прямота наблюдения",
          collection_method_not_documented: "не описан метод получения данных",
          source_traceability_incomplete: "неполная прослеживаемость источника"
        };
        const missing = [...new Set((evidenceQuality.missingInformation || [])
          .map(item => missingLabels[item.kind]).filter(Boolean))];
        if (missing.length) parts.push("чего не хватает: " + missing.join(", "));
        const argumentationMap = evidenceQuality.argumentationMap;
        if (argumentationMap?.schema === "knowcraft.argumentation-map") {
          const gapAnalysis = argumentationMap.gapAnalysis;
          if (gapAnalysis?.gaps?.length) {
            const primary = gapAnalysis.primaryExplanation;
            if (primary) {
              parts.push("главный структурный пробел: " + primary.whyItMatters
                + " Чтобы устранить его: " + primary.requiredToResolve);
            }
            parts.push("обнаружено структурных пробелов: " + gapAnalysis.gaps.length
              + " (критических: " + (gapAnalysis.severityCounts?.high || 0)
              + ", требующих внимания: " + (gapAnalysis.severityCounts?.medium || 0) + ")");
          }
          if (gapAnalysis?.recoveredPaths?.length) {
            parts.push("восстановлено явных участков аргументации: " + gapAnalysis.recoveredPaths.length
              + "; это связи карты, а не самостоятельное доказательство");
          }
          const mapNodes = argumentationMap.nodes || [];
          const mapEdges = argumentationMap.edges || [];
          const counts = mapNodes.reduce((result, node) => {
            result[node.type] = (result[node.type] || 0) + 1;
            return result;
          }, {});
          const edgeCounts = mapEdges.reduce((result, edge) => {
            result[edge.type] = (result[edge.type] || 0) + 1;
            return result;
          }, {});
          parts.push("карта аргументации связывает " + (counts.claim || 0)
            + " утверждений, " + (counts.evidence || 0) + " свидетельств и "
            + (counts.hypothesis || 0) + " гипотез; зафиксировано "
            + (edgeCounts.premise || 0) + " связей-оснований, "
            + ((edgeCounts.support || 0) + (edgeCounts.refutation || 0))
            + " явных связей поддержки или опровержения и "
            + (edgeCounts.contradiction || 0) + " связей противоречия");
        }
        if (evidenceQuality.research?.attempted) {
          const steps = Array.isArray(evidenceQuality.research.steps)
            ? evidenceQuality.research.steps : [];
          const completed = steps.filter(step => step.status === "completed"
            || step.stage === "evidence-facets" && step.discoveredFactIds);
          const hypothesisCount = steps.reduce((count, step) =>
            count + (Array.isArray(step.researchQuestions) ? step.researchQuestions.length : 0), 0);
          const priorities = (evidenceQuality.research.directionPriorities || [])
            .slice().sort((a, b) => b.priority - a.priority);
          const firstPriority = priorities[0];
          parts.push("проведено поисковых этапов: " + completed.length
            + "; сформулировано проверочных направлений: " + hypothesisCount
            + "; найдено новых фактов: " + Number(evidenceQuality.research.addedFactCount || 0));
          if (firstPriority) {
            const directionLabel = firstPriority.stage === "alternative-explanations"
              ? "альтернативные объяснения и контрсвидетельства"
              : "причинный и контекстный анализ";
            parts.push("первым выбрано направление «" + directionLabel
              + "» по приоритету поисковой проверки, а не по оценке истинности");
          }
          const stopStep = steps.find(step => step.stage === "research-stop");
          if (stopStep) {
            parts.push("поиск остановлен досрочно: следующий этап не дал бы нового направления по текущим результатам");
          }
          if (steps.some(step => step.status === "failed")) {
            parts.push("часть поисковых этапов завершилась ошибкой");
          }
        }
        if (!parts.length) return "";
        const followUp = buildEvidenceFollowUp(evidenceQuality);
        return " Проверка аргументации: " + parts.join("; ")
          + (followUp ? " Для уточнения: " + followUp : "")
          + ". Это анализ доступной базы свидетельств, а не доказательство полноты поиска.";
      }
return Object.freeze({analyzeArgumentationMap,describeArgumentation}); } root.ResponseArgumentationAnalysis=Object.freeze({create:createResponseArgumentationAnalysis}); })();